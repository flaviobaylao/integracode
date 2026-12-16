// server/distribuidor.ts
// =============================================================================
// DISTRIBUIDOR (Amorix) — 19/nov/2026
//
// A Amorix existe em dois registros: o CLIENTE (customers.is_distribuidor) que compra da Honest
// (sell-in, fluxo normal do pipeline) e o VENDEDOR (users.seller_type = 'distribuidor') que e' a
// carteira dos clientes finais atendidos por ela.
//
// Regras implementadas aqui (usadas pelo pipeline, pelas rotas de venda e pelo agente WhatsApp):
//  1. Pedido de cliente cuja carteira e' um distribuidor = SELL-OUT: nao fatura pela Honest. Entra
//     em 'pedido' e, em vez de 'a_faturar', vai para a raia 'amorix' (PDF enviado a Amorix) e
//     dali para 'entregue' (entrega feita pela Amorix). Sem NF-e, sem titulo, sem baixa de estoque.
//  2. So' admin, administracao e coordenacao podem LANCAR pedido para esses clientes. Vendedor,
//     telemarketing, IA e demais perfis sao barrados (tela + servidor).
//  3. Excecao: gestor pode marcar "Faturar pela Honest" no card (faturar_honest_por) — o pedido
//     passa a seguir o fluxo normal.
// =============================================================================
import { db } from "./db";
import { sql } from "drizzle-orm";

export const PAPEIS_PODEM_LANCAR_PARA_DISTRIBUIDOR = ['admin', 'administrative', 'coordinator'] as const;

export type InfoDistribuidor = {
  sellout: boolean;            // cliente final da carteira de um distribuidor
  clienteDistribuidor: boolean; // o proprio cliente e' o distribuidor (compra da Honest)
  distribuidorId: string | null;
  distribuidorNome: string | null;
};

const cache = new Map<string, { at: number; v: InfoDistribuidor }>();
const TTL = 60_000;

/** Classifica o cliente: e' o distribuidor, e' cliente final de um distribuidor, ou nenhum. */
export async function infoDistribuidorDoCliente(customerId: string | null | undefined): Promise<InfoDistribuidor> {
  const vazio: InfoDistribuidor = { sellout: false, clienteDistribuidor: false, distribuidorId: null, distribuidorNome: null };
  if (!customerId) return vazio;
  const hit = cache.get(customerId);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  try {
    const r: any = await db.execute(sql`
      SELECT c.is_distribuidor,
             u.id AS dist_id,
             TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS dist_nome
      FROM customers c
      LEFT JOIN users u ON u.id = c.seller_id AND u.seller_type = 'distribuidor' AND u.is_active = true
      WHERE c.id = ${customerId}
      LIMIT 1`);
    const row = r.rows?.[0];
    const v: InfoDistribuidor = row
      ? {
          clienteDistribuidor: !!row.is_distribuidor,
          sellout: !row.is_distribuidor && !!row.dist_id,
          distribuidorId: row.dist_id || null,
          distribuidorNome: row.dist_nome || null,
        }
      : vazio;
    cache.set(customerId, { at: Date.now(), v });
    return v;
  } catch (e: any) {
    console.warn('[DISTRIBUIDOR] infoDistribuidorDoCliente:', e?.message || e);
    return vazio;
  }
}

export function papelPodeLancarParaDistribuidor(role: string | null | undefined): boolean {
  return (PAPEIS_PODEM_LANCAR_PARA_DISTRIBUIDOR as readonly string[]).includes(String(role || ''));
}

/** Mensagem padrao de bloqueio (tela e API). */
export function mensagemBloqueioDistribuidor(nome?: string | null): string {
  return `Cliente atendido pela ${nome || 'Amorix'} — pedidos para esta carteira só pela administração (admin, administrativo ou coordenação).`;
}

/**
 * Verifica se `user` pode lancar pedido para `customerId`. Devolve null quando pode, ou a mensagem
 * de bloqueio quando nao pode. Quem chama responde 403 com { code: 'DISTRIBUIDOR_SOMENTE_ADMIN' }.
 */
export async function bloqueioLancamentoDistribuidor(user: any, customerId: string | null | undefined): Promise<string | null> {
  const info = await infoDistribuidorDoCliente(customerId);
  if (!info.sellout) return null;
  if (papelPodeLancarParaDistribuidor(user?.role)) return null;
  return mensagemBloqueioDistribuidor(info.distribuidorNome);
}

/** Ids dos usuarios do tipo distribuidor (para as telas saberem quais carteiras sao bloqueadas). */
export async function vendedoresDistribuidores(): Promise<Array<{ id: string; nome: string; customerId: string | null }>> {
  try {
    const r: any = await db.execute(sql`
      SELECT id, TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS nome, distribuidor_customer_id
      FROM users WHERE seller_type = 'distribuidor' AND is_active = true ORDER BY first_name`);
    return (r.rows || []).map((x: any) => ({ id: String(x.id), nome: x.nome || 'Distribuidor', customerId: x.distribuidor_customer_id || null }));
  } catch { return []; }
}

/** Estagios que um pedido sell-out NAO pode visitar (sao do faturamento/entrega da Honest). */
export const ESTAGIOS_PROIBIDOS_SELLOUT = new Set(['a_faturar', 'faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb', 'outras_cidades', 'aguardando_rota', 'em_rota']);

// =============================================================================
// BRASÍLIA VIA AMORIX POR VENDEDOR (01/dez/2026, Flavio): "todos os pedidos de Brasília do
// Radilton devem entrar na raia Amorix". Diferente da carteira AMORIX (sell-out puro, só a
// administração lança), aqui o VENDEDOR continua dono da carteira, lança normalmente e leva a
// venda — só o DESTINO do pedido muda: raia Amorix (PDF à Amorix, sem NF da Honest).
// Vale para pedido de cliente de Brasília/DF (cidade Brasília OU UF DF — a mesma regra do BSB)
// que seja da CARTEIRA de um vendedor da lista OU lançado por ele.
// Lista em system_settings 'amorix_vendedores_df' (ids de usuário separados por vírgula),
// editável por GET/PUT /api/distribuidores/config (campo amorixVendedoresDf).
// =============================================================================
export const SETTING_VENDEDORES_DF = 'amorix_vendedores_df';
let _cacheVendDf: { at: number; v: Set<string> } | null = null;

export function invalidarVendedoresDfAmorix(): void { _cacheVendDf = null; }

export async function vendedoresDfAmorix(): Promise<Set<string>> {
  if (_cacheVendDf && Date.now() - _cacheVendDf.at < TTL) return _cacheVendDf.v;
  let v = new Set<string>();
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${SETTING_VENDEDORES_DF} LIMIT 1`);
    const raw = String(r.rows?.[0]?.value || '');
    v = new Set(raw.split(',').map((x) => x.trim()).filter(Boolean));
  } catch (e: any) { console.warn('[DISTRIBUIDOR] vendedoresDfAmorix:', e?.message || e); }
  _cacheVendDf = { at: Date.now(), v };
  return v;
}

// =============================================================================
// CIDADES INTEIRAS VIA AMORIX (12/dez/2026, Flavio): "todos os clientes de Rio Verde também devem
// cair em Amorix". Diferente da regra de Brasília (só vendedores da lista), aqui QUALQUER pedido de
// cliente dessas cidades vai para a raia Amorix (PDF à Amorix, sem NF da Honest); o vendedor
// continua dono da carteira e leva a venda. Lista em system_settings 'amorix_cidades' (nomes
// separados por vírgula, comparação sem acento/maiúsculas, cidade EXATA). Sem a chave → RIO VERDE.
// Editável por GET/PUT /api/distribuidores/config (campo amorixCidades).
// =============================================================================
export const SETTING_CIDADES_AMORIX = 'amorix_cidades';
const CIDADES_AMORIX_PADRAO = 'RIO VERDE';
let _cacheCidades: { at: number; v: Set<string> } | null = null;

export function invalidarCidadesAmorix(): void { _cacheCidades = null; }

export async function cidadesAmorix(): Promise<Set<string>> {
  if (_cacheCidades && Date.now() - _cacheCidades.at < TTL) return _cacheCidades.v;
  let raw = CIDADES_AMORIX_PADRAO;
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${SETTING_CIDADES_AMORIX} LIMIT 1`);
    if (r.rows?.length) raw = String(r.rows[0]?.value ?? '');
  } catch (e: any) { console.warn('[DISTRIBUIDOR] cidadesAmorix:', e?.message || e); }
  const v = new Set(raw.split(',').map((x) => _chaveLocal(x)).filter(Boolean));
  _cacheCidades = { at: Date.now(), v };
  return v;
}

/** Cliente de uma cidade atendida inteira pela Amorix (ex.: Rio Verde). */
export async function ehCidadeAmorix(customer: any): Promise<boolean> {
  const c = _chaveLocal(customer?.city);
  if (!c) return false;
  return (await cidadesAmorix()).has(c);
}

const _chaveLocal = (s: any) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
/** Cliente de Brasília/DF (mesma regra do agendamento/BSB: cidade BRASILIA ou UF DF). */
export function ehClienteBrasilia(customer: any): boolean {
  return _chaveLocal(customer?.city) === 'BRASILIA' || _chaveLocal(customer?.state) === 'DF';
}

/**
 * Pedido de Brasília de um vendedor da lista → raia Amorix. `sellerIds` = quem lançou e/ou o dono
 * da carteira do cliente (basta um estar na lista).
 */
export async function selloutPorVendedorDf(customer: any, ...sellerIds: Array<string | null | undefined>): Promise<boolean> {
  if (!customer) return false;
  // Cidade inteira atendida pela Amorix (ex.: Rio Verde) → raia Amorix, qualquer vendedor.
  if (await ehCidadeAmorix(customer)) return true;
  if (!ehClienteBrasilia(customer)) return false;
  const lista = await vendedoresDfAmorix();
  if (!lista.size) return false;
  return sellerIds.some((id) => !!id && lista.has(String(id)));
}
