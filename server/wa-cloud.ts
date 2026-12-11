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

const GV = () => process.env.WA_GRAPH_VERSION || "v21.0";
const ultimos: any[] = [];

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
export async function enviarCloud(para: string, msg: Record<string, any>) {
  const token = process.env.WA_CLOUD_TOKEN, pid = process.env.WA_PHONE_NUMBER_ID;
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
  garantirTabela().catch((e) => console.error("[WA-CLOUD] tabela:", e?.message || e));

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
      await garantirTabela();
      for (const entry of body.entry || []) for (const ch of entry.changes || []) {
        const v = ch.value || {};
        for (const m of v.messages || []) {
          await db.execute(sql`INSERT INTO wa_cloud_eventos (tipo, wamid, telefone, corpo) VALUES ('mensagem', ${m.id || null}, ${m.from || null}, ${JSON.stringify(m)}::jsonb)`);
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
