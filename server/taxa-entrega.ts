// ============================================================================
// TAXA DE ENTREGA DA LOJA (hotsite) — nov/2026
// ----------------------------------------------------------------------------
// Decisão do Flavio (30/11/2026): R$ 10,00 de entrega para todo pedido da loja
// (área atendida = Goiânia e Aparecida; fora dela o checkout já bloqueia).
// Valor em system_settings 'hotsite_taxa_entrega' (padrão 10; 0 desliga).
//
// Onde entra:
//   • computeServerTotal (hotsite-pix.ts) — o valor COBRADO no PIX/cartão/Google Pay
//   • POST /api/public/orders — saleValue do pedido = produtos − desconto + taxa;
//     a taxa fica gravada em sales_cards.delivery_fee
//   • NF-e do pipeline — vai como FRETE (vFrete), rateado nos itens; vNF = vProd − vDesc + vFrete
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

export const TAXA_ENTREGA_PADRAO = 10;

let _cache: { v: number; em: number } | null = null;
export async function taxaEntregaHotsite(): Promise<number> {
  if (_cache && Date.now() - _cache.em < 60000) return _cache.v;
  let v = TAXA_ENTREGA_PADRAO;
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'hotsite_taxa_entrega' LIMIT 1`);
    const raw = r.rows?.[0]?.value;
    if (raw != null && String(raw).replace(/"/g, '').trim() !== '') {
      const n = Number(String(raw).replace(/"/g, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 0) v = Math.round(n * 100) / 100;
    }
  } catch {}
  _cache = { v, em: Date.now() };
  return v;
}

let _colOk = false;
export async function garantirColuna(): Promise<void> {
  if (_colOk) return;
  try { await db.execute(sql.raw('ALTER TABLE sales_cards ADD COLUMN IF NOT EXISTS delivery_fee numeric(10,2) NOT NULL DEFAULT 0')); _colOk = true; } catch {}
}

export async function gravarTaxaNoPedido(salesCardId: string, taxa: number): Promise<void> {
  if (!salesCardId || !(taxa > 0)) return;
  await garantirColuna();
  await db.execute(sql`UPDATE sales_cards SET delivery_fee = ${taxa.toFixed(2)} WHERE id = ${salesCardId}`);
}

/** Frete cobrado no pedido (0 se não houver ou se a coluna ainda não existir). */
export async function freteDoPedido(salesCardId: string | null | undefined): Promise<number> {
  if (!salesCardId) return 0;
  try {
    await garantirColuna();
    const r: any = await db.execute(sql`SELECT delivery_fee FROM sales_cards WHERE id = ${salesCardId} LIMIT 1`);
    const n = Number(r.rows?.[0]?.delivery_fee || 0);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  } catch { return 0; }
}

/** Rateia `total` pelos pesos (último item fecha a conta). */
export function ratear(total: number, pesos: number[]): number[] {
  const soma = pesos.reduce((s, p) => s + (p > 0 ? p : 0), 0);
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < pesos.length; i++) {
    let v = i === pesos.length - 1 ? +(total - acc).toFixed(2) : (soma > 0 ? +(total * ((pesos[i] > 0 ? pesos[i] : 0) / soma)).toFixed(2) : 0);
    if (v < 0) v = 0;
    acc = +(acc + v).toFixed(2);
    out.push(v);
  }
  return out;
}

export function registerTaxaEntrega(app: any) {
  app.get('/api/public/taxa-entrega', async (_req: any, res: any) => {
    try { res.json({ taxa: await taxaEntregaHotsite() }); } catch { res.json({ taxa: TAXA_ENTREGA_PADRAO }); }
  });
}
