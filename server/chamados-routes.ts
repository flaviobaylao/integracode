import type { Express, Request, Response } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser } from "./authMiddleware";
import multer from "multer";

// ===========================================================================
// CHAMADOS (21/out/2026) — solicitações de serviço abertas por qualquer usuário
// (vendedores internos/externos pelo celular) para um DESTINO (pessoa/setor).
//
// Destinos padrão (configuráveis em system_settings.chamados_destinos):
//   flavio  – Administração
//   elbber  – Administração
//   cinthia – Comercial
//   naiara  – Indústria
//   lanucy  – Adm, Logística, Financeiro
//
// Fluxo: Novo → (Receber) Em atendimento → (Responder) Respondido → (Finalizar) Solucionado.
// O responsável pode responder quantas vezes quiser sem fechar; "Responder e finalizar" fecha
// como solucionado. Só quem abriu pode Reabrir um chamado solucionado. Tudo fica no histórico
// (mensagens + linhas de sistema). Anexos (fotos/documentos) em qualquer etapa, opcionais,
// guardados no Postgres (chamado_anexos) e servidos só a quem pode ver a mensagem.
// O responsável pode CONSULTAR outro destino dentro do mesmo chamado; a conversa
// entre setores é INTERNA (o autor só vê uma linha de sistema).
//
// Visibilidade: cada usuário vê SOMENTE os chamados em que participa (abriu, é
// responsável pelo destino ou foi consultado). Admin tem a aba "Todos".
//
// Tabelas criadas sob demanda (CREATE TABLE IF NOT EXISTS), fora do schema drizzle,
// para nenhum SELECT existente depender delas.
// ===========================================================================

const APP_URL = process.env.APP_URL || "https://integracode-production.up.railway.app";

type Destino = { key: string; nome: string; setor: string; userIds?: string[]; emails?: string[]; nomeLike?: string[] };

const DESTINOS_PADRAO: Destino[] = [
  { key: "flavio", nome: "Flávio", setor: "Administração", emails: ["flavio@bebahonest.com.br", "flaviobaylao@gmail.com"] },
  { key: "elbber", nome: "Elbber", setor: "Administração", emails: ["elbber@bebahonest.com.br"] },
  { key: "cinthia", nome: "Cinthia", setor: "Comercial", emails: ["cinthiamarque90@gmail.com"] },
  { key: "naiara", nome: "Naiara", setor: "Indústria", nomeLike: ["naiara%", "nayara%"] },
  { key: "lanucy", nome: "Lanucy", setor: "Adm, Logística, Financeiro", emails: ["lanucy@bebahonest.com.br"], nomeLike: ["lanucy%"] },
];

const PRIORIDADES = ["Baixa", "Normal", "Urgente"];
const rows = (r: any): any[] => (r?.rows ?? r ?? []) as any[];

let ensured: Promise<void> | null = null;
function ensureTables(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS chamados_numero_seq START 1`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS chamados (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
        numero integer NOT NULL UNIQUE DEFAULT nextval('chamados_numero_seq'),
        autor_id varchar NOT NULL,
        autor_nome varchar,
        autor_papel varchar,
        destino_key varchar NOT NULL,
        assunto text NOT NULL,
        descricao text,
        prioridade varchar NOT NULL DEFAULT 'Normal',
        status varchar NOT NULL DEFAULT 'novo',
        recebido_por varchar,
        recebido_em timestamp,
        respondido_em timestamp,
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS chamado_mensagens (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
        chamado_id varchar NOT NULL,
        autor_id varchar,
        autor_nome varchar,
        tipo varchar NOT NULL DEFAULT 'publica',
        de_key varchar,
        para_key varchar,
        texto text NOT NULL,
        created_at timestamp NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_chamado_msg_chamado ON chamado_mensagens (chamado_id, created_at)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS chamado_consultas (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
        chamado_id varchar NOT NULL,
        destino_key varchar NOT NULL,
        pendente boolean NOT NULL DEFAULT true,
        solicitado_por varchar,
        created_at timestamp NOT NULL DEFAULT now(),
        respondido_em timestamp,
        UNIQUE (chamado_id, destino_key)
      )`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS solucionado_em timestamp`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS solucionado_por varchar`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS cancelado_em timestamp`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS reaberto_em timestamp`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS cobrancas integer NOT NULL DEFAULT 0`);
      await db.execute(sql`ALTER TABLE chamados ADD COLUMN IF NOT EXISTS ultima_cobranca_em timestamp`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS chamado_anexos (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
        chamado_id varchar NOT NULL,
        mensagem_id varchar,
        autor_id varchar,
        nome varchar NOT NULL,
        mime varchar,
        tamanho integer,
        dados bytea NOT NULL,
        created_at timestamp NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_chamado_anexos_chamado ON chamado_anexos (chamado_id)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS chamado_leituras (
        chamado_id varchar NOT NULL,
        user_id varchar NOT NULL,
        lido_em timestamp NOT NULL DEFAULT now(),
        PRIMARY KEY (chamado_id, user_id)
      )`);
    })().catch((e) => { ensured = null; throw e; });
  }
  return ensured;
}

async function getSetting(key: string): Promise<string | null> {
  try {
    const r = rows(await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`));
    return r[0]?.value ?? null;
  } catch { return null; }
}
async function setSetting(key: string, value: string, by: string) {
  await db.execute(sql`INSERT INTO system_settings (key, value, updated_by, updated_at)
    VALUES (${key}, ${value}, ${by}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
}

type DestinoResolvido = { key: string; nome: string; setor: string; label: string; userIds: string[] };

// Resolve os destinos: config salva (userIds explícitos) OU padrão por e-mail/nome.
export async function getDestinos(): Promise<DestinoResolvido[]> {
  let cfg: Destino[] = DESTINOS_PADRAO;
  const raw = await getSetting("chamados_destinos");
  if (raw) { try { const p = JSON.parse(raw); if (Array.isArray(p) && p.length) cfg = p; } catch { /* usa padrão */ } }

  const users = rows(await db.execute(sql`SELECT id, lower(coalesce(email,'')) AS email, lower(coalesce(first_name,'')) AS fn
    FROM users WHERE is_active = true`));
  const out: DestinoResolvido[] = [];
  for (const d of cfg) {
    const ids = new Set<string>((d.userIds || []).map(String));
    if (!d.userIds || d.userIds.length === 0) {
      const emails = (d.emails || []).map((e) => e.toLowerCase());
      for (const u of users) if (emails.includes(u.email)) ids.add(String(u.id));
      if (ids.size === 0) {
        for (const pat of d.nomeLike || []) {
          const pre = pat.toLowerCase().replace(/%$/, "");
          for (const u of users) if (u.fn.startsWith(pre) || u.email.startsWith(pre)) ids.add(String(u.id));
        }
      }
    }
    out.push({ key: d.key, nome: d.nome, setor: d.setor, label: `${d.nome} – ${d.setor}`, userIds: Array.from(ids) });
  }
  return out;
}

const fechadoStatus = (st: string) => st === "solucionado" || st === "cancelado";
function nomeDe(u: any): string {
  const n = [u?.firstName, u?.lastName].filter(Boolean).join(" ").trim();
  return n || u?.email || "Usuário";
}
const isAdminUser = (u: any) => ["admin"].includes(String(u?.role || ""));
const numeroFmt = (n: number) => "CH-" + String(n).padStart(4, "0");

function papelNoChamado(c: any, uid: string, minhasKeys: string[], consultasKeys: string[]) {
  if (minhasKeys.includes(c.destino_key)) return "dono";
  if (consultasKeys.some((k) => minhasKeys.includes(k))) return "consultado";
  if (String(c.autor_id) === uid) return "autor";
  return "admin";
}

// ---------- WhatsApp (aviso interno; nunca bloqueia a operação) ----------
async function avisar(userIds: string[], texto: string) {
  if (!userIds.length) return;
  if ((await getSetting("chamados_whatsapp")) === "off") return;
  try {
    const list = rows(await db.execute(sql`SELECT id, phone FROM users WHERE id IN (${sql.join(userIds.map((i) => sql`${i}`), sql`, `)})`));
    const { enviarInterno } = await import("./envio-texto");
    const vistos = new Set<string>();
    for (const u of list) {
      const fone = String(u.phone || "").replace(/\D/g, "");
      if (fone.length < 10 || vistos.has(fone)) continue;
      vistos.add(fone);
      const tel = fone.startsWith("55") ? fone : "55" + fone;
      enviarInterno(tel, texto).catch((e: any) => console.warn("[chamados] aviso falhou", e?.message || e));
    }
  } catch (e: any) { console.warn("[chamados] aviso", e?.message || e); }
}
function avisarBg(userIds: string[], texto: string) { setTimeout(() => { avisar(userIds, texto).catch(() => {}); }, 0); }
const trecho = (t: string, n = 120) => (t.length > n ? t.slice(0, n) + "…" : t);

// ---------- anexos ----------
const MAX_ARQ_MB = 15;
const uploadMw = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ARQ_MB * 1024 * 1024, files: 10 } }).array("arquivos", 10);
// Aceita multipart (com arquivos) ou JSON; responde 400 legível se um arquivo passar do limite.
function comArquivos(req: any, res: Response, next: any) {
  uploadMw(req, res, (err: any) => {
    if (!err) return next();
    const msg = err?.code === "LIMIT_FILE_SIZE" ? `Arquivo maior que ${MAX_ARQ_MB} MB` : err?.code === "LIMIT_FILE_COUNT" || err?.code === "LIMIT_UNEXPECTED_FILE" ? "Máximo de 10 arquivos por envio" : (err?.message || "Falha no upload");
    res.status(400).json({ message: msg });
  });
}
const arquivosDe = (req: any): any[] => (Array.isArray(req.files) ? req.files : []);
const nomeArq = (f: any) => { try { return Buffer.from(String(f.originalname || "arquivo"), "latin1").toString("utf8"); } catch { return String(f.originalname || "arquivo"); } };
async function salvarAnexos(chamadoId: string, mensagemId: string | null, autorId: string, files: any[]) {
  for (const f of files) {
    await db.execute(sql`INSERT INTO chamado_anexos (chamado_id, mensagem_id, autor_id, nome, mime, tamanho, dados)
      VALUES (${chamadoId}, ${mensagemId}, ${autorId}, ${nomeArq(f).slice(0, 200)}, ${String(f.mimetype || "application/octet-stream")}, ${Number(f.size || 0)}, ${f.buffer})`);
  }
}
// Insere mensagem e devolve o id (para ligar os anexos)
async function inserirMsg(chamadoId: string, autorId: string, autorNome: string, tipo: string, deKey: string | null, paraKey: string | null, texto: string): Promise<string> {
  const r = rows(await db.execute(sql`INSERT INTO chamado_mensagens (chamado_id, autor_id, autor_nome, tipo, de_key, para_key, texto)
    VALUES (${chamadoId}, ${autorId}, ${autorNome}, ${tipo}, ${deKey}, ${paraKey}, ${texto}) RETURNING id`));
  return String(r[0].id);
}
const sufixoAnexos = (n: number) => (n ? `\n📎 ${n} anexo${n > 1 ? "s" : ""}` : "");

// ---------- chamado aberto PELO SISTEMA (22/out/2026) ----------
// Usado por rotinas automáticas (ex.: Abertura de Estoque do Dia) para NOTIFICAR
// responsáveis: um chamado por destino, com assunto fixo e corpo descritivo.
// `autor` é quem causou o evento (ex.: usuário que tentou faturar) — ele vê o
// chamado na caixa "Meus"; se não houver, o autor é 'sistema'. Devolve os ids.
// Opcional: `dedupeKey` + `dedupeDia` — se já existe chamado ABERTO hoje com o
// mesmo assunto e destino, só acrescenta uma mensagem em vez de abrir outro.
export async function abrirChamadoSistema(opts: {
  destinoKeys: string[];
  assunto: string;
  descricao: string;
  prioridade?: string;
  autor?: { id: string; nome?: string; role?: string } | null;
  dedupeHoje?: boolean;
  avisarWhatsApp?: boolean;
}): Promise<string[]> {
  await ensureTables();
  const destinos = await getDestinos();
  const prioridade = PRIORIDADES.includes(opts.prioridade || "") ? String(opts.prioridade) : "Normal";
  const autorId = String(opts.autor?.id || "sistema");
  const autorNome = String(opts.autor?.nome || "Integra (sistema)");
  const autorPapel = String(opts.autor?.role || "sistema");
  const ids: string[] = [];
  for (const key of Array.from(new Set(opts.destinoKeys))) {
    const d = destinos.find((x) => x.key === key);
    if (!d) { console.warn(`[chamados] destino '${key}' não existe — notificação ignorada`); continue; }
    if (opts.dedupeHoje) {
      const ex = rows(await db.execute(sql`SELECT id, numero FROM chamados
        WHERE destino_key = ${key} AND assunto = ${opts.assunto} AND status NOT IN ('solucionado','cancelado')
          AND (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
        ORDER BY created_at DESC LIMIT 1`))[0];
      if (ex) {
        await inserirMsg(String(ex.id), autorId, autorNome, "publica", "autor", key, opts.descricao);
        await db.execute(sql`UPDATE chamados SET updated_at = now() WHERE id = ${String(ex.id)}`);
        if (opts.avisarWhatsApp !== false) avisarBg(d.userIds.filter((x) => x !== autorId), `🔔 ${numeroFmt(ex.numero)} — ${opts.assunto}\n${trecho(opts.descricao, 200)}\n\nAbra no Integra: ${APP_URL}/chamados?id=${ex.id}`);
        ids.push(String(ex.id));
        continue;
      }
    }
    const ins = rows(await db.execute(sql`INSERT INTO chamados (autor_id, autor_nome, autor_papel, destino_key, assunto, descricao, prioridade, status)
      VALUES (${autorId}, ${autorNome}, ${autorPapel}, ${key}, ${opts.assunto}, ${opts.descricao}, ${prioridade}, 'novo') RETURNING id, numero`));
    const novo = ins[0];
    await inserirMsg(String(novo.id), autorId, autorNome, "publica", "autor", key, opts.descricao);
    if (autorId !== "sistema") await db.execute(sql`INSERT INTO chamado_leituras (chamado_id, user_id) VALUES (${String(novo.id)}, ${autorId}) ON CONFLICT DO NOTHING`);
    if (opts.avisarWhatsApp !== false) avisarBg(d.userIds.filter((x) => x !== autorId),
      `🔔 ${numeroFmt(novo.numero)}${prioridade === "Urgente" ? " (URGENTE)" : ""} — ${opts.assunto}\n${trecho(opts.descricao, 200)}\n\nAbra no Integra: ${APP_URL}/chamados?id=${novo.id}`);
    ids.push(String(novo.id));
  }
  return ids;
}

// ---------- fecha chamados de aviso vinculados a um módulo (28/out/2026) ----------
// Os chamados abertos por Reembolsos/Viagens levam o link do item na descrição
// (".../reembolsos?id=X" ou ".../viagens?id=X"). Quando a etapa é decidida no módulo
// (aprovar/recusar, lançar, pagar...), os chamados daquela etapa ainda abertos recebem
// a resposta automática (ex.: "Aprovado" / "Recusado — motivo: ...") e são finalizados
// como solucionados, com registro de quem decidiu. O autor do chamado é avisado 1 vez.
export async function encerrarChamadosVinculados(opts: {
  modulo: "reembolsos" | "viagens";
  id: string;
  assuntoContem: string;           // identifica a etapa (ex.: "aprovar", "lançar", "pagar")
  texto: string;                   // resposta automática
  autor: { id: string; nome: string };
  destinoKeys?: string[];          // opcional: só os chamados destes destinos
  manterAberto?: "respondido" | "reaberto"; // responde sem finalizar (ex.: viagem aprovada aguarda prestação de contas)
}): Promise<number> {
  try {
    await ensureTables();
    const link = `%/${opts.modulo}?id=${opts.id}%`;
    let abertos = rows(await db.execute(sql`SELECT id, numero, autor_id, destino_key, assunto FROM chamados
      WHERE descricao LIKE ${link} AND assunto ILIKE ${"%" + opts.assuntoContem + "%"} AND status NOT IN ('solucionado','cancelado')`));
    if (opts.destinoKeys) abertos = abertos.filter((c) => opts.destinoKeys!.includes(String(c.destino_key)));
    if (!abertos.length) return 0;
    const avisados = new Set<string>();
    for (const c of abertos) {
      await inserirMsg(String(c.id), opts.autor.id, opts.autor.nome, "publica", c.destino_key, "autor", opts.texto);
      if (opts.manterAberto) {
        await db.execute(sql`UPDATE chamados SET status = ${opts.manterAberto},
          respondido_em = coalesce(respondido_em, now()), recebido_por = coalesce(recebido_por, ${opts.autor.id}), recebido_em = coalesce(recebido_em, now()),
          updated_at = now() WHERE id = ${String(c.id)}`);
      } else {
        await db.execute(sql`UPDATE chamados SET status = 'solucionado', solucionado_em = now(), solucionado_por = ${opts.autor.id},
          respondido_em = coalesce(respondido_em, now()), recebido_por = coalesce(recebido_por, ${opts.autor.id}), recebido_em = coalesce(recebido_em, now()),
          updated_at = now() WHERE id = ${String(c.id)}`);
        await db.execute(sql`UPDATE chamado_consultas SET pendente = false WHERE chamado_id = ${String(c.id)} AND pendente = true`);
        await inserirMsg(String(c.id), opts.autor.id, opts.autor.nome, "sistema", null, null, `${opts.autor.nome} finalizou o chamado pelo módulo (${opts.modulo === "reembolsos" ? "Reembolso" : "Viagens"})`);
      }
      // quem decidiu já leu
      await db.execute(sql`INSERT INTO chamado_leituras (chamado_id, user_id, lido_em) VALUES (${String(c.id)}, ${opts.autor.id}, now())
        ON CONFLICT (chamado_id, user_id) DO UPDATE SET lido_em = now()`);
      const autorCh = String(c.autor_id || "");
      if (autorCh && autorCh !== "sistema" && autorCh !== opts.autor.id && !avisados.has(autorCh)) {
        avisados.add(autorCh);
        avisarBg([autorCh], `📌 ${c.assunto}\n${opts.texto}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      }
    }
    return abertos.length;
  } catch (e: any) { console.warn("[chamados] encerrar vinculados:", e?.message || e); return 0; }
}

// ---------- trava (08/dez/2026): chamado de Viagem só fecha após a prestação de contas aprovada ----------
// Enquanto a viagem não estiver encerrada (prestação aprovada pelo admin) ou recusada, os chamados
// dela não podem ser finalizados nem cancelados à mão; quem fecha é o módulo, ao aprovar a prestação.
async function travaViagemAberta(descricao: any): Promise<string | null> {
  const m = String(descricao || "").match(/\/viagens\?id=([0-9a-zA-Z-]{8,})/);
  if (!m) return null;
  try {
    const v = rows(await db.execute(sql`SELECT numero, status FROM viagens WHERE id = ${m[1]}`))[0];
    if (!v || ["encerrado", "recusado", "cancelado"].includes(String(v.status))) return null;
    return `A viagem VG-${String(v.numero).padStart(4, "0")} só pode ser finalizada depois que a prestação de contas for enviada e aprovada pela Lanucy ou por um Admin (no módulo de Viagens).`;
  } catch { return null; }
}

// ---------- encaminhar aprovação para outro aprovador (03/nov/2026) ----------
// Quem está aprovando (ex.: Cinthia) passa a decisão para outro aprovador (ex.: Flávio):
// o chamado de aprovação de quem encaminhou é finalizado com "↪ Encaminhado para ...";
// o do destinatário recebe o recado (ou é aberto, se não existir) e ele é avisado.
export async function encaminharAprovacaoVinculada(opts: {
  modulo: "reembolsos" | "viagens";
  id: string;
  paraKey: string;
  deKeys: string[];                // destinos de quem encaminhou (seus chamados são fechados)
  assunto: string;                 // assunto do chamado novo (deve conter "aprovar")
  descricao: string;               // deve conter o link do módulo
  texto: string;                   // recado
  autor: { id: string; nome: string; role?: string };
}): Promise<void> {
  await ensureTables();
  const destinos = await getDestinos();
  const para = destinos.find((d) => d.key === opts.paraKey);
  if (!para) throw new Error("Destino de aprovação não encontrado");
  if (opts.deKeys.length) {
    await encerrarChamadosVinculados({ modulo: opts.modulo, id: opts.id, assuntoContem: "aprovar", texto: opts.texto, autor: opts.autor, destinoKeys: opts.deKeys.filter((k) => k !== opts.paraKey) });
  }
  const link = `%/${opts.modulo}?id=${opts.id}%`;
  const ex = rows(await db.execute(sql`SELECT id, numero FROM chamados WHERE descricao LIKE ${link} AND assunto ILIKE '%aprovar%'
    AND destino_key = ${opts.paraKey} AND status NOT IN ('solucionado','cancelado') ORDER BY created_at DESC LIMIT 1`))[0];
  if (ex) {
    await inserirMsg(String(ex.id), opts.autor.id, opts.autor.nome, "publica", "autor", opts.paraKey, opts.texto);
    await db.execute(sql`UPDATE chamados SET prioridade = CASE WHEN prioridade = 'Baixa' THEN 'Normal' ELSE prioridade END, updated_at = now() WHERE id = ${String(ex.id)}`);
    avisarBg(para.userIds.filter((x) => x !== opts.autor.id), `↪ ${numeroFmt(ex.numero)} — ${opts.assunto}\n${opts.texto}\n\nAbra no Integra: ${APP_URL}/chamados?id=${ex.id}`);
  } else {
    await abrirChamadoSistema({ destinoKeys: [opts.paraKey], assunto: opts.assunto, descricao: `${opts.texto}\n\n${opts.descricao}`, autor: { id: opts.autor.id, nome: opts.autor.nome, role: opts.autor.role } });
  }
}

// ---------- cobrança (27/out/2026) ----------
// Quem abriu pode "Cobrar retorno" de um chamado aberto parado: 24h sem ação do
// responsável (4h se Urgente), contadas da última ação dele ou da última cobrança.
// 2ª cobrança eleva a prioridade para Urgente; a partir da 3ª o Flávio também é avisado.
// Os timestamps são gravados em UTC sem fuso; o driver devolve texto cru.
const tsMs = (v: any): number => {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  const t = String(v).trim();
  const iso = /[zZ]$|[+-]\d\d(:?\d\d)?$/.test(t) ? t.replace(" ", "T") : t.replace(" ", "T") + "Z";
  const n = new Date(iso).getTime();
  return Number.isFinite(n) ? n : 0;
};
const isoOuNull = (n: number) => (n ? new Date(n).toISOString() : null);
const limiteCobrancaMs = (prioridade: string) => (prioridade === "Urgente" ? 4 : 24) * 3600 * 1000;
const STATUS_COBRAVEL = ["novo", "em_atendimento", "reaberto"];

// ---------- carga de chamados visíveis para um usuário ----------
async function carregarVisiveis(user: any, caixa: string) {
  await ensureTables();
  const uid = String(user.id);
  const destinos = await getDestinos();
  const minhasKeys = destinos.filter((d) => d.userIds.includes(uid)).map((d) => d.key);
  const admin = isAdminUser(user);
  const keysSql = minhasKeys.length ? sql.join(minhasKeys.map((k) => sql`${k}`), sql`, `) : sql`'__nenhum__'`;

  let filtro;
  if (caixa === "todos" && admin) filtro = sql`true`;
  else filtro = sql`(c.autor_id = ${uid} OR c.destino_key IN (${keysSql})
      OR EXISTS (SELECT 1 FROM chamado_consultas q WHERE q.chamado_id = c.id AND q.destino_key IN (${keysSql})))`;

  const chamados = rows(await db.execute(sql`SELECT c.* FROM chamados c WHERE ${filtro} ORDER BY c.numero DESC LIMIT 500`));
  if (!chamados.length) return { chamados: [], destinos, minhasKeys, admin, uid };

  const ids = sql.join(chamados.map((c) => sql`${c.id}`), sql`, `);
  const consultas = rows(await db.execute(sql`SELECT * FROM chamado_consultas WHERE chamado_id IN (${ids}) ORDER BY created_at`));
  const ultimas = rows(await db.execute(sql`SELECT chamado_id, tipo, autor_id, max(created_at) AS ult FROM chamado_mensagens
     WHERE chamado_id IN (${ids}) GROUP BY chamado_id, tipo, autor_id`));
  const leituras = rows(await db.execute(sql`SELECT chamado_id, lido_em FROM chamado_leituras WHERE user_id = ${uid} AND chamado_id IN (${ids})`));
  const lidoMap = new Map(leituras.map((l) => [String(l.chamado_id), new Date(l.lido_em).getTime()]));
  const destMap = new Map(destinos.map((d) => [d.key, d]));

  const out = chamados.map((c) => {
    const cons = consultas.filter((q) => q.chamado_id === c.id);
    const consKeys = cons.map((q) => q.destino_key);
    const papel = papelNoChamado(c, uid, minhasKeys, consKeys);
    // última atividade relevante para este usuário (não conta o que ele mesmo escreveu)
    let ult = 0;
    for (const m of ultimas) {
      if (m.chamado_id !== c.id || String(m.autor_id || "") === uid) continue;
      if (papel === "autor" && m.tipo === "interna") continue;
      ult = Math.max(ult, new Date(m.ult).getTime());
    }
    const lido = lidoMap.get(String(c.id)) || 0;
    // cobrança: última ação do responsável (qualquer mensagem de alguém que não é o autor)
    let ultResp = 0, ultAtiv = tsMs(c.created_at);
    for (const m of ultimas) {
      if (m.chamado_id !== c.id) continue;
      const t = tsMs(m.ult);
      ultAtiv = Math.max(ultAtiv, t);
      const a = String(m.autor_id || "");
      if (a && a !== "sistema" && a !== String(c.autor_id)) ultResp = Math.max(ultResp, t);
    }
    const ultCob = tsMs(c.ultima_cobranca_em);
    const cobrancas = Number(c.cobrancas || 0);
    const baseCob = Math.max(ultResp || tsMs(c.created_at), ultCob);
    const d = destMap.get(c.destino_key);
    const pend = cons.filter((q) => q.pendente);
    const consultaPendenteParaMim = cons.some((q) => q.pendente && minhasKeys.includes(q.destino_key));
    return {
      id: c.id, numero: c.numero, codigo: numeroFmt(c.numero),
      assunto: c.assunto, descricao: c.descricao, prioridade: c.prioridade, status: c.status,
      autorId: c.autor_id, autorNome: c.autor_nome, autorPapel: c.autor_papel,
      destinoKey: c.destino_key, destinoNome: d?.nome || c.destino_key, destinoSetor: d?.setor || "",
      createdAt: c.created_at, updatedAt: c.updated_at, solucionadoEm: c.solucionado_em || null, canceladoEm: c.cancelado_em || null,
      papel, naoLido: ult > lido,
      cobrancas, ultimaCobrancaEm: isoOuNull(ultCob), ultimaRespostaEm: isoOuNull(ultResp), paradoDesde: isoOuNull(ultAtiv),
      cobrancaPendente: cobrancas > 0 && ultCob > ultResp,
      cobravel: STATUS_COBRAVEL.includes(c.status),
      podeCobrarEm: STATUS_COBRAVEL.includes(c.status) ? isoOuNull(baseCob + limiteCobrancaMs(c.prioridade)) : null,
      consultas: cons.map((q) => ({ key: q.destino_key, nome: destMap.get(q.destino_key)?.nome || q.destino_key, setor: destMap.get(q.destino_key)?.setor || "", pendente: !!q.pendente })),
      aguardando: papel === "dono" ? pend.map((q) => destMap.get(q.destino_key)?.nome || q.destino_key) : [],
      consultaPendenteParaMim,
    };
  });
  return { chamados: out, destinos, minhasKeys, admin, uid };
}

async function carregarUm(user: any, id: string) {
  const vis = await carregarVisiveis(user, isAdminUser(user) ? "todos" : "meus");
  const c = vis.chamados.find((x) => x.id === id);
  return { c, vis };
}

export function registerChamados(app: Express) {
  // Destinos (lista de seleção) + perfil do usuário
  app.get("/api/chamados/perfil", authenticateUser, async (req: any, res: Response) => {
    try {
      await ensureTables();
      const destinos = await getDestinos();
      const uid = String(req.currentUser.id);
      res.json({
        destinos: destinos.map((d) => ({ key: d.key, nome: d.nome, setor: d.setor, label: d.label, configurado: d.userIds.length > 0 })),
        minhasKeys: destinos.filter((d) => d.userIds.includes(uid)).map((d) => d.key),
        admin: isAdminUser(req.currentUser),
        usuario: { id: uid, nome: nomeDe(req.currentUser) },
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Lista: caixa = meus | recebidos | consultas | todos (admin)
  app.get("/api/chamados", authenticateUser, async (req: any, res: Response) => {
    try {
      const caixa = String(req.query.caixa || "tudo");
      const vis = await carregarVisiveis(req.currentUser, caixa);
      let lista = vis.chamados;
      if (caixa === "meus") lista = lista.filter((c) => c.autorId === vis.uid);
      else if (caixa === "recebidos") lista = lista.filter((c) => c.papel === "dono");
      else if (caixa === "consultas") lista = lista.filter((c) => c.papel === "consultado");
      res.json({ chamados: lista });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Contadores (badge do menu)
  // Marcar como lidos (ex.: "Marcar todos como lidos" em Arquivados). Só chamados que o usuário vê.
  // ---------- RELATÓRIO DE CHAMADOS (07/dez/2026) ----------
  // Uma linha por chamado no período (datas em horário de Brasília), com tempos de resposta e
  // solução, cobranças, mensagens, anexos e tipo (Chamado / Viagem / Reembolso / Degustação).
  // Admin vê todos; os demais, os chamados que já enxergam (abertos por eles ou dos seus setores).
  app.get("/api/chamados/relatorio", authenticateUser, async (req: any, res: Response) => {
    try {
      await ensureTables();
      const u = req.currentUser;
      const uid = String(u.id);
      const destinos = await getDestinos();
      const minhasKeys = destinos.filter((d) => d.userIds.includes(uid)).map((d) => d.key);
      const keysSql = minhasKeys.length ? sql.join(minhasKeys.map((k) => sql`${k}`), sql`, `) : sql`'__nenhum__'`;
      const filtro = isAdminUser(u) ? sql`true` : sql`(c.autor_id = ${uid} OR c.destino_key IN (${keysSql})
        OR EXISTS (SELECT 1 FROM chamado_consultas q WHERE q.chamado_id = c.id AND q.destino_key IN (${keysSql})))`;
      const ehDia = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
      const de = ehDia(req.query.de) ? String(req.query.de) : "2000-01-01";
      const ate = ehDia(req.query.ate) ? String(req.query.ate) : "2100-01-01";
      let temDeg = false;
      try { temDeg = !!rows(await db.execute(sql`SELECT to_regclass('degustacoes') AS t`))[0]?.t; } catch {}
      const r = rows(await db.execute(sql`
        SELECT c.*,
          (SELECT count(*) FROM chamado_mensagens m WHERE m.chamado_id = c.id AND m.tipo <> 'sistema')::int AS msgs,
          (SELECT min(m.created_at) FROM chamado_mensagens m WHERE m.chamado_id = c.id AND m.tipo = 'publica' AND m.autor_id IS DISTINCT FROM c.autor_id) AS primeira_resposta,
          (SELECT max(m.created_at) FROM chamado_mensagens m WHERE m.chamado_id = c.id) AS ultima_atividade,
          (SELECT count(*) FROM chamado_anexos a WHERE a.chamado_id = c.id)::int AS anexos,
          (SELECT count(*) FROM chamado_consultas q WHERE q.chamado_id = c.id)::int AS consultas
          ${temDeg ? sql`, (SELECT d.id FROM degustacoes d WHERE d.chamado_id = c.id LIMIT 1) AS degustacao_id` : sql`, NULL AS degustacao_id`}
        FROM chamados c
        WHERE ${filtro}
          AND c.created_at >= (${de}::date + interval '3 hours')
          AND c.created_at < (${ate}::date + interval '1 day' + interval '3 hours')
        ORDER BY c.numero DESC LIMIT 5000`));
      const iso = (v: any) => {
        if (!v) return null;
        if (v instanceof Date) return v.toISOString();
        const t = String(v).trim();
        return /[zZ]$|[+-]\d\d(:?\d\d)?$/.test(t) ? t.replace(" ", "T") : t.replace(" ", "T") + "Z";
      };
      const destMap = new Map(destinos.map((d) => [d.key, d]));
      // Pedido vinculado (Viagem / Reembolso pelo link da descrição; Degustação pelo chamado_id)
      const vinculo = (c: any): { tipo: string; id: string | null } => {
        const d = String(c.descricao || "");
        const m = d.match(/\/(reembolsos|viagens)\?id=([0-9a-zA-Z-]{8,})/);
        if (m) return { tipo: m[1] === "reembolsos" ? "Reembolso" : "Viagem", id: m[2] };
        if (c.degustacao_id) return { tipo: "Degustação", id: String(c.degustacao_id) };
        return { tipo: "Chamado", id: null };
      };
      // Valores de cada pedido: solicitado, aprovado, pago e custo total (uma vez por pedido)
      const vincs = r.map(vinculo);
      const idsDe = (t: string) => Array.from(new Set(vincs.filter((v) => v.tipo === t && v.id).map((v) => v.id as string)));
      const lista = (ids: string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);
      const fin = new Map<string, any>();
      const n = (v: any) => (v == null || v === "" ? null : Number(v));
      try {
        const ids = idsDe("Viagem");
        if (ids.length) for (const v of rows(await db.execute(sql`SELECT id, numero, status, vendedor_nome, cidade, uf, valor_sugerido, valor_aprovado, pago_em, valor_real, saldo, favorecido_nome FROM viagens WHERE id IN (${lista(ids)})`))) {
          const pago = v.pago_em ? n(v.valor_aprovado) : null;
          const custo = ["prestado", "encerrado"].includes(v.status) && v.valor_real != null ? n(v.valor_real) : pago;
          fin.set("Viagem:" + v.id, { pedido: "VG-" + String(v.numero).padStart(4, "0"), cliente: `${v.favorecido_nome || v.vendedor_nome} · ${v.cidade}-${v.uf}`,
            solicitado: n(v.valor_sugerido), aprovado: n(v.valor_aprovado), pago, custo, pagoEm: iso(v.pago_em), situacao: v.status });
        }
      } catch (e: any) { console.warn("[relatorio] viagens:", e?.message || e); }
      try {
        const ids = idsDe("Reembolso");
        if (ids.length) for (const v of rows(await db.execute(sql`SELECT id, numero, status, solicitante_nome, favorecido_nome, valor, valor_aprovado, pago_em FROM reembolsos WHERE id IN (${lista(ids)})`))) {
          const pago = v.status === "pago" ? n(v.valor_aprovado ?? v.valor) : null;
          fin.set("Reembolso:" + v.id, { pedido: "RB-" + String(v.numero).padStart(4, "0"), cliente: v.favorecido_nome || v.solicitante_nome,
            solicitado: n(v.valor), aprovado: n(v.valor_aprovado), pago, custo: pago, pagoEm: iso(v.pago_em), situacao: v.status });
        }
      } catch (e: any) { console.warn("[relatorio] reembolsos:", e?.message || e); }
      try {
        const ids = idsDe("Degustação");
        if (ids.length) for (const v of rows(await db.execute(sql`SELECT d.id, d.numero, d.status, d.executor_tipo, d.empresa_nome,
              coalesce(nullif(cu.fantasy_name,''), cu.name) AS cliente_nome, sc.sale_value AS amostras
            FROM degustacoes d LEFT JOIN customers cu ON cu.id = d.customer_id LEFT JOIN sales_cards sc ON sc.id = d.sales_card_id
            WHERE d.id IN (${lista(ids)})`))) {
          fin.set("Degustação:" + v.id, { pedido: "DG-" + String(v.numero).padStart(4, "0"), cliente: v.cliente_nome || "",
            solicitado: null, aprovado: null, pago: null, custo: n(v.amostras), pagoEm: null,
            situacao: `${v.status}${v.executor_tipo === "terceirizada" && v.empresa_nome ? ` · ${v.empresa_nome}` : ""}` });
        }
      } catch (e: any) { console.warn("[relatorio] degustacoes:", e?.message || e); }
      res.json({
        admin: isAdminUser(u), de, ate,
        destinos: destinos.map((d) => ({ key: d.key, nome: d.nome, setor: d.setor })),
        linhas: r.map((c, i) => {
          const d = destMap.get(c.destino_key);
          const vk = vincs[i];
          const f = vk.id ? fin.get(vk.tipo + ":" + vk.id) : null;
          return {
            id: c.id, numero: c.numero, codigo: numeroFmt(c.numero), tipo: vk.tipo,
            pedidoKey: vk.id ? vk.tipo + ":" + vk.id : null, pedido: f?.pedido || null, cliente: f?.cliente || "",
            valorSolicitado: f?.solicitado ?? null, valorAprovado: f?.aprovado ?? null, valorPago: f?.pago ?? null,
            custoTotal: f?.custo ?? null, pagoEm: f?.pagoEm ?? null, situacaoPedido: f?.situacao || null,
            assunto: c.assunto, autorId: c.autor_id, autorNome: c.autor_nome || "Sistema",
            destinoKey: c.destino_key, destinoNome: d?.nome || c.destino_key, setor: d?.setor || "",
            prioridade: c.prioridade, status: c.status,
            criadoEm: iso(c.created_at), recebidoEm: iso(c.recebido_em), primeiraRespostaEm: iso(c.primeira_resposta),
            respondidoEm: iso(c.respondido_em), solucionadoEm: iso(c.solucionado_em), canceladoEm: iso(c.cancelado_em),
            reabertoEm: iso(c.reaberto_em), ultimaAtividadeEm: iso(c.ultima_atividade),
            cobrancas: Number(c.cobrancas || 0), mensagens: Number(c.msgs || 0), anexos: Number(c.anexos || 0), consultas: Number(c.consultas || 0),
          };
        }),
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  app.post("/api/chamados/marcar-lidos", authenticateUser, async (req: any, res: Response) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map((x: any) => String(x)).slice(0, 500) : [];
      if (!ids.length) return res.json({ ok: true, marcados: 0 });
      const vis = await carregarVisiveis(req.currentUser, isAdminUser(req.currentUser) ? "todos" : "tudo");
      const permitidos = new Set(vis.chamados.map((c) => String(c.id)));
      const uid = String(req.currentUser.id);
      let n = 0;
      for (const id of ids) {
        if (!permitidos.has(id)) continue;
        await db.execute(sql`INSERT INTO chamado_leituras (chamado_id, user_id, lido_em) VALUES (${id}, ${uid}, now())
          ON CONFLICT (chamado_id, user_id) DO UPDATE SET lido_em = now()`);
        n++;
      }
      res.json({ ok: true, marcados: n });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  app.get("/api/chamados/contadores", authenticateUser, async (req: any, res: Response) => {
    try {
      const vis = await carregarVisiveis(req.currentUser, "tudo");
      const naoLidos = vis.chamados.filter((c) => c.naoLido).length;
      res.json({
        naoLidos,
        meus: vis.chamados.filter((c) => c.autorId === vis.uid && c.naoLido).length,
        recebidos: vis.chamados.filter((c) => c.papel === "dono" && c.naoLido).length,
        consultas: vis.chamados.filter((c) => c.papel === "consultado" && c.naoLido).length,
        novos: vis.chamados.filter((c) => c.papel === "dono" && c.status === "novo").length,
        // Entrada: chamados que pedem atenção do usuário (distintos) — novo recebido ainda não
        // aberto, mensagem/resposta não lida, ou consulta de outro setor aguardando retorno dele.
        entrada: vis.chamados.filter((c) => c.naoLido || (c.papel === "dono" && c.status === "novo") || c.consultaPendenteParaMim).length,
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Detalhe + mensagens (autor não vê mensagens internas). Marca como lido.
  app.get("/api/chamados/:id", authenticateUser, async (req: any, res: Response) => {
    try {
      const { c } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      const msgs = rows(await db.execute(sql`SELECT * FROM chamado_mensagens WHERE chamado_id = ${c.id} ORDER BY created_at`));
      const uid = String(req.currentUser.id);
      const vis = c.papel === "autor" ? msgs.filter((m) => m.tipo !== "interna") : msgs;
      const anexos = rows(await db.execute(sql`SELECT id, mensagem_id, nome, mime, tamanho FROM chamado_anexos WHERE chamado_id = ${c.id} ORDER BY created_at`));
      await db.execute(sql`INSERT INTO chamado_leituras (chamado_id, user_id, lido_em) VALUES (${c.id}, ${uid}, now())
        ON CONFLICT (chamado_id, user_id) DO UPDATE SET lido_em = now()`);
      res.json({
        chamado: { ...c, naoLido: false },
        mensagens: vis.map((m) => ({ id: m.id, tipo: m.tipo, autorId: m.autor_id, autorNome: m.autor_nome, deKey: m.de_key, paraKey: m.para_key, texto: m.texto, createdAt: m.created_at, minha: String(m.autor_id || "") === uid,
          anexos: anexos.filter((a) => String(a.mensagem_id || "") === String(m.id)).map((a) => ({ id: a.id, nome: a.nome, mime: a.mime, tamanho: a.tamanho })) })),
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Baixar/ver anexo — só quem enxerga o chamado; anexo de conversa interna não é servido ao autor.
  app.get("/api/chamados/anexos/:anexoId", authenticateUser, async (req: any, res: Response) => {
    try {
      await ensureTables();
      const a = rows(await db.execute(sql`SELECT a.*, m.tipo AS msg_tipo FROM chamado_anexos a LEFT JOIN chamado_mensagens m ON m.id = a.mensagem_id WHERE a.id = ${String(req.params.anexoId)}`))[0];
      if (!a) return res.status(404).json({ message: "Anexo não encontrado" });
      const { c } = await carregarUm(req.currentUser, String(a.chamado_id));
      if (!c) return res.status(404).json({ message: "Anexo não encontrado" });
      if (c.papel === "autor" && a.msg_tipo === "interna") return res.status(403).json({ message: "Sem acesso" });
      const nome = String(a.nome || "arquivo");
      res.setHeader("Content-Type", String(a.mime || "application/octet-stream"));
      res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(nome)}`);
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.send(Buffer.isBuffer(a.dados) ? a.dados : Buffer.from(a.dados));
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Abrir chamado (qualquer usuário)
  app.post("/api/chamados", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      await ensureTables();
      const u = req.currentUser;
      const destinoKey = String(req.body?.destinoKey || "");
      const assunto = String(req.body?.assunto || "").trim();
      const descricao = String(req.body?.descricao || "").trim();
      const prioridade = PRIORIDADES.includes(req.body?.prioridade) ? req.body.prioridade : "Normal";
      const destinos = await getDestinos();
      const d = destinos.find((x) => x.key === destinoKey);
      if (!d) return res.status(400).json({ message: "Escolha para quem é o chamado" });
      if (assunto.length < 3) return res.status(400).json({ message: "Informe o assunto" });
      const autorNome = nomeDe(u);
      const ins = rows(await db.execute(sql`INSERT INTO chamados (autor_id, autor_nome, autor_papel, destino_key, assunto, descricao, prioridade, status)
        VALUES (${String(u.id)}, ${autorNome}, ${String(u.role || "")}, ${destinoKey}, ${assunto}, ${descricao || null}, ${prioridade}, 'novo')
        RETURNING id, numero`));
      const novo = ins[0];
      const files = arquivosDe(req);
      const msgId = await inserirMsg(novo.id, String(u.id), autorNome, "publica", "autor", destinoKey, descricao || assunto);
      await salvarAnexos(novo.id, msgId, String(u.id), files);
      await db.execute(sql`INSERT INTO chamado_leituras (chamado_id, user_id) VALUES (${novo.id}, ${String(u.id)}) ON CONFLICT DO NOTHING`);
      const cod = numeroFmt(novo.numero);
      avisarBg(d.userIds.filter((x) => x !== String(u.id)),
        `📩 Novo chamado ${cod}${prioridade === "Urgente" ? " (URGENTE)" : ""} de ${autorNome}\n${assunto}${sufixoAnexos(files.length)}\n\nAbra no Integra: ${APP_URL}/chamados?id=${novo.id}`);
      res.json({ ok: true, id: novo.id, numero: novo.numero, codigo: cod, destino: d.label });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Responsável recebe o chamado
  app.post("/api/chamados/:id/receber", authenticateUser, async (req: any, res: Response) => {
    try {
      const { c } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      if (c.papel !== "dono" && !isAdminUser(req.currentUser)) return res.status(403).json({ message: "Só o responsável pode receber" });
      if (c.status !== "novo") return res.json({ ok: true, jaRecebido: true });
      const nome = nomeDe(req.currentUser);
      await db.execute(sql`UPDATE chamados SET status = 'em_atendimento', recebido_por = ${String(req.currentUser.id)}, recebido_em = now(), updated_at = now() WHERE id = ${c.id}`);
      await db.execute(sql`INSERT INTO chamado_mensagens (chamado_id, autor_id, autor_nome, tipo, texto)
        VALUES (${c.id}, ${String(req.currentUser.id)}, ${nome}, 'sistema', ${nome + " recebeu o chamado"})`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Responsável responde ao autor → Respondido (chamado continua aberto) ou, com finalizar=true,
  // fecha como Solucionado. Aviso no celular do autor nos dois casos.
  app.post("/api/chamados/:id/responder", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const finalizar = req.body?.finalizar === true || req.body?.finalizar === "true";
      const files = arquivosDe(req);
      if (!texto && !files.length && !finalizar) return res.status(400).json({ message: "Escreva a resposta ou anexe um arquivo" });
      const { c } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      if (c.papel !== "dono" && !isAdminUser(req.currentUser)) return res.status(403).json({ message: "Só o responsável pode responder ao solicitante" });
      if (fechadoStatus(c.status)) return res.status(400).json({ message: "Chamado já encerrado. Quem abriu pode reabrir." });
      const uid = String(req.currentUser.id);
      const nome = nomeDe(req.currentUser);
      if (texto || files.length) {
        const msgId = await inserirMsg(c.id, uid, nome, "publica", c.destinoKey, "autor", texto || "(anexo)");
        await salvarAnexos(c.id, msgId, uid, files);
      }
      if (finalizar) {
        const trava = await travaViagemAberta(c.descricao);
        if (trava) return res.status(400).json({ message: trava });
        await db.execute(sql`UPDATE chamados SET status = 'solucionado', solucionado_em = now(), solucionado_por = ${uid},
          respondido_em = coalesce(respondido_em, now()),
          recebido_por = coalesce(recebido_por, ${uid}), recebido_em = coalesce(recebido_em, now()), updated_at = now() WHERE id = ${c.id}`);
        await db.execute(sql`UPDATE chamado_consultas SET pendente = false WHERE chamado_id = ${c.id} AND pendente = true`);
        await inserirMsg(c.id, uid, nome, "sistema", null, null, `${nome} finalizou o chamado como solucionado`);
        // Promoção de Degustação vinculada → concluída (fotos ficam no chamado e aparecem na degustação)
        try { const { aoFinalizarChamado } = await import("./degustacoes-routes"); await aoFinalizarChamado(String(c.id)); } catch (e: any) { console.warn("[chamados] degustação:", e?.message || e); }
      } else {
        await db.execute(sql`UPDATE chamados SET status = 'respondido', respondido_em = now(),
          recebido_por = coalesce(recebido_por, ${uid}), recebido_em = coalesce(recebido_em, now()), updated_at = now() WHERE id = ${c.id}`);
      }
      if (String(c.autorId) !== uid) {
        const cab = finalizar ? `✅ Seu chamado ${c.codigo} foi SOLUCIONADO e finalizado por ${nome}.` : `💬 Seu chamado ${c.codigo} foi atendido por ${nome}.`;
        avisarBg([String(c.autorId)], `${cab}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      }
      res.json({ ok: true, finalizado: finalizar });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Quem abriu reabre um chamado solucionado (motivo e anexos opcionais) → volta ao responsável
  app.post("/api/chamados/:id/reabrir", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const files = arquivosDe(req);
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      const uid = String(req.currentUser.id);
      if (String(c.autorId) !== uid) return res.status(403).json({ message: "Só quem abriu pode reabrir" });
      if (!fechadoStatus(c.status)) return res.status(400).json({ message: "Só um chamado encerrado (solucionado ou cancelado) pode ser reaberto" });
      const nome = nomeDe(req.currentUser);
      await inserirMsg(c.id, uid, nome, "sistema", null, null, `${nome} reabriu o chamado`);
      if (texto || files.length) {
        const msgId = await inserirMsg(c.id, uid, nome, "publica", "autor", c.destinoKey, texto || "(anexo)");
        await salvarAnexos(c.id, msgId, uid, files);
      }
      await db.execute(sql`UPDATE chamados SET status = 'reaberto', reaberto_em = now(), updated_at = now() WHERE id = ${c.id}`);
      try { const { aoReabrirChamado } = await import("./degustacoes-routes"); await aoReabrirChamado(String(c.id)); } catch { /* degustação é opcional */ }
      const dono = vis.destinos.find((x) => x.key === c.destinoKey);
      avisarBg((dono?.userIds || []).filter((x) => x !== uid),
        `🔁 ${nome} reabriu o chamado ${c.codigo}\n${c.assunto}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Quem abriu cancela o chamado ainda aberto (motivo opcional) → Cancelado; pode reabrir depois
  app.post("/api/chamados/:id/cancelar", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const files = arquivosDe(req);
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      const uid = String(req.currentUser.id);
      if (String(c.autorId) !== uid) return res.status(403).json({ message: "Só quem abriu pode cancelar" });
      { const trava = await travaViagemAberta(c.descricao); if (trava) return res.status(400).json({ message: trava }); }
      if (fechadoStatus(c.status)) return res.status(400).json({ message: "Chamado já encerrado" });
      const nome = nomeDe(req.currentUser);
      if (texto || files.length) {
        const msgId = await inserirMsg(c.id, uid, nome, "publica", "autor", c.destinoKey, texto || "(anexo)");
        await salvarAnexos(c.id, msgId, uid, files);
      }
      await db.execute(sql`UPDATE chamados SET status = 'cancelado', cancelado_em = now(), updated_at = now() WHERE id = ${c.id}`);
      await db.execute(sql`UPDATE chamado_consultas SET pendente = false WHERE chamado_id = ${c.id} AND pendente = true`);
      await inserirMsg(c.id, uid, nome, "sistema", null, null, `${nome} cancelou o chamado`);
      const dono = vis.destinos.find((x) => x.key === c.destinoKey);
      avisarBg((dono?.userIds || []).filter((x) => x !== uid),
        `🚫 ${nome} cancelou o chamado ${c.codigo}\n${c.assunto}${texto ? `\n"${trecho(texto)}"` : ""}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Quem abriu cobra retorno de um chamado parado (recado e anexos opcionais)
  app.post("/api/chamados/:id/cobrar", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const files = arquivosDe(req);
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      const uid = String(req.currentUser.id);
      if (String(c.autorId) !== uid) return res.status(403).json({ message: "Só quem abriu pode cobrar" });
      if (!STATUS_COBRAVEL.includes(c.status)) {
        return res.status(400).json({ message: c.status === "respondido" ? "O responsável já respondeu. Use Complementar se ainda falta algo." : "Chamado encerrado. Use Reabrir." });
      }
      const libera = tsMs(c.podeCobrarEm);
      if (libera && Date.now() < libera) {
        const quando = new Date(libera).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
        return res.status(400).json({ message: `Ainda não dá para cobrar. Liberado a partir de ${quando}.` });
      }
      const nome = nomeDe(req.currentUser);
      const n = Number(c.cobrancas || 0) + 1;
      if (texto || files.length) {
        const msgId = await inserirMsg(c.id, uid, nome, "publica", "autor", c.destinoKey, texto || "(anexo)");
        await salvarAnexos(c.id, msgId, uid, files);
      }
      await db.execute(sql`UPDATE chamados SET cobrancas = ${n}, ultima_cobranca_em = now(), updated_at = now() WHERE id = ${c.id}`);
      await inserirMsg(c.id, uid, nome, "sistema", null, null, `${nome} cobrou retorno (${n}ª cobrança)`);
      let prioridade = c.prioridade;
      if (n >= 2 && c.prioridade !== "Urgente") {
        prioridade = "Urgente";
        await db.execute(sql`UPDATE chamados SET prioridade = 'Urgente' WHERE id = ${c.id}`);
        await inserirMsg(c.id, uid, "Sistema", "sistema", null, null, `Prioridade elevada para Urgente após a ${n}ª cobrança`);
      }
      const dias = Math.max(0, Math.floor((Date.now() - tsMs(c.createdAt)) / 86400000));
      const aberto = dias === 0 ? "aberto hoje" : `aberto há ${dias} dia${dias > 1 ? "s" : ""}`;
      const corpo = `⏰ COBRANÇA (${n}ª) do chamado ${c.codigo} — ${aberto}${prioridade === "Urgente" ? " — URGENTE" : ""}\n${c.assunto}\nCobrado por ${nome}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nResponder no Integra: ${APP_URL}/chamados?id=${c.id}`;
      const dono = vis.destinos.find((x) => x.key === c.destinoKey);
      const alvos = new Set((dono?.userIds || []).filter((x) => x !== uid));
      if (n >= 3) {
        // escalada: o Flávio também é avisado
        const flavio = vis.destinos.find((x) => x.key === "flavio");
        for (const x of flavio?.userIds || []) if (x !== uid) alvos.add(x);
      }
      avisarBg(Array.from(alvos), corpo);
      res.json({ ok: true, cobrancas: n, prioridade });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Responsável consulta outro destino (interno)
  app.post("/api/chamados/:id/consultar", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const alvo = String(req.body?.destinoKey || "");
      const files = arquivosDe(req);
      if (!texto && !files.length) return res.status(400).json({ message: "Escreva o que precisa saber" });
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      if (c.papel !== "dono" && !isAdminUser(req.currentUser)) return res.status(403).json({ message: "Só o responsável pode consultar outro setor" });
      const d = vis.destinos.find((x) => x.key === alvo);
      if (!d || alvo === c.destinoKey) return res.status(400).json({ message: "Escolha outro setor" });
      if (fechadoStatus(c.status)) return res.status(400).json({ message: "Chamado encerrado" });
      const nome = nomeDe(req.currentUser);
      await db.execute(sql`INSERT INTO chamado_consultas (chamado_id, destino_key, pendente, solicitado_por)
        VALUES (${c.id}, ${alvo}, true, ${String(req.currentUser.id)})
        ON CONFLICT (chamado_id, destino_key) DO UPDATE SET pendente = true, respondido_em = NULL`);
      await db.execute(sql`INSERT INTO chamado_mensagens (chamado_id, autor_id, autor_nome, tipo, texto)
        VALUES (${c.id}, ${String(req.currentUser.id)}, ${nome}, 'sistema', ${nome + " consultou " + d.setor + " (" + d.nome + ")"})`);
      const msgIdC = await inserirMsg(c.id, String(req.currentUser.id), nome, "interna", c.destinoKey, alvo, texto || "(anexo)");
      await salvarAnexos(c.id, msgIdC, String(req.currentUser.id), files);
      await db.execute(sql`UPDATE chamados SET status = CASE WHEN status = 'novo' OR status = 'respondido' THEN 'em_atendimento' ELSE status END,
        recebido_por = coalesce(recebido_por, ${String(req.currentUser.id)}), recebido_em = coalesce(recebido_em, now()), updated_at = now() WHERE id = ${c.id}`);
      avisarBg(d.userIds.filter((x) => x !== String(req.currentUser.id)),
        `🔎 ${nome} pediu sua ajuda no chamado ${c.codigo}\n${c.assunto}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nResponder no Integra: ${APP_URL}/chamados?id=${c.id}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Setor consultado devolve o retorno ao responsável (interno)
  app.post("/api/chamados/:id/retorno", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const files = arquivosDe(req);
      if (!texto && !files.length) return res.status(400).json({ message: "Escreva o retorno" });
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      const meusConsultados = c.consultas.filter((q: any) => vis.minhasKeys.includes(q.key)).map((q: any) => q.key);
      if (!meusConsultados.length) return res.status(403).json({ message: "Você não foi consultado neste chamado" });
      const nome = nomeDe(req.currentUser);
      const de = meusConsultados[0];
      const msgIdR = await inserirMsg(c.id, String(req.currentUser.id), nome, "interna", de, c.destinoKey, texto || "(anexo)");
      await salvarAnexos(c.id, msgIdR, String(req.currentUser.id), files);
      await db.execute(sql`UPDATE chamado_consultas SET pendente = false, respondido_em = now()
        WHERE chamado_id = ${c.id} AND destino_key IN (${sql.join(meusConsultados.map((k: string) => sql`${k}`), sql`, `)})`);
      await db.execute(sql`INSERT INTO chamado_mensagens (chamado_id, autor_id, autor_nome, tipo, texto)
        VALUES (${c.id}, ${String(req.currentUser.id)}, ${nome}, 'sistema', ${nome + " devolveu a consulta para " + c.destinoNome})`);
      await db.execute(sql`UPDATE chamados SET updated_at = now() WHERE id = ${c.id}`);
      const dono = vis.destinos.find((x) => x.key === c.destinoKey);
      avisarBg((dono?.userIds || []).filter((x) => x !== String(req.currentUser.id)),
        `↩️ ${nome} respondeu sua consulta no chamado ${c.codigo}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // Autor complementa um chamado ainda aberto (finalizado → usar Reabrir)
  app.post("/api/chamados/:id/complementar", authenticateUser, comArquivos, async (req: any, res: Response) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      const files = arquivosDe(req);
      if (!texto && !files.length) return res.status(400).json({ message: "Escreva a mensagem ou anexe um arquivo" });
      const { c, vis } = await carregarUm(req.currentUser, req.params.id);
      if (!c) return res.status(404).json({ message: "Chamado não encontrado" });
      if (String(c.autorId) !== String(req.currentUser.id)) return res.status(403).json({ message: "Só quem abriu pode complementar" });
      if (fechadoStatus(c.status)) return res.status(400).json({ message: "Chamado encerrado. Use Reabrir." });
      const nome = nomeDe(req.currentUser);
      const msgIdM = await inserirMsg(c.id, String(req.currentUser.id), nome, "publica", "autor", c.destinoKey, texto || "(anexo)");
      await salvarAnexos(c.id, msgIdM, String(req.currentUser.id), files);
      await db.execute(sql`UPDATE chamados SET status = CASE WHEN status = 'respondido' THEN 'em_atendimento' ELSE status END, updated_at = now() WHERE id = ${c.id}`);
      const dono = vis.destinos.find((x) => x.key === c.destinoKey);
      avisarBg((dono?.userIds || []).filter((x) => x !== String(req.currentUser.id)),
        `💬 ${nome} complementou o chamado ${c.codigo}${texto ? `\n"${trecho(texto)}"` : ""}${sufixoAnexos(files.length)}\n\nVer no Integra: ${APP_URL}/chamados?id=${c.id}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  // ---- Admin: quem atende cada destino ----
  app.get("/api/admin/chamados/destinos", authenticateUser, async (req: any, res: Response) => {
    try {
      if (!isAdminUser(req.currentUser)) return res.status(403).json({ message: "Somente admin" });
      const destinos = await getDestinos();
      const ids = Array.from(new Set(destinos.flatMap((d) => d.userIds)));
      const us = ids.length ? rows(await db.execute(sql`SELECT id, email, first_name, last_name, phone FROM users WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) : [];
      res.json({
        destinos: destinos.map((d) => ({ ...d, usuarios: us.filter((u) => d.userIds.includes(String(u.id))).map((u) => ({ id: u.id, nome: [u.first_name, u.last_name].filter(Boolean).join(" "), email: u.email, temTelefone: !!u.phone })) })),
        whatsapp: (await getSetting("chamados_whatsapp")) !== "off",
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });
  app.put("/api/admin/chamados/destinos", authenticateUser, async (req: any, res: Response) => {
    try {
      if (!isAdminUser(req.currentUser)) return res.status(403).json({ message: "Somente admin" });
      const by = req.currentUser.email || "admin";
      if (Array.isArray(req.body?.destinos)) {
        const lista: Destino[] = req.body.destinos
          .filter((d: any) => d && /^[a-z0-9_-]{2,30}$/.test(String(d.key || "")) && d.nome && d.setor)
          .map((d: any) => ({ key: String(d.key), nome: String(d.nome), setor: String(d.setor), userIds: (d.userIds || []).map(String) }));
        if (!lista.length) return res.status(400).json({ message: "Lista inválida" });
        await setSetting("chamados_destinos", JSON.stringify(lista), by);
      }
      if (typeof req.body?.whatsapp === "boolean") await setSetting("chamados_whatsapp", req.body.whatsapp ? "on" : "off", by);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });
}
