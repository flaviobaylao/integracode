// NOTIFICACOES NO CELULAR (Web Push) do Integra Chat — dez/2026, pedido do Flavio:
// avisar mesmo com o Integra fechado no navegador.
//
// - Chaves VAPID: geradas uma vez pelo proprio servidor e guardadas em system_settings
//   (push_vapid). Ninguem precisa copiar chave para o Railway.
// - Cada aparelho que ativa as notificacoes vira uma linha em push_inscricoes.
//   modo 'minhas' = so as conversas em que a pessoa e a responsavel;
//   modo 'todas'  = tambem as conversas que estao com atendente/sem ninguem (fora da IA).
// - Avisa mensagem NOVA DO CLIENTE. Varias mensagens seguidas da mesma conversa substituem
//   a notificacao anterior (tag = conversa), em vez de empilhar.
import webpush from "web-push";
import { db } from "./db";
import { sql } from "drizzle-orm";

let _vapid: { publicKey: string; privateKey: string } | null = null;
let _pronto: Promise<void> | null = null;

function garantir(): Promise<void> {
  if (!_pronto) _pronto = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS push_inscricoes (
      id serial PRIMARY KEY,
      user_id varchar NOT NULL,
      endpoint text NOT NULL UNIQUE,
      p256dh text NOT NULL,
      auth text NOT NULL,
      modo varchar(10) NOT NULL DEFAULT 'minhas',
      aparelho varchar(200),
      criado_em timestamptz DEFAULT now(),
      ultimo_envio timestamptz,
      falhas int DEFAULT 0)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_push_user ON push_inscricoes (user_id)`);
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'push_vapid' LIMIT 1`);
    let v: any = null;
    try { v = r.rows?.[0]?.value ? JSON.parse(String(r.rows[0].value)) : null; } catch { v = null; }
    if (!v?.publicKey || !v?.privateKey) {
      v = webpush.generateVAPIDKeys();
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('push_vapid', ${JSON.stringify(v)}, 'integra-push')
        ON CONFLICT (key) DO NOTHING`);
      // Outra instancia pode ter gravado antes: vale a que esta no banco.
      const r2: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'push_vapid' LIMIT 1`);
      v = JSON.parse(String(r2.rows[0].value));
    }
    _vapid = { publicKey: v.publicKey, privateKey: v.privateKey };
    webpush.setVapidDetails("mailto:contato@bebahonest.com.br", _vapid.publicKey, _vapid.privateKey);
  })().catch((e) => { _pronto = null; throw e; });
  return _pronto;
}

async function enviar(rows: any[], payload: any): Promise<number> {
  let ok = 0;
  const corpo = JSON.stringify(payload);
  await Promise.all(rows.map(async (s: any) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, corpo, { TTL: 3600, urgency: "high", topic: String(payload.tag || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined });
      ok++;
      await db.execute(sql`UPDATE push_inscricoes SET ultimo_envio = now(), falhas = 0 WHERE id = ${s.id}`);
    } catch (e: any) {
      const st = Number(e?.statusCode || 0);
      // 404/410 = o aparelho cancelou ou a inscricao expirou: remove.
      if (st === 404 || st === 410) await db.execute(sql`DELETE FROM push_inscricoes WHERE id = ${s.id}`).catch(() => {});
      else await db.execute(sql`UPDATE push_inscricoes SET falhas = falhas + 1 WHERE id = ${s.id}`).catch(() => {});
      if (st !== 404 && st !== 410) console.error("[PUSH] envio", st, e?.body || e?.message || e);
    }
  }));
  return ok;
}

const ultimoAviso = new Map<string, number>();

// Chamado quando entra mensagem do CLIENTE. Melhor esforco: nunca derruba o webhook.
export async function avisarMensagemCliente(conversationId: string, texto: string, tipo?: string): Promise<void> {
  try {
    await garantir();
    const r: any = await db.execute(sql`
      SELECT c.id, c.customer_phone, c.customer_name, c.assigned_agent_id, a.user_id AS resp_user,
             (SELECT coalesce(nullif(trim(cu.fantasy_name), ''), cu.name) FROM customers cu WHERE cu.id = c.customer_id) AS estab,
             (SELECT p.contact_name FROM phonebook_contacts p
               WHERE right(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'), 8) = right(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), 8)
                 AND coalesce(trim(p.contact_name), '') <> '' LIMIT 1) AS contato
      FROM chat_conversations c LEFT JOIN chat_agents a ON a.id = c.assigned_agent_id
      WHERE c.id = ${conversationId} LIMIT 1`);
    const c = r.rows?.[0];
    if (!c) return;
    const fone = String(c.customer_phone || "");
    if (fone.includes("@g.us") || fone.startsWith("ig:")) return;
    let iaAtende = false;
    try { const { iaComAConversaPublica } = await import("./ia-fila"); iaAtende = await iaComAConversaPublica(conversationId); } catch { }
    const humano = c.assigned_agent_id && c.assigned_agent_id !== "chatgpt";
    // Responsavel: sempre. 'todas': conversas fora da IA.
    const alvos: any = await db.execute(sql`SELECT id, user_id, endpoint, p256dh, auth FROM push_inscricoes
      WHERE (${c.resp_user || ""} <> '' AND user_id = ${c.resp_user || ""})
         OR (modo = 'todas' AND ${iaAtende ? "nao" : "sim"} = 'sim')`);
    let rows = (alvos.rows || []) as any[];
    // Quem esta OBSERVANDO a conversa (15/12/2026) tambem recebe o aviso.
    try {
      const ob: any = await db.execute(sql`SELECT user_id FROM integra_chat_observacao WHERE conversation_id = ${conversationId} LIMIT 1`);
      const ou = String(ob.rows?.[0]?.user_id || "");
      if (ou) {
        const extra: any = await db.execute(sql`SELECT id, user_id, endpoint, p256dh, auth FROM push_inscricoes WHERE user_id = ${ou}`);
        const ja = new Set(rows.map((x: any) => String(x.id)));
        for (const x of (extra.rows || [])) if (!ja.has(String(x.id))) rows.push(x);
      }
    } catch { /* sem observacao */ }
    // Numero exclusivo de vendedor: so o dono e admin/administrativo recebem.
    try {
      const ce = await import("./canal-exclusivo");
      const ex = await ce.exclusividadeDaConversa(conversationId);
      if (ex && rows.length) {
        const ur: any = await db.execute(sql`SELECT id, role FROM users WHERE id IN (${sql.join(rows.map((x: any) => sql`${String(x.user_id)}`), sql`, `)})`);
        const papel: Record<string, string> = Object.fromEntries((ur.rows || []).map((u: any) => [String(u.id), String(u.role || "")]));
        rows = rows.filter((x: any) => String(x.user_id) === ex.donoUserId || ce.PAPEIS_LIVRES.includes(papel[String(x.user_id)] || ""));
      }
    } catch { }
    if (!rows.length) return;
    // Rajada: no maximo 1 aviso a cada 20 s por conversa (o tag ja substitui o anterior).
    const agora = Date.now();
    if ((ultimoAviso.get(conversationId) || 0) > agora - 20000) return;
    ultimoAviso.set(conversationId, agora);
    if (ultimoAviso.size > 5000) ultimoAviso.clear();

    const nome = String(c.estab || c.customer_name || fone);
    const titulo = c.contato && String(c.contato).toLowerCase() !== nome.toLowerCase() ? `${nome} · ${c.contato}` : nome;
    let corpo = String(texto || "").trim();
    if (!corpo || /^\[Mídia/.test(corpo)) corpo = tipo === "audio" ? "🎤 Áudio" : tipo === "image" ? "📷 Imagem" : tipo === "document" ? "📄 Documento" : tipo === "video" ? "🎬 Vídeo" : "Nova mensagem";
    corpo = corpo.replace(/\s+/g, " ").slice(0, 140);
    if (!humano && !iaAtende) corpo = "Sem responsável — " + corpo;
    await enviar(rows, { title: titulo, body: corpo, url: `/chat?c=${conversationId}`, tag: "conv-" + conversationId });
  } catch (e: any) { console.error("[PUSH] aviso", e?.message || e); }
}

export function registerIntegraPush(app: any, authenticateUser: any) {
  garantir().catch((e) => console.error("[PUSH] init", e?.message || e));
  const uid = (req: any) => String((req.currentUser || req.user || {}).id || "");

  app.get("/api/push/chave", authenticateUser, async (_req: any, res: any) => {
    try { await garantir(); res.json({ publicKey: _vapid!.publicKey }); }
    catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.get("/api/push/minhas", authenticateUser, async (req: any, res: any) => {
    try {
      await garantir();
      const r: any = await db.execute(sql`SELECT endpoint, modo FROM push_inscricoes WHERE user_id = ${uid(req)}`);
      res.json({ inscricoes: r.rows || [] });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.post("/api/push/inscrever", authenticateUser, async (req: any, res: any) => {
    try {
      await garantir();
      const s = req.body?.subscription || {};
      const modo = req.body?.modo === "todas" ? "todas" : "minhas";
      if (!s.endpoint || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: "inscrição inválida" });
      const aparelho = String(req.headers["user-agent"] || "").slice(0, 200);
      await db.execute(sql`INSERT INTO push_inscricoes (user_id, endpoint, p256dh, auth, modo, aparelho)
        VALUES (${uid(req)}, ${String(s.endpoint)}, ${String(s.keys.p256dh)}, ${String(s.keys.auth)}, ${modo}, ${aparelho})
        ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, modo = EXCLUDED.modo, falhas = 0`);
      res.json({ ok: true, modo });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.post("/api/push/cancelar", authenticateUser, async (req: any, res: any) => {
    try {
      await garantir();
      await db.execute(sql`DELETE FROM push_inscricoes WHERE endpoint = ${String(req.body?.endpoint || "")} AND user_id = ${uid(req)}`);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.post("/api/push/teste", authenticateUser, async (req: any, res: any) => {
    try {
      await garantir();
      const r: any = await db.execute(sql`SELECT id, endpoint, p256dh, auth FROM push_inscricoes WHERE user_id = ${uid(req)}`);
      const n = await enviar(r.rows || [], { title: "Integra Chat", body: "Notificações ativadas neste aparelho ✅", url: "/chat", tag: "teste" });
      res.json({ ok: true, enviados: n, aparelhos: (r.rows || []).length });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
}

// Aviso direto a UMA pessoa (cadeia de entrada do Integra Chat: dono da carteira, rodizio,
// escalacao). Melhor esforco: nunca lanca.
export async function avisarUsuario(userId: string, conversationId: string, titulo: string, corpo: string): Promise<void> {
  try {
    await garantir();
    const alvos: any = await db.execute(sql`SELECT id, user_id, endpoint, p256dh, auth FROM push_inscricoes WHERE user_id = ${userId}`);
    const rows = (alvos.rows || []) as any[];
    if (!rows.length) return;
    await enviar(rows, { title: titulo, body: corpo, url: `/chat?c=${conversationId}`, tag: "pend-" + conversationId });
  } catch (e: any) { console.error("[PUSH] aviso usuario", e?.message || e); }
}
