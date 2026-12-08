// BOLETO PARCELADO NO PEDIDO (08/dez/2026, pedido do Flavio).
//
// No lancamento do pedido o vendedor pode escolher, alem do prazo unico (7, 14, 21... dias),
// um prazo PARCELADO: "21/28" ou "28/35". A NF sai com 2 duplicatas e o financeiro gera
// 2 titulos/boletos, um vencendo em cada prazo, com o valor dividido igualmente.
//
// Fica gravado em sales_cards.boleto_parcelas (texto "21/28"). A coluna NAO esta no schema
// Drizzle de proposito: e criada aqui (ALTER ... IF NOT EXISTS) e lida/escrita so por SQL,
// entao nenhum SELECT de sales_cards depende dela existir.
//
// O prazo parcelado do PEDIDO tem precedencia sobre o cronograma do cadastro do cliente
// (ver resolveCondicaoPagamento / createReceivableFromPipelineItem em billing-pipeline-routes).
import { sql } from 'drizzle-orm';
import { db } from './db';

/** Opcoes oferecidas na tela (o servidor aceita qualquer cronograma valido). */
export const OPCOES_BOLETO_PARCELADO = ['21/28', '28/35'] as const;

let _colOk = false;
export async function garantirColunaBoletoParcelas(): Promise<void> {
  if (_colOk) return;
  try {
    await db.execute(sql`ALTER TABLE sales_cards ADD COLUMN IF NOT EXISTS boleto_parcelas varchar`);
    _colOk = true;
  } catch (e: any) {
    console.warn('[BOLETO-PARCELAS] ensure coluna:', e?.message);
  }
}

/** "28/35" -> [28, 35]. Vazio/invalido -> []. */
export function diasDasParcelas(raw: any): number[] {
  if (raw == null) return [];
  return String(raw).split(/[^0-9]+/).filter(Boolean)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 365);
}

/**
 * Normaliza o que veio da tela. So vale como PARCELADO com 2 a 6 prazos crescentes.
 * Qualquer outra coisa (inclusive prazo unico "28") -> null (= sem parcelamento).
 */
export function normalizarParcelas(raw: any): string | null {
  const d = diasDasParcelas(raw);
  if (d.length < 2 || d.length > 6) return null;
  for (let i = 1; i < d.length; i++) if (d[i] <= d[i - 1]) return null;
  return d.join('/');
}

export async function gravarParcelasBoleto(salesCardId: string | null | undefined, raw: any): Promise<string | null> {
  if (!salesCardId) return null;
  await garantirColunaBoletoParcelas();
  const v = normalizarParcelas(raw);
  await db.execute(sql`UPDATE sales_cards SET boleto_parcelas = ${v} WHERE id = ${String(salesCardId)}`);
  return v;
}

export async function lerParcelasBoleto(salesCardId: string | null | undefined): Promise<string | null> {
  if (!salesCardId) return null;
  await garantirColunaBoletoParcelas();
  try {
    const r: any = await db.execute(sql`SELECT boleto_parcelas FROM sales_cards WHERE id = ${String(salesCardId)} LIMIT 1`);
    return normalizarParcelas((r?.rows ?? r ?? [])[0]?.boleto_parcelas);
  } catch { return null; }
}

/** Mapa salesCardId -> "21/28" (so os que tem parcelamento). */
export async function lerParcelasBoletoDeVarios(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lista = Array.from(new Set(ids.filter(Boolean).map(String)));
  if (!lista.length) return out;
  await garantirColunaBoletoParcelas();
  try {
    const r: any = await db.execute(sql`SELECT id, boleto_parcelas FROM sales_cards WHERE boleto_parcelas IS NOT NULL AND id IN (${sql.join(lista.map((x) => sql`${x}`), sql`, `)})`);
    for (const row of (r?.rows ?? r ?? []) as any[]) {
      const v = normalizarParcelas(row.boleto_parcelas);
      if (v) out.set(String(row.id), v);
    }
  } catch (e: any) { console.warn('[BOLETO-PARCELAS] leitura em lote:', e?.message); }
  return out;
}

/** Copia o parcelamento de um card para outro (card-filho do pedido). */
export async function copiarParcelasBoleto(deCardId: string | null | undefined, paraCardId: string | null | undefined): Promise<void> {
  if (!deCardId || !paraCardId) return;
  const v = await lerParcelasBoleto(deCardId);
  if (v) await gravarParcelasBoleto(paraCardId, v);
}
