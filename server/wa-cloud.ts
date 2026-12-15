// WhatsApp Cloud API direto (sem Umbler) — Fase 1 do plano "WhatsApp direto no Integra".
//
// Variaveis (Railway):
//   WA_CLOUD_TOKEN        token permanente do usuario do sistema (o Flavio cola; nunca vai para o codigo)
//   WA_PHONE_NUMBER_ID    id do numero 1841 na Meta
//   WA_APP_SECRET         segredo do app da Meta (valida a assinatura do webhook); sem ele usa IG_APP_SECRET (mesmo app)
//   WA_VERIFY_TOKEN       texto combinado na configuracao do webhook
//   WA_GRAPH_VERSION      opcional (padrao v21.0)
//
// Modo (system_settings.wa_cloud_modo):
//   'sombra' (padrao) — recebe e guarda os eventos da Meta em wa_cloud_eventos para comparar com
//                       o que chega pelo Umbler. NAO cria mensagem no chat nem responde cliente.
//   'ativo'           — reservado para a virada (passo 7 do plano), feita so com o OK do Flavio.
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";
import { registerWaMigracao } from "./wa-migracao";

const GV = () => process.env.WA_GRAPH_VERSION || "v21.0";
const ultimos: any[] = [];

// ---------- ENTRADA do 1841 direto da Meta (12/12/2026) ----------
// A mensagem do cliente no 1841 entra no chat pelo webhook da Meta (mesmo caminho do QR,
// com a janela de 24h do canal oficial). Enquanto a Meta estiver entregando (algum evento
// valido nas ultimas 2 h), o webhook do Umbler ignora a mensagem do CLIENTE do 1841.
// As respostas continuam saindo pelo Umbler ate a Meta liberar o envio.
// Desligar sem deploy: system_settings wa_cloud_entrada = 'off'.
let _ultimoValido = 0;
let _entradaCache: { em: number; on: boolean } | null = null;
async function entradaLigada(): Promise<boolean> {
  if (_entradaCache && Date.now() - _entradaCache.em < 30000) return _entradaCache.on;
  let on = !!process.env.WA_CLOUD_TOKEN;
  try { const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_cloud_entrada' LIMIT 1`); if (String(r.rows?.[0]?.value || '') === 'off') on = false; } catch { }
  _entradaCache = { em: Date.now(), on };
  return on;
}
export function cloudDonoDo1841(fone: any): boolean {
  const d = String(fone || "").replace(/\D/g, "");
  if (!d.endsWith("94981841") && !d.endsWith("4981841")) return false;
  if (!_entradaCache?.on) return false;
  return Date.now() - _ultimoValido < 2 * 3600e3;
}
// NUMERO DIRETO (15/12/2026): numero oficial na conta propria em reais (ex.: 2946), registrado
// pela tela /chat/migracao-1841. Entra e SAI direto pela Meta, sem Umbler.
// system_settings 'wa_direto' = {"id":"<phone_number_id>","numero":"5562995702946","sessao":"2946"}
let _diretoCache: { em: number; v: { id: string; numero: string; sessao: string } | null } | null = null;
export async function numeroDireto(): Promise<{ id: string; numero: string; sessao: string } | null> {
  if (_diretoCache && Date.now() - _diretoCache.em < 30000) return _diretoCache.v;
  let v: any = null;
  try { const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_direto' LIMIT 1`); v = r.rows?.[0]?.value ? JSON.parse(String(r.rows[0].value)) : null; } catch { v = null; }
  if (v && (!v.id || !v.numero)) v = null;
  _diretoCache = { em: Date.now(), v };
  return v;
}
export function limparCacheDireto() { _diretoCache = null; }
// O envio sai pelo numero direto? (compara os 8 ultimos digitos)
export async function ehNumeroDireto(fone: any): Promise<boolean> {
  const d = await numeroDireto(); const f = String(fone || "").replace(/\D/g, "");
  return !!d && f.length >= 8 && d.numero.slice(-8) === f.slice(-8);
}
export async function enviarDireto(para: string, c: { texto?: string; url?: string; legenda?: string }): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const d = await numeroDireto();
  if (!d) return { success: false, error: "numero_direto_nao_configurado" };
  let msg: any;
  if (c.url) {
    let u = String(c.url);
    if (u.startsWith("/")) u = (process.env.PUBLIC_BASE_URL || "https://integracode-production.up.railway.app") + u;
    const ext = (u.split("?")[0].split(".").pop() || "").toLowerCase();
    const tipo = /^(jpe?g|png|webp)$/.test(ext) ? "image" : /^(mp4|3gp|mov)$/.test(ext) ? "video" : /^(ogg|opus|mp3|m4a|aac|amr)$/.test(ext) ? "audio" : "document";
    msg = { type: tipo, [tipo]: { link: u, ...(c.legenda && tipo !== "audio" ? { caption: c.legenda } : {}) } };
  } else msg = { type: "text", text: { body: String(c.texto || ""), preview_url: true } };
  const r = await enviarCloud(para, msg, d.id);
  return r.ok ? { success: true, messageId: "qr-wa-" + r.wamid } : { success: false, error: String(r.erro || "falha") + (r.subcodigo ? " (" + r.subcodigo + ")" : "") };
}

async function baixarMidia(id: string): Promise<{ base64: string; mime: string } | null> {
  const token = process.env.WA_CLOUD_TOKEN; if (!token || !id) return null;
  try {
    const h = { Authorization: `Bearer ${token}` };
    const r = await fetch(`https://graph.facebook.com/${GV()}/${id}`, { headers: h, signal: AbortSignal.timeout(20000) });
    const d: any = await r.json();
    if (!d?.url) return null;
    const f = await fetch(d.url, { headers: h, signal: AbortSignal.timeout(60000) });
    if (!f.ok) return null;
    const buf = Buffer.from(await f.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) return null;
    return { base64: buf.toString("base64"), mime: String(d.mime_type || f.headers.get("content-type") || "application/octet-stream").split(";")[0] };
  } catch (e: any) { console.error("[WA-CLOUD] midia:", e?.message || e); return null; }
}
async function entregarAoChat(m: any, nome?: string, canal?: { sessao: string; numero: string; canalId: string }) {
  if (!m?.id || !m?.from) return;
  const t = m.type;
  let message: any = null, base64: string | undefined, mimetype: string | undefined;
  if (t === "text") message = { conversation: String(m.text?.body || "") };
  else if (t === "button") message = { conversation: String(m.button?.text || m.button?.payload || "") };
  else if (t === "interactive") message = { conversation: String(m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "") };
  else if (t === "location") message = { conversation: `📍 Localização: https://maps.google.com/?q=${m.location?.latitude},${m.location?.longitude}${m.location?.name ? " (" + m.location.name + ")" : ""}` };
  else if (t === "contacts") message = { conversation: `👤 Contato: ${(m.contacts || []).map((c: any) => c?.name?.formatted_name).filter(Boolean).join(", ") || "(sem nome)"}` };
  else if (["image", "audio", "video", "document", "sticker"].includes(t)) {
    const info = m[t] || {};
    const md = await baixarMidia(info.id);
    const tipo = t === "sticker" ? "imageMessage" : t + "Message";
    if (md) { base64 = md.base64; mimetype = md.mime; message = { [tipo]: { mimetype: md.mime, caption: info.caption || undefined, fileName: info.filename || undefined } }; }
    else message = { conversation: `[${t} recebido — não foi possível baixar]` };
  } else return; // reacao, sistema, desconhecido: so fica no registro
  if (message.conversation !== undefined && !String(message.conversation).trim()) return;
  const { segredoQr } = await import("./wa-qr");
  const corpo = {
    __qr: canal ? { sessao: canal.sessao, numero: canal.numero, cloud: true, canalId: canal.canalId } : { sessao: "1841", numero: "5562994981841", cloud: true },
    data: {
      key: { remoteJid: `${String(m.from).replace(/\D/g, "")}@s.whatsapp.net`, fromMe: false, id: `qr-wa-${m.id}` },
      message, pushName: nome || undefined,
      messageTimestamp: Number(m.timestamp) || Math.floor(Date.now() / 1000),
      ...(base64 ? { base64, mimetype } : {}),
      // Click-to-WhatsApp: a Meta manda o anuncio de origem em m.referral (source_id = id do anuncio).
      ...(m.referral ? { referral: m.referral } : {}),
    },
  };
  const porta = process.env.PORT || "8080";
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${porta}/api/chat/webhook/messages`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-integra-qr": segredoQr() },
        body: JSON.stringify(corpo), signal: AbortSignal.timeout(90000),
      });
      if (r.ok) return;
    } catch { }
    await new Promise((ok) => setTimeout(ok, 3000 * (i + 1)));
  }
  try { await db.execute(sql`INSERT INTO wa_cloud_eventos (tipo, wamid, telefone, corpo) VALUES ('falha_entrada', ${m.id}, ${m.from}, ${JSON.stringify(m)}::jsonb)`); } catch { }
}

function assinaturaValida(req: Request, raw: string) {
  // O WhatsApp foi adicionado ao app "Honest Atendimento", o mesmo do Instagram: mesmo segredo.
  const segredo = process.env.WA_APP_SECRET || process.env.IG_APP_SECRET;
  if (!segredo) return false;
  const h = String(req.headers["x-hub-signature-256"] || "");
  if (!h.startsWith("sha256=")) return false;
  const esperado = "sha256=" + crypto.createHmac("sha256", segredo).update(raw).digest("hex");
  try { return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(esperado)); } catch { return false; }
}

let tabela: Promise<void> | null = null;
function garantirTabela() {
  if (!tabela) tabela = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_cloud_eventos (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      tipo varchar NOT NULL,
      wamid varchar,
      telefone varchar,
      status varchar,
      corpo jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS wa_cloud_eventos_wamid ON wa_cloud_eventos (wamid)`);
  })().catch((e) => { tabela = null; throw e; });
  return tabela;
}

// Envio direto pela Cloud API. Usado so depois da virada; deixa pronto texto, midia,
// resposta citando (context.message_id) e reacao.
export async function enviarCloud(para: string, msg: Record<string, any>, phoneId?: string) {
  const token = process.env.WA_CLOUD_TOKEN, pid = phoneId || process.env.WA_PHONE_NUMBER_ID;
  if (!token || !pid) return { ok: false, erro: "Cloud API não configurada" };
  const r = await fetch(`https://graph.facebook.com/${GV()}/${pid}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: String(para).replace(/\D/g, ""), ...msg }),
    signal: AbortSignal.timeout(20000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    // Detalhe completo da Meta (subcodigo, error_data, fbtrace_id) para diagnostico.
    const e = d?.error || {};
    return { ok: false, erro: e.message || `HTTP ${r.status}`, codigo: e.code, subcodigo: e.error_subcode, tipo: e.type,
      detalhe: e.error_data?.details || e.error_user_msg || null, titulo: e.error_user_title || null, fbtrace: e.fbtrace_id || null };
  }
  return { ok: true, wamid: d?.messages?.[0]?.id };
}

export function registerWaCloud(app: Express) {
  registerWaMigracao(app);
  garantirTabela().catch((e) => console.error("[WA-CLOUD] tabela:", e?.message || e));
  entradaLigada().catch(() => {});
  setInterval(() => { entradaLigada().catch(() => {}); }, 30000);

  // Reentrega ao chat as mensagens do 1841 recebidas pela Meta desde uma hora (as que ja
  // estao no chat sao ignoradas pelo proprio webhook). Admin.
  app.post("/api/wa/reprocessar", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const desde = new Date(String(req.body?.desde || ""));
    if (isNaN(desde.getTime())) return res.status(400).json({ error: "desde inválido" });
    const r: any = await db.execute(sql`SELECT corpo FROM wa_cloud_eventos WHERE tipo = 'mensagem' AND created_at >= ${desde.toISOString()}::timestamptz ORDER BY created_at`);
    let n = 0;
    for (const x of r.rows || []) { try { await entregarAoChat(x.corpo); n++; } catch { } }
    res.json({ entregues: n });
  });

  app.get("/api/wa/webhook", (req: Request, res: Response) => {
    const ok = req.query["hub.mode"] === "subscribe" && !!process.env.WA_VERIFY_TOKEN && req.query["hub.verify_token"] === process.env.WA_VERIFY_TOKEN;
    return ok ? res.status(200).send(String(req.query["hub.challenge"] || "")) : res.sendStatus(403);
  });

  app.post("/api/wa/webhook", async (req: Request, res: Response) => {
    res.sendStatus(200); // a Meta exige resposta rapida
    try {
      const raw = (req as any).rawBody ? String((req as any).rawBody) : JSON.stringify(req.body || {});
      const valida = assinaturaValida(req, raw);
      ultimos.unshift({ em: new Date().toISOString(), valida, raw: raw.slice(0, 3000) });
      ultimos.length = Math.min(ultimos.length, 30);
      if (!valida) { console.warn("[WA-CLOUD] assinatura invalida — ignorado"); return; }
      const body: any = req.body || {};
      if (body.object !== "whatsapp_business_account") return;
      _ultimoValido = Date.now();
      await garantirTabela();
      const entrada = await entradaLigada();
      for (const entry of body.entry || []) for (const ch of entry.changes || []) {
        const v = ch.value || {};
        const _pidMsg = String(v.metadata?.phone_number_id || "");
        const _dir = await numeroDireto();
        const ehDireto = !!_dir && _pidMsg === String(_dir.id);
        const doNosso = !ehDireto && (!process.env.WA_PHONE_NUMBER_ID || _pidMsg === String(process.env.WA_PHONE_NUMBER_ID));
        for (const m of v.messages || []) {
          await db.execute(sql`INSERT INTO wa_cloud_eventos (tipo, wamid, telefone, corpo) VALUES ('mensagem', ${m.id || null}, ${m.from || null}, ${JSON.stringify(m)}::jsonb)`);
          const nome = (v.contacts || []).find((c: any) => c?.wa_id === m.from)?.profile?.name;
          // Numero direto: entra sempre (nao depende do Umbler nem da chave de entrada do 1841).
          if (ehDireto) entregarAoChat(m, nome, { sessao: _dir!.sessao || _dir!.numero.slice(-4), numero: _dir!.numero, canalId: "cloud-" + (_dir!.sessao || _dir!.numero.slice(-4)) }).catch((e) => console.error("[WA-CLOUD] entrada direto:", e?.message || e));
          else if (entrada && doNosso) entregarAoChat(m, nome).catch((e) => console.error("[WA-CLOUD] entrada:", e?.message || e));
        }
        for (const s of v.statuses || []) {
          await db.execute(sql`INSERT INTO wa_cloud_eventos (tipo, wamid, telefone, status, corpo) VALUES ('status', ${s.id || null}, ${s.recipient_id || null}, ${s.status || null}, ${JSON.stringify(s)}::jsonb)`);
        }
      }
    } catch (e: any) { console.error("[WA-CLOUD] webhook:", e?.message || e); }
  });

  // Inscreve o app "Honest Atendimento" na conta do WhatsApp (passo 5 do plano). Os apps ja
  // inscritos (o do Umbler) continuam recebendo: a Meta entrega para todos.
  app.post("/api/wa/assinar-waba", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const waba = process.env.WA_WABA_ID || process.env.META_WABA_ID, token = process.env.WA_CLOUD_TOKEN;
    if (!waba || !token) return res.status(400).json({ error: "Falta WABA ou token" });
    try {
      const h = { Authorization: `Bearer ${token}` };
      const r = await fetch(`https://graph.facebook.com/${GV()}/${waba}/subscribed_apps`, { method: "POST", headers: h, signal: AbortSignal.timeout(60000) });
      const d = await r.json().catch(() => ({}));
      const l = await fetch(`https://graph.facebook.com/${GV()}/${waba}/subscribed_apps`, { headers: h, signal: AbortSignal.timeout(30000) });
      res.status(r.ok ? 200 : 502).json({ inscricao: d, appsInscritos: await l.json().catch(() => null) });
    } catch (e: any) { res.status(502).json({ error: e?.message || String(e) }); }
  });

  app.get("/api/wa/apps-inscritos", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const waba = process.env.WA_WABA_ID || process.env.META_WABA_ID, token = process.env.WA_CLOUD_TOKEN;
    if (!waba || !token) return res.status(400).json({ error: "Falta WABA ou token" });
    try {
      const l = await fetch(`https://graph.facebook.com/${GV()}/${waba}/subscribed_apps`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
      res.json(await l.json().catch(() => null));
    } catch (e: any) { res.status(502).json({ error: e?.message || String(e) }); }
  });

  // Teste de envio direto pela Cloud API (so admin, um numero por vez). Nao grava no chat:
  // serve para conferir que o Integra envia sem o Umbler antes da virada.
  app.post("/api/wa/teste-envio", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const para = String(req.body?.para || "").replace(/\D/g, "");
    if (para.length < 12 || para.length > 13) return res.status(400).json({ error: "Telefone inválido (use 55 + DDD + número)" });
    const tipo = String(req.body?.tipo || "texto");
    let msg: any;
    if (tipo === "texto") msg = { type: "text", text: { body: String(req.body?.texto || "Teste Integra — envio direto pela API oficial") } };
    else if (tipo === "reacao") msg = { type: "reaction", reaction: { message_id: String(req.body?.wamid || ""), emoji: String(req.body?.emoji || "👍") } };
    else if (tipo === "citacao") msg = { type: "text", context: { message_id: String(req.body?.wamid || "") }, text: { body: String(req.body?.texto || "Respondendo citando sua mensagem") } };
    else if (tipo === "template") msg = { type: "template", template: { name: String(req.body?.template || ""), language: { code: String(req.body?.idioma || "pt_BR") } } };
    else return res.status(400).json({ error: "tipo: texto | reacao | citacao | template" });
    const r = await enviarCloud(para, msg);
    console.log("[WA-CLOUD] teste-envio", tipo, para.slice(-4), r.ok ? r.wamid : r.erro);
    res.status(r.ok ? 200 : 502).json(r);
  });

  // Ultimas mensagens recebidas pela Cloud API (so admin) — para pegar o wamid de um teste.
  app.get("/api/wa/eventos", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    await garantirTabela().catch(() => {});
    const r: any = await db.execute(sql`SELECT tipo, wamid, telefone, status, corpo, created_at FROM wa_cloud_eventos ORDER BY created_at DESC LIMIT 30`);
    res.json({ eventos: r?.rows || [] });
  });

  // Diagnostico (so admin): configuracao, dados do numero na Meta e ultimos eventos.
  app.get("/api/wa/diagnostico", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const cfg = {
      token: !!process.env.WA_CLOUD_TOKEN, phoneNumberId: process.env.WA_PHONE_NUMBER_ID || null,
      appSecret: !!(process.env.WA_APP_SECRET || process.env.IG_APP_SECRET), verifyToken: !!process.env.WA_VERIFY_TOKEN, versao: GV(),
    };
    let numero: any = null;
    if (cfg.token && cfg.phoneNumberId) {
      try {
        const r = await fetch(`https://graph.facebook.com/${GV()}/${cfg.phoneNumberId}?fields=display_phone_number,verified_name,name_status,quality_rating,messaging_limit_tier,code_verification_status,platform_type,status`,
          { headers: { Authorization: `Bearer ${process.env.WA_CLOUD_TOKEN}` }, signal: AbortSignal.timeout(15000) });
        numero = await r.json();
      } catch (e: any) { numero = { erro: e?.message || String(e) }; }
    }
    // Sem WA_PHONE_NUMBER_ID: lista os numeros da conta (META_WABA_ID / WA_WABA_ID) para achar o id do 1841.
    let numerosDaConta: any = null;
    const waba = process.env.WA_WABA_ID || process.env.META_WABA_ID;
    if (cfg.token && waba) {
      try {
        const r = await fetch(`https://graph.facebook.com/${GV()}/${waba}/phone_numbers?fields=id,display_phone_number,verified_name,name_status,quality_rating`,
          { headers: { Authorization: `Bearer ${process.env.WA_CLOUD_TOKEN}` }, signal: AbortSignal.timeout(15000) });
        numerosDaConta = await r.json();
      } catch (e: any) { numerosDaConta = { erro: e?.message || String(e) }; }
    }
    let contagem: any = null;
    try {
      await garantirTabela();
      const c: any = await db.execute(sql`SELECT tipo, count(*)::int AS n, max(created_at) AS ultimo FROM wa_cloud_eventos WHERE created_at > now() - interval '24 hours' GROUP BY tipo`);
      contagem = c?.rows || [];
    } catch { }
    res.json({ cfg, waba: waba || null, numero, numerosDaConta, eventos24h: contagem, ultimosWebhooks: ultimos.slice(0, 10) });
  });
}
