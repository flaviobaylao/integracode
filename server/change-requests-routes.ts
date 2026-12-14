// =============================================================================
//  INTEGRA 2.0 — Solicitações de Alteração (inbox de Administração)
//  server/change-requests-routes.ts — registrar em server/index.ts:
//      import { registerChangeRequestsRoutes } from "./change-requests-routes";
//      registerChangeRequestsRoutes(app);
//
//  Fluxo: qualquer usuário abre "Solicitar Alteração" num card (presencial,
//  virtual, repescagem ou lead). A solicitação cai numa caixa de entrada que só
//  o Admin vê. O Admin faz as alterações manualmente no sistema e fecha a tarefa
//  com Efetuadas / Parcial / Rejeitadas. O resultado volta a aparecer no card.
//
//  AUTOSSUFICIENTE: ensureTables() cria a tabela no boot (o build de produção
//  NÃO roda db:push). Todo handler é async + try/catch (nunca derruba o processo).
//  Fase 1: sem áudio (o campo "Outro" é texto). Áudio transcrito entra na Fase 2.
// =============================================================================
import type { Express, Request, Response } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser, requireRole } from "./authMiddleware";
import { whereDebitoVivoSql, PISO_DEBITO_BLOQUEIO } from "./divida-viva";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);

const safe = (fn: (req: Request, res: Response) => Promise<any>) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (e: any) {
      console.error("[solicitacoes-alteracao] erro na rota:", req.method, req.path, e?.message, e?.stack);
      if (!res.headersSent) res.status(500).json({ error: e?.message || "erro interno" });
    }
  };

// Tipos válidos de alteração e status.
// 🐛 21/set/2026: "presencial_virtual" existe no formulário do vendedor (ChangeRequestControl)
// desde jul/2026, mas nunca esteve nesta lista — o tipo era descartado no filtro abaixo e a
// solicitação SÓ de modalidade caía em "Selecione ao menos um tipo de alteração.".
const VALID_TYPES = new Set(["periodicidade", "dia_rota", "area_vendas", "presencial_virtual", "inicio_atendimento", "inativar", "dia_sobrecarregado", "outro"]);
// 'agenda_dia' nao e' um cadastro: e' uma CELULA do quadro da Agenda da Carteira
// (vendedor|canal|dia da semana) que passou do teto de clientes por dia.
// "sistema": cards abertos pelo próprio Integra que não apontam para um cadastro específico
// (ex.: a lista única de cadastros órfãos). Sem botões de cliente, só conversa e fechamento.
const VALID_ENTITY = new Set(["customer", "lead", "repescagem", "agenda_dia", "sistema"]);
const VALID_RESOLUTION = new Set(["efetuadas", "parcial", "rejeitadas", "lido"]);

const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS change_requests (
     id                 varchar PRIMARY KEY DEFAULT gen_random_uuid(),
     entity_type        varchar NOT NULL,
     entity_id          varchar NOT NULL,
     customer_id        varchar,
     entity_name        varchar,
     seller_id          varchar,
     seller_name        varchar,
     types              jsonb NOT NULL DEFAULT '[]'::jsonb,
     details            jsonb NOT NULL DEFAULT '{}'::jsonb,
     status             varchar NOT NULL DEFAULT 'pending',
     requested_by       varchar,
     requested_by_name  varchar,
     resolved_by        varchar,
     resolved_by_name   varchar,
     resolution_note    text,
     created_at         timestamptz DEFAULT now(),
     resolved_at        timestamptz
   );`,
  `CREATE INDEX IF NOT EXISTS idx_cr_entity ON change_requests (entity_type, entity_id);`,
  `CREATE INDEX IF NOT EXISTS idx_cr_status ON change_requests (status);`,
  `CREATE INDEX IF NOT EXISTS idx_cr_created ON change_requests (created_at DESC);`,
  // 🏷️ kind: 'solicitacao' = pedido do vendedor a resolver; 'report' = registro do vendedor
  // no card (não-venda, justificativa, atendimento virtual, desfecho de lead) que o admin só lê.
  `ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS kind varchar NOT NULL DEFAULT 'solicitacao';`,
  // No máximo UMA solicitação pendente por entidade — mas SÓ para kind='solicitacao'. Reports
  // podem coexistir (vários por card) e não colidem com uma solicitação real. Substitui o índice
  // antigo (sem escopo de kind) pelo escopado.
  `DROP INDEX IF EXISTS ux_cr_pending;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_cr_pending_sol ON change_requests (entity_type, entity_id) WHERE status = 'pending' AND kind = 'solicitacao';`,
  // 💬 Histórico de conversa (vendedor ⇄ admin) — mensagens da solicitação.
  `ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '[]'::jsonb;`,
  // 📷 24/out/2026 — Report que vai para Resolvidas perde a foto DE VEZ (fotoRemovida=true),
  // mesmo se for reaberto depois. Esta linha cobre os que já estavam resolvidos e qualquer
  // caminho que resolva sem passar pelo /resolve. A foto original segue no card de visita.
  `UPDATE change_requests SET details = (COALESCE(details, '{}'::jsonb) - 'fotoUrl') || '{"fotoRemovida": true}'::jsonb WHERE kind = 'report' AND status <> 'pending' AND COALESCE(details->>'fotoRemovida', '') <> 'true';`,
  // 📎 27/out/2026 — Anexos (imagens e arquivos) da conversa do report. O binário fica nesta
  // tabela (base64) e a mensagem guarda só {id, name, mime, size} — a lista do Inbox não pesa.
  `CREATE TABLE IF NOT EXISTS change_request_attachments (
     id                 varchar PRIMARY KEY DEFAULT gen_random_uuid(),
     change_request_id  varchar NOT NULL,
     message_id         varchar,
     name               varchar,
     mime               varchar,
     size               integer,
     data               text NOT NULL,
     created_by         varchar,
     created_at         timestamptz DEFAULT now()
   );`,
  `CREATE INDEX IF NOT EXISTS idx_cra_cr ON change_request_attachments (change_request_id);`,
];

let _tablesReady: Promise<void> | null = null;
export function ensureTables(): Promise<void> {
  if (_tablesReady) return _tablesReady;
  _tablesReady = (async () => {
    for (const stmt of DDL) {
      try {
        await db.execute(sql.raw(stmt));
      } catch (e: any) {
        console.error("[solicitacoes-alteracao] ensureTables stmt falhou:", e?.message);
      }
    }
    console.log("[solicitacoes-alteracao] ensureTables: tabela verificada/criada.");
  })();
  return _tablesReady;
}

const userName = (u: any): string => {
  const n = ((u?.firstName || "") + " " + (u?.lastName || "")).trim();
  return n || (u?.email ? String(u.email).split("@")[0] : "") || "Usuário";
};

// 💬 Conversa: rótulos e helpers para montar as mensagens do histórico.
const TYPE_LABEL_SRV: Record<string, string> = {
  periodicidade: "Periodicidade", dia_rota: "Dia de Rota", area_vendas: "Área de vendas",
  presencial_virtual: "Presencial/Virtual",
  inicio_atendimento: "Início de atendimento", inativar: "Inativar",
  dia_sobrecarregado: "Dia sobrecarregado", outro: "Outro",
};
const RESOLUTION_LABEL: Record<string, string> = {
  efetuadas: "Alterações efetuadas", parcial: "Alterações efetuadas parcialmente", rejeitadas: "Alterações rejeitadas",
  lido: "Report lido",
};
function summarizeRequest(types: string[], details: any): string {
  const d = details || {};
  const parts: string[] = [];
  for (const t of (types || [])) {
    if (t === "periodicidade" && d.periodicidade) parts.push(`Periodicidade → ${d.periodicidade}`);
    else if (t === "dia_rota" && Array.isArray(d.diaRota) && d.diaRota.length) parts.push(`Dia de Rota → ${d.diaRota.join(", ")}`);
    else if (t === "area_vendas" && d.areaVendas) parts.push(`Área de vendas → ${d.areaVendas}`);
    else if (t === "presencial_virtual" && d.modalidade) parts.push(`Modalidade → ${d.modalidade === "virtual" ? "Virtual" : "Presencial"}`);
    else if (t === "inicio_atendimento" && d.inicioAtendimento) parts.push(`Início de atendimento → ${d.inicioAtendimento}`);
    else if (t === "inativar" && d.inativar) parts.push(`Inativar: ${d.inativar}`);
    else if (t === "dia_sobrecarregado" && d.outro) parts.push(String(d.outro));
    else if (t === "outro" && d.outro) parts.push(`Outro: ${d.outro}`);
    else parts.push(TYPE_LABEL_SRV[t] || t);
  }
  return parts.join("; ");
}
// 🔎 Nome de exibição de um cadastro, por tabela. Usado como rede de segurança: cards cujo
// entity_name ficou nulo (ex.: visita a lead gravada como 'customer') passam a mostrar o nome
// fantasia em vez do UUID — tanto na criação quanto na listagem do Inbox.
async function nomeDaEntidade(id: string, onde: "customer" | "lead"): Promise<string | null> {
  try {
    const r = onde === "lead"
      ? rowsOf(await db.execute(sql`SELECT NULLIF(btrim(fantasy_name),'') AS nome FROM leads WHERE id::text = ${id} LIMIT 1`))
      : rowsOf(await db.execute(sql`SELECT COALESCE(NULLIF(btrim(fantasy_name),''), NULLIF(btrim(name),'')) AS nome FROM customers WHERE id::text = ${id} LIMIT 1`));
    return r[0]?.nome || null;
  } catch { return null; }
}

// 📷 FOTO DO CHECK-IN NOS REPORTS — 24/out/2026.
//   Reports (qualquer motivo) de visita SEM venda mostram a foto que o vendedor tirou
//   no check-in da Rota do Dia (sales_cards.check_in_photo_url), quando houver. A foto é base64
//   e pesada, então NÃO vai na listagem: a lista só diz se existe (temFoto) e a imagem é servida
//   card a card por GET /api/change-requests/:id/foto-checkin.
//   Qual card de visita: o gravado no report (details.salesCardId, reports novos) ou, nos
//   antigos, o card do mesmo cliente e vendedor mais próximo do horário do report.
// 24/out/2026 (2ª versão) — vale para QUALQUER report, seja qual for o motivo (não-venda,
// justificativa, débito, outro…): se houve check-in com foto e a visita NÃO virou venda, a foto vem.
const casaCardDoReport = sql`
  ( ( ((cr.details->>'salesCardId') IS NOT NULL AND sc.id::text = cr.details->>'salesCardId')
      OR ( sc.customer_id::text = COALESCE(cr.customer_id, cr.entity_id)::text
           AND (cr.seller_id IS NULL OR sc.seller_id IS NULL OR sc.seller_id::text = cr.seller_id::text)
           AND COALESCE(sc.check_in_time, sc.updated_at)::timestamptz
               BETWEEN cr.created_at - interval '20 hours' AND cr.created_at + interval '4 hours' ) )
    -- visita sem venda: sem valor vendido e sem status de venda concluída/faturada
    AND NOT (COALESCE(sc.sale_value, 0) > 0 OR sc.status IN ('completed', 'invoiced')) )`;
async function fotoCheckinDoReport(crId: string): Promise<string | null> {
  try {
    const r = rowsOf(await db.execute(sql`
      SELECT sc.check_in_photo_url AS foto
        FROM change_requests cr
        JOIN sales_cards sc ON sc.check_in_photo_url IS NOT NULL AND ${casaCardDoReport}
       WHERE cr.id::text = ${crId}
         AND COALESCE(cr.details->>'fotoRemovida', '') <> 'true'
       ORDER BY (sc.id::text = COALESCE(cr.details->>'salesCardId','')) DESC,
                abs(extract(epoch from (COALESCE(sc.check_in_time, sc.updated_at)::timestamptz - cr.created_at))) ASC
       LIMIT 1`));
    const f = String(r[0]?.foto || "").trim();
    if (f) return f;
    // Sem card com foto: usa a foto anexada no próprio report, se for um link válido.
    const d = rowsOf(await db.execute(sql`SELECT details->>'fotoUrl' AS f FROM change_requests WHERE id::text = ${crId} AND COALESCE(details->>'fotoRemovida', '') <> 'true' LIMIT 1`));
    const fu = String(d[0]?.f || "").trim();
    return /^https?:\/\//i.test(fu) ? fu : null;
  } catch { return null; }
}

function newMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
// 🗑️ Pendência removida pelo admin: mensagem admin kind='pendencia_removida' DEPOIS da última
// réplica encerra a pendência (some do box da rota, do selo no card e da trava do Fechar Rota)
// sem apagar o report nem a conversa. Uma NOVA réplica do admin reabre normalmente.
const pendenciaRemovida = (msgs: any[], lastAdminReply: number) =>
  msgs.some((m: any, i: number) => i > lastAdminReply && m && m.role === "admin" && m.kind === "pendencia_removida");
// 📎 Anexos da conversa (27/out/2026): até 5 arquivos por mensagem, 10 MB cada, 20 MB no total.
const ANEXO_MAX_QTD = 5;
const ANEXO_MAX_BYTES = 10 * 1024 * 1024;
const ANEXO_MAX_TOTAL = 20 * 1024 * 1024;
const ANEXO_MIME_OK = /^(image\/(jpeg|png|gif|webp|heic|heif|bmp)|application\/pdf|text\/(plain|csv)|application\/(msword|vnd\.openxmlformats-officedocument\.[a-z.]+|vnd\.ms-excel|vnd\.ms-powerpoint|zip|x-zip-compressed)|audio\/[a-z0-9.+-]+|video\/(mp4|quicktime|webm))$/i;
type AnexoIn = { name: string; mime: string; size: number; base64: string };
function lerAnexos(raw: any): { ok: AnexoIn[]; erro?: string } {
  const lista = Array.isArray(raw) ? raw : [];
  if (lista.length === 0) return { ok: [] };
  if (lista.length > ANEXO_MAX_QTD) return { ok: [], erro: `Máximo de ${ANEXO_MAX_QTD} anexos por mensagem.` };
  const ok: AnexoIn[] = [];
  let total = 0;
  for (const a of lista) {
    const m = String(a?.dataUrl || "").match(/^data:([^;,]+)?;base64,([A-Za-z0-9+/=\s]+)$/);
    if (!m) return { ok: [], erro: "Anexo inválido." };
    const mime = String(m[1] || a?.type || "application/octet-stream").toLowerCase();
    const nome = String(a?.name || "anexo").replace(/[\r\n"\\/]+/g, " ").trim().slice(0, 160) || "anexo";
    if (!ANEXO_MIME_OK.test(mime)) return { ok: [], erro: `Tipo de arquivo não permitido: ${nome}` };
    const base64 = m[2].replace(/\s+/g, "");
    const size = Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    if (size <= 0) return { ok: [], erro: `Arquivo vazio: ${nome}` };
    if (size > ANEXO_MAX_BYTES) return { ok: [], erro: `${nome} passa de 10 MB.` };
    total += size;
    if (total > ANEXO_MAX_TOTAL) return { ok: [], erro: "Os anexos passam de 20 MB no total." };
    ok.push({ name: nome, mime, size, base64 });
  }
  return { ok };
}

function mkMsg(role: "seller" | "admin", u: any, text: string, kind: string, extra?: any) {
  return {
    id: newMsgId(), role, by: u?.id || null, byName: userName(u),
    text: String(text || "").slice(0, 4000), at: new Date().toISOString(), kind, ...(extra || {}),
  };
}

const mapRow = (r: any) => ({
  id: r.id,
  kind: r.kind || "solicitacao",
  entityType: r.entity_type,
  entityId: r.entity_id,
  customerId: r.customer_id,
  entityName: r.entity_name,
  sellerId: r.seller_id,
  sellerName: r.seller_name,
  types: r.types || [],
  details: r.details || {},
  status: r.status,
  requestedBy: r.requested_by,
  requestedByName: r.requested_by_name,
  resolvedBy: r.resolved_by,
  resolvedByName: r.resolved_by_name,
  resolutionNote: r.resolution_note,
  messages: Array.isArray(r.messages) ? r.messages : [],
  createdAt: r.created_at,
  resolvedAt: r.resolved_at,
});

// 🗂️ REPORT → INBOX. Registra no Inbox (change_requests, kind='report') um "report" que o
// vendedor fez no card da Rota do Dia (não-venda, justificativa, atendimento virtual, desfecho
// de lead). REGRA: só entra no Inbox se o vendedor ESCREVEU algo na caixa de texto (texto não
// vazio) — motivo/opção sozinho não gera report. Best-effort: nunca deixa a ação principal falhar.
const REPORT_KIND_LABEL: Record<string, string> = {
  nao_venda: "Não-venda",
  coordenada: "Coordenada do cliente",
  justificativa: "Justificativa de não-visita",
  debito: "Prestação de contas (débito)",
  atendimento_virtual: "Atendimento virtual",
  lead_desfecho: "Desfecho de lead",
};
export async function registrarReportInbox(p: {
  entityType: "customer" | "lead";
  entityId: string;
  customerId?: string | null;
  sellerId?: string | null;
  sellerName?: string | null;
  reportKind: string;      // 'nao_venda' | 'justificativa' | 'debito' | 'atendimento_virtual' | 'lead_desfecho'
  motivo?: string | null;  // rótulo do motivo/opção selecionada
  texto: string;           // observação escrita (obrigatória — só cria se tiver conteúdo)
  sempre?: boolean;        // true = registra mesmo sem texto (usa o motivo como texto). Ex.: Não Venda.
  fotoUrl?: string | null; // foto anexada pelo vendedor (exibida no Inbox)
  salesCardId?: string | null; // card da visita (Rota do Dia) — de onde sai a foto do check-in
  origem?: string | null;      // de onde veio (justificativas): 'fechar_rota' | 'pendencia' | 'checkin'
  dataVisita?: string | null;  // dia da visita justificada (YYYY-MM-DD)
  cicloPresencial?: boolean;   // não-visita da presencial do CICLO de cliente virtual (selo "Virtual – Ciclo presencial")
}): Promise<void> {
  try {
    let texto = String(p?.texto || "").trim();
    if (!texto && p?.sempre) texto = String(p?.motivo || "").trim() || "Registro sem observação";
    if (!texto) return; // ➜ só vai pro Inbox se o vendedor escreveu algo (ou se 'sempre')
    if (!p?.entityId) return;
    await ensureTables();
    // 🛒 03/nov/2026 — Atendimento virtual de cliente que JÁ teve pedido hoje não vira report
    // (o Inbox também esconde os que ganharem pedido depois, no mesmo dia).
    if (p.reportKind === "atendimento_virtual" && p.entityType === "customer") {
      try {
        const cid = String(p.customerId || p.entityId);
        const tem = rowsOf(await db.execute(sql`
          SELECT 1 FROM billing_pipeline
           WHERE customer_id::text = ${cid} AND COALESCE(sale_value, 0) > 0
             AND (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
           LIMIT 1`));
        if (tem.length > 0) return;
      } catch {}
    }
    // Descobre nomes (cliente/lead e vendedor) quando não vieram prontos.
    let entityName: string | null = null;
    try {
      if (p.entityType === "customer") {
        const cr = rowsOf(await db.execute(sql`SELECT fantasy_name, name FROM customers WHERE id = ${p.customerId || p.entityId} LIMIT 1`));
        entityName = cr[0]?.fantasy_name || cr[0]?.name || null;
      } else {
        const lr = rowsOf(await db.execute(sql`SELECT fantasy_name FROM leads WHERE id = ${p.entityId} LIMIT 1`));
        entityName = lr[0]?.fantasy_name || null;
      }
      // 09/out/2026 — A visita a um LEAD adicionado à mão na Rota do Dia chega aqui com
      // entityType='customer' (o card de venda guarda o lead em sales_cards.customer_id).
      // Procurando só em `customers`, o nome vinha nulo e o Inbox exibia o UUID cru.
      // Então: não achou de um lado, procura do outro.
      if (!entityName) entityName = await nomeDaEntidade(String(p.entityId), p.entityType === "customer" ? "lead" : "customer");
    } catch {}
    let sellerName: string | null = p.sellerName ? String(p.sellerName).slice(0, 200) : null;
    try {
      if (!sellerName && p.sellerId) {
        const ur = rowsOf(await db.execute(sql`SELECT first_name, last_name, email FROM users WHERE id = ${p.sellerId} LIMIT 1`));
        const u = ur[0];
        if (u) sellerName = (((u.first_name || "") + " " + (u.last_name || "")).trim() || (u.email ? String(u.email).split("@")[0] : "")) || null;
      }
    } catch {}
    const motivoLabel = p.motivo ? String(p.motivo).slice(0, 200) : "";
    const catLabel = REPORT_KIND_LABEL[p.reportKind] || "Report";
    const details: any = { reportKind: p.reportKind, reportLabel: catLabel, motivo: motivoLabel, texto: texto.slice(0, 4000) };
    if (p.fotoUrl) details.fotoUrl = String(p.fotoUrl).slice(0, 500);
    if (p.salesCardId) details.salesCardId = String(p.salesCardId);
    if (p.origem) details.origem = String(p.origem).slice(0, 40);
    if (p.dataVisita && /^\d{4}-\d{2}-\d{2}$/.test(String(p.dataVisita))) details.dataVisita = String(p.dataVisita);
    if (p.cicloPresencial === true) details.cicloPresencial = true;
    const seedMsg = {
      id: newMsgId(), role: "seller", by: p.sellerId || null, byName: sellerName || "Vendedor",
      text: ((motivoLabel ? motivoLabel + " — " : "") + texto).slice(0, 4000),
      at: new Date().toISOString(), kind: "report",
    };
    // 🔗 10/nov/2026 — UM report por cliente/vendedor/dia: se já existe report PENDENTE do mesmo
    // cliente, feito pelo mesmo vendedor no mesmo dia (BR), esta ocorrência é SOMADA a ele (motivos,
    // observações e conversa juntos) em vez de abrir outro card. Ex.: débito explicado no check-in +
    // Não Venda da mesma visita viravam dois reports.
    try {
      const sid = p.sellerId ? String(p.sellerId) : null;
      const ex = rowsOf(await db.execute(sql`
        SELECT cr.id, cr.details FROM change_requests cr
         WHERE cr.kind = 'report' AND cr.status = 'pending'
           AND cr.entity_type = ${p.entityType} AND cr.entity_id = ${p.entityId}
           AND COALESCE(cr.details->>'reportKind', '') <> 'repescagem_nao_atendida'
           AND (cr.created_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
           AND ( (${sid}::text IS NULL AND cr.seller_id IS NULL) OR cr.seller_id = ${sid}
                 OR EXISTS (SELECT 1 FROM users u
                             WHERE (u.id = cr.seller_id OR ('omie-vendor-' || u.omie_vendor_code) = cr.seller_id OR u.omie_vendor_code = cr.seller_id)
                               AND (u.id = ${sid} OR ('omie-vendor-' || u.omie_vendor_code) = ${sid} OR u.omie_vendor_code = ${sid})) )
         ORDER BY cr.created_at ASC LIMIT 1`));
      if (ex.length > 0 && p.reportKind !== "repescagem_nao_atendida") {
        const d0: any = ex[0].details || {};
        const itens: any[] = Array.isArray(d0.itens) && d0.itens.length ? d0.itens.slice()
          : [{ reportKind: d0.reportKind || null, reportLabel: d0.reportLabel || null, motivo: d0.motivo || "", texto: d0.texto || "", origem: d0.origem || null }];
        itens.push({ reportKind: p.reportKind, reportLabel: catLabel, motivo: motivoLabel, texto: texto.slice(0, 4000), origem: p.origem || null });
        const uniq = (arr: string[]) => arr.filter((x, i) => x && arr.indexOf(x) === i);
        const novo: any = { ...d0, itens };
        novo.reportLabel = uniq(itens.map((i) => String(i.reportLabel || ""))).join(" + ") || d0.reportLabel;
        novo.motivo = uniq(itens.map((i) => String(i.motivo || ""))).join(" · ");
        novo.texto = itens.map((i) => (i.motivo ? i.motivo + ": " : "") + String(i.texto || "")).join("\n").slice(0, 4000);
        if (!novo.fotoUrl && details.fotoUrl) novo.fotoUrl = details.fotoUrl;
        if (!novo.salesCardId && details.salesCardId) novo.salesCardId = details.salesCardId;
        if (!novo.origem && details.origem) novo.origem = details.origem;
        if (!novo.dataVisita && details.dataVisita) novo.dataVisita = details.dataVisita;
        if (details.cicloPresencial) novo.cicloPresencial = true;
        await db.execute(sql`
          UPDATE change_requests
             SET details = ${JSON.stringify(novo)}::jsonb,
                 messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([seedMsg])}::jsonb
           WHERE id = ${ex[0].id}`);
        return;
      }
    } catch (e: any) { console.warn("[REPORT-INBOX] agrupar report do dia:", e?.message); }
    await db.execute(sql`
      INSERT INTO change_requests
        (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
         types, details, status, kind, requested_by, requested_by_name, messages)
      VALUES
        (${p.entityType}, ${p.entityId}, ${p.customerId || null}, ${entityName}, ${p.sellerId || null}, ${sellerName},
         ${JSON.stringify([])}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending', 'report', ${p.sellerId || null}, ${sellerName},
         ${JSON.stringify([seedMsg])}::jsonb)`);
  } catch (e: any) {
    console.warn("[REPORT-INBOX] falha ao registrar report:", e?.message);
  }
}

// 🗂️ SOLICITAÇÃO → INBOX. Cria uma SOLICITAÇÃO DE ALTERAÇÃO real (kind='solicitacao', tipo "Outro"
// com o texto do atendimento) que cai nas Pendentes do Inbox do admin. Usada quando o vendedor
// registra um atendimento virtual com a flag "Solicitação de Alteração". Best-effort: respeita o
// índice único (1 pendente por cliente) e nunca derruba a ação principal.
export async function criarSolicitacaoInbox(p: {
  entityType: "customer" | "lead";
  entityId: string;
  customerId?: string | null;
  sellerId?: string | null;
  sellerName?: string | null;
  texto: string;
}): Promise<void> {
  try {
    const texto = String(p?.texto || "").trim();
    if (!texto || !p?.entityId) return;
    await ensureTables();
    // Já existe uma solicitação pendente para esta entidade? Não duplica (respeita ux_cr_pending_sol).
    const existing = rowsOf(await db.execute(sql`
      SELECT id FROM change_requests
      WHERE entity_type = ${p.entityType} AND entity_id = ${p.entityId}
        AND status = 'pending' AND kind = 'solicitacao' LIMIT 1`));
    if (existing.length > 0) return;
    let entityName: string | null = null;
    try {
      if (p.entityType === "customer") {
        const cr = rowsOf(await db.execute(sql`SELECT fantasy_name, name FROM customers WHERE id = ${p.customerId || p.entityId} LIMIT 1`));
        entityName = cr[0]?.fantasy_name || cr[0]?.name || null;
      } else {
        const lr = rowsOf(await db.execute(sql`SELECT fantasy_name FROM leads WHERE id = ${p.entityId} LIMIT 1`));
        entityName = lr[0]?.fantasy_name || null;
      }
      // 09/out/2026 — A visita a um LEAD adicionado à mão na Rota do Dia chega aqui com
      // entityType='customer' (o card de venda guarda o lead em sales_cards.customer_id).
      // Procurando só em `customers`, o nome vinha nulo e o Inbox exibia o UUID cru.
      // Então: não achou de um lado, procura do outro.
      if (!entityName) entityName = await nomeDaEntidade(String(p.entityId), p.entityType === "customer" ? "lead" : "customer");
    } catch {}
    let sellerName: string | null = p.sellerName ? String(p.sellerName).slice(0, 200) : null;
    try {
      if (!sellerName && p.sellerId) {
        const ur = rowsOf(await db.execute(sql`SELECT first_name, last_name, email FROM users WHERE id = ${p.sellerId} LIMIT 1`));
        const u = ur[0];
        if (u) sellerName = (((u.first_name || "") + " " + (u.last_name || "")).trim() || (u.email ? String(u.email).split("@")[0] : "")) || null;
      }
    } catch {}
    const details = { outro: texto.slice(0, 4000) };
    const seedMsg = {
      id: newMsgId(), role: "seller", by: p.sellerId || null, byName: sellerName || "Vendedor",
      text: texto.slice(0, 4000), at: new Date().toISOString(), kind: "request",
    };
    try {
      await db.execute(sql`
        INSERT INTO change_requests
          (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
           types, details, status, kind, requested_by, requested_by_name, messages)
        VALUES
          (${p.entityType}, ${p.entityId}, ${p.customerId || null}, ${entityName}, ${p.sellerId || null}, ${sellerName},
           ${JSON.stringify(["outro"])}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending', 'solicitacao', ${p.sellerId || null}, ${sellerName},
           ${JSON.stringify([seedMsg])}::jsonb)`);
    } catch (e: any) {
      if (!String(e?.message || "").includes("ux_cr_pending")) throw e; // conflito de pendência = ok, ignora
    }
  } catch (e: any) {
    console.warn("[SOLIC-INBOX] falha ao criar solicitação:", e?.message);
  }
}

// 🔔 Pendências do Inbox do vendedor (usado pelo box da Rota do Dia e pela trava do Fechar Rota):
// reports/solicitações com réplica do admin (kind='reply') ainda sem resposta do vendedor e não
// removidas pelo admin. `respondidasHoje` = respondidas em `date` (linha verde no box).
export async function listarPendenciasInbox(sellerId: string, date: string): Promise<{ pendentes: any[]; respondidasHoje: any[] }> {
  await ensureTables();
  const diaBRT = (iso: string) => { try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(iso)); } catch { return ""; } };
  const rows = rowsOf(await db.execute(sql`
    SELECT * FROM change_requests
    WHERE (seller_id = ${sellerId} OR requested_by = ${sellerId})
      AND kind IN ('report', 'solicitacao') AND status <> 'cancelled'
      AND created_at >= now() - interval '90 days'
    ORDER BY created_at DESC LIMIT 300`));
  const pendentes: any[] = [];
  const respondidasHoje: any[] = [];
  for (const r of rows) {
    const msgs = (Array.isArray(r.messages) ? r.messages : []).filter((m: any) => m && m.kind !== "whatsapp");
    let lastAdminReply = -1;
    for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "admin" && msgs[i].kind === "reply") lastAdminReply = i;
    if (lastAdminReply < 0) continue;
    if (pendenciaRemovida(msgs, lastAdminReply)) continue; // excluída pelo admin
    let answeredAt: string | null = null;
    for (let i = lastAdminReply + 1; i < msgs.length; i++) if (msgs[i].role === "seller") { answeredAt = msgs[i].at || null; break; }
    const base = { ...mapRow(r), messages: msgs, adminReplyAt: msgs[lastAdminReply].at || null };
    if (!answeredAt) pendentes.push({ ...base, pendingReply: true });
    else if (answeredAt && diaBRT(answeredAt) === date) respondidasHoje.push({ ...base, answeredAt });
  }
  return { pendentes, respondidasHoje };
}

// 💰 PREVISÃO DE PAGAMENTO — cron diário (07:00 BRT, chamado pelo scheduler).
// Reports cuja `details.previsaoPagamento` chegou (hoje ou atrasada) e que ainda não foram
// avisados: lança uma réplica automática do sistema (kind='reply') — o card entra no box
// "Pendências do Inbox" da Rota do Dia do vendedor e trava o Fechar Rota até ele responder —
// e, para vendedor EXTERNO (role vendedor / seller_type vendedor_*), manda WhatsApp no celular.
// Telemarketing fica só com a bandeira no sistema. Idempotente: grava `previsaoAvisadaEm`.
export async function avisarPrevisoesPagamento(): Promise<{ avisados: number; whatsapp: number }> {
  let avisados = 0, whatsapp = 0;
  try {
    await ensureTables();
    const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    const rows = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE (details->>'previsaoPagamento') IS NOT NULL
        AND (details->>'previsaoPagamento') <= ${hoje}
        AND (details->>'previsaoAvisadaEm') IS NULL
      ORDER BY created_at DESC LIMIT 200`));
    for (const r of rows) {
      try {
        const d: any = r.details || {};
        const prev = String(d.previsaoPagamento || "");
        const dataBR = prev.split("-").reverse().join("/");
        const cliente = r.entity_name || r.entity_id;
        const texto = `💰 Hoje é a data que ${cliente} prometeu pagar (${dataBR}). Faça a cobrança e responda aqui o que o cliente disse.`;
        const msg = {
          id: newMsgId(), role: "admin", by: null, byName: "Integra (automático)",
          text: texto, at: new Date().toISOString(), kind: "reply", previsaoPagamento: prev,
        };
        d.previsaoAvisadaEm = new Date().toISOString();
        await db.execute(sql`
          UPDATE change_requests
          SET details = ${JSON.stringify(d)}::jsonb,
              messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb,
              status = CASE WHEN kind = 'report' THEN 'pending' ELSE status END
          WHERE id = ${r.id}`);
        avisados++;

        // Vendedor externo → WhatsApp no celular dele. Telemarketing → só a bandeira.
        const sid = r.seller_id || r.requested_by;
        if (!sid) continue;
        const ur = rowsOf(await db.execute(sql`SELECT phone, role, seller_type FROM users WHERE id = ${sid} LIMIT 1`));
        const usr = ur[0];
        if (!usr) continue;
        const externo = String(usr.role || "") === "vendedor" && String(usr.seller_type || "") !== "telemarketing";
        const fone = String(usr.phone || "").replace(/\D/g, "");
        if (!externo || !fone) continue;
        const { enviarInterno } = await import("./envio-texto");
        const linhas = [
          `💰 *Cobrança de hoje — ${cliente}*`,
          `O cliente prometeu pagar em *${dataBR}*.`,
          d.texto ? `_Seu registro: ${String(d.texto).trim()}_` : "",
          "Faça a cobrança e responda a pendência na sua Rota do Dia.",
        ].filter(Boolean);
        const env = await enviarInterno(fone, linhas.join("\n"));
        if (env?.success) whatsapp++;
        else console.warn("[PREVISAO-PGTO] WhatsApp falhou:", env?.error);
      } catch (e: any) { console.warn("[PREVISAO-PGTO] item falhou:", e?.message); }
    }
    if (avisados) console.log(`[PREVISAO-PGTO] ${avisados} aviso(s), ${whatsapp} por WhatsApp.`);
  } catch (e: any) { console.error("[PREVISAO-PGTO] cron falhou:", e?.message); }
  return { avisados, whatsapp };
}

// Achata linhas de change_requests (Inbox) em itens do Histórico de Ações:
// Descrição/Report, Observação, Réplica (admin), Tréplica (vendedor) e Resolução.
function flattenCrRows(rows: any[], items: any[]): void {
  for (const r0 of rows) {
    const r = mapRow(r0);
    const d: any = r.details || {};
    const autorBase = r.requestedByName || r.sellerName || "—";
    let desc = "";
    if (r.kind === "report") desc = d.reportLabel || REPORT_KIND_LABEL[d.reportKind] || "Report";
    else desc = summarizeRequest(r.types, d) || "Solicitação de alteração";
    items.push({ id: r.id + ":desc", tipo: "descricao", tipoLabel: r.kind === "report" ? "Report" : "Descrição", texto: desc, autor: autorBase, data: r.createdAt });
    const obs = String(d.texto || d.outro || d.observacao || "").trim();
    if (obs && obs !== desc) items.push({ id: r.id + ":obs", tipo: "observacao", tipoLabel: "Observação", texto: obs, autor: autorBase, data: r.createdAt });
    for (const m of (r.messages || [])) {
      const txt = String(m?.text || "").trim();
      if (!txt) continue;
      if (m.kind === "report" || m.kind === "pendencia_removida") continue;
      if (m.role !== "admin" && m.role !== "seller") continue;
      const tipo = m.role === "admin" ? "replica" : "treplica";
      items.push({ id: m.id || (r.id + ":m" + items.length), tipo, tipoLabel: tipo === "replica" ? "Réplica" : "Tréplica", texto: txt, autor: m.byName || "—", data: m.at || r.createdAt });
    }
    const resNote = String(r.resolutionNote || "").trim();
    if (resNote) items.push({ id: r.id + ":res", tipo: "resolucao", tipoLabel: "Resolução", texto: resNote, autor: r.resolvedByName || "—", data: r.resolvedAt || r.createdAt });
  }
}

// Itens do Histórico vindos da FASE DE LEAD: observação inicial, check-in/out,
// foto, cada registro de atendimento do vendedor (lead_visits) e os desfechos
// (conversão, não-conversão, prorrogação, resgate — já gravados em lead_visits).
async function leadHistoryItems(leadId: string): Promise<any[]> {
  const out: any[] = [];
  if (!leadId) return out;
  try {
    const lr = rowsOf(await db.execute(sql`SELECT observation, photo, last_check_in_at, last_check_out_at, created_by_name, created_at FROM leads WHERE id = ${leadId} LIMIT 1`));
    const l = lr[0];
    if (l) {
      if (String(l.observation || "").trim()) out.push({ id: leadId + ":lead-obs", tipo: "observacao", tipoLabel: "Observação (lead)", texto: String(l.observation).trim(), autor: l.created_by_name || "—", data: l.created_at });
      if (l.last_check_in_at) out.push({ id: leadId + ":checkin", tipo: "checkin", tipoLabel: "Check-in", texto: "Check-in realizado no lead.", autor: "—", data: l.last_check_in_at });
      if (l.last_check_out_at) out.push({ id: leadId + ":checkout", tipo: "checkout", tipoLabel: "Check-out", texto: "Check-out realizado no lead.", autor: "—", data: l.last_check_out_at });
      if (String(l.photo || "").trim()) out.push({ id: leadId + ":foto", tipo: "foto", tipoLabel: "Foto", texto: "Foto registrada no check-in do lead.", autor: "—", data: l.last_check_in_at || l.created_at, url: String(l.photo) });
    }
  } catch (e: any) { console.warn("[HIST-LEAD] leads:", e?.message); }
  try {
    const vs = rowsOf(await db.execute(sql`SELECT observation, user_name, visit_date, created_at FROM lead_visits WHERE lead_id = ${leadId} ORDER BY COALESCE(visit_date, created_at) DESC LIMIT 200`));
    for (const v of vs) {
      const txt = String(v.observation || "").trim();
      if (!txt) continue;
      const up = txt.toUpperCase();
      let tipo = "visita", tipoLabel = "Atendimento (lead)";
      if (up.startsWith("CONVERTIDO")) { tipo = "conversao"; tipoLabel = "Conversão"; }
      else if (up.startsWith("NÃO CONVERTIDO") || up.startsWith("NAO CONVERTIDO")) { tipo = "nao_conversao"; tipoLabel = "Não conversão"; }
      else if (up.startsWith("PRORROGADO")) { tipo = "prorrogacao"; tipoLabel = "Prorrogação"; }
      else if (up.startsWith("RESGATADO")) { tipo = "resgate"; tipoLabel = "Resgate"; }
      out.push({ id: leadId + ":v" + out.length, tipo, tipoLabel, texto: txt, autor: v.user_name || "—", data: v.visit_date || v.created_at });
    }
  } catch (e: any) { console.warn("[HIST-LEAD] lead_visits:", e?.message); }
  return out;
}

// Descobre o lead que originou um cliente: 1) coluna origin_lead_id (gravada na
// conversão); 2) heurística p/ clientes convertidos antes do vínculo — lead
// 'converted' com MESMO nome fantasia e MESMO telefone (dígitos), e único.
async function findOriginLeadId(customerId: string): Promise<string | null> {
  try {
    try { await db.execute(sql.raw("ALTER TABLE customers ADD COLUMN IF NOT EXISTS origin_lead_id varchar")); } catch { /* noop */ }
    const cr = rowsOf(await db.execute(sql`SELECT fantasy_name, name, phone, origin_lead_id FROM customers WHERE id = ${customerId} LIMIT 1`));
    const c = cr[0];
    if (!c) return null;
    if (c.origin_lead_id) return String(c.origin_lead_id);
    const nome = String(c.fantasy_name || c.name || "").trim();
    const fone = String(c.phone || "").replace(/\D/g, "");
    if (!nome || !fone) return null;
    const lr = rowsOf(await db.execute(sql`
      SELECT id FROM leads
      WHERE status = 'converted'
        AND upper(btrim(fantasy_name)) = upper(btrim(${nome}))
        AND regexp_replace(coalesce(phone,''), '\D', '', 'g') = ${fone}
      LIMIT 2`));
    if (lr.length === 1) return String(lr[0].id);
    return null;
  } catch (e: any) { console.warn("[HIST-LEAD] findOriginLead:", e?.message); return null; }
}

export function registerChangeRequestsRoutes(app: Express) {
  void ensureTables();
  // 📝 Lista de alterações de cadastro (12h/18h) — disparo manual do admin. Ver alteracoes-cadastro-digest.ts.
  void import("./alteracoes-cadastro-digest").then((m) => m.registerAlteracoesCadastroDigest(app, { authenticateUser, requireRole })).catch((e) => console.error("[alteracoes-cadastro]", e?.message));

  // --------------------------------------------------------------------------
  // POST /api/change-requests — cria uma solicitação (qualquer usuário logado).
  // --------------------------------------------------------------------------
  app.post("/api/change-requests", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const b = req.body || {};
    const entityType = String(b.entityType || "").trim();
    const entityId = String(b.entityId || "").trim();
    if (!VALID_ENTITY.has(entityType)) return res.status(400).json({ error: "entityType inválido" });
    if (!entityId) return res.status(400).json({ error: "entityId obrigatório" });

    const types: string[] = Array.isArray(b.types) ? b.types.filter((t: any) => VALID_TYPES.has(String(t))) : [];
    if (types.length === 0) return res.status(400).json({ error: "Selecione ao menos um tipo de alteração." });

    // Normaliza os detalhes só dos tipos marcados.
    const inD = b.details || {};
    const details: any = {};
    if (types.includes("periodicidade") && inD.periodicidade) {
      if (!["mensal", "quinzenal", "semanal"].includes(String(inD.periodicidade)))
        return res.status(400).json({ error: "Periodicidade inválida." });
      details.periodicidade = String(inD.periodicidade);
    }
    if (types.includes("dia_rota")) {
      const dias = Array.isArray(inD.diaRota) ? inD.diaRota.map((d: any) => String(d)).filter(Boolean) : [];
      details.diaRota = dias;
    }
    if (types.includes("area_vendas") && inD.areaVendas) {
      if (!["interno", "externo"].includes(String(inD.areaVendas)))
        return res.status(400).json({ error: "Área de vendas inválida." });
      details.areaVendas = String(inD.areaVendas);
    }
    if (types.includes("presencial_virtual") && inD.modalidade) {
      if (!["presencial", "virtual"].includes(String(inD.modalidade)))
        return res.status(400).json({ error: "Modalidade inválida." });
      details.modalidade = String(inD.modalidade);
    }
    if (types.includes("inicio_atendimento") && inD.inicioAtendimento) {
      details.inicioAtendimento = String(inD.inicioAtendimento);
    }
    // 28/set/2026 — INATIVAR exige o motivo escrito. Antes o servidor nem gravava
    // details.inativar (o texto digitado pelo vendedor se perdia no caminho); agora é
    // obrigatório e é persistido junto com os demais detalhes.
    if (types.includes("inativar")) {
      const motivo = String(inD.inativar || "").trim();
      if (!motivo) return res.status(400).json({ error: "Descreva o motivo da inativação." });
      details.inativar = motivo.slice(0, 4000);
    }
    if (types.includes("outro") && inD.outro) {
      details.outro = String(inD.outro).slice(0, 4000);
    }

    // Já existe pendente para esta entidade? (o índice único também protege)
    const existing = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE entity_type = ${entityType} AND entity_id = ${entityId} AND status = 'pending'
      LIMIT 1`));
    if (existing.length > 0) {
      return res.status(409).json({ error: "Já existe uma solicitação pendente para este cadastro.", existing: mapRow(existing[0]) });
    }

    const entityName = b.entityName ? String(b.entityName).slice(0, 300) : null;
    const customerId = b.customerId ? String(b.customerId) : null;
    const sellerId = b.sellerId ? String(b.sellerId) : null;
    const sellerName = b.sellerName ? String(b.sellerName).slice(0, 200) : null;

    // 💬 Primeira mensagem do histórico: a própria solicitação (do vendedor).
    const seedMsg = mkMsg("seller", u, summarizeRequest(types, details) || "Solicitação de alteração", "request");
    const messages = [seedMsg];

    let inserted;
    try {
      inserted = rowsOf(await db.execute(sql`
        INSERT INTO change_requests
          (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
           types, details, status, requested_by, requested_by_name, messages)
        VALUES
          (${entityType}, ${entityId}, ${customerId}, ${entityName}, ${sellerId}, ${sellerName},
           ${JSON.stringify(types)}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending', ${u?.id || null}, ${userName(u)},
           ${JSON.stringify(messages)}::jsonb)
        RETURNING *`));
    } catch (e: any) {
      // Corrida com o índice único parcial → tratar como "já existe pendente".
      if (String(e?.message || "").includes("ux_cr_pending")) {
        return res.status(409).json({ error: "Já existe uma solicitação pendente para este cadastro." });
      }
      throw e;
    }
    res.json(mapRow(inserted[0]));
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests — inbox (admin). ?status=pending|resolved|all
  // --------------------------------------------------------------------------
  app.get("/api/change-requests", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    await ensureTables();
    const status = String(req.query.status || "pending");
    // 🚫 31/out/2026 — Cliente INATIVO não aparece no Inbox (nem conta no badge): reports e,
    // desde 02/nov/2026, também as solicitações (inclusive as automáticas de cadastro incompleto).
    // É filtro na leitura, sem apagar nada: se o cliente for reativado, os cards dele voltam.
    const semInativo = sql`NOT (change_requests.entity_type = 'customer' AND EXISTS (
      SELECT 1 FROM customers ci WHERE ci.id::text = COALESCE(change_requests.customer_id, change_requests.entity_id)::text AND ci.is_active = false))
      -- 🛒 03/nov/2026 — Report de ATENDIMENTO VIRTUAL some quando o cliente teve PEDIDO no mesmo dia
      -- (qualquer tipo marcado: "Registro — Venda realizada" etc. é ruído para o admin).
      AND NOT (change_requests.kind = 'report' AND change_requests.details->>'reportKind' = 'atendimento_virtual' AND EXISTS (
        SELECT 1 FROM billing_pipeline bpv
         WHERE bpv.customer_id::text = COALESCE(change_requests.customer_id, change_requests.entity_id)::text
           AND COALESCE(bpv.sale_value, 0) > 0
           AND (bpv.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date = (change_requests.created_at AT TIME ZONE 'America/Sao_Paulo')::date))`;
    let rows;
    if (status === "pending") {
      rows = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE status = 'pending' AND ${semInativo} ORDER BY created_at DESC LIMIT 500`));
    } else if (status === "resolved") {
      rows = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE status <> 'pending' AND ${semInativo} ORDER BY resolved_at DESC NULLS LAST, created_at DESC LIMIT 500`));
    } else {
      rows = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE ${semInativo} ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 500`));
    }
    // Contagem de pendentes (para o badge do menu).
    const cnt = rowsOf(await db.execute(sql`SELECT COUNT(*)::int AS n FROM change_requests WHERE status = 'pending' AND ${semInativo}`));
    const mapped = rows.map(mapRow);
    let fotoErro = ""; // diagnóstico da foto do check-in (aparece na resposta só se a consulta falhar)
    // 📲 Enriquece cada card: telefone (cliente/lead) + flag de REPESCAGEM (assignment pendente).
    try {
      const custIds = Array.from(new Set(mapped.filter((m: any) => m.entityType === "customer").map((m: any) => m.customerId || m.entityId).filter(Boolean)));
      const leadIds = Array.from(new Set(mapped.filter((m: any) => m.entityType === "lead").map((m: any) => m.entityId).filter(Boolean)));
      const phoneByKey = new Map<string, string>();
      const cityByKey = new Map<string, string>();
      const bairroByKey = new Map<string, string>();
      const lastOrderByKey = new Map<string, string>();
      const lastOrderValueByKey = new Map<string, number>();
      const lastOrderDiaByKey = new Map<string, string>();
      // 15/out/2026 — Periodicidade do cliente no card: ao ler um report de não-venda o admin
      // precisa saber de quanto em quanto tempo aquele cliente é visitado para julgar o caso
      // (ex.: "sugestão não gera pedido mínimo" pesa diferente num mensal e num semanal).
      // Só existe em `customers` — lead não tem periodicidade.
      const periodicidadeByKey = new Map<string, string>();
      // 16/out/2026 — Dia de rota e semana do mês junto da periodicidade: é o trio que define
      // QUANDO aquele cliente é visitado. Sem isso o admin lê um report de não-visita sem saber
      // se o vendedor tinha mesmo que passar lá naquela semana.
      const diasByKey = new Map<string, string[]>();
      const semanaByKey = new Map<string, string>();
      const virtualSet = new Set<string>();
      // 🏢 27/nov/2026 — PF/PJ do cliente (filtro do Inbox): CNPJ preenchido = PJ; só CPF = PF.
      const pessoaByKey = new Map<string, "PF" | "PJ">();
      const repescagemSet = new Set<string>();
      if (custIds.length) {
        const inCust = sql.join((custIds as string[]).map((id) => sql`${id}`), sql`, `);
        const cr = rowsOf(await db.execute(sql`SELECT id, phone, city, neighborhood, visit_periodicity, weekdays, semana_atendimento, virtual_service, cnpj, cpf FROM customers WHERE id IN (${inCust})`));
        for (const c of cr) {
          if (c.phone) phoneByKey.set("customer:" + c.id, String(c.phone));
          if (c.city) cityByKey.set("customer:" + c.id, String(c.city));
          if (c.neighborhood) bairroByKey.set("customer:" + c.id, String(c.neighborhood));
          if (c.visit_periodicity) periodicidadeByKey.set("customer:" + c.id, String(c.visit_periodicity));
          // weekdays é jsonb: pode vir como array já parseado ou como texto JSON.
          let dias: any = c.weekdays;
          if (typeof dias === "string") { try { dias = JSON.parse(dias); } catch { dias = null; } }
          if (Array.isArray(dias) && dias.length) diasByKey.set("customer:" + c.id, dias.map((d: any) => String(d)).filter(Boolean));
          if (c.semana_atendimento) semanaByKey.set("customer:" + c.id, String(c.semana_atendimento));
          // 💻 26/out/2026 — cliente de atendimento VIRTUAL ganha a marcação "Virtual" no card.
          if (c.virtual_service === true) virtualSet.add("customer:" + c.id);
          { const cnpj = String(c.cnpj || "").replace(/\D/g, ""), cpf = String(c.cpf || "").replace(/\D/g, "");
            if (cnpj.length >= 14) pessoaByKey.set("customer:" + c.id, "PJ");
            else if (cpf.length === 11) pessoaByKey.set("customer:" + c.id, "PF");
            else if (cnpj.length === 11) pessoaByKey.set("customer:" + c.id, "PF"); }
        }
        // Repescagem: cliente com atribuição de repescagem PENDENTE.
        // 10/nov/2026: também 'in_route' do sorteio de HOJE (está na rota de alguém agora).
        const rp = rowsOf(await db.execute(sql`SELECT DISTINCT customer_id FROM repescagem_assignments WHERE (status = 'pending' OR (status = 'in_route' AND draw_date = (now() AT TIME ZONE 'America/Sao_Paulo')::date::text)) AND customer_id IN (${inCust})`));
        for (const r of rp) if (r.customer_id) repescagemSet.add(String(r.customer_id));
        // 🛒 Última compra (18/set/2026): mesma fonte do resto do sistema — último item do
        // billing_pipeline com nota fiscal atribuída (faturado→entregue), por cliente.
        try {
          // 24/out/2026 — também o VALOR e o dia BR da última compra, para o cabeçalho igual ao
          // card da Rota do Dia: "Último faturamento: dd/mm/aaaa - R$ x (Seg-4ªSem-26 dias)".
          const lo = rowsOf(await db.execute(sql`
            SELECT DISTINCT ON (customer_id) customer_id, created_at AS ultima, sale_value,
                   ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date::text AS dia
            FROM billing_pipeline
            WHERE invoice_number IS NOT NULL AND invoice_number <> '' AND customer_id IN (${inCust})
            ORDER BY customer_id, created_at DESC`));
          for (const r of lo) {
            if (!r.customer_id || !r.ultima) continue;
            lastOrderByKey.set("customer:" + r.customer_id, new Date(r.ultima).toISOString());
            lastOrderValueByKey.set("customer:" + r.customer_id, r.sale_value != null ? Number(r.sale_value) : 0);
            if (r.dia) lastOrderDiaByKey.set("customer:" + r.customer_id, String(r.dia));
          }
        } catch (_e: any) { console.warn("[INBOX] ultima compra:", _e?.message); }
      }
      if (leadIds.length) {
        const lr = rowsOf(await db.execute(sql`SELECT id, phone, city, neighborhood FROM leads WHERE id IN (${sql.join((leadIds as string[]).map((id) => sql`${id}`), sql`, `)})`));
        for (const l of lr) {
          if (l.phone) phoneByKey.set("lead:" + l.id, String(l.phone));
          if (l.city) cityByKey.set("lead:" + l.id, String(l.city));
          if (l.neighborhood) bairroByKey.set("lead:" + l.id, String(l.neighborhood));
        }
      }
      for (const m of mapped as any[]) {
        const key = m.entityType === "customer" ? "customer:" + (m.customerId || m.entityId) : m.entityType + ":" + m.entityId;
        m.phone = phoneByKey.get(key) || null;
        m.city = cityByKey.get(key) || null;
        m.neighborhood = bairroByKey.get(key) || null;
        m.lastOrderAt = lastOrderByKey.get(key) || null;
        m.lastOrderValue = lastOrderValueByKey.has(key) ? lastOrderValueByKey.get(key) : null;
        m.lastOrderDia = lastOrderDiaByKey.get(key) || null;
        m.periodicidade = periodicidadeByKey.get(key) || null;
        m.diasRota = diasByKey.get(key) || null;
        m.semanaAtendimento = semanaByKey.get(key) || null;
        if (virtualSet.has(key)) m.virtual = true;
        m.pessoa = pessoaByKey.get(key) || null;
        // 🏢 Não-visita da presencial do CICLO: selo "Virtual – Ciclo presencial" (gravado no report,
        // vale mesmo que o cliente já tenha sido convertido para presencial pelo job das 22:50).
        if (m.kind === "report" && m.details && (m.details as any).cicloPresencial === true) { m.virtual = true; m.cicloPresencial = true; }
        m.isRepescagem = m.entityType === "customer" && repescagemSet.has(String(m.customerId || m.entityId));
      }
      // 🎯 10/nov/2026 — CAPTURA DE CARTEIRA no report: quem reportou não é o dono do cliente.
      //   Se houve REPESCAGEM de quem reportou (concluída perto do report ou ainda aberta com ele), o card mostra
      //   "Repescagem · cliente de <dono>"; sem atribuição, mostra "Cliente de <dono>" (outra carteira).
      try {
        const reps = (mapped as any[]).filter((m) => m.kind === "report" && m.entityType === "customer" && m.sellerId);
        if (reps.length) {
          const us = rowsOf(await db.execute(sql`SELECT id, omie_vendor_code, first_name, last_name, email FROM users`));
          const nomeU = (u: any) => (((u.first_name || "") + " " + (u.last_name || "")).trim() || (u.email ? String(u.email).split("@")[0] : "")) || null;
          const acha = (x: any) => {
            const v = String(x || ""); if (!v) return null;
            const cod = v.replace(/^omie-vendor-/, "");
            return us.find((u: any) => String(u.id) === v || (u.omie_vendor_code && String(u.omie_vendor_code) === cod)) || null;
          };
          // Datas do Postgres podem vir como Date ou texto "2026-11-10 12:49:38+00" — normaliza.
          const tms = (v: any) => v instanceof Date ? v.getTime() : new Date(String(v).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).getTime();
          const cids = Array.from(new Set(reps.map((m) => String(m.customerId || m.entityId))));
          const inC = sql.join(cids.map((x) => sql`${x}`), sql`, `);
          const donos = new Map<string, string>();
          for (const c of rowsOf(await db.execute(sql`SELECT id, seller_id FROM customers WHERE id IN (${inC})`))) if (c.seller_id) donos.set(String(c.id), String(c.seller_id));
          const atribs = rowsOf(await db.execute(sql`
            SELECT customer_id, assigned_user_id, completed_by_user_id, carteira_seller_id, status, assigned_at, completed_at, draw_date
              FROM repescagem_assignments WHERE customer_id IN (${inC}) ORDER BY assigned_at DESC`));
          for (const m of reps) {
            const cid = String(m.customerId || m.entityId);
            const autor = acha(m.sellerId);
            if (!autor) continue;
            const t = tms(m.createdAt);
            // Repescagem do autor: concluída por ele perto do report (−2d..+1d) ou ainda aberta com ele
            // (atribuída até 15 dias antes do report).
            const DIA = 86400_000;
            const ms = (v: any) => (v ? tms(v) : NaN);
            const a = atribs.find((x: any) => {
              if (String(x.customer_id) !== cid) return false;
              const dele = String(x.assigned_user_id) === String(autor.id) || String(x.completed_by_user_id || "") === String(autor.id);
              if (!dele) return false;
              const c = ms(x.completed_at), at = ms(x.assigned_at);
              if (Number.isFinite(c) && c >= t - 2 * DIA && c <= t + DIA) return true;
              return ["pending", "in_route"].includes(String(x.status)) && Number.isFinite(at) && at <= t + 3600_000 && t - at <= 15 * DIA;
            });
            const donoRef = (a && a.carteira_seller_id) || donos.get(cid) || null;
            const dono = acha(donoRef);
            if (dono && String(dono.id) === String(autor.id)) continue; // reportou o próprio cliente
            if (!a && !dono) continue;
            m.captura = { repescagem: !!a, donoNome: dono ? nomeU(dono) : null, capturadoPor: nomeU(autor) || m.sellerName || null };
          }
        }
      } catch (_e: any) { console.warn("[INBOX] captura de carteira:", _e?.message); }
      // 📷 temFoto: qualquer report com foto de check-in de visita sem venda (ou link de foto).
      try {
        const reps = (mapped as any[]).filter((m) => m.kind === "report");
        if (reps.length) {
          const inRep = sql.join(reps.map((m) => sql`${String(m.id)}`), sql`, `);
          const fr = rowsOf(await db.execute(sql`
            SELECT cr.id::text AS id FROM change_requests cr
             WHERE cr.id::text IN (${inRep})
               AND COALESCE(cr.details->>'fotoRemovida', '') <> 'true'
               AND EXISTS (SELECT 1 FROM sales_cards sc WHERE sc.check_in_photo_url IS NOT NULL AND ${casaCardDoReport})`));
          const comFoto = new Set(fr.map((x: any) => String(x.id)));
          for (const m of reps) {
            const removida = String((m.details || {}).fotoRemovida || "") === "true" || (m.details || {}).fotoRemovida === true;
            const link = /^https?:\/\//i.test(String((m.details || {}).fotoUrl || ""));
            m.temFoto = !removida && (comFoto.has(String(m.id)) || link);
          }
        }
      } catch (_e: any) { console.warn("[INBOX] foto check-in:", _e?.message); fotoErro = String(_e?.message || _e).slice(0, 300); }
      // 💰 24/out/2026 — Report de DÉBITO traz o débito vencido de hoje, com a MESMA régua do
      // badge da Rota do Dia (whereDebitoVivoSql + piso de R$ 50; casa por customer_id ou pelo
      // documento do cadastro). É o valor vivo, não o do dia do report.
      try {
        const ehDebito = (m: any) => m.kind === "report" && m.entityType === "customer" &&
          (String((m.details || {}).reportKind || "") === "debito" || /d[eé]bito/i.test(String((m.details || {}).motivo || "")));
        const repsDeb = (mapped as any[]).filter(ehDebito);
        const cids = Array.from(new Set(repsDeb.map((m) => String(m.customerId || m.entityId || "")).filter(Boolean)));
        if (cids.length) {
          const inC = sql.join(cids.map((id) => sql`${id}`), sql`, `);
          const docs = rowsOf(await db.execute(sql`
            SELECT id, REGEXP_REPLACE(COALESCE(NULLIF(cnpj, ''), cpf, ''), '[^0-9]', '', 'g') AS doc
              FROM customers WHERE id IN (${inC})`));
          const docToCid: Record<string, string> = {};
          for (const d of docs) if (d.doc) docToCid[String(d.doc)] = String(d.id);
          const docList = Object.keys(docToCid);
          const rr = rowsOf(await db.execute(sql`
            SELECT r.customer_id AS cid,
                   REGEXP_REPLACE(COALESCE(r.customer_document, ''), '[^0-9]', '', 'g') AS ndoc,
                   (r.amount - COALESCE(r.amount_paid, 0)) AS saldo
              FROM receivables r
             WHERE ${whereDebitoVivoSql("r")}
               AND ( r.customer_id IN (${inC})
                     ${docList.length ? sql`OR REGEXP_REPLACE(COALESCE(r.customer_document, ''), '[^0-9]', '', 'g') IN (${sql.join(docList.map((d) => sql`${d}`), sql`, `)})` : sql``} )`));
          const wanted = new Set(cids);
          const saldoPor: Record<string, number> = {};
          for (const row of rr) {
            const saldo = parseFloat(String(row.saldo || "0"));
            if (!(saldo > 0)) continue;
            let alvo: string | undefined;
            if (row.cid && wanted.has(String(row.cid))) alvo = String(row.cid);
            else { const nd = String(row.ndoc || ""); if (nd && docToCid[nd]) alvo = docToCid[nd]; }
            if (alvo) saldoPor[alvo] = (saldoPor[alvo] || 0) + saldo;
          }
          for (const m of repsDeb) {
            const v = saldoPor[String(m.customerId || m.entityId || "")] || 0;
            m.debitoVencido = v > PISO_DEBITO_BLOQUEIO ? Math.round(v * 100) / 100 : 0;
          }
        }
      } catch (_e: any) { console.warn("[INBOX] debito:", _e?.message); }
      // 09/out/2026 — Cards antigos gravados sem entity_name apareciam no Inbox com o UUID no
      // lugar do nome. Aqui o nome é resolvido na leitura (cliente e, se não achar, lead), sem
      // precisar migrar nada: os cards novos já nascem com o nome certo.
      const semNome = (mapped as any[]).filter((m) => !String(m.entityName || "").trim());
      for (const m of semNome.slice(0, 80)) {
        const id = String(m.customerId || m.entityId || "");
        if (!id) continue;
        m.entityName = (await nomeDaEntidade(id, "customer")) || (await nomeDaEntidade(id, "lead")) || null;
      }
    } catch { /* enriquecimento opcional — nunca quebra a listagem */ }
    res.json({ pendingCount: cnt[0]?.n || 0, requests: mapped, ...(fotoErro ? { _fotoErro: fotoErro } : {}) });
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/:id/foto-checkin — devolve a IMAGEM (binário) da foto do
  //   check-in ligada ao report. 404 quando não há foto. Usado direto num <img src>.
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/:id/foto-checkin", authenticateUser, requireRole(["admin", "coordinator", "administrative"]), safe(async (req, res) => {
    const foto = await fotoCheckinDoReport(String(req.params.id));
    if (!foto) return res.status(404).end();
    if (/^https?:\/\//i.test(foto)) return res.redirect(foto);
    const m = foto.match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/);
    if (!m) return res.status(404).end();
    const buf = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]));
    if (!buf.length) return res.status(404).end();
    res.setHeader("Content-Type", m[1] || "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(buf);
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/history/customer/:customerId
  //   HISTÓRICO DE AÇÕES DO CLIENTE. Achata, para um cliente, todos os registros
  //   do Inbox (change_requests): Descrição e Observações da solicitação/report,
  //   Réplicas (admin) e Tréplicas (vendedor) do histórico de conversa, e a
  //   Resolução do admin. Cada item traz data/hora e autor. Ordenado do mais
  //   recente para o mais antigo e limitado aos 50 ÚLTIMOS (nada é apagado — ao
  //   passar de 50, os mais antigos apenas deixam de aparecer).
  //   NÃO inclui alterações de cadastro (essas seguem no "relógio" — tabela
  //   customer_change_history).
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/history/customer/:customerId", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const cid = String(req.params.customerId || "").trim();
    if (!cid) return res.json({ items: [] });
    // Limite amplo na leitura (200 registros) porque cada registro gera vários
    // itens (descrição + observação + mensagens + resolução); o corte final de 50
    // é feito depois de achatar e ordenar.
    const rows = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE customer_id = ${cid} OR (entity_type = 'customer' AND entity_id = ${cid})
      ORDER BY created_at DESC
      LIMIT 200`));
    const items: any[] = [];
    flattenCrRows(rows, items);
    // A FASE DE LEAD migra junto com a conversão: anexa os registros do lead que
    // originou este cliente (observações, check-in/out, foto e desfechos).
    try {
      const leadId = await findOriginLeadId(cid);
      if (leadId) (await leadHistoryItems(leadId)).forEach((it) => items.push(it));
    } catch (e: any) { console.warn("[HIST] merge lead:", e?.message); }
    items.sort((a, b) => new Date(b.data || 0).getTime() - new Date(a.data || 0).getTime());
    res.json({ items: items.slice(0, 50) });
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/history/lead/:leadId
  //   HISTÓRICO DE AÇÕES DO LEAD (Gestão de Leads, Mapa, Agenda, Inbox): tudo
  //   que o vendedor registrou no lead — observações, visitas/atendimentos,
  //   check-in/out, foto e o desfecho (conversão, não-conversão, prorrogação,
  //   resgate). 50 mais recentes.
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/history/lead/:leadId", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const lid = String(req.params.leadId || "").trim();
    if (!lid) return res.json({ items: [] });
    const items: any[] = await leadHistoryItems(lid);
    items.sort((a, b) => new Date(b.data || 0).getTime() - new Date(a.data || 0).getTime());
    res.json({ items: items.slice(0, 50) });
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/states?keys=customer:ID,lead:ID,repescagem:ID
  //   Retorna o mapa { "entityType:entityId": <última solicitação> } para os
  //   cards decidirem o que mostrar (botão / selo pendente / selo de resultado).
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/states", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const raw = String(req.query.keys || "").trim();
    if (!raw) return res.json({});
    const wanted = new Set<string>();
    const ids: string[] = [];
    for (const p of raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 800)) {
      const idx = p.indexOf(":");
      if (idx <= 0) continue;
      const t = p.slice(0, idx);
      const id = p.slice(idx + 1);
      if (!VALID_ENTITY.has(t) || !id) continue;
      wanted.add(t + ":" + id);
      ids.push(id);
    }
    if (ids.length === 0) return res.json({});
    // Busca por entity_id (ANY) e casa o par exato entity_type:entity_id no JS.
    // Linhas ordenadas por created_at DESC → a primeira vista de cada chave é a mais recente.
    const uniqIds = Array.from(new Set(ids));
    const inList = sql.join(uniqIds.map((id) => sql`${id}`), sql`, `);
    // Escopo por dia (item 2): quando ?date=YYYY-MM-DD é enviado, só considera solicitações
    // criadas naquele dia (BRT). Assim uma "Efetuada" de ontem não espelha na rota de hoje.
    const dq = String(req.query.date || "").replace(/[^0-9-]/g, "");
    const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(dq);
    const rows = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE entity_id IN (${inList})
      AND kind = 'solicitacao'
      ${dateOk ? sql`AND to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo','YYYY-MM-DD') = ${dq}` : sql``}
      ORDER BY created_at DESC`));
    const out: Record<string, any> = {};
    for (const r of rows) {
      const key = r.entity_type + ":" + r.entity_id;
      if (!wanted.has(key) || out[key]) continue;
      out[key] = mapRow(r);
    }
    return res.json(out);
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/report-states?keys=customer:ID,lead:ID
  //   Mapa { "entityType:entityId": <último report c/ RÉPLICA do admin> } para o
  //   vendedor ver a resposta do admin no card do atendimento (Rota do Dia) e
  //   responder de volta. Só retorna reports (kind='report') que já têm ao menos
  //   uma mensagem do admin — senão não há nada para o vendedor ver.
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/report-states", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const raw = String(req.query.keys || "").trim();
    if (!raw) return res.json({});
    const wanted = new Set<string>();
    const ids: string[] = [];
    for (const p of raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 800)) {
      const idx = p.indexOf(":");
      if (idx <= 0) continue;
      const t = p.slice(0, idx);
      const id = p.slice(idx + 1);
      if (!VALID_ENTITY.has(t) || !id) continue;
      wanted.add(t + ":" + id);
      ids.push(id);
    }
    if (ids.length === 0) return res.json({});
    const uniqIds = Array.from(new Set(ids));
    const inList = sql.join(uniqIds.map((id) => sql`${id}`), sql`, `);
    const rows = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE entity_id IN (${inList}) AND kind = 'report'
      ORDER BY created_at DESC`));
    const out: Record<string, any> = {};
    for (const r of rows) {
      const key = r.entity_type + ":" + r.entity_id;
      if (!wanted.has(key) || out[key]) continue;
      // Registro de "Envio Whatsapp" (kind='whatsapp') é só trilha do admin — não conta como
      // réplica ao vendedor nem entra na conversa que ele vê no card.
      const msgs = (Array.isArray(r.messages) ? r.messages : []).filter((m: any) => m && m.kind !== "whatsapp");
      const hasAdminReply = msgs.some((m: any) => m && m.role === "admin" && m.kind === "reply");
      if (!hasAdminReply) continue; // só interessa ao vendedor quando o admin respondeu
      let lr = -1; msgs.forEach((m: any, i: number) => { if (m.role === "admin" && m.kind === "reply") lr = i; });
      if (lr >= 0 && pendenciaRemovida(msgs, lr)) continue;
      // 03/out/2026 — O badge "Resposta do admin" é um CHAMADO, não um arquivo da conversa.
      // Antes bastava existir uma réplica no histórico para ele ficar piscando na Rota do Dia
      // para sempre: o vendedor respondia, o admin fechava com "Report lido" (kind='resolution',
      // que NÃO é réplica) e o card voltava assim mesmo, convidando a mais uma resposta — que
      // reabria o card no Inbox, e o ciclo recomeçava. Agora o badge some assim que o vendedor
      // responde a última réplica; só volta se o admin escrever uma réplica NOVA de verdade.
      let respondida = false;
      for (let i = lr + 1; i < msgs.length; i++) if (msgs[i] && msgs[i].role === "seller") { respondida = true; break; }
      if (respondida) continue;
      const last = msgs[msgs.length - 1] || {};
      out[key] = { ...mapRow(r), messages: msgs, hasAdminReply, lastRole: last.role || null };
    }
    return res.json(out);
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/pending-replies?keys=customer:ID,lead:ID
  //   Para o VENDEDOR: mapa { "type:id": <report/solicitação> } dos cadastros cujo
  //   ADMIN deixou uma RÉPLICA (mensagem kind='reply') ainda NÃO RESPONDIDA pelo
  //   vendedor. Usado no Fechar Rota para EXIGIR resposta antes de fechar o dia.
  //   Considera reports E solicitações; avalia a mais recente por cadastro.
  //   "Respondida" = existe mensagem do vendedor (role='seller') após a última
  //   réplica do admin. Resoluções ("lido"/efetuadas…) NÃO contam como réplica.
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/pending-replies", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const raw = String(req.query.keys || "").trim();
    if (!raw) return res.json({});
    const wanted = new Set<string>();
    const ids: string[] = [];
    for (const p of raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 800)) {
      const idx = p.indexOf(":");
      if (idx <= 0) continue;
      const t = p.slice(0, idx);
      const id = p.slice(idx + 1);
      if (!VALID_ENTITY.has(t) || !id) continue;
      wanted.add(t + ":" + id);
      ids.push(id);
    }
    if (ids.length === 0) return res.json({});
    const uniqIds = Array.from(new Set(ids));
    const inList = sql.join(uniqIds.map((id) => sql`${id}`), sql`, `);
    const rows = rowsOf(await db.execute(sql`
      SELECT * FROM change_requests
      WHERE entity_id IN (${inList}) AND kind IN ('report', 'solicitacao') AND status <> 'cancelled'
      ORDER BY created_at DESC`));
    const out: Record<string, any> = {};
    const seen = new Set<string>();
    for (const r of rows) {
      const key = r.entity_type + ":" + r.entity_id;
      if (!wanted.has(key) || seen.has(key)) continue;
      seen.add(key); // avalia SOMENTE a solicitação/report mais recente do cadastro
      const msgs = Array.isArray(r.messages) ? r.messages : [];
      let lastAdminReply = -1;
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        if (m && m.role === "admin" && m.kind === "reply") lastAdminReply = i;
      }
      if (lastAdminReply < 0) continue; // sem réplica do admin
      if (pendenciaRemovida(msgs, lastAdminReply)) continue; // excluída pelo admin → não trava
      let answered = false;
      for (let i = lastAdminReply + 1; i < msgs.length; i++) {
        if (msgs[i] && msgs[i].role === "seller") { answered = true; break; }
      }
      if (answered) continue; // vendedor já respondeu → não trava
      out[key] = { ...mapRow(r), pendingReply: true };
    }
    return res.json(out);
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/inbox-pendencias?sellerId=ID&date=YYYY-MM-DD
  //   Box "Pendências do Inbox" da Rota do Dia (16/set/2026). Para o VENDEDOR: todos os seus
  //   reports/solicitações em que o ADMIN deixou uma RÉPLICA (mensagem kind='reply') que ele
  //   ainda NÃO respondeu — independentemente de o cliente estar na rota de hoje ou de a rota
  //   do dia do report já ter sido fechada. O cliente filtra os que já estão nos cards da rota
  //   (esses seguem com o selo "Resposta do admin" no próprio card).
  //   - pendentes:       réplica do admin sem resposta do vendedor
  //   - respondidasHoje: respondidas pelo vendedor em `date` (linha verde no box)
  //   Só comunicação: não cria parada, não conta como cliente e não trava o Fechar Rota.
  // --------------------------------------------------------------------------
  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/atribuir-vendedor — 23/set/2026.
  //   Cards abertos pelo SISTEMA (cadastro incompleto etc.) não têm vendedor: o admin escolhe
  //   para quem mandar. A réplica cai na Rota do Dia desse vendedor como qualquer outra e,
  //   opcionalmente, o cliente é REZONEADO para ele (troca o vendedor do cadastro).
  //   body: { sellerId, sellerName?, texto, rezonear?: boolean }
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/atribuir-vendedor", authenticateUser, requireRole(["admin", "coordinator", "administrative"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const b = req.body || {};
    const sellerId = String(b.sellerId || "").trim();
    const texto = String(b.texto || "").trim();
    const rezonear = b.rezonear === true;
    if (!sellerId) return res.status(400).json({ error: "Escolha o vendedor." });
    if (!texto) return res.status(400).json({ error: "Escreva a mensagem ao vendedor." });

    const cur = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE id = ${id} LIMIT 1`));
    if (cur.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    const row = cur[0];

    // Nome do vendedor: o que veio do cliente ou o do cadastro.
    let sellerName = b.sellerName ? String(b.sellerName).slice(0, 200) : "";
    try {
      if (!sellerName) {
        const ur = rowsOf(await db.execute(sql`SELECT first_name, last_name, email FROM users WHERE id = ${sellerId} LIMIT 1`));
        const usr = ur[0];
        if (usr) sellerName = ((`${usr.first_name || ""} ${usr.last_name || ""}`).trim() || String(usr.email || "").split("@")[0]) || "";
      }
    } catch {}

    // 🔁 Rezoneamento opcional: troca o vendedor do cadastro (mesmo caminho da migração de
    // carteira da repescagem — regenera agenda e deixa trilha na auditoria do cliente).
    let rezoneado = false;
    if (rezonear && row.entity_type === "customer") {
      const cid = row.customer_id || row.entity_id;
      try {
        const { storage } = await import("./storage");
        const before: any = await storage.getCustomer(cid);
        if (before && before.sellerId !== sellerId) {
          await storage.updateCustomer(cid, { sellerId });
          rezoneado = true;
          try {
            const { logCustomerChanges } = await import("./customerAudit");
            await logCustomerChanges({
              customerId: cid, before, changes: { sellerId },
              actor: { id: u?.id, name: userName(u) }, source: "inbox-replica-sistema",
            });
          } catch {}
        }
      } catch (e: any) { console.warn("[INBOX-ATRIBUIR] rezoneamento falhou:", e?.message); }
    }

    const msg = mkMsg("admin", u, texto, "reply", { paraVendedor: sellerId, rezoneado });
    const nota = rezoneado
      ? mkMsg("admin", u, `Cliente rezoneado para ${sellerName || "o vendedor escolhido"}.`, "rezoneamento", { sellerId })
      : null;
    const novas = nota ? [nota, msg] : [msg];
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET seller_id = ${sellerId}, seller_name = ${sellerName || null}, status = 'pending',
          messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify(novas)}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    res.json({ ok: true, rezoneado, sellerId, sellerName, request: mapRow(updated[0]) });
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/previsao-pagamento — admin registra (ou limpa) a data em que
  //   o cliente prometeu pagar. Na data, o cron das 07:00 lança uma réplica automática no card:
  //   ela vira pendência na Rota do Dia do vendedor (bandeira + trava do Fechar Rota) e, para
  //   vendedor externo, sai também um WhatsApp para o celular dele.
  //   body: { data: "YYYY-MM-DD" | null }
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/previsao-pagamento", authenticateUser, requireRole(["admin", "coordinator", "administrative"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const raw = String((req.body || {}).data || "").trim();
    const data = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
    if (raw && !data) return res.status(400).json({ error: "Data inválida." });
    const cur = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE id = ${id} LIMIT 1`));
    if (cur.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });

    const d: any = cur[0].details || {};
    if (data) { d.previsaoPagamento = data; delete d.previsaoAvisadaEm; }
    else { delete d.previsaoPagamento; delete d.previsaoAvisadaEm; }
    const texto = data
      ? `Previsão de pagamento registrada para ${data.split("-").reverse().join("/")}. O vendedor será avisado no dia.`
      : "Previsão de pagamento removida.";
    const msg = mkMsg("admin", u, texto, "previsao_pagamento", { previsao: data || null });
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET details = ${JSON.stringify(d)}::jsonb,
          messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    res.json(mapRow(updated[0]));
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/remover-pendencia — admin exclui o card de pendência da
  //   Rota do Dia do vendedor (só a pendência: report, conversa e histórico ficam).
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/remover-pendencia", authenticateUser, requireRole(["admin", "coordinator", "administrative"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const cur = rowsOf(await db.execute(sql`SELECT id FROM change_requests WHERE id = ${id} LIMIT 1`));
    if (cur.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    const msg = mkMsg("admin", u, "Pendência removida da rota pelo admin.", "pendencia_removida");
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    res.json(mapRow(updated[0]));
  }));

  app.get("/api/change-requests/inbox-pendencias", authenticateUser, safe(async (req, res) => {
    const u = (req as any).currentUser;
    const isGestor = ["admin", "coordinator", "administrative"].includes(String(u?.role || ""));
    let sellerId = String(req.query.sellerId || "").trim();
    if (!isGestor || !sellerId) sellerId = String(u?.id || "");
    if (!sellerId) return res.json({ pendentes: [], respondidasHoje: [] });
    const dateQ = String(req.query.date || "");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateQ) ? dateQ : new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    const { pendentes, respondidasHoje } = await listarPendenciasInbox(sellerId, date);
    res.json({ sellerId, date, pendentes, respondidasHoje });
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/resolve — admin fecha a tarefa.
  //   body: { status: 'efetuadas'|'parcial'|'rejeitadas', note?: string }
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/resolve", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const status = String((req.body || {}).status || "");
    if (!VALID_RESOLUTION.has(status)) return res.status(400).json({ error: "status de resolução inválido" });
    const note = (req.body || {}).note ? String((req.body || {}).note).slice(0, 2000) : null;
    // 📎 14/dez/2026 — anexos (imagens/arquivos, inclusive colados com Ctrl+V) também na resolução.
    const anexosIn = lerAnexos((req.body || {}).attachments);
    if (anexosIn.erro) return res.status(400).json({ error: anexosIn.erro });
    // 💬 Anexa a resposta do admin ao histórico (texto = observação; senão o rótulo do resultado).
    const adminMsg: any = mkMsg("admin", u, note || RESOLUTION_LABEL[status] || status, "resolution", { status });
    if (anexosIn.ok.length > 0) {
      const salvos: any[] = [];
      for (const a of anexosIn.ok) {
        const ins = rowsOf(await db.execute(sql`
          INSERT INTO change_request_attachments (change_request_id, message_id, name, mime, size, data, created_by)
          VALUES (${id}, ${adminMsg.id}, ${a.name}, ${a.mime}, ${a.size}, ${a.base64}, ${u?.id || null})
          RETURNING id`));
        salvos.push({ id: String(ins[0].id), name: a.name, mime: a.mime, size: a.size });
      }
      adminMsg.attachments = salvos;
    }
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET status = ${status}, resolution_note = ${note},
          resolved_by = ${u?.id || null}, resolved_by_name = ${userName(u)}, resolved_at = now(),
          messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([adminMsg])}::jsonb,
          -- 📷 Report resolvido perde a foto de vez (ver DDL acima).
          details = CASE WHEN kind = 'report'
                         THEN (COALESCE(details, '{}'::jsonb) - 'fotoUrl') || '{"fotoRemovida": true}'::jsonb
                         ELSE details END
      WHERE id = ${id}
      RETURNING *`));
    if (updated.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    res.json(mapRow(updated[0]));
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/reabrir — admin: devolve para PENDENTES um REPORT que foi
  //   para Resolvidas por engano (05/nov/2026). Limpa a resolução e registra na conversa.
  //   A foto do check-in, removida ao resolver, NÃO volta (regra de 24/out/2026).
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/reabrir", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const cur = rowsOf(await db.execute(sql`SELECT id, kind, status FROM change_requests WHERE id = ${id} LIMIT 1`))[0];
    if (!cur) return res.status(404).json({ error: "Report não encontrado." });
    if ((cur.kind || "solicitacao") !== "report") return res.status(400).json({ error: "Só reports podem voltar para pendentes por aqui." });
    if (cur.status === "pending") return res.status(409).json({ error: "Este report já está em Pendentes." });
    const msg = mkMsg("admin", u, "↩️ Report devolvido para Pendentes (resolvido por engano).", "reopen");
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET status = 'pending', resolved_by = NULL, resolved_by_name = NULL, resolution_note = NULL, resolved_at = NULL,
          messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    res.json(mapRow(updated[0]));
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/cancel — admin: CANCELA/REABRE uma solicitação já
  //   resolvida (efetuadas/parcial/rejeitadas), devolvendo o CARD ao estado normal e
  //   UTILIZÁVEL (deixa de ficar cinza/travado). Registra no histórico. (30/jul/2026)
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/cancel", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const note = (req.body || {}).note ? String((req.body || {}).note).slice(0, 2000) : null;
    const msg = mkMsg("admin", u, note || "Solicitação cancelada — card reabilitado.", "cancel");
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET status = 'cancelled',
          resolved_by = ${u?.id || null}, resolved_by_name = ${userName(u)}, resolved_at = now(),
          messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    if (updated.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    res.json(mapRow(updated[0]));
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/whatsapp — "Envio Whatsapp" do card de REPORT do Inbox.
  //   Monta um recorte do report (cliente, tipo, motivo, observação do vendedor, quem e quando)
  //   e envia pelo WhatsApp da Honest (enviarInterno: cadeia 2630 → 7169 → 1841) SOMENTE para o
  //   número de "DÉBITOS - Inbox de Informações": (62) 99451-1997 — fixo no código.
  //   O envio fica registrado na conversa do card (kind 'whatsapp'),
  //   sem mudar o status do report.
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/whatsapp", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    const cur = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE id = ${id} LIMIT 1`));
    if (cur.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    const row = cur[0];

    // 25/set/2026: destino FIXO no código — o recorte vai SOMENTE para o WhatsApp
    // (62) 99451-1997 ("DÉBITOS - Inbox de Informações"). A chave system_settings
    // 'inbox_whatsapp_destino' deixou de ser lida de propósito, para não haver risco de o
    // envio cair em outro número por configuração.
    const destino = "5562994511997";

    const d: any = row.details || {};
    const extra = String((req.body || {}).extra || "").trim().slice(0, 1000);
    const quando = new Date(row.created_at || Date.now()).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    // Bairro/cidade não ficam em change_requests: vêm do cadastro (cliente ou lead), como na listagem.
    let local = "";
    try {
      const tbl = row.entity_type === "lead" ? sql`leads` : sql`customers`;
      const cid = row.customer_id || row.entity_id;
      const c = rowsOf(await db.execute(sql`SELECT city, neighborhood FROM ${tbl} WHERE id = ${cid} LIMIT 1`));
      local = [c[0]?.neighborhood, c[0]?.city].filter(Boolean).join(" · ");
    } catch {}
    const ehReport = (row.kind || "solicitacao") === "report";
    const resumo = ehReport ? "" : summarizeRequest(Array.isArray(row.types) ? row.types : [], d);
    const linhas: string[] = [];
    linhas.push(ehReport
      ? `📋 *Report do Inbox — ${d.reportLabel || "Registro"}*`
      : `📋 *Solicitação do Inbox*`);
    linhas.push(`*Cliente:* ${row.entity_name || row.entity_id}${local ? " (" + local + ")" : ""}`);
    if (d.motivo) linhas.push(`*Motivo:* ${d.motivo}`);
    if (resumo) linhas.push(`*Pedido:* ${resumo}`);
    if (d.texto) linhas.push(`*Observação do vendedor:*\n${String(d.texto).trim()}`);
    else if (d.outro && !resumo.includes(String(d.outro))) linhas.push(`*Observação:*\n${String(d.outro).trim()}`);
    linhas.push(`*Origem:* ${row.seller_name || row.requested_by_name || "—"} · ${quando}`);
    if (extra) linhas.push(`*Obs. do admin:* ${extra}`);
    linhas.push(`_Integra 2.0 — enviado por ${userName(u)}_`);
    const texto = linhas.join("\n");

    const { enviarInterno } = await import("./envio-texto");
    const r = await enviarInterno(destino, texto);
    if (!r?.success) {
      const { explicaFalha } = await import("./envio-texto");
      console.warn(`[INBOX-WHATSAPP] falhou id=${id} destino=${destino}: ${r?.error}`, r?.tentativas);
      return res.status(502).json({ error: "Não foi possível enviar: " + explicaFalha(r?.error || "", r?.via || destino), tentativas: r?.tentativas });
    }
    const msg = mkMsg("admin", u, `Enviado por WhatsApp para +${destino} (via ${r.via || "Honest"}).`, "whatsapp", { destino, via: r.via || null, messageId: r.messageId || null });
    const updated = rowsOf(await db.execute(sql`
      UPDATE change_requests
      SET messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
      WHERE id = ${id}
      RETURNING *`));
    console.log(`[INBOX-WHATSAPP] id=${id} destino=${destino} via=${r.via} por=${userName(u)}`);
    res.json({ ok: true, destino, via: r.via, request: mapRow(updated[0]) });
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/:id/reply — mensagem no histórico (vendedor ⇄ admin).
  //   body: { text: string, resend?: boolean }
  //   - Qualquer usuário logado pode responder (papel = admin | seller).
  //   - resend=true (retorno do vendedor): REABRE a solicitação para 'pending'
  //     (volta à caixa do admin), preservando toda a conversa.
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/:id/reply", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const u = (req as any).currentUser;
    const id = String(req.params.id);
    let text = String((req.body || {}).text || "").trim();
    const resend = (req.body || {}).resend === true;
    const anexosIn = lerAnexos((req.body || {}).attachments);
    if (anexosIn.erro) return res.status(400).json({ error: anexosIn.erro });
    if (!text && !resend && anexosIn.ok.length === 0) return res.status(400).json({ error: "Escreva uma mensagem." });
    // Só anexo, sem texto: a mensagem leva os nomes (o histórico/WhatsApp leem só o texto).
    if (!text && anexosIn.ok.length > 0) text = "📎 " + anexosIn.ok.map((a) => a.name).join(", ");
    const role: "admin" | "seller" = (u?.role === "admin") ? "admin" : "seller";

    const cur = rowsOf(await db.execute(sql`SELECT * FROM change_requests WHERE id = ${id} LIMIT 1`));
    if (cur.length === 0) return res.status(404).json({ error: "Solicitação não encontrada." });
    const row = cur[0];

    // Reabrir para pending exige que não haja OUTRA pendente para a mesma entidade.
    if (resend && row.status !== "pending") {
      const other = rowsOf(await db.execute(sql`
        SELECT id FROM change_requests
        WHERE entity_type = ${row.entity_type} AND entity_id = ${row.entity_id}
          AND status = 'pending' AND id <> ${id} LIMIT 1`));
      if (other.length > 0) return res.status(409).json({ error: "Já existe outra solicitação pendente para este cadastro." });
    }

    // 🔁 Tréplica do vendedor (18/set/2026): quando o VENDEDOR responde um REPORT que o admin já
    // fechou ("lido"), o card VOLTA para as Pendentes do Inbox com a conversa inteira — o admin
    // precisa ver a resposta. Solicitações resolvidas seguem o fluxo de "resend" (reabrir), que
    // respeita a trava de 1 pendente por cadastro.
    const reabrirReport = role === "seller" && (row.kind || "solicitacao") === "report" && row.status !== "pending" && !resend;

    const msg: any = mkMsg(role, u, text || "Solicitação reenviada para nova análise.", resend ? "resend" : "reply");
    if (anexosIn.ok.length > 0) {
      const salvos: any[] = [];
      for (const a of anexosIn.ok) {
        const ins = rowsOf(await db.execute(sql`
          INSERT INTO change_request_attachments (change_request_id, message_id, name, mime, size, data, created_by)
          VALUES (${id}, ${msg.id}, ${a.name}, ${a.mime}, ${a.size}, ${a.base64}, ${u?.id || null})
          RETURNING id`));
        salvos.push({ id: String(ins[0].id), name: a.name, mime: a.mime, size: a.size });
      }
      msg.attachments = salvos;
    }
    let updated;
    try {
      if (resend || reabrirReport) {
        updated = rowsOf(await db.execute(sql`
          UPDATE change_requests
          SET status = 'pending', resolved_by = NULL, resolved_by_name = NULL,
              resolution_note = NULL, resolved_at = NULL,
              messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
          WHERE id = ${id}
          RETURNING *`));
      } else {
        updated = rowsOf(await db.execute(sql`
          UPDATE change_requests
          SET messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([msg])}::jsonb
          WHERE id = ${id}
          RETURNING *`));
      }
    } catch (e: any) {
      if (String(e?.message || "").includes("ux_cr_pending"))
        return res.status(409).json({ error: "Já existe outra solicitação pendente para este cadastro." });
      throw e;
    }
    res.json(mapRow(updated[0]));
  }));

  // --------------------------------------------------------------------------
  // GET /api/change-requests/anexo/:attId — devolve o anexo (binário) de uma mensagem da
  //   conversa. Qualquer usuário logado (o vendedor vê a réplica no card dele). ?download=1
  //   força o download; sem ele, imagens/PDF abrem no navegador.
  // --------------------------------------------------------------------------
  app.get("/api/change-requests/anexo/:attId", authenticateUser, safe(async (req, res) => {
    await ensureTables();
    const r = rowsOf(await db.execute(sql`SELECT name, mime, data FROM change_request_attachments WHERE id = ${String(req.params.attId)} LIMIT 1`));
    if (r.length === 0) return res.status(404).end();
    const buf = Buffer.from(String(r[0].data || ""), "base64");
    const mime = String(r[0].mime || "application/octet-stream");
    const nome = String(r[0].name || "anexo");
    const inline = !req.query.download && /^(image\/|application\/pdf|audio\/|video\/|text\/plain)/i.test(mime);
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${nome.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(nome)}`);
    res.end(buf);
  }));

  // --------------------------------------------------------------------------
  // POST /api/change-requests/transcribe — Fase 2: transcreve áudio (Whisper) do
  //   campo "Outro". Recebe { audio: dataURL } e devolve { text }.
  // --------------------------------------------------------------------------
  app.post("/api/change-requests/transcribe", authenticateUser, safe(async (req, res) => {
    const src = String((req.body || {}).audio || "");
    if (!src.startsWith("data:")) return res.status(400).json({ error: "áudio inválido" });
    if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "Transcrição indisponível (OPENAI_API_KEY não configurada)." });
    const m = src.match(/^data:([^,]*?);base64,(.*)$/);
    if (!m) return res.status(400).json({ error: "formato de áudio inválido" });
    const mt = m[1];
    // (set/2026) MediaRecorder do Chrome grava "audio/webm;codecs=opus": usa o mime BASE p/ o File.
    const baseMt = (mt.split(";")[0] || "audio/webm").trim();
    const buffer = Buffer.from(m[2], "base64");
    if (!buffer.length) return res.status(400).json({ error: "áudio vazio" });
    const ext = /webm/.test(mt) ? "webm" : /ogg|opus/.test(mt) ? "ogg" : /mpeg|mp3/.test(mt) ? "mp3" : /wav/.test(mt) ? "wav" : /m4a|mp4|aac/.test(mt) ? "m4a" : "webm";
    const mod: any = await import("openai");
    const OpenAI = mod.default || mod.OpenAI || mod;
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const fileArg = typeof mod.toFile === "function"
      ? await mod.toFile(buffer, `audio.${ext}`, { type: baseMt })
      : new File([buffer], `audio.${ext}`, { type: baseMt });
    const resp = await client.audio.transcriptions.create({ file: fileArg, model: "whisper-1", language: "pt" });
    res.json({ text: resp && resp.text ? String(resp.text).trim() : "" });
  }));

  // --------------------------------------------------------------------------
  // GET /api/admin/clientes-reativados — VARREDURA (admin, somente leitura):
  //   clientes que foram INATIVADOS no histórico (customer_change_history:
  //   Ativo -> Não) mas que HOJE estão ATIVOS (reativados pelo sync antigo do Omie,
  //   antes do desvinculo). Serve para reinativar em lote.
  // --------------------------------------------------------------------------
  app.get("/api/admin/clientes-reativados", authenticateUser, requireRole(["admin"]), safe(async (_req, res) => {
    const rows = rowsOf(await db.execute(sql`
      SELECT c.id,
             COALESCE(NULLIF(c.fantasy_name, ''), c.name) AS nome,
             c.cpf, c.cnpj, c.omie_status, c.seller_id,
             MAX(h.created_at) AS ultima_inativacao,
             COUNT(*) AS eventos_inativacao
      FROM customers c
      JOIN customer_change_history h ON h.customer_id = c.id
      WHERE h.field = 'isActive' AND h.new_value = 'Não' AND c.is_active = true
      GROUP BY c.id, nome, c.cpf, c.cnpj, c.omie_status, c.seller_id
      ORDER BY ultima_inativacao DESC`));
    res.json({
      total: rows.length,
      clientes: rows.map((r: any) => ({
        id: r.id, nome: r.nome, cpf: r.cpf, cnpj: r.cnpj,
        omieStatus: r.omie_status, sellerId: r.seller_id,
        ultimaInativacao: r.ultima_inativacao, eventosInativacao: Number(r.eventos_inativacao) || 0,
      })),
    });
  }));

  // --------------------------------------------------------------------------
  // GET /api/admin/order-customer/:customerId — recupera o NOME/DOCUMENTO do
  // cliente preservado em pedidos/recebíveis, mesmo quando o cadastro foi removido
  // (pedidos "Cliente não encontrado"). Fonte: billing_pipeline → receivables.
  // --------------------------------------------------------------------------
  app.get("/api/admin/order-customer/:customerId", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const cid = String(req.params.customerId || "");
    if (!cid) return res.status(400).json({ error: "customerId obrigatório" });
    const existe = rowsOf(await db.execute(sql`SELECT id, COALESCE(NULLIF(fantasy_name,''),name) AS nome, cnpj, cpf, is_active FROM customers WHERE id = ${cid} LIMIT 1`));
    let nome: string | null = null, documento: string | null = null, fonte: string | null = null;
    const bp = rowsOf(await db.execute(sql`SELECT customer_name, customer_document FROM billing_pipeline WHERE customer_id = ${cid} AND customer_name IS NOT NULL ORDER BY created_at DESC LIMIT 1`));
    if (bp.length) { nome = bp[0].customer_name; documento = bp[0].customer_document || null; fonte = "billing_pipeline"; }
    if (!nome) {
      const rc = rowsOf(await db.execute(sql`SELECT customer_name, customer_document FROM receivables WHERE customer_id = ${cid} AND customer_name IS NOT NULL ORDER BY created_at DESC LIMIT 1`));
      if (rc.length) { nome = rc[0].customer_name; documento = rc[0].customer_document || null; fonte = "receivables"; }
    }
    res.json({
      customerId: cid,
      existeNoCadastro: existe.length > 0,
      cadastro: existe.length ? { nome: existe[0].nome, cnpj: existe[0].cnpj, cpf: existe[0].cpf, isActive: existe[0].is_active } : null,
      nomePreservado: nome,
      documentoPreservado: documento,
      fonte,
    });
  }));

  // --------------------------------------------------------------------------
  // Item 1 — Verificações automáticas no Inbox:
  //   (a) cadastros ATIVOS sem vendedor resolvível, sem dia de rota ou sem periodicidade;
  //   (b) ÓRFÃOS: pedido/recebível órfão apontando p/ cliente que não existe mais.
  // Cria change_requests do "Sistema" (dedup pelo índice ux_cr_pending).
  // --------------------------------------------------------------------------
  const SISTEMA = { id: null, firstName: "Sistema", lastName: "", email: "sistema" };
  async function criarVerificacaoSistema(opts: {
    entityId: string; entityName: string | null; sellerId: string | null; sellerName: string | null;
    types: string[]; note: string; customerId: string | null;
  }): Promise<boolean> {
    const jaTem = rowsOf(await db.execute(sql`SELECT 1 FROM change_requests WHERE entity_type='customer' AND entity_id=${opts.entityId} AND status='pending' LIMIT 1`));
    if (jaTem.length) return false;
    const types = (opts.types || []).filter((t) => VALID_TYPES.has(t));
    const details = { outro: opts.note.slice(0, 4000) };
    const seed = mkMsg("admin", SISTEMA, opts.note, "system");
    try {
      await db.execute(sql`
        INSERT INTO change_requests
          (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
           types, details, status, requested_by, requested_by_name, messages)
        VALUES
          ('customer', ${opts.entityId}, ${opts.customerId}, ${opts.entityName}, ${opts.sellerId}, ${opts.sellerName},
           ${JSON.stringify(types.length ? types : ["outro"])}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending',
           NULL, 'Sistema', ${JSON.stringify([seed])}::jsonb)`);
      return true;
    } catch (e: any) {
      if (String(e?.message || "").includes("ux_cr_pending")) return false;
      throw e;
    }
  }

  // ---------------------------------------------------------------------------
  // 📋 CARD ÚNICO DOS CADASTROS ÓRFÃOS — 28/set/2026.
  //   Antes o scan abria um card por cliente órfão e, como o nome quase nunca era recuperado,
  //   o Inbox enchia de "(nome não recuperado)" sem dizer de quem se tratava. Agora existe UM
  //   card do Sistema com a lista completa (nome + id). Ele se mantém atualizado: se a lista
  //   muda, o card é reescrito e ganha uma mensagem na conversa; se não há mais nenhum órfão,
  //   ele se fecha sozinho. Os cards antigos, um por órfão, são recolhidos para Resolvidas.
  // ---------------------------------------------------------------------------
  const ORFAOS_ENTITY_TYPE = "sistema";
  const ORFAOS_ENTITY_ID = "orfaos-consolidado";

  function textoOrfaos(lista: any[]): string {
    const linhas = lista.map((o: any, i: number) => {
      const nome = String(o.nome || "").trim();
      const origens = String(o.origens || "").trim();
      const pista = String(o.pista || "").trim();
      const cabeca = nome || (pista ? `(sem nome) ${pista}` : "(nome não recuperado)");
      return `${i + 1}. ${cabeca} — id ${o.cid}${origens ? ` · ${origens}` : ""}`;
    });
    return [
      `⚠️ Cadastros ÓRFÃOS (${lista.length}): existe pedido, recebível ou visita em aberto, mas o cliente não está mais cadastrado.`,
      `Regularizar cada um (recriar o cadastro ou cancelar/inativar as pendências):`,
      "",
      ...linhas,
    ].join("\n");
  }

  async function upsertCardOrfaos(lista: any[]): Promise<number> {
    // Recolhe os cards antigos (um por órfão) — viraram esta lista única.
    const antigos = rowsOf(await db.execute(sql`
      SELECT id FROM change_requests
       WHERE status = 'pending' AND entity_type = 'customer' AND requested_by_name = 'Sistema'
         AND COALESCE(details->>'outro','') LIKE '%ÓRFÃO%'`));
    if (antigos.length > 0) {
      const aviso = mkMsg("admin", SISTEMA, "Recolhido: os cadastros órfãos passaram a ser listados em um único card do Inbox.", "system");
      for (const a of antigos) {
        await db.execute(sql`
          UPDATE change_requests
             SET status = 'lido', resolved_at = NOW(),
                 messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([aviso])}::jsonb
           WHERE id = ${a.id}`);
      }
    }

    const fingerprint = lista.map((o: any) => String(o.cid)).sort().join(",");
    const atual = rowsOf(await db.execute(sql`
      SELECT id, details FROM change_requests
       WHERE status = 'pending' AND entity_type = ${ORFAOS_ENTITY_TYPE} AND entity_id = ${ORFAOS_ENTITY_ID}
       LIMIT 1`));
    const card = atual[0];

    if (lista.length === 0) {
      if (card) {
        const fim = mkMsg("admin", SISTEMA, "✅ Não há mais cadastros órfãos. Card encerrado automaticamente.", "system");
        await db.execute(sql`
          UPDATE change_requests
             SET status = 'lido', resolved_at = NOW(),
                 messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([fim])}::jsonb
           WHERE id = ${card.id}`);
      }
      return 0;
    }

    const note = textoOrfaos(lista);
    const details = { outro: note, orfaos: lista.map((o: any) => ({ id: o.cid, nome: o.nome || null, origens: o.origens || null, pista: o.pista || null })), fingerprint };
    const nomeCard = `Cadastros órfãos (${lista.length})`;

    if (!card) {
      const seed = mkMsg("admin", SISTEMA, note, "system");
      await db.execute(sql`
        INSERT INTO change_requests
          (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
           types, details, status, requested_by, requested_by_name, messages)
        VALUES
          (${ORFAOS_ENTITY_TYPE}, ${ORFAOS_ENTITY_ID}, NULL, ${nomeCard}, NULL, NULL,
           ${JSON.stringify(["outro"])}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending',
           NULL, 'Sistema', ${JSON.stringify([seed])}::jsonb)`);
      return lista.length;
    }

    if (String((card.details || {}).fingerprint || "") === fingerprint) return 0; // nada mudou
    const att = mkMsg("admin", SISTEMA, `🔄 Lista atualizada.\n\n${note}`, "system");
    await db.execute(sql`
      UPDATE change_requests
         SET entity_name = ${nomeCard}, details = ${JSON.stringify(details)}::jsonb,
             messages = COALESCE(messages, '[]'::jsonb) || ${JSON.stringify([att])}::jsonb
       WHERE id = ${card.id}`);
    return lista.length;
  }

  async function scanInbox(dryRun: boolean, limit: number): Promise<any> {
    await ensureTables();
    const semVendedorSql = sql`NOT EXISTS (SELECT 1 FROM users u WHERE u.id = c.seller_id OR u.omie_vendor_code = c.seller_id OR u.omie_vendor_code = replace(COALESCE(c.seller_id,''),'omie-vendor-',''))`;
    const semDiaSql = sql`(c.weekdays IS NULL OR btrim(c.weekdays::text) IN ('', '[]', 'null', '""'))`;
    const semPerSql = sql`(c.visit_periodicity IS NULL)`;
    // (a) cadastros incompletos
    const incompletos = rowsOf(await db.execute(sql`
      SELECT c.id, COALESCE(NULLIF(c.fantasy_name,''), c.name) AS nome, c.seller_id,
             ${semDiaSql} AS sem_dia, ${semPerSql} AS sem_per, ${semVendedorSql} AS sem_vend,
             (SELECT NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),'') FROM users u
               WHERE u.id = c.seller_id OR u.omie_vendor_code = c.seller_id
                  OR u.omie_vendor_code = replace(COALESCE(c.seller_id,''),'omie-vendor-','') LIMIT 1) AS vendedor
        FROM customers c
       WHERE c.is_active = true AND c.is_lead IS NOT TRUE AND c.is_supplier IS NOT TRUE AND c.is_colaborador IS NOT TRUE
         AND ( ${semDiaSql} OR ${semPerSql} OR ${semVendedorSql} )
         AND NOT EXISTS (SELECT 1 FROM change_requests cr WHERE cr.entity_type='customer' AND cr.entity_id=c.id AND cr.status='pending')
       ORDER BY c.updated_at DESC NULLS LAST
       LIMIT ${limit}`));
    // (b) órfãos: referenciados por pedido bloqueado, sales_card pendente ou recebível em aberto, mas sem cadastro.
    // 28/set/2026 — dois ajustes pedidos pelo Flavio:
    //   1) o nome vinha "(nome não recuperado)" porque só olhávamos billing_pipeline e receivables;
    //      agora varremos todas as tabelas que guardam o nome do cliente junto do customer_id.
    //   2) em vez de um card por órfão (sem nome, inúteis), o Inbox recebe UM ÚNICO card com a
    //      lista completa — ver upsertCardOrfaos() logo abaixo.
    // A lista de tabelas sai do catálogo do próprio banco, não de uma lista fixa: o schema do
    // código anda na frente do banco em produção e uma tabela sem a coluna derrubava o scan
    // inteiro com 'column "customer_name" does not exist'.
    const fontesNome = rowsOf(await db.execute(sql`
      SELECT c1.table_name AS t, (c3.column_name IS NOT NULL) AS tem_del
        FROM information_schema.columns c1
        JOIN information_schema.columns c2
          ON c2.table_schema = c1.table_schema AND c2.table_name = c1.table_name AND c2.column_name = 'customer_id'
        JOIN information_schema.columns c4
          ON c4.table_schema = c1.table_schema AND c4.table_name = c1.table_name AND c4.column_name = 'created_at'
        LEFT JOIN information_schema.columns c3
          ON c3.table_schema = c1.table_schema AND c3.table_name = c1.table_name AND c3.column_name = 'deleted_at'
       WHERE c1.table_schema = 'public' AND c1.column_name = 'customer_name'
       ORDER BY CASE c1.table_name WHEN 'billing_pipeline' THEN 0 WHEN 'receivables' THEN 1 ELSE 2 END, c1.table_name`));
    const nomeOrfao = (tabela: string, temDel: boolean) => sql`
      (SELECT customer_name::text FROM ${sql.raw(`"${tabela}"`)} WHERE customer_id::text = r.customer_id::text
         AND NULLIF(btrim(customer_name),'') IS NOT NULL
         ${temDel ? sql`AND deleted_at IS NULL` : sql``} ORDER BY created_at DESC LIMIT 1)`;
    // Última cartada: o nome que o cadastro tinha antes de sumir, no histórico de alterações.
    const nomeHistorico = sql`
      (SELECT COALESCE(NULLIF(btrim(new_value),''), NULLIF(btrim(old_value),''))
         FROM customer_change_history
        WHERE customer_id::text = r.customer_id::text AND field IN ('name','fantasyName','fantasy_name','razaoSocial')
          AND COALESCE(NULLIF(btrim(new_value),''), NULLIF(btrim(old_value),'')) IS NOT NULL
        ORDER BY created_at DESC LIMIT 1)`;
    const candidatos = [
      ...fontesNome.map((f: any) => nomeOrfao(String(f.t), f.tem_del === true)),
      ...(rowsOf(await db.execute(sql`SELECT to_regclass('public.customer_change_history') AS t`))[0]?.t ? [nomeHistorico] : []),
    ];
    const nomeExpr = candidatos.length === 0 ? sql`NULL::text` : sql`COALESCE(${sql.join(candidatos, sql`, `)})`;
    const orfaos = rowsOf(await db.execute(sql`
      WITH refs AS (
        SELECT customer_id, 'pedido bloqueado' AS origem FROM blocked_orders WHERE status='blocked' AND customer_id IS NOT NULL
        UNION ALL SELECT customer_id, 'visita/card de venda' FROM sales_cards WHERE status IN ('pending','overdue') AND customer_id IS NOT NULL
        UNION ALL SELECT customer_id, 'recebível em aberto' FROM receivables WHERE customer_id IS NOT NULL AND deleted_at IS NULL AND (amount - COALESCE(amount_paid,0)) > 0
      ), agg AS (
        SELECT customer_id, string_agg(DISTINCT origem, ', ' ORDER BY origem) AS origens FROM refs GROUP BY customer_id
      )
      SELECT r.customer_id AS cid, r.origens, ${nomeExpr} AS nome,
             (SELECT NULLIF(btrim(concat_ws(' · ',
                       (SELECT NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)),'') FROM users u WHERE u.id = sc.seller_id),
                       NULLIF(btrim(sc.customer_address),''))), '')
                FROM sales_cards sc WHERE sc.customer_id::text = r.customer_id::text
               ORDER BY sc.created_at DESC LIMIT 1) AS pista
        FROM agg r
       WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = r.customer_id)
         -- 28/set/2026 — LEAD NÃO É ÓRFÃO. A visita a um lead adicionado à mão na Rota do Dia
         -- (sales_cards.source='manual_route_addition') aponta para leads.id, que por definição
         -- não está em customers. Sem esta linha, TODA visita a lead virava um "cadastro órfão"
         -- no Inbox — foi o que gerou os 8 cards "(nome não recuperado)" do Radilton.
         AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.id::text = r.customer_id::text)
       ORDER BY 3 NULLS LAST
       LIMIT ${limit}`));

    let criadosIncompletos = 0, criadosOrfaos = 0;
    if (!dryRun) {
      for (const c of incompletos) {
        const falta: string[] = [];
        const types: string[] = [];
        if (c.sem_vend === true) { falta.push("vendedor"); }
        if (c.sem_dia === true) { falta.push("dia de rota"); types.push("dia_rota"); }
        if (c.sem_per === true) { falta.push("periodicidade"); types.push("periodicidade"); }
        const note = `⚠️ Verificação automática: cadastro incompleto — faltando ${falta.join(", ")}. Revisar e completar.`;
        if (await criarVerificacaoSistema({ entityId: c.id, entityName: c.nome, sellerId: c.seller_id, sellerName: c.vendedor || null, types, note, customerId: c.id })) criadosIncompletos++;
      }
      criadosOrfaos = await upsertCardOrfaos(orfaos);
    }
    return {
      dryRun,
      incompletosEncontrados: incompletos.length,
      orfaosEncontrados: orfaos.length,
      criadosIncompletos, criadosOrfaos,
      amostraIncompletos: incompletos.slice(0, 10).map((c: any) => ({ id: c.id, nome: c.nome, semDia: c.sem_dia, semPer: c.sem_per, semVend: c.sem_vend })),
      amostraOrfaos: orfaos.slice(0, 10).map((o: any) => ({ id: o.cid, nome: o.nome, origens: o.origens, pista: o.pista })),
      // 🔎 Só no dry-run: de onde vieram os cards órfãos (para investigar a causa raiz).
      diagnosticoOrfaos: !dryRun || orfaos.length === 0 ? undefined : rowsOf(await db.execute(sql`
        SELECT sc.customer_id, sc.id AS card_id, sc.status, sc.source, sc.created_at, sc.scheduled_date,
               sc.recurrence_type, sc.is_permanent, sc.operation_type, sc.parent_card_id, sc.duplicated_from_id,
               sc.campaign_id, sc.attribution_kind, sc.customer_address, left(COALESCE(sc.notes,''), 120) AS notes,
               EXISTS (SELECT 1 FROM leads l WHERE l.id::text = sc.customer_id::text) AS era_lead
          FROM sales_cards sc
         WHERE sc.customer_id::text IN (${sql.join(orfaos.map((o: any) => sql`${String(o.cid)}`), sql`, `)})
         ORDER BY sc.created_at
         LIMIT 60`)),
    };
  }

  app.post("/api/admin/inbox-scan", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const dryRun = req.body?.dryRun !== false;
    const limit = Math.min(Math.max(parseInt(String(req.body?.limit || "500"), 10) || 500, 1), 2000);
    res.json({ ok: true, ...(await scanInbox(dryRun, limit)) });
  }));

  // --------------------------------------------------------------------------
  // POST /api/admin/buscar-nome-ids — SOMENTE LEITURA, diagnóstico.
  //   Recebe { ids: [...] } e procura um nome para cada id em TODO o banco: varre o
  //   catálogo atrás de qualquer tabela que tenha uma coluna referenciando o id
  //   (customer_id, lead_id, entity_id, id) e alguma coluna de texto com "name"/"nome"
  //   no nome. Serve para recuperar o nome de cadastros que foram apagados e só
  //   sobraram como id solto em pedidos, visitas e recebíveis.
  // --------------------------------------------------------------------------
  // 🔎 04/nov/2026 — Diagnóstico SÓ LEITURA dos cadastros órfãos: para cada id, o que ainda
  //   está em aberto (cards de visita pendentes, recebíveis em aberto, pedidos bloqueados).
  app.post("/api/admin/orfaos-pendencias", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const ids: string[] = (Array.isArray((req.body || {}).ids) ? req.body.ids : []).map((x: any) => String(x)).filter(Boolean).slice(0, 200);
    if (ids.length === 0) return res.status(400).json({ error: "ids[] obrigatório" });
    const inIds = sql.join(ids.map((x) => sql`${x}`), sql`, `);
    const q = async (s: any) => { try { return rowsOf(await db.execute(s)); } catch (e: any) { return [{ erro: String(e?.message || e).slice(0, 200) }]; } };
    const cards = await q(sql`
      SELECT sc.customer_id::text AS cid, sc.id::text AS card_id, sc.status, sc.scheduled_date, sc.created_at, sc.route_day, sc.source,
             sc.check_in_time, COALESCE(sc.sale_value, 0)::float AS sale_value,
             (SELECT NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),'') FROM users u WHERE u.id = sc.seller_id OR u.omie_vendor_code = replace(COALESCE(sc.seller_id,''),'omie-vendor-','') LIMIT 1) AS vendedor
        FROM sales_cards sc WHERE sc.status IN ('pending','overdue') AND sc.customer_id::text IN (${inIds})
       ORDER BY sc.customer_id, sc.scheduled_date`);
    const receb = await q(sql`
      SELECT customer_id::text AS cid, id::text AS rec_id, amount::float AS valor, COALESCE(amount_paid,0)::float AS pago, due_date
        FROM receivables WHERE deleted_at IS NULL AND (amount - COALESCE(amount_paid,0)) > 0 AND customer_id::text IN (${inIds})`);
    const bloq = await q(sql`SELECT customer_id::text AS cid, id::text AS ped_id, created_at FROM blocked_orders WHERE status='blocked' AND customer_id::text IN (${inIds})`);
    const leadsDel = await q(sql`SELECT id::text AS cid FROM leads WHERE id::text IN (${inIds})`);
    res.json({ ok: true, cards, recebiveis: receb, pedidosBloqueados: bloq, aindaSaoLeads: leadsDel });
  }));

  app.post("/api/admin/buscar-nome-ids", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map((x: any) => String(x || "").trim()).filter(Boolean).slice(0, 200);
    if (ids.length === 0) return res.status(400).json({ error: "Informe ids." });
    const inIds = sql.join(ids.map((id) => sql`${id}`), sql`, `);
    const pares = rowsOf(await db.execute(sql`
      SELECT ref.table_name AS t, ref.column_name AS refcol, nome.column_name AS nomecol
        FROM information_schema.columns ref
        JOIN information_schema.columns nome
          ON nome.table_schema = ref.table_schema AND nome.table_name = ref.table_name
       WHERE ref.table_schema = 'public'
         AND ref.column_name IN ('customer_id','lead_id','entity_id','id')
         AND nome.data_type IN ('text','character varying','character')
         AND (nome.column_name LIKE '%name%' OR nome.column_name LIKE '%nome%')
         AND nome.column_name <> ref.column_name
       ORDER BY ref.table_name, nome.column_name
       LIMIT 400`));
    const achados: Record<string, any[]> = {};
    let consultas = 0;
    for (const p of pares) {
      if (consultas++ > 400) break;
      try {
        const r = rowsOf(await db.execute(sql`
          SELECT DISTINCT ${sql.raw(`"${p.refcol}"`)}::text AS id, ${sql.raw(`"${p.nomecol}"`)}::text AS nome
            FROM ${sql.raw(`"${p.t}"`)}
           WHERE ${sql.raw(`"${p.refcol}"`)}::text IN (${inIds})
             AND NULLIF(btrim(${sql.raw(`"${p.nomecol}"`)}::text),'') IS NOT NULL
           LIMIT 200`));
        for (const row of r) {
          const k = String(row.id);
          if (!achados[k]) achados[k] = [];
          if (!achados[k].some((a: any) => a.nome === row.nome))
            achados[k].push({ nome: row.nome, fonte: `${p.t}.${p.nomecol}` });
        }
      } catch { /* tabela/coluna inacessível — ignora e segue */ }
    }
    res.json({
      ok: true, idsConsultados: ids.length, tabelasVarridas: pares.length,
      comNome: Object.keys(achados).length,
      resultado: ids.map((id) => ({ id, nomes: achados[id] || [] })),
    });
  }));

  // --------------------------------------------------------------------------
  // POST /api/admin/orfao-para-lead — recria como LEAD um cadastro órfão (mesmo id, para
  //   reaproveitar o histórico: prospecções, reports). Coordenada/endereço/vendedor vêm do
  //   último card de visita daquele id. body: { itens: [{ id, nome }], aplicar?: boolean }.
  //   Sem aplicar=true é só simulação (mostra o que seria criado).
  // --------------------------------------------------------------------------
  app.post("/api/admin/orfao-para-lead", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const u = (req as any).currentUser;
    const aplicar = req.body?.aplicar === true;
    const itens: any[] = Array.isArray(req.body?.itens) ? req.body.itens.slice(0, 50) : [];
    const out: any[] = [];
    for (const it of itens) {
      const id = String(it?.id || "").trim();
      const nome = String(it?.nome || "").trim().slice(0, 200);
      if (!id || !nome) { out.push({ id, erro: "id e nome obrigatórios" }); continue; }
      const jaCliente = rowsOf(await db.execute(sql`SELECT 1 FROM customers WHERE id = ${id} LIMIT 1`)).length > 0;
      const jaLead = rowsOf(await db.execute(sql`SELECT 1 FROM leads WHERE id::text = ${id} LIMIT 1`)).length > 0;
      if (jaCliente || jaLead) { out.push({ id, nome, erro: jaCliente ? "já existe como cliente" : "já existe como lead" }); continue; }
      const sc = rowsOf(await db.execute(sql`
        SELECT COALESCE(customer_latitude, check_in_latitude)::float AS lat, COALESCE(customer_longitude, check_in_longitude)::float AS lng,
               customer_address AS endereco, seller_id
          FROM sales_cards WHERE customer_id::text = ${id}
         ORDER BY (customer_latitude IS NOT NULL OR check_in_latitude IS NOT NULL) DESC, created_at DESC LIMIT 1`))[0] || {};
      const lat = Number(sc.lat), lng = Number(sc.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) { out.push({ id, nome, erro: "sem coordenada nos cards — crie o lead pela tela de Leads" }); continue; }
      const vend = sc.seller_id ? rowsOf(await db.execute(sql`
        SELECT id FROM users WHERE id = ${sc.seller_id} OR omie_vendor_code = replace(${sc.seller_id}, 'omie-vendor-', '') LIMIT 1`))[0] : null;
      const plano = { id, nome, lat, lng, endereco: sc.endereco || null, assignedTo: vend?.id || null };
      if (!aplicar) { out.push({ ...plano, simulacao: true }); continue; }
      try {
        await db.execute(sql`
          INSERT INTO leads (id, fantasy_name, latitude, longitude, observation, status, created_by, created_by_name, assigned_to,
                             next_contact_date, original_return_date, created_at, updated_at)
          VALUES (${id}, ${nome}, ${lat.toFixed(6)}, ${lng.toFixed(6)},
                  ${"Recriado a partir de cadastro órfão (" + new Date().toISOString().slice(0, 10) + ")" + (sc.endereco ? " — " + String(sc.endereco).slice(0, 300) : "")},
                  'pending', ${u?.id || "admin"}, ${userName(u)}, ${vend?.id || null},
                  now() + interval '15 days', now() + interval '15 days', now(), now())`);
        out.push({ ...plano, criado: true });
      } catch (e: any) { out.push({ ...plano, erro: String(e?.message || e).slice(0, 300) }); }
    }
    res.json({ ok: true, aplicar, resultado: out });
  }));

  // --------------------------------------------------------------------------
  // POST /api/admin/regularize-orphans — regulariza o PASSIVO de órfãos (cliente
  // inexistente): cancela sales_cards pendentes, rejeita pedidos bloqueados e faz
  // soft-cancel (deleted_at) dos recebíveis em aberto órfãos. dryRun por padrão.
  // Depois disso, só órfãos NOVOS voltam a ser detectados pelo scan do Inbox.
  // --------------------------------------------------------------------------
  app.post("/api/admin/regularize-orphans", authenticateUser, requireRole(["admin"]), safe(async (req, res) => {
    const dryRun = req.body?.dryRun !== false;
    // 28/set/2026 — exclui LEADS: um card de visita a lead aponta para leads.id e não está em
    // customers; sem isso esta rotina cancelaria visitas legítimas da Rota do Dia.
    const naoExiste = (col: string) => sql.raw(
      `NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = ${col})` +
      ` AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.id::text = ${col}::text)`);
    // contagens
    const cCards = rowsOf(await db.execute(sql`SELECT COUNT(*)::int AS n FROM sales_cards sc WHERE sc.status IN ('pending','overdue') AND sc.customer_id IS NOT NULL AND ${naoExiste("sc.customer_id")}`))[0]?.n || 0;
    const cBlocked = rowsOf(await db.execute(sql`SELECT COUNT(*)::int AS n FROM blocked_orders bo WHERE bo.status='blocked' AND bo.customer_id IS NOT NULL AND ${naoExiste("bo.customer_id")}`))[0]?.n || 0;
    const cReceb = rowsOf(await db.execute(sql`SELECT COUNT(*)::int AS n FROM receivables r WHERE r.deleted_at IS NULL AND (r.amount - COALESCE(r.amount_paid,0)) > 0 AND r.customer_id IS NOT NULL AND ${naoExiste("r.customer_id")}`))[0]?.n || 0;
    if (dryRun) return res.json({ ok: true, dryRun: true, salesCards: cCards, pedidosBloqueados: cBlocked, recebiveis: cReceb, total: cCards + cBlocked + cReceb });
    const erros: string[] = [];
    try { await db.execute(sql`UPDATE sales_cards SET status='cancelled', updated_at=now() WHERE status IN ('pending','overdue') AND customer_id IS NOT NULL AND ${naoExiste("sales_cards.customer_id")}`); } catch (e: any) { erros.push("sales_cards: " + (e?.message || e)); }
    // Pedido bloqueado órfão: o enum blocked_order_status não tem "cancelado" — como o cliente não existe, removemos o registro.
    try { await db.execute(sql`DELETE FROM blocked_orders WHERE status='blocked' AND customer_id IS NOT NULL AND ${naoExiste("blocked_orders.customer_id")}`); } catch (e: any) { erros.push("blocked_orders: " + (e?.message || e)); }
    try { await db.execute(sql`UPDATE receivables SET deleted_at=now() WHERE deleted_at IS NULL AND (amount - COALESCE(amount_paid,0)) > 0 AND customer_id IS NOT NULL AND ${naoExiste("receivables.customer_id")}`); } catch (e: any) { erros.push("receivables: " + (e?.message || e)); }
    res.json({ ok: erros.length === 0, dryRun: false, salesCardsCancelados: cCards, pedidosRemovidos: cBlocked, recebiveisSoftCancel: cReceb, total: cCards + cBlocked + cReceb, erros });
  }));

  // GET /api/admin/suppliers-sem-documento — lista os clientes marcados como
  // Fornecedor que estão SEM CNPJ/CPF (não migram por documento). Para revisão.
  app.get("/api/admin/suppliers-sem-documento", authenticateUser, requireRole(["admin"]), safe(async (_req, res) => {
    const rows = rowsOf(await db.execute(sql`
      SELECT id, COALESCE(NULLIF(fantasy_name,''), name) AS nome, cnpj, cpf, city, phone, seller_id
        FROM customers
       WHERE is_supplier = true
         AND COALESCE(NULLIF(regexp_replace(COALESCE(cnpj,''),'[^0-9]','','g'),''),
                      NULLIF(regexp_replace(COALESCE(cpf,''),'[^0-9]','','g'),'')) IS NULL
       ORDER BY nome`));
    res.json({ total: rows.length, clientes: rows });
  }));

  // Job periódico. No BOOT roda só em dry-run (apenas conta/loga, não cria) para
  // não inundar o Inbox num deploy; a criação real acontece a cada 6h e no endpoint manual.
  const rodarScan = (dry: boolean) => { scanInbox(dry, 1000).then((r) => console.log(`[inbox-scan] dry=${dry} incompletos=${r.incompletosEncontrados} orfaos=${r.orfaosEncontrados} criados=${r.criadosIncompletos}+${r.criadosOrfaos}`)).catch((e) => console.error("[inbox-scan] erro:", e?.message)); };
  setTimeout(() => rodarScan(true), 60_000);
  setInterval(() => rodarScan(false), 6 * 60 * 60 * 1000);
}
