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

// ---------------------------------------------------------------------------
// PRAZO DO BOLETO DO PEDIDO (08/dez/2026, pedido do Flavio)
// 1) Bloqueio: boleto com prazo acima de 7 dias vai para Bloqueados (aprovacao manual),
//    EXCETO quando e' exatamente a condicao ja cadastrada no cliente (forma boleto + mesmo
//    prazo, ou o mesmo cronograma de parcelas) — essa condicao ja foi negociada/aprovada.
// 2) Vencimento: o prazo escolhido no pedido passa a valer no faturamento (antes o titulo
//    saia pelo cadastro ou em 7 dias, ignorando a escolha do vendedor). Prazo 7 (o padrao da
//    tela) mantem o cadastro. Vale para pedidos que entram no funil a partir do corte abaixo,
//    para nao mudar o vencimento de pedidos que ja estavam no funil.
// ---------------------------------------------------------------------------
export const PRAZO_DO_PEDIDO_DESDE = new Date('2026-12-08T16:30:00Z');

export function prazoCadastroDoCliente(customer: any): number[] {
  if (!customer || String(customer.paymentMethod || '') !== 'boleto') return [];
  const sched = diasDasParcelas(customer.installmentSchedule ?? customer.installment_schedule);
  if (sched.length) return sched;
  const bd = Number(customer.boletoDays ?? customer.boleto_days);
  return Number.isFinite(bd) && bd > 0 ? [bd] : [];
}

/**
 * Motivo do bloqueio por prazo do boleto, ou null. `parcelas` ja normalizado ("28/35") ou null.
 */
export function motivoBloqueioPrazoBoleto(
  pedido: { paymentMethod?: any; boletoDays?: any; parcelas?: string | null },
  customer: any,
): string | null {
  if (String(pedido.paymentMethod || '') !== 'boleto') return null;
  const dias = pedido.parcelas ? diasDasParcelas(pedido.parcelas) : [Number(pedido.boletoDays) || 7];
  if (!dias.length || Math.max(...dias) <= 7) return null;
  const cad = prazoCadastroDoCliente(customer);
  if (cad.length === dias.length && cad.every((d, i) => d === dias[i])) return null;
  const txt = dias.join('/');
  const cadTxt = cad.length ? ` (cadastro do cliente: ${cad.join('/')} dias)` : '';
  return `Boleto com prazo de ${txt} dias${dias.length > 1 ? ' (2 boletos)' : ''} — acima de 7 dias, requer aprovação manual${cadTxt}`;
}

/** Prazo do boleto gravado no card do pedido: dias unicos e parcelas. */
export async function lerPrazoBoletoDoCard(salesCardId: string | null | undefined): Promise<{ boletoDays: number | null; parcelas: string | null }> {
  if (!salesCardId) return { boletoDays: null, parcelas: null };
  await garantirColunaBoletoParcelas();
  try {
    const r: any = await db.execute(sql`SELECT boleto_days, boleto_parcelas FROM sales_cards WHERE id = ${String(salesCardId)} LIMIT 1`);
    const row = (r?.rows ?? r ?? [])[0];
    if (!row) return { boletoDays: null, parcelas: null };
    return { boletoDays: row.boleto_days != null ? Number(row.boleto_days) : null, parcelas: normalizarParcelas(row.boleto_parcelas) };
  } catch { return { boletoDays: null, parcelas: null }; }
}
