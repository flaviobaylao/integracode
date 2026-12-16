// Conexao direta por QR code (como o WhatsApp Web) para os numeros 2630 e 7169 — opcao (b)
// do plano "WhatsApp direto no Integra", aprovada pelo Flavio em 11/12/2026.
//
// ENTRADA (12/12/2026): o Integra entra como mais um aparelho conectado ao numero. Toda
// mensagem RECEBIDA de cliente entra no chat por aqui (mesmo caminho do webhook, com a IA).
// Enquanto o numero esta conectado, o webhook do Umbler ignora a mensagem do cliente desse
// numero — uma mensagem, uma entrada, uma resposta. As respostas continuam saindo pelo Umbler.
// Tudo continua guardado em wa_qr_eventos.
//
// A sessao fica no banco (wa_qr_auth), porque o disco do Railway se perde a cada deploy.
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";
import { randomBytes } from "crypto";

// Segredo do processo para a entrega interna ao webhook do chat (ninguem de fora tem).
const SEGREDO = randomBytes(24).toString("hex");
export function segredoQr() { return SEGREDO; }

// Este numero (como o Umbler escreve) esta conectado por QR agora? Entao a mensagem do
// cliente entra pelo QR e o Umbler nao deve entrega-la de novo.
export function qrDonoDoCanal(fone: any): boolean {
  const d = String(fone || "").replace(/\D/g, "");
  if (d.length < 8) return false;
  for (const s of Array.from(sessoes.values())) {
    if (s.estado === "conectado" && s.numero && String(s.numero).slice(-8) === d.slice(-8)) return true;
  }
  return false;
}

type Estado = "desconectado" | "conectando" | "aguardando_qr" | "conectado" | "erro";
interface Sessao { sock: any; estado: Estado; qr: string | null; qrEm: number; erro: string | null; numero: string | null; tentativas: number; parar: boolean }
const sessoes = new Map<string, Sessao>();
// 14/12/2026: 6422 (Leticia) e 8875 (Gilmar) — numeros exclusivos de vendedor (ver canal-exclusivo.ts).
const NOMES = ["7169", "2630", "6422", "8875", "9505"]; // 16/12: 9505 = Carlos T (exclusivo) // ordem: 7169 primeiro (menos movimento)

let tabelas: Promise<void> | null = null;
function garantirTabelas() {
  if (!tabelas) tabelas = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_auth (sessao varchar NOT NULL, chave varchar NOT NULL, valor text NOT NULL, PRIMARY KEY (sessao, chave))`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_eventos (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      sessao varchar NOT NULL, tipo varchar NOT NULL, wamid varchar, remoto varchar, de_mim boolean,
      corpo jsonb, created_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS wa_qr_eventos_s ON wa_qr_eventos (sessao, created_at)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_config (sessao varchar PRIMARY KEY, ativo boolean NOT NULL DEFAULT false)`);
  })().catch((e) => { tabelas = null; throw e; });
  return tabelas;
}

// Estado de autenticacao do Baileys guardado no Postgres.
async function authNoBanco(sessao: string) {
  const { BufferJSON, initAuthCreds, proto } = await import("baileys");
  const ler = async (chave: string) => {
    const r: any = await db.execute(sql`SELECT valor FROM wa_qr_auth WHERE sessao = ${sessao} AND chave = ${chave}`);
    const v = r?.rows?.[0]?.valor; return v ? JSON.parse(v, BufferJSON.reviver) : null;
  };
  const gravar = async (chave: string, valor: any) => {
    if (valor == null) { await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao} AND chave = ${chave}`); return; }
    const txt = JSON.stringify(valor, BufferJSON.replacer);
    await db.execute(sql`INSERT INTO wa_qr_auth (sessao, chave, valor) VALUES (${sessao}, ${chave}, ${txt})
      ON CONFLICT (sessao, chave) DO UPDATE SET valor = EXCLUDED.valor`);
  };
  const creds = (await ler("creds")) || initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (tipo: string, ids: string[]) => {
          const out: Record<string, any> = {};
          for (const id of ids) {
            let v = await ler(`${tipo}-${id}`);
            if (tipo === "app-state-sync-key" && v) v = (proto as any).Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }
          return out;
        },
        set: async (dados: Record<string, Record<string, any>>) => {
          for (const tipo of Object.keys(dados)) for (const id of Object.keys(dados[tipo])) await gravar(`${tipo}-${id}`, dados[tipo][id]);
        },
      },
    },
    salvarCreds: () => gravar("creds", creds),
  };
}

async function registrar(sessao: string, tipo: string, m: any) {
  try {
    await db.execute(sql`INSERT INTO wa_qr_eventos (sessao, tipo, wamid, remoto, de_mim, corpo)
      VALUES (${sessao}, ${tipo}, ${m?.key?.id || null}, ${m?.key?.remoteJid || null}, ${!!m?.key?.fromMe}, ${JSON.stringify(m ?? {})}::jsonb)`);
  } catch (e: any) { console.error("[WA-QR] evento:", e?.message || e); }
}

async function conectar(sessao: string) {
  await garantirTabelas();
  const atual = sessoes.get(sessao);
  if (atual?.sock && (atual.estado === "conectado" || atual.estado === "conectando" || atual.estado === "aguardando_qr")) return atual;
  const s: Sessao = atual || { sock: null, estado: "conectando", qr: null, qrEm: 0, erro: null, numero: null, tentativas: 0, parar: false };
  s.estado = "conectando"; s.erro = null; s.parar = false;
  sessoes.set(sessao, s);
  try {
    const baileys: any = await import("baileys");
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const { DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;
    const pino = (await import("pino")).default;
    const { state, salvarCreds } = await authNoBanco(sessao);
    let version: any;
    try { version = (await fetchLatestBaileysVersion()).version; } catch { }
    const sock = makeWASocket({
      auth: state, version, printQRInTerminal: false,
      browser: Browsers ? Browsers.ubuntu("Integra Honest") : ["Integra Honest", "Chrome", "1.0"],
      logger: pino({ level: "silent" }), markOnlineOnConnect: false, syncFullHistory: false,
    });
    s.sock = sock;
    sock.ev.on("creds.update", () => { salvarCreds().catch(() => {}); });
    sock.ev.on("connection.update", async (u: any) => {
      if (u.qr) {
        const QR = (await import("qrcode")).default as any;
        s.qr = await QR.toDataURL(u.qr, { margin: 1, width: 300 }); s.qrEm = Date.now(); s.estado = "aguardando_qr";
      }
      if (u.connection === "open") {
        s.estado = "conectado"; s.qr = null; s.tentativas = 0; s.erro = null;
        s.numero = String(sock.user?.id || "").split(":")[0].split("@")[0] || null;
        // Celular errado no QR (ex.: escaneou o 7169 na vaga do 6422): desfaz na hora — senao
        // as conversas de um numero entrariam como se fossem do outro.
        if (s.numero && !String(s.numero).endsWith(sessao)) {
          const lido = s.numero;
          console.error(`[WA-QR] ${sessao}: escaneado com o numero errado (${lido}) — desconectando`);
          s.parar = true;
          try { await sock.logout(); } catch { }
          await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao}`).catch(() => {});
          await db.execute(sql`UPDATE wa_qr_config SET ativo = false WHERE sessao = ${sessao}`).catch(() => {});
          s.sock = null; s.numero = null; s.estado = "erro";
          s.erro = `O QR foi lido pelo WhatsApp do número ${lido}, não do final ${sessao}. Leia com o celular certo.`;
          return;
        }
        await db.execute(sql`INSERT INTO wa_qr_config (sessao, ativo) VALUES (${sessao}, true) ON CONFLICT (sessao) DO UPDATE SET ativo = true`).catch(() => {});
        console.log(`[WA-QR] ${sessao} conectado (${s.numero})`);
      }
      if (u.connection === "close") {
        const codigo = (u.lastDisconnect?.error as any)?.output?.statusCode;
        s.sock = null; s.qr = null;
        if (codigo === DisconnectReason.loggedOut) {
          // Saiu pelo celular (Aparelhos conectados > sair): apaga a sessao, precisa de QR novo.
          s.estado = s.estado === "erro" && String(s.erro || "").startsWith("O QR foi lido") ? "erro" : "desconectado";
          if (s.estado !== "erro") s.erro = "Sessão encerrada pelo celular";
          await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao}`).catch(() => {});
          await db.execute(sql`UPDATE wa_qr_config SET ativo = false WHERE sessao = ${sessao}`).catch(() => {});
          return;
        }
        if (s.parar) { s.estado = "desconectado"; return; }
        s.tentativas++;
        s.estado = "conectando"; s.erro = `Conexão caiu (código ${codigo ?? "?"}); reconectando`;
        const espera = Math.min(60000, 2000 * 2 ** Math.min(s.tentativas, 5));
        setTimeout(() => { if (!s.parar) conectar(sessao).catch(() => {}); }, espera);
      }
    });
    sock.ev.on("messages.upsert", async (ev: any) => {
      for (const m of ev.messages || []) {
        if (m?.key?.remoteJid === "status@broadcast") continue;
        await registrar(sessao, m.key?.fromMe ? "enviada" : "recebida", m);
        // So o que acabou de chegar (nao historico antigo reenviado na reconexao).
        const ts = segundos(m.messageTimestamp);
        if (ts && Date.now() / 1000 - ts > 10 * 60) continue;
        if (!m?.key?.fromMe) {
          entregarAoChat(sessao, m).catch((e) => console.error("[WA-QR] entrada:", e?.message || e));
        } else if (m?.key?.id && !_envios.has(String(m.key.id))) {
          // Enviada pelo celular (ou pelo Umbler) por uma pessoa — nao pelo Integra.
          entregarAoChat(sessao, m, true).catch((e) => console.error("[WA-QR] celular:", e?.message || e));
        }
      }
    });
    sock.ev.on("messages.update", async (ups: any[]) => {
      for (const u of ups || []) if (u?.update?.status !== undefined) {
        await registrar(sessao, "status", u);
        if (u?.key?.fromMe && u?.key?.id) await aplicarVisto(String(u.key.id), Number(u.update.status));
      }
    });
  } catch (e: any) {
    s.estado = "erro"; s.erro = e?.message || String(e);
    console.error(`[WA-QR] ${sessao}:`, s.erro);
  }
  return s;
}

// ---------- SAIDA pelo QR (12/12/2026) ----------
// Mensagem para cliente que sairia pelo Umbler no 2630/7169 sai direto pelo numero conectado.
// null = este numero nao esta conectado aqui (quem chamou segue pelo Umbler).
// Desligar sem deploy: system_settings wa_qr_saida = 'off'.
const _jids = new Map<string, { jid: string; em: number }>();
let _saidaCache: { em: number; on: boolean } | null = null;
async function saidaLigada(): Promise<boolean> {
  if (_saidaCache && Date.now() - _saidaCache.em < 30000) return _saidaCache.on;
  let on = true;
  try { const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_qr_saida' LIMIT 1`); if (String(r.rows?.[0]?.value || '') === 'off') on = false; } catch { }
  _saidaCache = { em: Date.now(), on };
  return on;
}
// Sessoes QR no ar agora (nomes: "7169", "6422"...). Usado pelo "Trocar numero" (16/12/2026).
export function sessoesConectadas(): string[] {
  return Array.from(sessoes.entries()).filter(([, s]) => s.estado === "conectado" && !!s.sock).map(([n]) => n);
}
function sessaoDoNumero(fone: any): [string, Sessao] | null {
  const d = String(fone || "").replace(/\D/g, "");
  if (d.length < 8) return null;
  for (const [nome, s] of Array.from(sessoes.entries())) {
    if (s.estado === "conectado" && s.sock && s.numero && String(s.numero).slice(-8) === d.slice(-8)) return [nome, s];
  }
  return null;
}
// Uma mensagem por vez por numero, com 1 a 2,5 s entre elas: envios em lote (avisos,
// cobrancas) nao saem em rajada — rajada e o que faz o WhatsApp bloquear numero.
const _filaEnvio = new Map<string, Promise<any>>();
export async function enviarPeloQr(from: any, to: string, c: { texto?: string; url?: string; legenda?: string }): Promise<{ success: boolean; messageId?: string; error?: string } | null> {
  const achada = sessaoDoNumero(from);
  if (!achada || !(await saidaLigada())) return null;
  const nome = achada[0];
  const anterior = _filaEnvio.get(nome) || Promise.resolve();
  const atual = anterior.catch(() => {}).then(async () => {
    const r = await _enviarPeloQr(from, to, c);
    await new Promise((ok) => setTimeout(ok, 1000 + Math.random() * 1500));
    return r;
  });
  _filaEnvio.set(nome, atual);
  return atual;
}
// Formatacao do WhatsApp: *negrito*, _italico_, ~riscado~. A IA escreve em Markdown
// (**negrito**, ~~riscado~~, # titulo); o Umbler convertia, aqui convertemos nos.
export function paraWhatsapp(t?: string): string | undefined {
  if (!t) return t;
  return String(t)
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/~~(.+?)~~/g, "~$1~")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*");
}
async function _enviarPeloQr(from: any, to: string, c0: { texto?: string; url?: string; legenda?: string }): Promise<{ success: boolean; messageId?: string; error?: string } | null> {
  const c = { ...c0, texto: paraWhatsapp(c0.texto), legenda: paraWhatsapp(c0.legenda) };
  const achada = sessaoDoNumero(from);
  if (!achada) return null;
  const [nome, s] = achada;
  const destino = String(to || "").replace(/\D/g, "");
  if (!destino) return { success: false, error: "Telefone do cliente vazio" };
  try {
    let jid = _jids.get(destino);
    if (!jid || Date.now() - jid.em > 24 * 3600e3) {
      const r: any[] = await s.sock.onWhatsApp(destino);
      const ok = (r || []).find((x: any) => x?.exists);
      if (!ok?.jid) return { success: false, error: "numero_sem_whatsapp" };
      jid = { jid: ok.jid, em: Date.now() };
      _jids.set(destino, jid);
    }
    let conteudoMsg: any;
    if (c.url) {
      let url = c.url;
      if (url.startsWith("/")) url = `http://127.0.0.1:${process.env.PORT || "8080"}${url}`;
      let buf: Buffer; let mime = "";
      if (url.startsWith("data:")) {
        const m = url.match(/^data:([^;]+);base64,(.*)$/); if (!m) return { success: false, error: "midia_invalida" };
        mime = m[1]; buf = Buffer.from(m[2], "base64");
      } else {
        const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
        if (!r.ok) return { success: false, error: `midia HTTP ${r.status}` };
        mime = (r.headers.get("content-type") || "").split(";")[0];
        buf = Buffer.from(await r.arrayBuffer());
      }
      const nomeArq = decodeURIComponent(String(url.split("?")[0].split("/").pop() || "arquivo"));
      if (/^image\//.test(mime) && !/svg/.test(mime)) conteudoMsg = { image: buf, caption: c.legenda || undefined, mimetype: mime };
      else if (/^video\//.test(mime)) conteudoMsg = { video: buf, caption: c.legenda || undefined, mimetype: mime };
      else if (/^audio\//.test(mime)) conteudoMsg = { audio: buf, mimetype: /ogg|opus/.test(mime) ? "audio/ogg; codecs=opus" : mime, ptt: /ogg|opus/.test(mime) };
      else conteudoMsg = { document: buf, mimetype: mime || "application/octet-stream", fileName: nomeArq, caption: c.legenda || undefined };
    } else {
      if (!c.texto) return { success: false, error: "mensagem vazia" };
      conteudoMsg = { text: c.texto };
    }
    // O id e reservado ANTES do envio: o WhatsApp devolve a propria mensagem enviada e ela
    // nao pode ser confundida com uma resposta dada pelo celular.
    const baileys: any = await import("baileys");
    const novoId = () => (baileys.generateMessageIDV2 ? baileys.generateMessageIDV2(s.sock.user?.id) : baileys.generateMessageID());
    const mid = novoId();
    lembrarEnvio(mid, destino, c.texto || c.legenda || "");
    const enviada: any = await s.sock.sendMessage(jid.jid, conteudoMsg, { messageId: mid });
    if (enviada?.key?.id && enviada.key.id !== mid) lembrarEnvio(enviada.key.id, destino, c.texto || c.legenda || "");
    // Audio com legenda: a legenda vai em seguida como texto.
    if (c.url && conteudoMsg.audio && c.legenda) { const mid2 = novoId(); lembrarEnvio(mid2, destino, c.legenda); await s.sock.sendMessage(jid.jid, { text: c.legenda }, { messageId: mid2 }); }
    console.log(`[WA-QR] enviada por ${nome} para ${destino}`);
    return { success: true, messageId: enviada?.key?.id ? `qr-${enviada.key.id}` : undefined };
  } catch (e: any) {
    console.error(`[WA-QR] envio ${nome}:`, e?.message || e);
    return { success: false, error: "QR: " + (e?.message || String(e)) };
  }
}

// Apagar para todos / editar uma mensagem que o Integra enviou por este numero (QR).
// O WhatsApp aceita isso por pouco tempo; a regra do Integra limita a 3 minutos.
export async function alterarPeloQr(from: any, to: string, idQr: string, acao: "apagar" | "editar", texto?: string): Promise<{ success: boolean; error?: string }> {
  const achada = sessaoDoNumero(from);
  if (!achada) return { success: false, error: "O número desta conversa não está conectado agora." };
  const [nome, s] = achada;
  const destino = String(to || "").replace(/\D/g, "");
  const id = String(idQr || "").replace(/^qr-/, "");
  if (!destino || !id) return { success: false, error: "Mensagem sem identificação no WhatsApp." };
  try {
    let jid = _jids.get(destino);
    if (!jid || Date.now() - jid.em > 24 * 3600e3) {
      const r: any[] = await s.sock.onWhatsApp(destino);
      const ok = (r || []).find((x: any) => x?.exists);
      if (!ok?.jid) return { success: false, error: "numero_sem_whatsapp" };
      jid = { jid: ok.jid, em: Date.now() };
      _jids.set(destino, jid);
    }
    const key = { remoteJid: jid.jid, fromMe: true, id };
    const conteudoMsg: any = acao === "apagar" ? { delete: key } : { text: paraWhatsapp(texto) || "", edit: key };
    const r: any = await s.sock.sendMessage(jid.jid, conteudoMsg);
    if (r?.key?.id) lembrarEnvio(String(r.key.id), destino, acao === "editar" ? String(texto || "") : "");
    console.log(`[WA-QR] mensagem ${acao === "apagar" ? "apagada" : "editada"} por ${nome} para ${destino}`);
    return { success: true };
  } catch (e: any) {
    console.error(`[WA-QR] ${acao} ${nome}:`, e?.message || e);
    return { success: false, error: "QR: " + (e?.message || String(e)) };
  }
}

// Vistos (entregue/lido) das mensagens enviadas pelo QR -> chat_messages.ack.
// WhatsApp: 2 = servidor, 3 = entregue, 4 = lido, 5 = ouvido. Chat: 1 enviado, 2 entregue, 3 lido.
const _envios = new Map<string, { destino: string; texto: string; em: number }>();
function lembrarEnvio(id: string, destino: string, texto: string) {
  _envios.set(id, { destino, texto, em: Date.now() });
  if (_envios.size > 3000) { const lim = Date.now() - 6 * 3600e3; for (const [k, v] of Array.from(_envios)) if (v.em < lim) _envios.delete(k); }
}
async function aplicarVisto(id: string, status: number) {
  const ack = status >= 4 ? 3 : status === 3 ? 2 : status === 2 ? 1 : 0;
  if (!ack) return;
  // 1) Pelo id da mensagem: respostas dadas pelo celular/Umbler (gravadas com external_id
  //    'qr-<id>') e envios do Integra que guardaram o id na entrega.
  try {
    const r: any = await db.execute(sql`UPDATE chat_messages SET ack = GREATEST(coalesce(ack, 0), ${ack})
      WHERE (external_id = ${'qr-' + id} OR (metadata->'delivery'->>'messageId') = ${'qr-' + id})
        AND created_at > now() - interval '3 days' RETURNING id`);
    if (r.rows?.length) return;
  } catch (x: any) { console.error("[WA-QR] visto por id:", x?.message || x); }
  const e = _envios.get(id);
  if (!e) return;
  try {
    await db.execute(sql`UPDATE chat_messages SET ack = GREATEST(coalesce(ack, 0), ${ack}) WHERE id = (
      SELECT m.id FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
      WHERE right(regexp_replace(coalesce(c.customer_phone, ''), '[^0-9]', '', 'g'), 8) = right(${e.destino}, 8)
        AND m.sender_type <> 'customer' AND m.created_at > now() - interval '6 hours'
        AND (${e.texto} = '' OR m.content = ${e.texto})
      ORDER BY m.created_at DESC LIMIT 1)`);
  } catch (x: any) { console.error("[WA-QR] visto:", x?.message || x); }
}

function segundos(t: any): number {
  if (t == null) return 0;
  if (typeof t === "number") return t;
  if (typeof t?.toNumber === "function") return t.toNumber();
  if (typeof t === "object" && "low" in t) return Number(t.low) >>> 0;
  return Number(t) || 0;
}

// Desembrulha mensagem temporaria / visualizacao unica / documento com legenda.
function conteudo(msg: any): any {
  let c = msg || {};
  for (let i = 0; i < 4; i++) {
    const inner = c.ephemeralMessage?.message || c.viewOnceMessage?.message || c.viewOnceMessageV2?.message
      || c.viewOnceMessageV2Extension?.message || c.documentWithCaptionMessage?.message;
    if (!inner) break;
    c = inner;
  }
  return c;
}

// Monta a mensagem no formato que o webhook do chat ja entende e entrega a ele.
async function entregarAoChat(sessao: string, m: any, deMim = false) {
  const s = sessoes.get(sessao);
  const key = m?.key || {};
  let jid = String(key.remoteJid || "");
  if (!jid || jid.endsWith("@g.us") || jid.endsWith("@newsletter") || jid.endsWith("@broadcast")) return;
  if (jid.endsWith("@lid")) jid = String(key.remoteJidAlt || key.senderPn || key.participantPn || "");
  const fone = jid.split("@")[0].split(":")[0].replace(/\D/g, "");
  if (!fone || !key.id) return;
  const c = conteudo(m.message);
  // Apagada no WhatsApp (pelo cliente ou pelo celular): a mensagem FICA no chat; so marcamos.
  if (c?.protocolMessage && (c.protocolMessage.type === 0 || c.protocolMessage.type === "REVOKE") && c.protocolMessage.key?.id) {
    try {
      await db.execute(sql`UPDATE chat_messages SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('apagadaNoWhatsapp', true, 'apagadaNoWhatsappEm', now()::text, 'apagadaPor', ${deMim ? "celular" : "cliente"}::text)
        WHERE external_id = ${"qr-" + String(c.protocolMessage.key.id)}`);
    } catch (e: any) { console.error("[WA-QR] marcar apagada:", e?.message || e); }
    return;
  }
  if (!c || c.protocolMessage || c.reactionMessage || c.senderKeyDistributionMessage && Object.keys(c).length === 1 || c.pollUpdateMessage) return;

  let message: any = null; let base64: string | undefined; let mimetype: string | undefined;
  const texto = c.conversation || c.extendedTextMessage?.text
    || c.buttonsResponseMessage?.selectedDisplayText || c.listResponseMessage?.title
    || c.templateButtonReplyMessage?.selectedDisplayText || c.interactiveResponseMessage?.body?.text;
  const midia = c.imageMessage ? "imageMessage" : c.audioMessage ? "audioMessage" : c.videoMessage ? "videoMessage"
    : c.documentMessage ? "documentMessage" : c.stickerMessage ? "stickerMessage" : null;
  if (texto) message = { conversation: String(texto) };
  else if (c.locationMessage || c.liveLocationMessage) {
    const l = c.locationMessage || c.liveLocationMessage;
    message = { conversation: `📍 Localização: https://maps.google.com/?q=${l.degreesLatitude},${l.degreesLongitude}${l.name ? " (" + l.name + ")" : ""}` };
  } else if (c.contactMessage || c.contactsArrayMessage) {
    const nomes = c.contactMessage ? [c.contactMessage.displayName] : (c.contactsArrayMessage.contacts || []).map((x: any) => x.displayName);
    message = { conversation: `👤 Contato: ${nomes.filter(Boolean).join(", ") || "(sem nome)"}` };
  } else if (midia) {
    const info = c[midia] || {};
    mimetype = String(info.mimetype || (midia === "stickerMessage" ? "image/webp" : "application/octet-stream")).split(";")[0];
    const tamanho = Number(info.fileLength?.toNumber?.() ?? info.fileLength ?? 0);
    const tipo = midia === "stickerMessage" ? "imageMessage" : midia;
    if (tamanho > 15 * 1024 * 1024) {
      message = { conversation: `[${tipo === "videoMessage" ? "Vídeo" : "Arquivo"} grande (${Math.round(tamanho / 1048576)} MB) — veja no celular]` };
    } else {
      try {
        const baileys: any = await import("baileys");
        const pino = (await import("pino")).default;
        const buf: Buffer = await baileys.downloadMediaMessage(m, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: s?.sock?.updateMediaMessage });
        base64 = Buffer.from(buf).toString("base64");
        message = { [tipo]: { mimetype, caption: info.caption || undefined, fileName: info.fileName || undefined } };
      } catch (e: any) {
        console.error("[WA-QR] baixar mídia:", e?.message || e);
        message = { conversation: `[${tipo.replace("Message", "")} recebido — não foi possível baixar, veja no celular]` };
        base64 = undefined;
      }
    }
  } else {
    return; // tipo que o chat nao mostra (enquete, chamada etc.) — fica so no registro
  }

  const corpo = {
    __qr: { sessao, numero: s?.numero || null, humano: deMim },
    data: {
      key: { remoteJid: `${fone}@s.whatsapp.net`, fromMe: deMim, id: `qr-${key.id}` },
      message, pushName: m.pushName || undefined,
      messageTimestamp: segundos(m.messageTimestamp) || Math.floor(Date.now() / 1000),
      ...(base64 ? { base64, mimetype } : {}),
    },
  };
  const porta = process.env.PORT || "8080";
  let ultimoErro = "";
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      const r = await fetch(`http://127.0.0.1:${porta}/api/chat/webhook/messages`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-integra-qr": SEGREDO },
        body: JSON.stringify(corpo), signal: AbortSignal.timeout(90000),
      });
      if (r.ok) return;
      ultimoErro = `HTTP ${r.status}`;
    } catch (e: any) { ultimoErro = e?.message || String(e); }
    await new Promise((ok) => setTimeout(ok, 3000 * (tentativa + 1)));
  }
  await registrar(sessao, "falha_entrada", { key, erro: ultimoErro });
}

async function desconectar(sessao: string, sair: boolean) {
  const s = sessoes.get(sessao);
  if (s) s.parar = true;
  try {
    if (sair && s?.sock) await s.sock.logout();
    else s?.sock?.end?.(undefined);
  } catch { }
  if (sair) await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao}`).catch(() => {});
  await db.execute(sql`UPDATE wa_qr_config SET ativo = false WHERE sessao = ${sessao}`).catch(() => {});
  if (s) { s.sock = null; s.estado = "desconectado"; s.qr = null; }
}

// Numero exclusivo (6422 Leticia, 8875 Gilmar): o DONO pode gerar o QR e desconectar o DELE,
// e so ve o dele na tela de Conexoes (regra do Flavio, 15/12/2026). Admin ve e mexe em todos.
async function sessoesDoUsuario(req: Request): Promise<string[] | null> {
  const u = (req as any).currentUser;
  if (u?.role === "admin") return NOMES;
  try {
    const { numerosDoUsuario } = await import("./canal-exclusivo");
    // So o DONO: admin/adm/coord livres no chat nao ganham a tela de conexoes por isso.
    const meus = (await numerosDoUsuario(u?.id, null)).map((x) => x.canal).filter((c) => NOMES.includes(c));
    return meus.length ? meus : null;
  } catch { return null; }
}
async function podeSessao(req: Request, res: Response, nome: string): Promise<boolean> {
  const lista = await sessoesDoUsuario(req);
  if (lista && lista.includes(nome)) return true;
  res.status(403).json({ error: lista ? `Você só pode conectar o seu número (final ${lista.join(", ")}).` : "Só admin" });
  return false;
}

function soAdmin(req: Request, res: Response) {
  const u = (req as any).currentUser;
  if (u?.role !== "admin") { res.status(403).json({ error: "Só admin" }); return false; }
  return true;
}

export function registerWaQr(app: Express) {
  // Religa sozinho as sessoes que estavam conectadas antes do deploy/reinicio.
  setTimeout(async () => {
    try {
      await garantirTabelas();
      // Vistos que chegaram antes desta versao (ficam em wa_qr_eventos): aplica de novo.
      try {
        const ev: any = await db.execute(sql`SELECT corpo FROM wa_qr_eventos WHERE tipo = 'status' AND created_at > now() - interval '2 days' ORDER BY created_at`);
        for (const x of ev.rows || []) {
          const u = x.corpo || {};
          if (u?.key?.fromMe && u?.key?.id && u?.update?.status !== undefined) await aplicarVisto(String(u.key.id), Number(u.update.status));
        }
      } catch (x: any) { console.error("[WA-QR] vistos antigos:", x?.message || x); }
      // Conversas gravadas com o numero sem o 9 (primeira versao da entrada pelo QR).
      await db.execute(sql`UPDATE chat_conversations SET channel_phone = '5562993227169' WHERE channel_phone = '556293227169'`).catch(() => {});
      await db.execute(sql`UPDATE chat_conversations SET channel_phone = '5562992682630' WHERE channel_phone = '556292682630'`).catch(() => {});
      const r: any = await db.execute(sql`SELECT sessao FROM wa_qr_config WHERE ativo = true`);
      for (const x of r?.rows || []) if (NOMES.includes(x.sessao)) conectar(x.sessao).catch(() => {});
    } catch (e: any) { console.error("[WA-QR] religar:", e?.message || e); }
  }, 15000);

  // VIGIA DAS CONEXOES (teste de 14/12: o 2630 caiu as 16h02 e ninguem soube ate as 20h40).
  // Numero que teve movimento nas ultimas 24 h e esta fora ha mais de 10 min -> avisa o gestor
  // por WhatsApp (saindo por um numero que esteja no ar), no maximo 1 vez a cada 3 h por numero.
  const foraDesde = new Map<string, number>();
  setInterval(async () => {
    try {
      const agora = Date.now();
      const uso: any = await db.execute(sql`SELECT sessao, max(created_at) AS ult FROM wa_qr_eventos
        WHERE created_at > now() - interval '24 hours' GROUP BY sessao`);
      const ultimo: Record<string, string> = Object.fromEntries((uso.rows || []).map((x: any) => [String(x.sessao), String(x.ult)]));
      for (const nome of NOMES) {
        const st = sessoes.get(nome)?.estado || "desconectado";
        if (st === "conectado") { foraDesde.delete(nome); continue; }
        if (!ultimo[nome]) continue; // numero sem uso: nao incomoda
        if (!foraDesde.has(nome)) foraDesde.set(nome, agora);
        if (agora - (foraDesde.get(nome) || agora) < 10 * 60 * 1000) continue;
        const chave = "wa_qr_alerta:" + nome;
        const v: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${chave} LIMIT 1`);
        const t = v.rows?.[0]?.value ? new Date(String(v.rows[0].value)).getTime() : 0;
        if (t && agora - t < 3 * 3600 * 1000) continue;
        await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${chave}, ${new Date().toISOString()}, 'wa-qr')
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
        const ult = new Date(ultimo[nome]).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
        const texto = `⚠️ *Integra Chat*: o número final *${nome}* está DESCONECTADO (último movimento ${ult}). Mensagens de clientes nesse número não estão chegando.\n\nVerifique o celular dele (ligado, com internet, WhatsApp aberto) e, se preciso, reconecte em Integra Chat → Conexões do WhatsApp → ${nome} → Gerar QR code.`;
        try {
          // Sai por outro numero QR que esteja no ar (nao pelo que caiu); sem nenhum, vai pelo padrao.
          const vivo = NOMES.find(n => n !== nome && sessoes.get(n)?.estado === "conectado" && !["6422", "8875", "9505"].includes(n));
          let de: string | undefined;
          if (vivo) { const d = String(sessoes.get(vivo)?.numero || "").replace(/^55/, ""); de = "55" + (d.length === 10 ? d.slice(0, 2) + "9" + d.slice(2) : d); }
          const cfg: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'gestor_whatsapp' LIMIT 1`);
          const csv = String(cfg.rows?.[0]?.value || "5562995782812");
          const { sendUmblerTalkText } = await import("./chat-routes");
          for (const to of csv.split(",").map(x => x.replace(/\D/g, "")).filter(x => x.length >= 10)) {
            const r = await sendUmblerTalkText(to, texto, de);
            console.log(`[WA-QR] alerta ${nome} desconectado -> ${to}: ${r?.success ? "ok" : r?.error}`);
          }
        } catch (e: any) { console.error("[WA-QR] alerta:", e?.message || e); }
      }
    } catch (e: any) { console.error("[WA-QR] vigia:", e?.message || e); }
  }, 5 * 60 * 1000);

  // Menu: mostra "Conexoes do WhatsApp" para quem pode usar a tela (admin ou dono de numero exclusivo).
  app.get("/api/wa-qr/acesso", authenticateUser, async (req: Request, res: Response) => {
    const p = await sessoesDoUsuario(req);
    res.json({ pode: !!p, numeros: p || [] });
  });
  app.get("/api/wa-qr/status", authenticateUser, async (req: Request, res: Response) => {
    const permitidas = await sessoesDoUsuario(req);
    if (!permitidas) return res.status(403).json({ error: "Só admin" });
    await garantirTabelas().catch(() => {});
    const cont: any = await db.execute(sql`SELECT sessao, tipo, count(*)::int AS n, max(created_at) AS ultimo FROM wa_qr_eventos
      WHERE created_at > now() - interval '24 hours' GROUP BY sessao, tipo`).catch(() => ({ rows: [] }));
    res.json({
      modo: "entrada", saida: await saidaLigada(),
      admin: (req as any).currentUser?.role === "admin",
      sessoes: permitidas.map((n) => {
        const s = sessoes.get(n);
        return {
          nome: n, estado: s?.estado || "desconectado", numero: s?.numero || null, erro: s?.erro || null,
          qr: s?.estado === "aguardando_qr" ? s.qr : null, qrEm: s?.qrEm || null,
          eventos24h: (cont?.rows || []).filter((x: any) => x.sessao === n).map((x: any) => ({ tipo: x.tipo, n: x.n, ultimo: x.ultimo })),
        };
      }),
    });
  });
  // Reentrega ao chat as mensagens recebidas pelo QR desde uma hora (as que ja estao no chat
  // sao ignoradas pelo proprio webhook). Usado uma vez para as que chegaram antes desta versao.
  // Diagnostico de canal de uma conversa (admin): por onde a resposta vai sair.
  app.get("/api/wa-qr/diag-conversa/:id", authenticateUser, async (req: Request, res: Response) => {
    if (!soAdmin(req, res)) return;
    try {
      const r: any = await db.execute(sql`SELECT id, channel_phone, last_inbound_channel::text AS lic, pg_typeof(last_inbound_channel)::text AS tipo,
        window_open_until FROM chat_conversations WHERE id = ${String(req.params.id)}`);
      const e: any = await db.execute(sql`SELECT tipo, corpo, created_at FROM wa_qr_eventos WHERE sessao = 'integra' ORDER BY created_at DESC LIMIT 5`).catch(() => ({ rows: [] }));
      res.json({ conversa: r.rows?.[0] || null, erros: e.rows || [] });
    } catch (x: any) { res.status(500).json({ error: x?.message || String(x) }); }
  });
  app.post("/api/wa-qr/reprocessar", authenticateUser, async (req: Request, res: Response) => {
    if (!soAdmin(req, res)) return;
    const desde = new Date(String(req.body?.desde || ""));
    if (isNaN(desde.getTime())) return res.status(400).json({ error: "desde inválido" });
    const r: any = await db.execute(sql`SELECT sessao, corpo FROM wa_qr_eventos WHERE tipo = 'recebida' AND de_mim = false
      AND created_at >= ${desde.toISOString()}::timestamptz ORDER BY created_at`);
    const baileys: any = await import("baileys");
    let n = 0;
    for (const x of r?.rows || []) {
      try {
        const m = JSON.parse(JSON.stringify(x.corpo), baileys.BufferJSON?.reviver);
        await entregarAoChat(x.sessao, m); n++;
      } catch (e: any) { console.error("[WA-QR] reprocessar:", e?.message || e); }
    }
    res.json({ entregues: n });
  });
  app.post("/api/wa-qr/:nome/conectar", authenticateUser, async (req: Request, res: Response) => {
    const nome = String(req.params.nome);
    if (!NOMES.includes(nome)) return res.status(400).json({ error: "Número desconhecido" });
    if (!(await podeSessao(req, res, nome))) return;
    const s = await conectar(nome);
    res.json({ estado: s.estado, erro: s.erro });
  });
  app.post("/api/wa-qr/:nome/desconectar", authenticateUser, async (req: Request, res: Response) => {
    const nome = String(req.params.nome);
    if (!NOMES.includes(nome)) return res.status(400).json({ error: "Número desconhecido" });
    if (!(await podeSessao(req, res, nome))) return;
    await desconectar(nome, req.body?.sair === true);
    res.json({ success: true });
  });
}
