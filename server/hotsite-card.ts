// ============================================================================
// LOJA (HOTSITE) — CARTÃO DE CRÉDITO "PAGAR ANTES" (Cielo E-commerce API 3.0)
// Fluxo síncrono: o checkout envia os dados do cartão → autorizamos e capturamos
// na Cielo → SÓ com pagamento aprovado o pedido é criado (reusando o endpoint
// público existente via chamada interna, igual ao PIX). Cartão NUNCA é gravado
// nem logado — apenas os 4 últimos dígitos vão para a nota do pedido.
// Credenciais via env: CIELO_MERCHANT_ID, CIELO_MERCHANT_KEY, CIELO_ENV
// (production|sandbox; default production). Loja e a vista (1x) — sem parcelamento.
// ============================================================================
import type { Express } from 'express';
import { db } from './db';
import { sql } from 'drizzle-orm';
import { computeServerTotal } from './hotsite-pix';
import { authenticateUser } from './authMiddleware';

const INTERNAL_BASE = 'http://127.0.0.1:' + (process.env.PORT || '8080');

// ============================================================================
// CHAVE GERAL DO CARTAO NA LOJA (03/ago/2026)
// Motivo: a Cielo esta recusando 100% das transacoes com "002 Credenciais
// Invalidas" — o cliente escolhe cartao, nao consegue pagar e o pedido NEM
// CHEGA a existir (o pedido so e criado depois da Cielo aprovar). Enquanto a
// credencial nao for destravada, o cartao sai do checkout.
// Liga/desliga SEM deploy: POST /api/admin/hotsite/cartao {ativo:true|false}
// (system_settings 'hotsite_cartao_ativo'). Env HOTSITE_CARTAO_ATIVO=off tem
// precedencia. Default: ligado (se nada estiver configurado, nada muda).
// ============================================================================
let _cartaoCache: { valor: boolean; at: number } | null = null;
export async function cartaoLojaAtivo(): Promise<boolean> {
  const env = String(process.env.HOTSITE_CARTAO_ATIVO || '').trim().toLowerCase();
  if (env === 'off' || env === 'false' || env === '0') return false;
  if (env === 'on' || env === 'true' || env === '1') return true;
  if (_cartaoCache && (Date.now() - _cartaoCache.at) < 30000) return _cartaoCache.valor;
  let valor = true;
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'hotsite_cartao_ativo' LIMIT 1`);
    const v = String(((r.rows || r || [])[0] || {}).value ?? '').trim().toLowerCase();
    if (v) valor = !(v === 'off' || v === 'false' || v === '0');
  } catch { /* sem a tabela/linha, mantem ligado */ }
  _cartaoCache = { valor, at: Date.now() };
  return valor;
}
export function limparCacheCartaoLoja() { _cartaoCache = null; }
const MSG_CARTAO_OFF = 'Pagamento com cartao temporariamente indisponivel. Finalize por PIX.';

export function cieloConfig() {
  // .trim() blinda contra espaço/quebra-de-linha coladas por engano nas variáveis do Railway,
  // causa comum de "Credenciais Inválidas" retornado pela Cielo.
  const env = String(process.env.CIELO_ENV || 'production').toLowerCase().trim();
  const sandbox = env === 'sandbox';
  return {
    merchantId: (process.env.CIELO_MERCHANT_ID || '').trim(),
    merchantKey: (process.env.CIELO_MERCHANT_KEY || '').trim(),
    apiUrl: sandbox ? 'https://apisandbox.cieloecommerce.cielo.com.br' : 'https://api.cieloecommerce.cielo.com.br',
    queryUrl: sandbox ? 'https://apiquerysandbox.cieloecommerce.cielo.com.br' : 'https://apiquery.cieloecommerce.cielo.com.br',
    sandbox,
    maxInstallments: 1, // parcelamento desativado na loja (a vista)
  };
}

// Diagnóstico seguro das credenciais Cielo (NUNCA expõe os valores; só metadados +
// o retorno cru da Cielo a uma venda-sonda com cartão inválido e Capture=false).
export async function cieloDiag(): Promise<any> {
  const cfg = cieloConfig();
  const rawId = process.env.CIELO_MERCHANT_ID || '';
  const rawKey = process.env.CIELO_MERCHANT_KEY || '';
  const out: any = {
    envVar: process.env.CIELO_ENV ? String(process.env.CIELO_ENV) : '(não definido → produção)',
    ambiente: cfg.sandbox ? 'SANDBOX' : 'PRODUÇÃO',
    apiUrl: cfg.apiUrl,
    merchantId_mascarado: cfg.merchantId ? cfg.merchantId.slice(0, 8) + '…' : '(vazio)',
    merchantId_tamanho: cfg.merchantId.length,
    merchantKey_tamanho: cfg.merchantKey.length,
    merchantId_tinha_espacos: rawId !== rawId.trim() || /\s/.test(rawId),
    merchantKey_tinha_espacos: rawKey !== rawKey.trim() || /\s/.test(rawKey),
  };
  if (!cfg.merchantId || !cfg.merchantKey) { out.erro = 'MerchantId/MerchantKey vazios'; return out; }
  try {
    const resp = await cieloFetch(`${cfg.apiUrl}/1/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
      body: JSON.stringify({
        MerchantOrderId: 'DIAG' + Date.now(),
        Customer: { Name: 'DIAG' },
        Payment: { Type: 'CreditCard', Amount: 100, Installments: 1, Capture: false, CreditCard: { CardNumber: '0000000000000001', Holder: 'DIAG', ExpirationDate: '12/2030', SecurityCode: '123', Brand: 'Visa' } },
      }),
    }, 20000);
    out.httpStatus = resp.status;
    const data: any = await resp.json().catch(() => null);
    if (Array.isArray(data)) out.cieloRetorno = data.map((d: any) => ({ Code: d.Code, Message: d.Message }));
    else if (data && data.Payment) out.cieloRetorno = { Status: data.Payment.Status, ReturnCode: data.Payment.ReturnCode, ReturnMessage: data.Payment.ReturnMessage };
    else out.cieloRetorno = data;
    // Segunda sonda: replica EXATAMENTE o corpo do checkout de produção (createCardSale):
    // Capture=true, SoftDescriptor, Customer.Identity(CPF)+IdentityType, Brand — para ver se
    // algum desses campos dispara a recusa de credencial que a sonda mínima não reproduz.
    try {
      const rf = await cieloFetch(`${cfg.apiUrl}/1/sales`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
        body: JSON.stringify({
          MerchantOrderId: 'DIAGF' + Date.now(),
          Customer: { Name: 'DIAG FULL', Identity: '00000000000', IdentityType: 'CPF' },
          Payment: { Type: 'CreditCard', Amount: 700, Installments: 1, SoftDescriptor: 'HONESTSUCOS', Capture: true, CreditCard: { CardNumber: '4111111111111111', Holder: 'DIAG FULL', ExpirationDate: '12/2032', SecurityCode: '123', Brand: 'Visa' } },
        }),
      }, 20000);
      out.fullHttpStatus = rf.status;
      const df: any = await rf.json().catch(() => null);
      if (Array.isArray(df)) out.fullRetorno = df.map((d: any) => ({ Code: d.Code, Message: d.Message }));
      else if (df && df.Payment) out.fullRetorno = { Status: df.Payment.Status, ReturnCode: df.Payment.ReturnCode, ReturnMessage: df.Payment.ReturnMessage };
      else out.fullRetorno = df;
    } catch (e: any) { out.fullProbeError = String(e?.message || e); }
    // ISOLAMENTO: liga UM campo por vez sobre a base minima p/ achar qual dispara o 002.
    // Cartao 4111... nao e cartao real em producao -> nunca gera cobranca (so testa o campo).
    try {
      const baseCard = { CardNumber: '4111111111111111', Holder: 'DIAG', ExpirationDate: '12/2032', SecurityCode: '123', Brand: 'Visa' };
      const probe = async (label: string, payment: any, customer: any) => {
        try {
          const r = await cieloFetch(`${cfg.apiUrl}/1/sales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
            body: JSON.stringify({ MerchantOrderId: 'DG' + label + Date.now(), Customer: customer, Payment: payment }),
          }, 20000);
          const d: any = await r.json().catch(() => null);
          const p = (d && d.Payment) ? { Status: d.Payment.Status, ReturnCode: d.Payment.ReturnCode, ReturnMessage: d.Payment.ReturnMessage } : d;
          return { http: r.status, ret: p };
        } catch (e: any) { return { error: String(e?.message || e) }; }
      };
      out.isolamento = {
        base_capFalse: await probe('a', { Type: 'CreditCard', Amount: 700, Installments: 1, Capture: false, CreditCard: baseCard }, { Name: 'DIAG' }),
        captureTrue: await probe('b', { Type: 'CreditCard', Amount: 700, Installments: 1, Capture: true, CreditCard: baseCard }, { Name: 'DIAG' }),
        softDescriptor: await probe('c', { Type: 'CreditCard', Amount: 700, Installments: 1, Capture: false, SoftDescriptor: 'HONESTSUCOS', CreditCard: baseCard }, { Name: 'DIAG' }),
        identityCPF: await probe('d', { Type: 'CreditCard', Amount: 700, Installments: 1, Capture: false, CreditCard: baseCard }, { Name: 'DIAG', Identity: '00000000000', IdentityType: 'CPF' }),
      };
    } catch (e: any) { out.isolamentoError = String(e?.message || e); }
    // Leitura: httpStatus 400/401 com mensagem de credencial => credenciais/ambiente errados.
    // Payment com Status/ReturnCode (mesmo recusado por cartão inválido) => credenciais OK.
    out.diagnostico = (out.httpStatus >= 200 && out.httpStatus < 300 && out.cieloRetorno && 'Status' in out.cieloRetorno)
      ? 'CREDENCIAIS OK (Cielo aceitou a autenticação; a recusa anterior era do cartão/decline, não das credenciais)'
      : 'CREDENCIAIS/AMBIENTE RECUSADOS pela Cielo (ver cieloRetorno)';
  } catch (e: any) { out.probeError = String(e?.message || e); }
  return out;
}

function onlyDigits(s: any): string { return String(s || '').replace(/\D/g, ''); }

// Detecção de bandeira pelo BIN (Elo/Hipercard antes de Visa/Master, pois os ranges se sobrepõem)
export function detectBrand(cardNumber: string): string {
  const n = onlyDigits(cardNumber);
  if (/^(4011(78|79)|43(1274|8935)|45(1416|7393|763(1|2))|50(4175|6699|67[0-6][0-9]|677[0-8])|509\d{3}|627780|63(6297|6368)|65(0(0(3([1-3]|[5-9])|4([0-9])|5[0-1])|4(0[5-9]|[1-3][0-9]|8[5-9]|9[0-9])|5([0-2][0-9]|3[0-8]|4[1-9]|[5-8][0-9]|9[0-8])|7(0[0-9]|1[0-8]|2[0-7])|9(0[1-9]|[1-6][0-9]|7[0-8]))|16(5[2-9]|[6-7][0-9])|50(0[0-9]|1[0-9]|2[1-9]|[3-4][0-9]|5[0-8])))/.test(n)) return 'Elo';
  if (/^(606282|3841(0|4|6))/.test(n)) return 'Hipercard';
  if (/^3[47]/.test(n)) return 'Amex';
  if (/^(5[1-5]|2(2[2-9]|[3-6][0-9]|7[01]|720))/.test(n)) return 'Master';
  if (/^4/.test(n)) return 'Visa';
  if (/^(30[1-5]|36|38)/.test(n)) return 'Diners';
  return 'Visa';
}

export function luhnOk(cardNumber: string): boolean {
  const n = onlyDigits(cardNumber);
  if (n.length < 13 || n.length > 19) return false;
  let sum = 0, dbl = false;
  for (let i = n.length - 1; i >= 0; i--) {
    let d = n.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}

export interface CardSaleResult {
  approved: boolean;
  status?: number;
  paymentId?: string;
  tid?: string;
  authorizationCode?: string;
  returnCode?: string;
  returnMessage?: string;
  raw?: any;
  networkError?: boolean;
}

async function cieloFetch(url: string, opts: any, timeoutMs = 35000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

// Venda com captura automática (uma única tentativa — NUNCA repetir para não cobrar 2x)
export async function createCardSale(params: {
  merchantOrderId: string;
  amountCents: number;
  installments: number;
  customerName: string;
  customerIdentity?: string;
  customerEmail?: string | null;
  card: { number: string; holder: string; expiry: string; cvv: string };
}): Promise<CardSaleResult> {
  const cfg = cieloConfig();
  const exp = params.card.expiry.trim(); // MM/AA ou MM/AAAA
  const m = exp.match(/^(\d{2})\s*\/\s*(\d{2}|\d{4})$/);
  const expiration = m ? `${m[1]}/${m[2].length === 2 ? '20' + m[2] : m[2]}` : exp;

  const body: any = {
    MerchantOrderId: params.merchantOrderId,
    Customer: {
      Name: params.customerName.slice(0, 100),
    },
    Payment: {
      Type: 'CreditCard',
      Amount: params.amountCents,
      Installments: params.installments,
      SoftDescriptor: 'HONESTSUCOS',
      Capture: true,
      CreditCard: {
        CardNumber: onlyDigits(params.card.number),
        Holder: params.card.holder.slice(0, 60),
        ExpirationDate: expiration,
        SecurityCode: onlyDigits(params.card.cvv),
        Brand: detectBrand(params.card.number),
      },
    },
  };
  if (params.customerIdentity) { body.Customer.Identity = onlyDigits(params.customerIdentity); body.Customer.IdentityType = onlyDigits(params.customerIdentity).length === 14 ? 'CNPJ' : 'CPF'; }
  if (params.customerEmail) body.Customer.Email = String(params.customerEmail).slice(0, 100);

  try {
    const resp = await cieloFetch(`${cfg.apiUrl}/1/sales`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        MerchantId: cfg.merchantId,
        MerchantKey: cfg.merchantKey,
      },
      body: JSON.stringify(body),
    });
    const data: any = await resp.json().catch(() => null);
    if (!resp.ok || !data) {
      const msg = Array.isArray(data) ? (data[0]?.Message || 'Erro Cielo') : (data?.Message || `HTTP ${resp.status}`);
      console.error(`❌ [LOJA-CARTAO] Cielo recusou a requisição (${resp.status}): ${msg}`);
      return { approved: false, returnMessage: String(msg) };
    }
    const p = data.Payment || {};
    const approved = p.Status === 2 || p.Status === 1; // 2=capturado; 1=autorizado
    console.log(`💳 [LOJA-CARTAO] Cielo status=${p.Status} code=${p.ReturnCode} paymentId=${p.PaymentId} order=${params.merchantOrderId}`);
    return {
      approved,
      status: p.Status,
      paymentId: p.PaymentId,
      tid: p.Tid,
      authorizationCode: p.AuthorizationCode,
      returnCode: String(p.ReturnCode || ''),
      returnMessage: String(p.ReturnMessage || ''),
    };
  } catch (e: any) {
    console.error('❌ [LOJA-CARTAO] Falha de rede na Cielo:', e?.message || e);
    return { approved: false, networkError: true, returnMessage: 'network' };
  }
}

// Venda Google Pay (Wallet) — captura automática, à vista. Cielo decripta o token.
export async function createGooglePaySale(params: {
  merchantOrderId: string; amountCents: number;
  customerName: string; customerIdentity?: string; customerEmail?: string | null;
  googlePayToken: string;
}): Promise<CardSaleResult> {
  const cfg = cieloConfig();
  const walletKey = Buffer.from(String(params.googlePayToken)).toString('base64');
  const body: any = {
    MerchantOrderId: params.merchantOrderId,
    Customer: { Name: params.customerName.slice(0, 100) },
    Payment: {
      Type: 'CreditCard', Amount: params.amountCents, Installments: 1,
      SoftDescriptor: 'HONESTSUCOS', Capture: true,
      Wallet: { Type: 'Googlepay', WalletKey: walletKey },
    },
  };
  if (params.customerIdentity) { body.Customer.Identity = onlyDigits(params.customerIdentity); body.Customer.IdentityType = onlyDigits(params.customerIdentity).length === 14 ? 'CNPJ' : 'CPF'; }
  if (params.customerEmail) body.Customer.Email = String(params.customerEmail).slice(0, 100);
  try {
    const resp = await cieloFetch(`${cfg.apiUrl}/1/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
      body: JSON.stringify(body),
    });
    const data: any = await resp.json().catch(() => null);
    if (!resp.ok || !data) {
      const msg = Array.isArray(data) ? (data[0]?.Message || 'Erro Cielo') : (data?.Message || `HTTP ${resp.status}`);
      console.error(`❌ [LOJA-GPAY] Cielo recusou (${resp.status}): ${msg}`);
      return { approved: false, returnMessage: String(msg) };
    }
    const p = data.Payment || {};
    const approved = p.Status === 2 || p.Status === 1;
    console.log(`💳 [LOJA-GPAY] Cielo status=${p.Status} code=${p.ReturnCode} paymentId=${p.PaymentId} order=${params.merchantOrderId}`);
    return { approved, status: p.Status, paymentId: p.PaymentId, tid: p.Tid, authorizationCode: p.AuthorizationCode, returnCode: String(p.ReturnCode || ''), returnMessage: String(p.ReturnMessage || '') };
  } catch (e: any) {
    console.error('❌ [LOJA-GPAY] Falha de rede na Cielo:', e?.message || e);
    return { approved: false, networkError: true, returnMessage: 'network' };
  }
}

// Consulta por MerchantOrderId (para desambiguar falha de rede pós-envio)
export async function queryByMerchantOrderId(merchantOrderId: string): Promise<CardSaleResult | null> {
  const cfg = cieloConfig();
  try {
    const resp = await cieloFetch(`${cfg.queryUrl}/1/sales?merchantOrderId=${encodeURIComponent(merchantOrderId)}`, {
      method: 'GET',
      headers: { MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
    }, 20000);
    if (!resp.ok) return null;
    const data: any = await resp.json().catch(() => null);
    const pay = data?.Payments?.[0];
    if (!pay || !pay.PaymentId) return null;
    // Busca o detalhe para saber o status real
    const det = await cieloFetch(`${cfg.queryUrl}/1/sales/${pay.PaymentId}`, {
      method: 'GET',
      headers: { MerchantId: cfg.merchantId, MerchantKey: cfg.merchantKey },
    }, 20000);
    const dd: any = await det.json().catch(() => null);
    const p = dd?.Payment || {};
    return { approved: p.Status === 2 || p.Status === 1, status: p.Status, paymentId: p.PaymentId, returnCode: String(p.ReturnCode || ''), returnMessage: String(p.ReturnMessage || '') };
  } catch { return null; }
}

let _tableReady = false;
export async function ensureHotsiteCardTable(): Promise<void> { return ensureTable(); }
async function ensureTable(): Promise<void> {
  if (_tableReady) return;
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS hotsite_card_payments (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_order_id varchar NOT NULL,
    payment_id varchar,
    amount numeric(10,2) NOT NULL,
    installments int DEFAULT 1,
    card_last4 varchar,
    card_brand varchar,
    status varchar NOT NULL DEFAULT 'processing',
    return_code varchar,
    return_message text,
    order_id varchar,
    order_number varchar,
    payload text,
    error text,
    created_at timestamp DEFAULT now(),
    updated_at timestamp DEFAULT now()
  )`));
  _tableReady = true;
}

export function friendlyDecline(code: string, msg: string): string {
  const known: Record<string, string> = {
    '05': 'Cartão não autorizado pelo banco emissor. Verifique os dados ou tente outro cartão.',
    '51': 'Saldo/limite insuficiente.',
    '54': 'Cartão vencido — confira a validade.',
    '57': 'Transação não permitida para este cartão.',
    '78': 'Cartão bloqueado — contate o banco emissor.',
    'GF': 'Transação não autorizada. Tente novamente ou use outro cartão.',
    'BP': 'Transação não autorizada pelo emissor.',
  };
  return known[code] || (msg && msg !== 'Denied' ? `Pagamento não autorizado (${msg}).` : 'Pagamento não autorizado. Verifique os dados do cartão ou tente outro.');
}

export function registerHotsiteCard(app: Express): void {
  // 🎟️ COTAÇÃO DO PEDIDO (26/ago/2026) — leitura pura: não cobra, não cria, não resgata.
  //
  // POR QUE EXISTE: no cartão e no Google Pay a tela mostrava `order.totalAmount`, que é a
  // soma crua dos itens do carrinho (o front nunca desconta — ver hotsite/src/App.tsx,
  // calculateTotal()). O servidor já cobrava o valor COM cupom (amountCents sai de
  // computeServerTotal), então o cliente digitava o cupom, via o preço CHEIO na tela de
  // cartão e na folha do Google Pay, e concluía que cupom não vale no cartão. No Google Pay
  // é pior que estético: a carteira declara `totalPriceStatus:'FINAL'` — anunciar um valor
  // e cobrar outro é divergência de integração.
  //
  // Devolve o MESMO cálculo que a cobrança usa. O resgate continua acontecendo uma única
  // vez, no POST /api/public/orders, com o número do pedido como orderRef.
  app.post('/api/public/orders/quote', async (req, res) => {
    try {
      const order = (req.body && req.body.order) || req.body || {};
      const totals = await computeServerTotal(order);
      if ('error' in totals) return res.status(400).json({ message: totals.error });
      const desconto = Math.round((totals.subtotal + totals.taxaEntrega - totals.total) * 100) / 100;
      res.json({
        subtotal: totals.subtotal,
        taxaEntrega: totals.taxaEntrega,
        total: totals.total,
        discount: desconto > 0 ? desconto : 0,
        couponDiscount: totals.cupom
          ? { code: totals.cupom.code, amount: totals.cupom.discount, total: totals.total }
          : null,
        referralDiscount: (!totals.cupom && totals.refPct > 0)
          ? { pct: totals.refPct, amount: totals.refDiscount, total: totals.total }
          : null,
      });
    } catch (e: any) {
      console.error('❌ [LOJA-COTACAO] falhou:', e?.message || e);
      res.status(500).json({ message: 'Não foi possível calcular o total agora.' });
    }
  });

  // Paga com cartão e, SÓ se aprovado, cria o pedido (síncrono)
  app.post('/api/public/orders/card/pay', async (req, res) => {
    try {
      await ensureTable();
      if (!(await cartaoLojaAtivo())) return res.status(503).json({ message: MSG_CARTAO_OFF });
      const cfg = cieloConfig();
      if (!cfg.merchantId || !cfg.merchantKey) {
        return res.status(503).json({ message: 'Pagamento com cartão indisponível no momento.' });
      }
      const body = req.body || {};
      const order = body.order || {};
      const card = body.card || {};
      const c = order.customer || {};

      // Validações leves (espelham o endpoint de pedido)
      if (!String(c.name || '').trim()) return res.status(400).json({ message: 'Nome é obrigatório' });
      if (onlyDigits(c.phone).length < 10) return res.status(400).json({ message: 'Telefone inválido' });
      if (!String(c.address || '').trim()) return res.status(400).json({ message: 'Endereço é obrigatório' });
      if ((c.customerType || 'pessoa_fisica') === 'pessoa_fisica' && onlyDigits(c.cpfCnpj).length !== 11) {
        return res.status(400).json({ message: 'CPF é obrigatório e deve ter 11 dígitos' });
      }
      if (order.paymentMethod !== 'card') return res.status(400).json({ message: 'Método de pagamento deve ser cartão' });

      // Validações do cartão (sem nunca logar/persistir os dados)
      if (!luhnOk(card.number)) return res.status(400).json({ message: 'Número de cartão inválido' });
      if (!String(card.holder || '').trim()) return res.status(400).json({ message: 'Informe o nome impresso no cartão' });
      if (!/^\d{2}\s*\/\s*(\d{2}|\d{4})$/.test(String(card.expiry || '').trim())) return res.status(400).json({ message: 'Validade inválida (use MM/AA)' });
      if (!/^\d{3,4}$/.test(onlyDigits(card.cvv))) return res.status(400).json({ message: 'CVV inválido' });

      const totals = await computeServerTotal(order);
      if ('error' in totals) return res.status(400).json({ message: totals.error });
      const clientTotal = Number(order.totalAmount) || 0;
      // Confere contra o SUBTOTAL (sem desconto de indicacao) — o front envia a soma pura
      // dos itens. Sem isto, cliente com indicacao/recompensa era barrado no checkout.
      if (Math.abs(totals.subtotal - clientTotal) > 0.01) {
        return res.status(400).json({ message: 'O total do pedido não corresponde aos preços atuais dos produtos', serverTotal: totals.subtotal });
      }

      // 🔒 PEDIDO MINIMO — antes de autorizar o cartao. Base = SUBTOTAL BRUTO (sem cupom
      // nem indicacao); o desconto entra no valor cobrado, depois que a trava liberou.
      {
        const { barrarSeAbaixoDoMinimo } = await import('./canais-routes');
        const barrado = await barrarSeAbaixoDoMinimo(order.priceTable, totals.subtotal);
        if (barrado) {
          console.warn('🔒 [LOJA-CARTAO] cobranca recusada por pedido minimo:', barrado.subtotal, '<', barrado.minimo);
          return res.status(400).json(barrado);
        }
      }

      // 🚚 AREA DE ENTREGA — antes de autorizar o cartao (mesma regra do PIX).
      {
        const { barrarSeForaDaAreaDeEntrega } = await import('./entrega-area');
        const fora = barrarSeForaDaAreaDeEntrega(order?.customer?.address);
        if (fora) {
          console.warn('🚚 [LOJA-CARTAO] cobranca recusada — fora da area de entrega:', fora.cidade + '/' + fora.uf);
          return res.status(400).json(fora);
        }
      }
      // 📦 PACK FECHADO PARA CNPJ — antes de autorizar o cartao (mesma regra do PIX).
      {
        const { barrarPackPJDoPedido } = await import('./pack-pj-pedido');
        const pack = await barrarPackPJDoPedido(order?.customer?.cpfCnpj, order?.customer?.customerType, order?.items);
        if (pack) {
          console.warn('📦 [LOJA-CARTAO] cobranca recusada — pack incompleto (CNPJ)');
          return res.status(400).json(pack);
        }
      }
      if (totals.total <= 0) return res.status(400).json({ message: 'Total inválido' });

      const installments = Math.max(1, Math.min(cfg.maxInstallments, parseInt(body.installments, 10) || 1));
      const amountCents = Math.round(totals.total * 100);
      const merchantOrderId = 'LOJA' + Date.now() + Math.floor(Math.random() * 1000);
      const last4 = onlyDigits(card.number).slice(-4);
      const brand = detectBrand(card.number);

      // Registra a tentativa ANTES de cobrar (conciliação; payload SEM dados de cartão)
      const ins: any = await db.execute(sql`INSERT INTO hotsite_card_payments (merchant_order_id, amount, installments, card_last4, card_brand, status, payload) VALUES (${merchantOrderId}, ${totals.total.toFixed(2)}, ${installments}, ${last4}, ${brand}, 'processing', ${JSON.stringify(order)}) RETURNING id`);
      const rowId = ((ins.rows || ins)[0] || {}).id;

      // Diario: mesma razao do PIX — a tentativa de compra passa a ser visivel antes
      // de a Cielo responder.
      try {
        const { journalCheckoutStarted } = await import('./order-journal');
        void journalCheckoutStarted(order, 'card', String(rowId));
      } catch { /* diario nunca bloqueia a venda */ }

      let sale = await createCardSale({
        merchantOrderId,
        amountCents,
        installments,
        customerName: String(c.name),
        customerIdentity: c.cpfCnpj || undefined,
        customerEmail: c.email || null,
        card: { number: String(card.number), holder: String(card.holder), expiry: String(card.expiry), cvv: String(card.cvv) },
      });

      // Falha de rede APÓS envio: consulta antes de declarar erro (evita cobrança perdida)
      if (sale.networkError) {
        const q = await queryByMerchantOrderId(merchantOrderId);
        if (q) sale = q;
      }

      if (!sale.approved) {
        await db.execute(sql`UPDATE hotsite_card_payments SET status = 'denied', payment_id = ${sale.paymentId || null}, return_code = ${sale.returnCode || null}, return_message = ${sale.returnMessage || null}, updated_at = now() WHERE id = ${rowId}`);
        if (sale.networkError) return res.status(502).json({ message: 'Não conseguimos falar com a operadora. Nada foi cobrado — tente novamente.' });
        return res.status(402).json({ message: friendlyDecline(sale.returnCode || '', sale.returnMessage || '') });
      }

      // APROVADO → cria o pedido reusando o endpoint real
      await db.execute(sql`UPDATE hotsite_card_payments SET status = 'paid', payment_id = ${sale.paymentId || null}, return_code = ${sale.returnCode || null}, return_message = ${sale.returnMessage || null}, updated_at = now() WHERE id = ${rowId}`);
      try {
        const resp = await fetch(`${INTERNAL_BASE}/api/public/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order),
        });
        const data: any = await resp.json();
        if (!resp.ok || !data?.orderId) throw new Error(data?.message || `HTTP ${resp.status}`);

        await db.execute(sql`UPDATE hotsite_card_payments SET order_id = ${data.orderId}, order_number = ${data.orderNumber || null}, updated_at = now() WHERE id = ${rowId}`);
        try {
          const { journalCheckoutLinked } = await import('./order-journal');
          void journalCheckoutLinked(String(rowId), { orderNumber: data.orderNumber, salesCardId: data.orderId });
        } catch { /* diario nunca bloqueia a venda */ }
        try {
          await db.execute(sql`UPDATE sales_cards SET notes = COALESCE(notes,'') || ${'\n💳 CARTÃO APROVADO na loja (Cielo PaymentId ' + (sale.paymentId || '?') + ', ' + brand + ' final ' + last4 + ', ' + installments + 'x) — pedido criado após confirmação do pagamento.'} WHERE id = ${data.orderId}`);
        } catch { /* nota é cosmética */ }
        console.log(`✅ [LOJA-CARTAO] Pedido criado após cartão aprovado: ${data.orderNumber} (payment ${sale.paymentId})`);
        // Pedido JÁ PAGO não espera: envia imediatamente ao pipeline de faturamento
        try {
          const { reconcilePendingOrders } = await import('./billing-pipeline-routes');
          const r = await reconcilePendingOrders({ apply: true, minAgeMinutes: 0, cardIds: [data.orderId] });
          console.log(`🚀 [LOJA-CARTAO] Pedido pago enviado ao pipeline imediatamente (recovered=${r?.recovered}).`);
        } catch (e2: any) {
          console.warn('⚠️ [LOJA-CARTAO] Envio imediato ao pipeline falhou (cron recupera em ≤90min):', e2?.message || e2);
        }
        return res.status(201).json({ success: true, orderId: data.orderId, orderNumber: data.orderNumber, paymentId: sale.paymentId, installments, brand, last4 });
      } catch (e: any) {
        // Cobrado mas pedido falhou → registro fica para ação manual (dinheiro seguro)
        await db.execute(sql`UPDATE hotsite_card_payments SET status = 'paid_order_error', error = ${String(e?.message || e)}, updated_at = now() WHERE id = ${rowId}`);
        console.error(`❌ [LOJA-CARTAO] Cartão aprovado mas falha ao criar pedido (payment ${sale.paymentId}):`, e?.message || e);
        return res.status(201).json({ success: true, orderPending: true, paymentId: sale.paymentId, message: 'Pagamento aprovado! Seu pedido está sendo registrado — guarde este código.' });
      }
    } catch (e: any) {
      console.error('❌ [LOJA-CARTAO] Erro no card/pay:', e?.message || e);
      res.status(500).json({ message: 'Erro ao processar o pagamento. Tente novamente.' });
    }
  });

  // Google Pay: token da carteira -> Cielo -> SO se aprovado cria o pedido
  app.post('/api/public/orders/card/pay-googlepay', async (req, res) => {
    if (!(await cartaoLojaAtivo())) return res.status(503).json({ message: MSG_CARTAO_OFF });
    try {
      await ensureTable();
      const cfg = cieloConfig();
      if (!cfg.merchantId || !cfg.merchantKey) return res.status(503).json({ message: 'Pagamento indisponível no momento.' });
      const body = req.body || {}; const order = body.order || {}; const c = order.customer || {};
      const token = body.googlePayToken;
      if (!token) return res.status(400).json({ message: 'Token do Google Pay ausente' });
      if (!String(c.name || '').trim()) return res.status(400).json({ message: 'Nome é obrigatório' });
      if (onlyDigits(c.phone).length < 10) return res.status(400).json({ message: 'Telefone inválido' });
      if (!String(c.address || '').trim()) return res.status(400).json({ message: 'Endereço é obrigatório' });
      if ((c.customerType || 'pessoa_fisica') === 'pessoa_fisica' && onlyDigits(c.cpfCnpj).length !== 11) return res.status(400).json({ message: 'CPF é obrigatório e deve ter 11 dígitos' });
      if (order.paymentMethod !== 'card') return res.status(400).json({ message: 'Método de pagamento deve ser cartão' });

      const totals = await computeServerTotal(order);
      if ('error' in totals) return res.status(400).json({ message: totals.error });
      // Mesma regra do cartao: confere contra o subtotal sem desconto (ver computeServerTotal).
      if (Math.abs(totals.subtotal - (Number(order.totalAmount) || 0)) > 0.01) return res.status(400).json({ message: 'O total do pedido não corresponde aos preços atuais dos produtos', serverTotal: totals.subtotal });
      if (totals.total <= 0) return res.status(400).json({ message: 'Total inválido' });

      // 🔒 PEDIDO MINIMO — mesma regra do cartao/PIX, sobre o subtotal BRUTO.
      {
        const { barrarSeAbaixoDoMinimo } = await import('./canais-routes');
        const barrado = await barrarSeAbaixoDoMinimo(order.priceTable, totals.subtotal);
        if (barrado) {
          console.warn('🔒 [LOJA-GPAY] cobranca recusada por pedido minimo:', barrado.subtotal, '<', barrado.minimo);
          return res.status(400).json(barrado);
        }
      }

      // 🚚 AREA DE ENTREGA — antes de autorizar o Google Pay (mesma regra do PIX).
      {
        const { barrarSeForaDaAreaDeEntrega } = await import('./entrega-area');
        const fora = barrarSeForaDaAreaDeEntrega(order?.customer?.address);
        if (fora) {
          console.warn('🚚 [LOJA-GPAY] cobranca recusada — fora da area de entrega:', fora.cidade + '/' + fora.uf);
          return res.status(400).json(fora);
        }
      }

      // 📦 PACK FECHADO PARA CNPJ — antes de autorizar o Google Pay.
      {
        const { barrarPackPJDoPedido } = await import('./pack-pj-pedido');
        const pack = await barrarPackPJDoPedido(order?.customer?.cpfCnpj, order?.customer?.customerType, order?.items);
        if (pack) {
          console.warn('📦 [LOJA-GPAY] cobranca recusada — pack incompleto (CNPJ)');
          return res.status(400).json(pack);
        }
      }

      const amountCents = Math.round(totals.total * 100);
      const merchantOrderId = 'LOJAGP' + Date.now() + Math.floor(Math.random() * 1000);
      const ins: any = await db.execute(sql`INSERT INTO hotsite_card_payments (merchant_order_id, amount, installments, card_brand, status, payload) VALUES (${merchantOrderId}, ${totals.total.toFixed(2)}, 1, ${'GooglePay'}, 'processing', ${JSON.stringify(order)}) RETURNING id`);
      const rowId = ((ins.rows || ins)[0] || {}).id;

      // Diario: mesma razao do PIX — a tentativa de compra passa a ser visivel antes
      // de a Cielo responder.
      try {
        const { journalCheckoutStarted } = await import('./order-journal');
        void journalCheckoutStarted(order, 'card', String(rowId));
      } catch { /* diario nunca bloqueia a venda */ }

      let sale = await createGooglePaySale({ merchantOrderId, amountCents, customerName: String(c.name), customerIdentity: c.cpfCnpj || undefined, customerEmail: c.email || null, googlePayToken: String(token) });
      if (sale.networkError) { const q = await queryByMerchantOrderId(merchantOrderId); if (q) sale = q; }

      if (!sale.approved) {
        await db.execute(sql`UPDATE hotsite_card_payments SET status='denied', payment_id=${sale.paymentId||null}, return_code=${sale.returnCode||null}, return_message=${sale.returnMessage||null}, updated_at=now() WHERE id=${rowId}`);
        if (sale.networkError) return res.status(502).json({ message: 'Não conseguimos falar com a operadora. Nada foi cobrado — tente novamente.' });
        return res.status(402).json({ message: friendlyDecline(sale.returnCode || '', sale.returnMessage || '') });
      }

      await db.execute(sql`UPDATE hotsite_card_payments SET status='paid', payment_id=${sale.paymentId||null}, return_code=${sale.returnCode||null}, return_message=${sale.returnMessage||null}, updated_at=now() WHERE id=${rowId}`);
      try {
        const resp = await fetch(`${INTERNAL_BASE}/api/public/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order) });
        const data: any = await resp.json();
        if (!resp.ok || !data?.orderId) throw new Error(data?.message || `HTTP ${resp.status}`);
        await db.execute(sql`UPDATE hotsite_card_payments SET order_id=${data.orderId}, order_number=${data.orderNumber||null}, updated_at=now() WHERE id=${rowId}`);
        try {
          const { journalCheckoutLinked } = await import('./order-journal');
          void journalCheckoutLinked(String(rowId), { orderNumber: data.orderNumber, salesCardId: data.orderId });
        } catch { /* diario nunca bloqueia a venda */ }
        try { await db.execute(sql`UPDATE sales_cards SET notes = COALESCE(notes,'') || ${' 💳 GOOGLE PAY APROVADO na loja (Cielo PaymentId ' + (sale.paymentId || '?') + ') — pedido criado após confirmação do pagamento.'} WHERE id = ${data.orderId}`); } catch {}
        try { const { reconcilePendingOrders } = await import('./billing-pipeline-routes'); await reconcilePendingOrders({ apply: true, minAgeMinutes: 0, cardIds: [data.orderId] }); } catch (e2: any) { console.warn('⚠️ [LOJA-GPAY] envio imediato ao pipeline falhou:', e2?.message || e2); }
        return res.status(201).json({ success: true, orderId: data.orderId, orderNumber: data.orderNumber, paymentId: sale.paymentId, brand: 'GooglePay' });
      } catch (e: any) {
        await db.execute(sql`UPDATE hotsite_card_payments SET status='paid_order_error', error=${String(e?.message||e)}, updated_at=now() WHERE id=${rowId}`);
        return res.status(201).json({ success: true, orderPending: true, paymentId: sale.paymentId, message: 'Pagamento aprovado! Seu pedido está sendo registrado — guarde este código.' });
      }
    } catch (e: any) {
      console.error('❌ [LOJA-GPAY] Erro no pay-googlepay:', e?.message || e);
      res.status(500).json({ message: 'Erro ao processar o pagamento. Tente novamente.' });
    }
  });

  // ADMIN — liga/desliga o cartao na loja SEM deploy.
  // GET  /api/admin/hotsite/cartao          -> { ativo, fonte }
  // POST /api/admin/hotsite/cartao {ativo}  -> grava em system_settings
  app.get('/api/admin/hotsite/cartao', authenticateUser, async (req: any, res) => {
    const u = req.currentUser || req.user;
    if (!u || !['admin', 'coordinator', 'administrative'].includes(String(u.role))) return res.status(403).json({ message: 'Access denied' });
    const envRaw = String(process.env.HOTSITE_CARTAO_ATIVO || '').trim();
    res.json({ ok: true, ativo: await cartaoLojaAtivo(), fonte: envRaw ? 'env HOTSITE_CARTAO_ATIVO' : 'system_settings.hotsite_cartao_ativo' });
  });

  app.post('/api/admin/hotsite/cartao', authenticateUser, async (req: any, res) => {
    const u = req.currentUser || req.user;
    if (!u || !['admin', 'coordinator', 'administrative'].includes(String(u.role))) return res.status(403).json({ message: 'Access denied' });
    try {
      const ativo = req.body?.ativo === true || String(req.body?.ativo).toLowerCase() === 'on' || String(req.body?.ativo) === 'true';
      const valor = ativo ? 'on' : 'off';
      const email = String(u.email || 'admin');
      await db.execute(sql`
        INSERT INTO system_settings (key, value, updated_by, updated_at)
        VALUES ('hotsite_cartao_ativo', ${valor}, ${email}, now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      limparCacheCartaoLoja();
      res.json({ ok: true, ativo: await cartaoLojaAtivo(), por: email });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Config pública do checkout (máximo de parcelas)
  app.get('/api/public/orders/card/config', async (_req, res) => {
    const cfg = cieloConfig();
    const ativo = await cartaoLojaAtivo();
    // Google Pay: usa a MESMA conta Cielo por tras (gateway 'cielo'). So habilita quando
    // a Cielo esta configurada E o Merchant ID do Google Pay (Business Console) foi definido.
    // Ambiente controlado por GOOGLE_PAY_ENV (TEST|PRODUCTION; default TEST ate liberar).
    const gpMerchantId = String(process.env.GOOGLE_PAY_MERCHANT_ID || '').trim();
    const gpEnv = String(process.env.GOOGLE_PAY_ENV || 'TEST').toUpperCase() === 'PRODUCTION' ? 'PRODUCTION' : 'TEST';
    res.json({
      enabled: !!(cfg.merchantId && cfg.merchantKey) && ativo,
      disabledReason: ativo ? null : MSG_CARTAO_OFF,
      maxInstallments: cfg.maxInstallments,
      googlePay: {
        enabled: !!(cfg.merchantId && cfg.merchantKey && gpMerchantId) && ativo,
        environment: gpEnv,
        merchantId: gpMerchantId,
        merchantName: 'Honest Sucos',
        gateway: 'cielo',
        gatewayMerchantId: cfg.merchantId,
        allowedCardNetworks: ['MASTERCARD', 'VISA', 'ELO', 'AMEX'],
        allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'],
      },
    });
  });

  console.log('💳 [LOJA-CARTAO] Rotas de cartão do checkout registradas (pagar-antes, Cielo ' + (cieloConfig().sandbox ? 'SANDBOX' : 'PRODUÇÃO') + ')');
}
