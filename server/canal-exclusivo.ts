// NUMEROS EXCLUSIVOS DE VENDEDOR (14/12/2026, regra do Flavio)
// 62 9325-6422 = Leticia · 62 9324-8875 = Gilmar. Conectados por QR como o 7169/2630.
// - So o dono do numero (e usuarios admin/administrativo) ve, le, escreve e captura as
//   conversas que estao nesse numero. Ninguem mais.
// - A IA segue as mesmas regras dos outros numeros; quando a conversa precisa de gente,
//   vai SEMPRE para o dono (nunca para a fila/rodizio de outros atendentes).
// Uma conversa e "do numero" pelo channel_phone (o numero em que o cliente escreveu por ultimo).
import { db } from "./db";
import { sql } from "drizzle-orm";

// soProprio (16/12/2026, regra do Flavio): o dono e vendedor externo e so ve as conversas do
// PROPRIO numero — nenhuma conversa dos outros numeros (2946, 7169, 2630...). Nas conversas do
// numero dele so entram ele, a IA e admin/administrativo/coordenador.
export const NUMEROS_EXCLUSIVOS: Record<string, { telefone: string; dono: string; userId: string; soProprio?: boolean }> = {
  // userId = cadastro de usuario do dono ("Leticia N" e "Gilmar M", conferidos em 14/12; "Carlos T" em 16/12).
  "6422": { telefone: "5562993256422", dono: "Letícia", userId: "9faf8fa3-698d-4f90-9607-3f1ff7787a2b" },
  "8875": { telefone: "5562993248875", dono: "Gilmar", userId: "omie-vendor-3882132483", soProprio: true },
  "9505": { telefone: "5562984859505", dono: "Carlos T", userId: "omie-vendor-4325830798", soProprio: true },
};
// Canais soProprio de que este usuario e dono (vazio = usuario comum).
async function canaisSoProprio(userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  const d = await donos().catch(() => ({} as Record<string, string | null>));
  return Object.entries(NUMEROS_EXCLUSIVOS).filter(([c, x]) => x.soProprio && d[c] === String(userId)).map(([c]) => c);
}
// 14/12: coordenador tambem (Flavio).
export const PAPEIS_LIVRES = ["admin", "administrative", "coordinator"];

let _pronto: Promise<void> | null = null;
function garantir(): Promise<void> {
  if (!_pronto) _pronto = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS chat_canal_dono (
      canal varchar(4) PRIMARY KEY, telefone varchar(20) NOT NULL, user_id varchar, atualizado_em timestamptz DEFAULT now())`);
    for (const [canal, x] of Object.entries(NUMEROS_EXCLUSIVOS)) {
      // Dono padrao; se um admin trocou o dono pela rota, a troca prevalece.
      await db.execute(sql`INSERT INTO chat_canal_dono (canal, telefone, user_id) VALUES (${canal}, ${x.telefone}, ${x.userId})
        ON CONFLICT (canal) DO UPDATE SET user_id = coalesce(chat_canal_dono.user_id, EXCLUDED.user_id)`);
      // O dono precisa ter cadastro de atendente para receber as conversas.
      await agenteDoUsuarioOuCria(x.userId).catch((e) => console.error("[CANAL-EXCLUSIVO] atendente", e?.message || e));
    }
  })().catch((e) => { _pronto = null; throw e; });
  return _pronto;
}

let _cache: { em: number; donos: Record<string, string | null> } | null = null;
async function donos(): Promise<Record<string, string | null>> {
  if (_cache && Date.now() - _cache.em < 30000) return _cache.donos;
  await garantir();
  const r: any = await db.execute(sql`SELECT canal, user_id FROM chat_canal_dono`);
  const d: Record<string, string | null> = {};
  for (const x of r.rows || []) d[String(x.canal)] = x.user_id ? String(x.user_id) : null;
  _cache = { em: Date.now(), donos: d };
  return d;
}
export function limparCacheDonos() { _cache = null; }

// Canal exclusivo (4 ultimos digitos) de um telefone de canal, ou null.
export function canalExclusivoDoTelefone(fone: any): string | null {
  const d = String(fone || "").replace(/\D/g, "");
  if (d.length < 8) return null;
  for (const [canal, x] of Object.entries(NUMEROS_EXCLUSIVOS)) if (x.telefone.slice(-8) === d.slice(-8)) return canal;
  return null;
}

// Dono (user_id) do numero exclusivo em que a conversa esta, ou null se a conversa nao e de numero exclusivo.
export async function exclusividadeDaConversa(conversationId: string): Promise<{ canal: string; donoUserId: string | null } | null> {
  try {
    const r: any = await db.execute(sql`SELECT channel_phone FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
    const canal = canalExclusivoDoTelefone(r.rows?.[0]?.channel_phone);
    if (!canal) return null;
    return { canal, donoUserId: (await donos())[canal] || null };
  } catch { return null; }
}

// Pode este usuario ver/escrever/capturar a conversa? (so olha a exclusividade do numero)
export async function podeNoCanal(conversationId: string, userId: string | null | undefined, role?: string | null): Promise<{ ok: boolean; message?: string }> {
  const ex = await exclusividadeDaConversa(conversationId);
  if (role && PAPEIS_LIVRES.includes(String(role))) return { ok: true };
  if (!ex) {
    // Vendedor de numero proprio (Gilmar, Carlos T) nao entra em conversa de outro numero.
    const meus = await canaisSoProprio(userId);
    if (meus.length) return { ok: false, message: `Você só atende as conversas do seu número (final ${meus.join(", ")}).` };
    return { ok: true };
  }
  if (ex.donoUserId && userId && String(ex.donoUserId) === String(userId)) return { ok: true };
  return { ok: false, message: `Esta conversa é do número exclusivo de ${NUMEROS_EXCLUSIVOS[ex.canal].dono} (final ${ex.canal}).` };
}

// Filtro de lista: tira as conversas de numero exclusivo que nao sao do usuario.
export async function filtrarListaPorCanal<T extends { channelPhone?: any }>(lista: T[], userId: string | null | undefined, role?: string | null): Promise<T[]> {
  if (role && PAPEIS_LIVRES.includes(String(role))) return lista;
  const d = await donos().catch(() => ({} as Record<string, string | null>));
  const meus = await canaisSoProprio(userId);
  return lista.filter((c) => {
    const canal = canalExclusivoDoTelefone(c.channelPhone);
    if (meus.length) return !!canal && meus.includes(canal); // so as do proprio numero
    if (!canal) return true;
    return !!userId && d[canal] === String(userId);
  });
}

// Agente (chat_agents) do dono do numero exclusivo da conversa — para onde a conversa vai
// quando precisa de gente. Cria o cadastro de atendente do dono se ele ainda nao tiver.
export async function agenteDoDono(conversationId: string): Promise<{ id: string; name: string; userId: string } | null> {
  const ex = await exclusividadeDaConversa(conversationId);
  if (!ex?.donoUserId) return null;
  return agenteDoUsuarioOuCria(ex.donoUserId);
}
export async function agenteDoUsuarioOuCria(userId: string): Promise<{ id: string; name: string; userId: string } | null> {
  const a: any = await db.execute(sql`SELECT id, name FROM chat_agents WHERE user_id = ${userId} AND is_active = true ORDER BY created_at DESC LIMIT 1`);
  if (a.rows?.[0]) return { id: String(a.rows[0].id), name: String(a.rows[0].name), userId };
  const u: any = await db.execute(sql`SELECT u.id, nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') AS name, u.email FROM users u WHERE u.id = ${userId} LIMIT 1`);
  const us = u.rows?.[0];
  if (!us) return null;
  // email e obrigatorio e unico em chat_agents: reaproveita cadastro antigo com o mesmo email.
  const email = String(us.email || `${userId}@integra.local`).toLowerCase();
  const velho: any = await db.execute(sql`SELECT id FROM chat_agents WHERE lower(email) = ${email} LIMIT 1`);
  if (velho.rows?.[0]) {
    const v: any = await db.execute(sql`UPDATE chat_agents SET user_id = ${userId}, is_active = true, updated_at = now() WHERE id = ${velho.rows[0].id} RETURNING id, name`);
    return { id: String(v.rows[0].id), name: String(v.rows[0].name), userId };
  }
  const n: any = await db.execute(sql`INSERT INTO chat_agents (user_id, name, email, is_active) VALUES (${userId}, ${us.name}, ${email}, true) RETURNING id, name`);
  console.log(`[CANAL-EXCLUSIVO] atendente criado para ${us.name}`);
  return { id: String(n.rows[0].id), name: String(n.rows[0].name), userId };
}

// Cliente escreveu no numero exclusivo e a conversa estava com OUTRO atendente: passa para o dono.
export async function garantirDonoNaConversa(conversationId: string): Promise<void> {
  const ex = await exclusividadeDaConversa(conversationId);
  if (!ex?.donoUserId) return;
  const r: any = await db.execute(sql`SELECT c.assigned_agent_id, a.user_id FROM chat_conversations c LEFT JOIN chat_agents a ON a.id = c.assigned_agent_id WHERE c.id = ${conversationId} LIMIT 1`);
  const x = r.rows?.[0];
  if (!x?.assigned_agent_id || x.assigned_agent_id === "chatgpt") return; // sem dono: a cadeia de entrada resolve
  if (x.user_id && String(x.user_id) === ex.donoUserId) return;
  const u: any = await db.execute(sql`SELECT role FROM users WHERE id = ${x.user_id || ""} LIMIT 1`);
  if (PAPEIS_LIVRES.includes(String(u.rows?.[0]?.role || ""))) return; // admin/administrativo atendendo: deixa
  const ag = await agenteDoUsuarioOuCria(ex.donoUserId);
  if (!ag) return;
  await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${ag.id}, updated_at = now() WHERE id = ${conversationId}`);
  await db.execute(sql`INSERT INTO chat_assignment_history (conversation_id, assigned_agent_id, assigned_agent_name, assigned_by_user_name, reason)
    VALUES (${conversationId}, ${ag.id}, ${ag.name}, 'sistema', 'numero_exclusivo')`).catch(() => {});
  console.log(`[CANAL-EXCLUSIVO] ${conversationId} -> ${ag.name}`);
}

// Numeros exclusivos que este usuario pode usar para INICIAR conversa (dono; admin/adm/coord: todos).
export async function numerosDoUsuario(userId: string | null | undefined, role?: string | null): Promise<Array<{ canal: string; telefone: string; dono: string }>> {
  const d = await donos().catch(() => ({} as Record<string, string | null>));
  const livre = !!role && PAPEIS_LIVRES.includes(String(role));
  return Object.entries(NUMEROS_EXCLUSIVOS)
    .filter(([canal]) => livre || (!!userId && d[canal] === String(userId)))
    .map(([canal, x]) => ({ canal, telefone: x.telefone, dono: x.dono }));
}

export function registerCanalExclusivo(app: any, authenticateUser: any) {
  garantir().catch((e) => console.error("[CANAL-EXCLUSIVO] init", e?.message || e));
  import("./trocar-numero").then((m) => m.registerTrocarNumero(app, authenticateUser)).catch((e) => console.error("[TROCAR-NUMERO] init", e?.message || e));
  app.get("/api/chat/meus-numeros", authenticateUser, async (req: any, res: any) => {
    const u = req.currentUser || {};
    res.json({ numeros: await numerosDoUsuario(u.id, u.role) });
  });
  // Lista e define o dono de cada numero exclusivo (admin).
  app.get("/api/integra-chat/admin/canal-dono", authenticateUser, async (req: any, res: any) => {
    if ((req.currentUser || {}).role !== "admin") return res.status(403).json({ error: "Só admin" });
    try {
    await garantir();
    const r: any = await db.execute(sql`SELECT d.canal, d.telefone, d.user_id, nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') AS dono FROM chat_canal_dono d LEFT JOIN users u ON u.id = d.user_id ORDER BY d.canal`);
    res.json({ canais: r.rows || [] });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.post("/api/integra-chat/admin/canal-dono", authenticateUser, async (req: any, res: any) => {
    if ((req.currentUser || {}).role !== "admin") return res.status(403).json({ error: "Só admin" });
    const canal = String(req.body?.canal || "").replace(/\D/g, "").slice(-4);
    const userId = String(req.body?.userId || "");
    if (!NUMEROS_EXCLUSIVOS[canal]) return res.status(400).json({ error: "Número exclusivo desconhecido" });
    try {
    await garantir();
    const u: any = await db.execute(sql`SELECT u.id, nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') AS name FROM users u WHERE u.id = ${userId} LIMIT 1`);
    if (!u.rows?.[0]) return res.status(400).json({ error: "Usuário não encontrado" });
    await db.execute(sql`UPDATE chat_canal_dono SET user_id = ${userId}, atualizado_em = now() WHERE canal = ${canal}`);
    limparCacheDonos();
    const ag = await agenteDoUsuarioOuCria(userId);
    res.json({ ok: true, canal, dono: u.rows[0].name, agente: ag?.name || null });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
}
