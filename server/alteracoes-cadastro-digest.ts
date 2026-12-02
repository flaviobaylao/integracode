// server/alteracoes-cadastro-digest.ts
// -----------------------------------------------------------------------------
// 📝 ALTERAÇÕES DE CADASTRO → INBOX (02/dez/2026, pedido do Flavio).
// Às 12h e às 18h (BRT) o Inbox do admin recebe UMA lista com todas as alterações de
// cadastro de clientes feitas desde a lista anterior: cliente, campo, de → para, quem
// alterou e quando. Fonte: customer_change_history (mesmo histórico da ficha do cliente).
// Notas livres (field='motivo', ex.: motivo de inativação) não entram — não são de/para.
// -----------------------------------------------------------------------------
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);
const CHAVE_ULTIMA = "digest_alteracoes_cadastro_last";
export const ALTERACOES_KIND = "alteracoes_cadastro";

async function lerUltima(): Promise<Date | null> {
  try {
    const r = rowsOf(await db.execute(sql`SELECT value FROM system_settings WHERE key = ${CHAVE_ULTIMA} LIMIT 1`))[0];
    const d = r?.value ? new Date(String(r.value)) : null;
    return d && !isNaN(d.getTime()) ? d : null;
  } catch { return null; }
}
async function gravarUltima(d: Date): Promise<void> {
  const v = d.toISOString();
  const upd: any = await db.execute(sql`UPDATE system_settings SET value = ${v}, updated_by = 'digest-alteracoes', updated_at = now() WHERE key = ${CHAVE_ULTIMA} RETURNING key`);
  if (!rowsOf(upd).length) await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${CHAVE_ULTIMA}, ${v}, 'digest-alteracoes')`);
}

const fmtHoraBR = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);

/**
 * Gera (ou não, se não houve alteração) o item do Inbox com as alterações desde a última lista.
 * Primeira execução: olha as últimas 6 horas. Idempotente por janela (entity_id = fim da janela).
 */
export async function gerarDigestAlteracoesCadastro(): Promise<{ total: number; clientes: number; reportId: string | null; de: string; ate: string }> {
  const ate = new Date();
  const de = (await lerUltima()) || new Date(ate.getTime() - 6 * 3600_000);
  const linhas = rowsOf(await db.execute(sql`
    SELECT h.customer_id, h.field, h.label, h.old_value, h.new_value, h.changed_by_name, h.source, h.created_at,
           COALESCE(NULLIF(TRIM(c.fantasy_name), ''), c.name, h.customer_id) AS cliente
      FROM customer_change_history h
      LEFT JOIN customers c ON c.id = h.customer_id
     WHERE h.created_at > ${de.toISOString()}::timestamptz AND h.created_at <= ${ate.toISOString()}::timestamptz
       AND h.field <> 'motivo'
     ORDER BY cliente, h.created_at`));
  if (!linhas.length) { await gravarUltima(ate); return { total: 0, clientes: 0, reportId: null, de: de.toISOString(), ate: ate.toISOString() }; }

  const itens = linhas.map((l: any) => ({
    customerId: String(l.customer_id),
    cliente: String(l.cliente || l.customer_id),
    campo: String(l.label || l.field),
    de: l.old_value == null || l.old_value === "" ? "—" : String(l.old_value).slice(0, 300),
    para: l.new_value == null || l.new_value === "" ? "—" : String(l.new_value).slice(0, 300),
    por: l.changed_by_name || "Sistema",
    origem: l.source || null,
    quando: new Date(l.created_at).toISOString(),
  }));
  const nClientes = new Set(itens.map((i) => i.customerId)).size;
  const hora = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false }).format(ate));
  const rotulo = hora < 15 ? "12h" : "18h";
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }).format(ate);
  const nome = `Alterações de cadastro — ${dia} ${rotulo} (${itens.length})`;
  const texto = `${itens.length} alteração(ões) em ${nClientes} cliente(s) entre ${fmtHoraBR(de)} e ${fmtHoraBR(ate)}.`;
  const details = { reportKind: ALTERACOES_KIND, reportLabel: "Alterações de cadastro", texto, de: de.toISOString(), ate: ate.toISOString(), total: itens.length, clientes: nClientes, itens };
  const msg = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, role: "admin", by: null, byName: "Sistema", text: texto, at: ate.toISOString(), kind: "system" };

  const { ensureTables } = await import("./change-requests-routes");
  await ensureTables();
  const ins = rowsOf(await db.execute(sql`
    INSERT INTO change_requests
      (entity_type, entity_id, customer_id, entity_name, seller_id, seller_name,
       types, details, status, kind, requested_by, requested_by_name, messages)
    VALUES
      ('sistema', ${"alteracoes-cadastro:" + ate.toISOString()}, NULL, ${nome}, NULL, NULL,
       ${JSON.stringify([])}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending', 'report', NULL, 'Sistema',
       ${JSON.stringify([msg])}::jsonb)
    RETURNING id`));
  await gravarUltima(ate);
  return { total: itens.length, clientes: nClientes, reportId: ins[0]?.id || null, de: de.toISOString(), ate: ate.toISOString() };
}

/** Disparo manual (admin): gera agora a lista desde a última. */
export function registerAlteracoesCadastroDigest(app: Express, opts: { authenticateUser: any; requireRole: (roles: string[]) => any }) {
  app.post("/api/admin/alteracoes-cadastro/gerar", opts.authenticateUser, opts.requireRole(["admin"]), async (_req: any, res) => {
    try { res.json({ ok: true, ...(await gerarDigestAlteracoesCadastro()) }); }
    catch (e: any) { res.status(500).json({ ok: false, message: e?.message || String(e) }); }
  });
}
