// ANÚNCIO PF x PJ (dez/2026): conversa que nasce de anúncio Click-to-WhatsApp ganha a
// etiqueta "Anúncio PF" (consumidor final) ou "Anúncio PJ" (revendedor) e a IA passa a
// saber o perfil desde a primeira mensagem — sem perguntar "é para casa ou para revender?".
//
// Como descobre o público: pelo NOME do anúncio / conjunto / campanha na Meta
// ("PF - ..." / "PJ - ..."). Sem token ou sem nome: pelo texto do anúncio (referral.body).
// Pode ser forçado por anúncio em system_settings `anuncio_publico:<adId>` = PF | PJ.
import { db } from "./db";
import { sql } from "drizzle-orm";

export type Publico = "PF" | "PJ";

const ETIQUETA: Record<Publico, { nome: string; cor: string }> = {
  PF: { nome: "Anúncio PF", cor: "#10b981" },
  PJ: { nome: "Anúncio PJ", cor: "#f47230" },
};

const cache = new Map<string, { p: Publico | null; em: number }>();

function porTexto(t: string): Publico | null {
  const s = String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (!s.trim()) return null;
  if (/(^|[\s\[\(|_-])pj([\s\]\)|_-]|$)/.test(s) || /revend|revenda|comercio|lojista|atacado|minimo r\$ ?200/.test(s)) return "PJ";
  if (/(^|[\s\[\(|_-])pf([\s\]\)|_-]|$)/.test(s) || /consumidor|minimo r\$ ?80|para sua casa|direto na sua porta/.test(s)) return "PF";
  return null;
}

async function nomesNaMeta(adId: string): Promise<string[]> {
  const token = String(process.env.META_ADS_TOKEN || process.env.META_CAPI_TOKEN || "").trim();
  if (!token || !/^\d{6,}$/.test(adId)) return [];
  try {
    const v = process.env.GRAPH_VERSION || "v21.0";
    const r = await fetch(`https://graph.facebook.com/${v}/${adId}?fields=name,adset{name},campaign{name}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return [];
    const d: any = await r.json().catch(() => ({}));
    return [d?.name, d?.adset?.name, d?.campaign?.name].filter(Boolean).map(String);
  } catch { return []; }
}

/** Público do anúncio: PF, PJ ou null (não deu para saber). */
export async function publicoDoAnuncio(adId: string | null | undefined, referral?: { headline?: string | null; body?: string | null }): Promise<Publico | null> {
  const id = String(adId || "").trim();
  if (id) {
    const c = cache.get(id);
    if (c && Date.now() - c.em < 6 * 3600_000) return c.p;
    try {
      const f: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${"anuncio_publico:" + id} LIMIT 1`);
      const v = String(f.rows?.[0]?.value || "").toUpperCase();
      if (v === "PF" || v === "PJ") { cache.set(id, { p: v, em: Date.now() }); return v; }
    } catch { }
  }
  let p: Publico | null = null;
  // Nome do anúncio primeiro; depois conjunto; depois campanha (a campanha pode ser "PF e PJ").
  for (const nome of id ? await nomesNaMeta(id) : []) {
    const temPF = /(^|[^a-z])pf([^a-z]|$)/i.test(nome), temPJ = /(^|[^a-z])pj([^a-z]|$)/i.test(nome);
    if (temPF !== temPJ) { p = temPF ? "PF" : "PJ"; break; }
  }
  if (!p) p = porTexto(`${referral?.headline || ""} ${referral?.body || ""}`);
  if (id) cache.set(id, { p, em: Date.now() });
  return p;
}

let _schema = false;
async function garantirSchema() {
  if (_schema) return;
  await db.execute(sql`ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS publico_anuncio varchar`);
  await db.execute(sql`ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS publico_anuncio_em timestamp`);
  _schema = true;
}

async function idEtiqueta(p: Publico): Promise<string> {
  const e = ETIQUETA[p];
  const q: any = await db.execute(sql`SELECT id FROM chat_labels WHERE name = ${e.nome} ORDER BY created_at ASC LIMIT 1`);
  if (q.rows?.[0]?.id) return String(q.rows[0].id);
  const ins: any = await db.execute(sql`INSERT INTO chat_labels (name, color, created_by, created_by_name) VALUES (${e.nome}, ${e.cor}, 'system', 'Integra') RETURNING id`);
  return String(ins.rows[0].id);
}

/** Etiqueta a conversa (tira a do outro público, se houver) e grava o público nela. */
export async function marcarConversa(conversaId: string, p: Publico): Promise<void> {
  await garantirSchema();
  const meu = await idEtiqueta(p);
  const outro = await idEtiqueta(p === "PF" ? "PJ" : "PF");
  await db.execute(sql`DELETE FROM chat_conversation_labels WHERE conversation_id = ${conversaId} AND label_id = ${outro}`);
  await db.execute(sql`INSERT INTO chat_conversation_labels (conversation_id, label_id) VALUES (${conversaId}, ${meu}) ON CONFLICT DO NOTHING`);
  await db.execute(sql`UPDATE chat_conversations SET publico_anuncio = ${p}, publico_anuncio_em = now() WHERE id = ${conversaId}`);
  console.log(`🏷️ [ANUNCIO] conversa ${conversaId.slice(0, 8)} veio do anúncio ${p}`);
}

/** Bloco para o prompt da IA (vazio se a conversa não veio de anúncio PF/PJ nos últimos 30 dias). */
export async function blocoPublicoAnuncio(conversaId: string | null | undefined): Promise<string> {
  if (!conversaId) return "";
  try {
    await garantirSchema();
    const q: any = await db.execute(sql`SELECT publico_anuncio AS p FROM chat_conversations
      WHERE id = ${conversaId} AND publico_anuncio_em > now() - interval '30 days' LIMIT 1`);
    const p = String(q.rows?.[0]?.p || "");
    if (p === "PJ") return [
      "# ORIGEM: ANÚNCIO DE REVENDA (PJ)",
      "Esta pessoa chegou pelo anúncio para REVENDEDORES (comércio). Trate como revendedor: material card_revenda/tabela_revenda, pedido mínimo R$ 200, preços de revenda Goiânia.",
      "Não pergunte se é para casa ou para revender. Só se ela disser claramente que é para consumo próprio, trate como consumidor final.",
    ].join("\n");
    if (p === "PF") return [
      "# ORIGEM: ANÚNCIO DE CONSUMIDOR FINAL (PF)",
      "Esta pessoa chegou pelo anúncio para CONSUMIDOR FINAL (para casa). Trate como consumidor: material card/tabela de consumidor, pedido mínimo R$ 80, taxa de entrega R$ 10 (Goiânia e Aparecida).",
      "Não pergunte se é para casa ou para revender. Só se ela disser que tem comércio e quer revender, trate como revendedor.",
    ].join("\n");
  } catch { }
  return "";
}
