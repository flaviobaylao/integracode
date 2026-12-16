import { Express } from 'express';
import { randomUUID } from 'crypto';
import { storage } from './storage';
import { validateOrderLines, assertNoZeroQuantityLines, ZeroQuantityLineError } from './order-lines';
// Hora oficial do Brasil — ver shared/tempo.ts (INSTANTE grava UTC; DATA DE
// CALENDARIO grava meia-noite UTC e nunca converte fuso).
import { agora, paredeBR, dataCalendario, hojeBR } from '@shared/tempo';
import { authenticateUser } from './authMiddleware';
import { INSTANCE_COMPANY_DATA } from './nfe-routes';
import { registrarBoleto, cancelarBoleto } from './bb-boleto-service';
import { baseDescontoCadastro, descontoCadastroJaAbatido, getDescontoBoletoAtivo, getDescontoBoletoHistorico, salvarDescontoBoleto, marcarDescontoAplicado } from './boleto-desconto-pipeline';
import { createImmediateCharge } from './bb-pix-service';
import { cieloDiag } from './hotsite-card';
import { db } from './db';
import { sql, eq, and, gte, lte, isNull, inArray } from 'drizzle-orm';
import { fiscalInvoices, fiscalInvoiceItems, salesCards, blockedOrders, delegations, delegationCustomers } from '@shared/schema';
import { resolveDestinationUf } from './cep-uf';
import { escolherDocumentoFiscal } from './fiscal-doc';
import { resolveDestinoFiscal, resolvePontoEntrega } from './rede-clientes-routes';
import { escolherCenarioTransferencia } from './cfop-transferencia';
import { runSnapshotClasses } from './carteira-routes';
import { infoDistribuidorDoCliente, ESTAGIOS_PROIBIDOS_SELLOUT, papelPodeLancarParaDistribuidor, selloutPorVendedorDf } from './distribuidor';
import {
  instanciaSemControleDeEstoque, verificarEstoqueEmUso, baixarEstoqueEmUso, baixaVigenteDoPedido, lotesJaBaixados, ultimoEstornoDoPedido,
  descreverFaltas, textoLotes, distribuirLotes, ehBloqueioEstoque, SemInstanciaEstoqueError,
  type FaltaEstoque, type MapaLotes,
} from './estoque-em-uso';

// Faturamento exige UF resolvível do destinatário (estado cadastrado OU CEP). Sem isso a NF-e
// sai com CFOP incorreto e é REJEITADA pela SEFAZ. Barramos ANTES da trava/baixa de estoque/criação
// da nota (evita nota rejeitada órfã e deixa o card acionável após corrigir o cadastro).
async function validateCustomerFiscalData(item: any): Promise<{ valid: boolean; message?: string }> {
  try {
    let customer: any = item.customerId ? await storage.getCustomer(item.customerId) : null;
    // CLIENTE ORFAO (06/out/2026): o card apontava para um customer_id que nao
    // existe mais (cadastro duplicado apagado/mesclado) e a validacao lia UF
    // vazia — "Cadastro incompleto" com o cadastro certo. Quando o id nao
    // resolve mas o CPF/CNPJ do card bate com um cadastro, religa o card a ele.
    if (!customer && item.customerDocument) {
      const doc = String(item.customerDocument).replace(/\D/g, '');
      const porDoc = doc.length >= 11 ? await storage.getCustomerByDocument(doc) : undefined;
      if (porDoc) {
        customer = porDoc;
        if (item.id && porDoc.id !== item.customerId) {
          await storage.updateBillingPipelineItem(item.id, { customerId: porDoc.id } as any);
          item.customerId = porDoc.id;
          console.log(`🔗 [FATURAMENTO] card ${item.orderNumber || item.id}: cliente ${item.customerId} nao existia — religado por documento ao cadastro ${porDoc.id} (${porDoc.name})`);
        }
      }
    }
    const destUf = resolveDestinationUf({ state: (customer as any)?.state, cep: (customer as any)?.zipCode });
    if (!destUf) {
      const nome = item.customerName || (customer as any)?.name || 'cliente';
      return { valid: false, message: `Cadastro incompleto: informe a UF (estado) ou o CEP de "${nome}" antes de faturar. Sem a UF a NF-e é rejeitada pela SEFAZ (CFOP incorreto).` };
    }
    return { valid: true };
  } catch {
    // Falha ao checar o cadastro não bloqueia (a própria emissão ainda valida a UF).
    return { valid: true };
  }
}

// Etapas VÁLIDAS do funil de faturamento (billing_pipeline.stage). NÃO inclui 'bloqueado':
// bloquear é feito pela tabela blocked_orders via POST /:id/block, não por mudança de stage.
const BILLING_STAGES = ['agendado', 'pedido', 'amorix', 'a_faturar', 'faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb', 'outras_cidades', 'aguardando_rota', 'em_rota', 'entregue', 'lixeira'] as const;

// Garante (idempotente, 1x por processo) o valor 'lixeira' no enum do Postgres.
let __lixeiraStageReady = false;
async function ensureLixeiraStage() {
  if (__lixeiraStageReady) return;
  try { await db.execute(sql`ALTER TYPE billing_pipeline_stage ADD VALUE IF NOT EXISTS 'lixeira'`); } catch {}
  __lixeiraStageReady = true;
}

// Faturamento interno e a UNICA via (Omie descontinuado). O motor ja forca isso via
// isInternalBillingModeActive()===true; aqui o default do indicador tambem fica ON para
// nao exibir "desativado" apos restart (o toggle da tela e apenas informativo).
let internalBillingModeActive = true;
let internalBillingActivatedBy: string | null = 'sistema (interno e a unica via)';

export function isInternalBillingModeActive() {
  // Faturamento e SEMPRE pelo pipeline interno (Omie descontinuado para faturamento).
  // Todo pedido com venda registrada entra no pipeline, independente de toggle/Omie.
  return true;
}

// ============ Rede de seguranca: NENHUM pedido pode desaparecer ============
// Registra TODA tentativa de envio ao pipeline (created/skipped/failed) numa tabela imutavel
// (order_pipeline_audit, criada no boot do index.ts). Garante trilha mesmo se a insercao falhar.
async function logOrderAudit(salesCardId: string, outcome: string, error?: string) {
  try {
    await db.execute(sql`INSERT INTO order_pipeline_audit (id, sales_card_id, outcome, error, created_at)
      VALUES (gen_random_uuid(), ${salesCardId}, ${outcome}, ${error || null}, now())`);
  } catch (e) { /* nunca bloqueia o fluxo */ }
}

// Reconciliacao: garante que TODO sales_card com venda registrada (recente) tenha item no pipeline.
// Idempotente. E a rede de seguranca caso o envio ao vivo tenha falhado.
export async function reconcileOrphanOrders(days: number = 7): Promise<{ scanned: number; createdFromNf: number; createdFromCard: number; failed: number }> {
  // REDE DE SEGURANCA (08/jul): NENHUM pedido pode sumir do pipeline.
  // Regra do Flavio: um pedido so pode desaparecer do pipeline se foi CANCELADO antes do faturamento.
  // Portanto reconciliamos tudo que NAO esta cancelado e ficou sem card:
  //   (A) toda NF AUTORIZADA sem card -> cria card 'faturado' (com o numero da NF);
  //   (B) toda venda COMPLETADA (nao cancelada) sem NF e sem card -> cria card 'pedido'.
  // Idempotente: dedup por numero de NF, por sales_card_id e por cliente+valor recente.
  // NAO dispara automacoes (evita WhatsApp em massa retroativo). Cards marcados createdBy 'reconcile-*' (reversivel via remove-reconciled).
  const since = new Date(Date.now() - days * 86400000);
  let scanned = 0, createdFromNf = 0, createdFromCard = 0, failed = 0;

  const existing = await storage.getBillingPipelineItems();
  const haveInv = new Set(existing.map((i: any) => String(i.invoiceNumber || '').replace(/\D/g, '')).filter(Boolean));
  const haveCard = new Set(existing.map((i: any) => i.salesCardId).filter(Boolean));
  const recent = existing.filter((i: any) => i.createdAt && new Date(i.createdAt) >= since);
  const haveCustVal = new Set(recent.map((i: any) => `${i.customerId}|${Math.round(Number(i.saleValue || 0))}`));

  // (A) NFs autorizadas sem card -> 'faturado'
  try {
    const nfs = await db.select().from(fiscalInvoices)
      .where(and(gte(fiscalInvoices.createdAt, since), sql`${fiscalInvoices.status} IN ('authorized','rejected')`));
    for (const nf of nfs as any[]) {
      const num = String(nf.invoiceNumber || '').replace(/\D/g, '');
      if (!num || haveInv.has(num)) continue;
      const cv = `${nf.customerId}|${Math.round(Number(nf.totalInvoice || 0))}`;
      if (haveCustVal.has(cv)) continue; // ja existe card recente do mesmo cliente/valor
      scanned++;
      try {
        const customer = nf.customerId ? await storage.getCustomer(nf.customerId) : null;
        const seller = customer?.sellerId ? await storage.getUser(customer.sellerId) : null;
        await storage.createBillingPipelineItem({
          salesCardId: null,
          customerId: nf.customerId || null,
          customerName: nf.customerName || (customer as any)?.fantasyName || customer?.name || 'Cliente',
          customerDocument: nf.customerCnpjCpf || (customer as any)?.cnpj || (customer as any)?.cpf || null,
          sellerId: customer?.sellerId || null,
          sellerName: seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null,
          stage: 'faturado',
          orderNumber: `NF-${nf.invoiceNumber}`,
          saleValue: nf.totalInvoice || null,
          invoiceNumber: `NF-${nf.invoiceNumber}`,
          omieInstanceId: nf.omieInstanceId || null,
          stageHistory: [{ stage: 'faturado', changedAt: paredeBR(nf.emissionDate ? new Date(nf.emissionDate) : agora()), changedBy: 'reconcile-nf' }],
          notes: nf.status === 'rejected' ? 'NF REJEITADA na SEFAZ - preencher UF do cliente e re-transmitir (nao re-faturar, evita NF duplicada)' : null,
          createdBy: nf.status === 'rejected' ? 'reconcile-nf-rej' : 'reconcile-nf',
          ...(nf.emissionDate ? { createdAt: new Date(nf.emissionDate) } : {}),
        } as any);
        haveInv.add(num); haveCustVal.add(cv);
        createdFromNf++;
      } catch (e) { failed++; }
    }
  } catch (e) { console.error('[reconcile] parte A (NFs) erro:', (e as any)?.message); }

  // (B) vendas completadas (nao canceladas) sem NF e sem card -> 'pedido'
  try {
    const cards = await db.select().from(salesCards).where(and(
      gte(salesCards.createdAt, since),
      eq(salesCards.status, 'completed'),
      isNull(salesCards.invoiceNumber),
      sql`${salesCards.saleValue} IS NOT NULL AND ${salesCards.saleValue}::numeric > 0`,
    ));
    for (const sc of cards as any[]) {
      if (sc.isPermanent) continue;
      if (haveCard.has(sc.id)) continue;
      const cv = `${sc.customerId}|${Math.round(Number(sc.saleValue || 0))}`;
      if (haveCustVal.has(cv)) continue;
      scanned++;
      try {
        const customer = sc.customerId ? await storage.getCustomer(sc.customerId) : null;
        // NAO RESSUSCITAR bloqueados: se ja existe bloqueio ativo p/ este card, pula
        // (antes a rede de seguranca recriava o pedido como "Pedido", furando o bloqueio).
        const existingBlock = await db.select().from(blockedOrders)
          .where(and(eq(blockedOrders.salesCardId, sc.id), eq(blockedOrders.status, 'blocked'))).limit(1);
        if (existingBlock.length > 0) { continue; }
        // Aplica a MESMA regra de bloqueio dos demais caminhos (debito / amostra / troca /
        // bonificacao): se se enquadra, bloqueia em vez de criar como "Pedido".
        const blk = await evaluateOrderBlock(sc, customer);
        if (blk) {
          try { await insertBlockedOrderIdempotent(sc, blk); await logOrderAudit(sc.id, blk.reason === 'overdue_debt' ? 'blocked_overdue_debt' : blk.reason === 'boleto_days_exceeded' ? 'blocked_boleto_days' : 'blocked_operation_type'); } catch {}
          console.log(`🚫 [reconcile] Card ${sc.id} bloqueado (${blk.reason}) em vez de virar "Pedido".`);
          continue;
        }
        const seller = sc.sellerId ? await storage.getUser(sc.sellerId) : null;
        let omieInstanceName = '';
        if ((customer as any)?.omieInstanceId) { const inst = await storage.getOmieInstance((customer as any).omieInstanceId); omieInstanceName = (inst as any)?.displayName || ''; }
        await storage.createBillingPipelineItem({
          salesCardId: sc.id,
          customerId: sc.customerId,
          customerName: (customer as any)?.fantasyName || customer?.name || 'Cliente desconhecido',
          customerDocument: (customer as any)?.cnpj || (customer as any)?.cpf || null,
          sellerId: sc.sellerId || null,
          sellerName: seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null,
          stage: 'pedido',
          orderNumber: `INT-${String(sc.id).substring(0, 8)}`,
          saleValue: sc.saleValue || null,
          paymentMethod: sc.paymentMethod || null,
          operationType: sc.operationType || null,
          products: (sc.products as any) || null,
          notes: sc.notes || null,
          omieInstanceId: (customer as any)?.omieInstanceId || null,
          omieInstanceName: omieInstanceName || null,
          stageHistory: [{ stage: 'pedido', changedAt: paredeBR(sc.completedDate ? new Date(sc.completedDate) : (sc.createdAt ? new Date(sc.createdAt) : agora())), changedBy: 'reconcile-card' }],
          createdBy: 'reconcile-card',
          // Data da venda = completedDate (conclusao); fallback createdAt do card (aproxima a venda, nao a hora da reconciliacao).
          ...(sc.completedDate ? { createdAt: new Date(sc.completedDate) } : (sc.createdAt ? { createdAt: new Date(sc.createdAt) } : {})),
        } as any);
        haveCard.add(sc.id); haveCustVal.add(cv);
        await logOrderAudit(sc.id, 'created');
        createdFromCard++;
      } catch (e) { await logOrderAudit(sc.id, 'failed', String((e as any)?.message || e)); failed++; }
    }
  } catch (e) { console.error('[reconcile] parte B (cards) erro:', (e as any)?.message); }

  return { scanned, createdFromNf, createdFromCard, failed };
}

import { fireAutomation } from './automation-engine';

// NCM do item fiscal. Espelha a regra do normalizeNcm() do sefaz-service, mas
// mantida LOCAL de proposito: este arquivo so carrega sefaz-service por import
// dinamico (await import) para nao puxar node-nfe-nfce no boot; um import
// estatico aqui mudaria a ordem de carga do modulo.
// 2009.90.00 = "misturas de sucos", unico NCM de suco com NF-e autorizada no
// historico. 2009.89.00 nunca foi autorizado e 2202.90.00 foi reclassificado
// em 2022 - ambos remapeiam.
const NCM_SUCO_MISTO = '20099000';
const NCM_INVALIDOS = new Set(['20098900', '22029000', '00000000']);
function ncmDoProduto(raw: unknown): string {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (!d) return NCM_SUCO_MISTO;
  // Mesma regra do normalizeNcm (sefaz-service): NCM incompleto completa a
  // DIREITA, porque o codigo e hierarquico. Antes completava a esquerda e
  // "3923.90" virava 00392390, que nao existe -> NF rejeitada pela SEFAZ.
  const v = (d.length === 7 ? d.padStart(8, '0') : d.padEnd(8, '0')).slice(0, 8);
  return NCM_INVALIDOS.has(v) ? NCM_SUCO_MISTO : v;
}

// ── NF-e INCOMPLETA (22/out/2026 — NF 108095 LA FARINE SUL) ──────────────────
// A nota era gravada assim: cabecalho (com totalProducts = soma de TODOS os
// produtos do pedido) e depois os itens UM A UM. Se o processo caia no meio
// (restart/deploy/erro num item), a nota ficava com so parte dos itens e o
// total cheio -> SEFAZ rejeita 564 "Total do Produto / Servico difere do
// somatorio dos itens". O Re-tentar reenviava a MESMA nota capenga para sempre.
// Esta funcao compara os itens gravados com os produtos do pedido e, se nao
// batem (quantidade de linhas OU soma), REMONTA os itens a partir do pedido.
// So roda em nota NAO autorizada. Lotes sao regravados depois por
// prepararEstoqueParaEmissao (a partir da baixa vigente do pedido).
async function reconstruirItensSeIncompletos(nfId: string, item: any): Promise<boolean> {
  const products = ((item?.products as any[]) || []).filter((p) => Number(p?.quantity) > 0);
  if (!products.length) return false;
  const nf: any = await storage.getFiscalInvoice(nfId);
  if (!nf || String(nf.status) === 'authorized') return false;
  const atuais: any[] = await storage.getFiscalInvoiceItems(nfId);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const somaPedido = r2(products.reduce((s, p) => s + (parseFloat(String(p.totalPrice ?? 0)) || 0), 0));
  const somaNota = r2(atuais.reduce((s, it) => s + (parseFloat(String(it.totalPrice ?? 0)) || 0), 0));
  if (atuais.length === products.length && Math.abs(somaPedido - somaNota) < 0.01) return false;

  // Campos fiscais da linha: herda de um item que ja exista (mesma regra do faturamento);
  // sem nenhum, usa o CFOP da nota e o padrao Simples.
  const modelo: any = atuais[0] || {};
  const cfop = modelo.cfop || nf.cfop;
  const csosn = modelo.csosn || '102';
  const aliqIcms = modelo.aliqIcms ?? '0';
  const cstIcms = modelo.cstIcms || null;

  const frete = parseFloat(String((nf as any).totalFreight ?? 0)) || 0;
  const liquido = (parseFloat(String(nf.totalInvoice ?? 0)) || 0) - frete;
  const desconto = somaPedido > 0 && liquido > 0 && somaPedido - liquido >= 0.01 ? r2(somaPedido - liquido) : 0;
  let fretes: number[] = [];
  if (frete > 0) { const { ratear } = await import('./taxa-entrega'); fretes = ratear(frete, products.map((p: any) => r2(parseFloat(String(p.totalPrice ?? 0)) || (Number(p.quantity) * Number(p.unitPrice))))); }

  const linhas: any[] = [];
  let acc = 0;
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const pid: string | null = p.id || p.productId || null;
    let productCode = `PROD-${i + 1}`;
    let ncm = NCM_SUCO_MISTO;
    if (pid) {
      const pd: any = await storage.getProduct(pid);
      if (pd) { productCode = pd.omieCode || pd.omieCodigo || productCode; ncm = ncmDoProduto(pd.ncm); }
    }
    const total = r2(parseFloat(String(p.totalPrice ?? 0)) || (Number(p.quantity) * Number(p.unitPrice)));
    let d = 0;
    if (desconto > 0) {
      d = i === products.length - 1 ? r2(desconto - acc) : r2(desconto * (total / somaPedido));
      if (d < 0) d = 0;
      acc = r2(acc + d);
    }
    linhas.push({
      invoiceId: nfId, itemNumber: i + 1, productName: p.name, productCode, productId: pid,
      lotNumber: null, lotId: null, ncm, cfop, unit: 'UN',
      quantity: String(p.quantity), unitPrice: String(p.unitPrice), totalPrice: total.toFixed(2),
      discount: d.toFixed(2), csosn, aliqIcms, ...(cstIcms ? { cstIcms } : {}),
      ...(fretes[i] > 0 ? { valorFrete: fretes[i].toFixed(2) } : {}),
    });
  }
  // Troca atomica: apaga e regrava dentro de uma transacao (nunca fica pela metade).
  await db.transaction(async (tx: any) => {
    await tx.delete(fiscalInvoiceItems).where(eq(fiscalInvoiceItems.invoiceId, nfId));
    await tx.insert(fiscalInvoiceItems).values(linhas as any);
    await tx.update(fiscalInvoices).set({
      totalProducts: somaPedido.toFixed(2),
      totalDiscount: desconto.toFixed(2),
    } as any).where(eq(fiscalInvoices.id, nfId));
  });
  console.log(`🧩 [RETRY-NFE][ITENS] NF ${nf.invoiceNumber || nfId}: itens remontados do pedido (${atuais.length} → ${linhas.length}; R$ ${somaNota.toFixed(2)} → R$ ${somaPedido.toFixed(2)})`);
  return true;
}

// Throttle para a promoção oportunista no GET /api/billing-pipeline (evita rodar o UPDATE a cada request).
let _lastScheduledPromoteAt = 0;

// Promove pedidos AGENDADOS cuja data de agendamento já chegou (etapa 'agendado' -> 'pedido').
// Comparação por dia-calendário no fuso de São Paulo. Idempotente e seguro para rodar em cron/boot/GET.
export async function promoteDueScheduledOrders(): Promise<number> {
  try {
    const res: any = await db.execute(sql`
      UPDATE billing_pipeline
      SET stage = 'pedido',
          updated_at = now(),
          stage_history = COALESCE(stage_history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'stage', 'pedido',
            'changedAt', to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD"T"HH24:MI:SS'),
            'changedBy', 'auto-agendado'
          ))
      WHERE stage = 'agendado'
        AND scheduled_billing_date IS NOT NULL
        AND scheduled_billing_date::date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date
      RETURNING id
    `);
    const n = res?.rowCount ?? (res?.rows?.length ?? 0);
    if (n) console.log(`📅 [AGENDADO→PEDIDO] ${n} pedido(s) agendado(s) promovido(s) para 'Pedido'.`);
    // O espelho do pedido agendado sai AGORA (na promocao), nao na hora do agendamento.
    for (const row of (res?.rows || [])) {
      const pid = (row as any)?.id;
      if (!pid) continue;
      void (async () => {
        try {
          const item = await storage.getBillingPipelineItem(String(pid));
          if (item) { const m = await import('./doc-triggers'); await m.dispararDocPedido(item); }
        } catch (e: any) { console.error('[AGENDADO→PEDIDO] envio automatico (ignorado):', e?.message); }
      })();
    }
    return n;
  } catch (e: any) {
    console.error('❌ [AGENDADO→PEDIDO] erro ao promover pedidos agendados:', e?.message || e);
    return 0;
  }
}

// Retorna a data (YYYY-MM-DD) de HOJE no fuso de São Paulo.
function todayBrazilISO(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

// Tipos de operação que NÃO são venda e devem entrar BLOQUEADOS (aprovação manual
// do admin): amostra, troca e bonificação. Devolução/transferência/remessa NÃO
// entram nesta regra (decisão do Flavio — só estes três).
const NON_SALE_BLOCK_OPS = new Set(['amostra', 'troca', 'bonificacao']);

// Decisão CENTRAL de bloqueio: usada em TODOS os caminhos de entrada no pipeline
// (auto-envio, rede de segurança/reconcile). Retorna o motivo do bloqueio ou null.
// Ordem: (1) tipo de operação (amostra/troca/bonificação) → sempre manual;
//        (2) débito vencido → libera automático quando regularizado.
export async function evaluateOrderBlock(
  salesCard: any,
  customer: any,
): Promise<{ reason: 'operation_type' | 'overdue_debt' | 'boleto_days_exceeded'; details: string } | null> {
  const op = String(salesCard?.operationType || 'venda').toLowerCase().trim();
  if (NON_SALE_BLOCK_OPS.has(op)) {
    const label = op === 'troca' ? 'troca' : op === 'bonificacao' ? 'bonificação' : 'amostra';
    return {
      reason: 'operation_type',
      details: `Pedido de ${label} requer aprovação manual de um administrador antes do faturamento.`,
    };
  }
  // PRAZO DO BOLETO acima de 7 dias (08/dez/2026): aprovacao manual, salvo quando e' a condicao
  // ja cadastrada no cliente. Antes so o caminho finalize-sale bloqueava; o envio pela Rota do
  // Dia (send-to-billing) deixava passar e o titulo ainda saia em 7 dias. Vem ANTES do debito:
  // a liberacao automatica por debito regularizado nao pode pular a aprovacao do prazo.
  if (String(salesCard?.paymentMethod || '') === 'boleto' && salesCard?.id) {
    try {
      const { lerPrazoBoletoDoCard, motivoBloqueioPrazoBoleto } = await import('./boleto-parcelas');
      const pz = await lerPrazoBoletoDoCard(salesCard.id);
      const det = motivoBloqueioPrazoBoleto({
        paymentMethod: 'boleto',
        boletoDays: pz.boletoDays ?? salesCard.boletoDays,
        parcelas: pz.parcelas,
      }, customer);
      if (det && !(await isOrderPrepaidOnline(salesCard.id))) return { reason: 'boleto_days_exceeded', details: det };
    } catch (e: any) {
      console.warn('⚠️ [BILLING-PIPELINE] evaluateOrderBlock: erro ao checar prazo do boleto (segue):', e?.message);
    }
  }
  try {
    const doc = (customer as any)?.cnpj || (customer as any)?.cpf || '';
    if (doc) {
      const overdueDebt = await storage.getOverdueDebtByDocument(doc);
      if (overdueDebt) {
        // Pedido PRÉ-PAGO na loja (PIX/cartão/Google Pay já confirmado) NÃO é bloqueado
        // por débito vencido: o valor já entrou, não há risco de crédito. O bloqueio por
        // amostra/troca/bonificação (acima) continua valendo mesmo para pré-pagos.
        if (await isOrderPrepaidOnline(salesCard?.id)) {
          console.log(`💰 [BILLING-PIPELINE] Pedido ${salesCard?.id} pré-pago na loja — ignorando bloqueio por débito vencido.`);
        } else {
          return {
            reason: 'overdue_debt',
            details: `Cliente possui débito vencido de R$ ${parseFloat(String(overdueDebt.totalAmount || '0')).toFixed(2)} com ${overdueDebt.maxDaysOverdue || 0} dias de atraso. Liberação automática quando o débito for regularizado.`,
          };
        }
      }
    }
  } catch (e: any) {
    console.warn('⚠️ [BILLING-PIPELINE] evaluateOrderBlock: erro ao checar debito (segue sem bloquear por debito):', e?.message);
  }
  return null;
}

// Pedido pré-pago na loja online: existe pagamento CONFIRMADO ('paid') vinculado ao card
// em hotsite_pending_pix (PIX) ou hotsite_card_payments (cartão/Google Pay). Consulta cada
// tabela isoladamente (try/catch) para tolerar ambiente onde uma delas ainda não existe.
async function isOrderPrepaidOnline(salesCardId: string): Promise<boolean> {
  if (!salesCardId) return false;
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM hotsite_pending_pix WHERE status = 'paid' AND order_id = ${salesCardId} LIMIT 1`);
    if (((r.rows || r || []) as any[]).length > 0) return true;
  } catch { /* tabela pode não existir ainda */ }
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM hotsite_card_payments WHERE status = 'paid' AND order_id = ${salesCardId} LIMIT 1`);
    if (((r.rows || r || []) as any[]).length > 0) return true;
  } catch { /* tabela pode não existir ainda */ }
  // BALCÃO (maquininha Cielo Smart). Sem esta checagem o pipeline trataria uma
  // venda JÁ RECEBIDA no aparelho como pendente e emitiria boleto ou PIX de
  // cobrança — cobrando de novo quem já pagou no balcão.
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM lio_pedidos WHERE sales_card_id = ${salesCardId} AND liquidado = true LIMIT 1`);
    if (((r.rows || r || []) as any[]).length > 0) return true;
  } catch { /* tabela pode não existir ainda */ }
  return false;
}

// Insere o pedido em blocked_orders de forma IDEMPOTENTE (não duplica um bloqueio
// ativo do mesmo card). Fonte única para todos os caminhos de bloqueio.
export async function insertBlockedOrderIdempotent(
  salesCard: any,
  blk: { reason: string; details: string },
): Promise<boolean> {
  // Retorna true SOMENTE quando o bloqueio foi inserido agora (novo); false se já existia.
  // Usado para notificar o vendedor 1x só (pedido bloqueado não entra no pipeline e não tem o
  // dedup normal; sem isso a mensagem repetiria a cada reprocessamento do autoSend).
  if (!salesCard?.id) return false;
  const already = await db.select().from(blockedOrders)
    .where(and(eq(blockedOrders.salesCardId, salesCard.id), eq(blockedOrders.status, 'blocked'))).limit(1);
  if (already.length > 0) return false;
  await db.insert(blockedOrders).values({
    salesCardId: salesCard.id,
    customerId: salesCard.customerId,
    sellerId: salesCard.sellerId || 'system',
    blockReason: blk.reason,
    blockDetails: blk.details,
    operationType: salesCard.operationType || 'venda',
    paymentMethod: salesCard.paymentMethod || 'a_vista',
    boletoDays: salesCard.boletoDays || null,
    totalAmount: String(parseFloat(String(salesCard.saleValue)) || 0),
    products: (salesCard.products as any) || [],
  } as any);
  // 📣 Pedido que nasce bloqueado tambem e ocorrencia: o cliente e avisado agora
  // (pedido_confirmado_debito / pedido_confirmado_analise), sem esperar varredura.
  try { const { dispararAgora } = await import('./pipeline-dispatch'); dispararAgora('pedido bloqueado'); } catch {}
  // PROMOÇÃO DE DEGUSTAÇÃO: amostra lançada pela degustação leva as observações dela ao bloqueio
  if (String(salesCard.operationType || '') === 'amostra') {
    try { const { aoAmostraBloqueada } = await import('./degustacoes-routes'); await aoAmostraBloqueada(String(salesCard.id)); } catch {}
  }
  return true;
}

// DELEGAÇÃO (Flavio, 28/out/2026): o usuário é DELEGADO ATIVO deste cliente? Cliente sob
// delegação = o pedido é de QUEM IMPLANTOU (o delegado), e não do titular da carteira — mesmo
// que o delegado não tenha papel vendedor/telemarketing. Falha de consulta = false (segue a regra normal).
export async function isDelegadoAtivoDoCliente(userId: string, customerId: string): Promise<boolean> {
  if (!userId || !customerId) return false;
  try {
    const now = new Date();
    const rows = await db
      .select({ id: delegationCustomers.id })
      .from(delegationCustomers)
      .innerJoin(delegations, eq(delegations.id, delegationCustomers.delegationId))
      .where(and(
        eq(delegationCustomers.toUserId, String(userId)),
        eq(delegationCustomers.customerId, String(customerId)),
        inArray(delegations.status, ['ativa', 'agendada'] as any),
        lte(delegations.startsAt, now),
        gte(delegations.endsAt, now),
      ))
      .limit(1);
    return rows.length > 0;
  } catch (e: any) {
    console.warn('[BILLING-PIPELINE] checagem de delegação (segue sem):', e?.message);
    return false;
  }
}

export async function autoSendToBillingPipeline(salesCard: any, createdByEmail: string, opts?: { skipDebtCheck?: boolean; scheduledBillingDate?: string | Date | null; skipHistoryGuard?: boolean }) {
  // BLINDAGEM: nunca estourar por card indefinido (ex.: card removido entre a varredura e o envio).
  // Sem isso, o erro "reading saleValue of undefined" abortava o roteamento e o pedido nao entrava.
  if (!salesCard || !salesCard.id) { return null; }
  if (!isInternalBillingModeActive()) return null;
  // So cria item no pipeline para pedidos com venda registrada (evita cards vazios)
  if (!salesCard.saleValue || parseFloat(String(salesCard.saleValue)) === 0) { await logOrderAudit(salesCard.id, 'skipped_no_sale'); return null; }

  // TRAVA ANTI-REIMPORTACAO DO HISTORICO (Omie): pedidos cuja VENDA foi concluida ha mais de
  // N dias (default 2) NAO entram no pipeline interno. A migracao do historico do Omie
  // reintroduz pedidos antigos (muitos ja faturados), que sem esta trava reaparecem na etapa
  // 'pedido' como duplicatas. Pedido REAL entra no pipeline no MESMO dia da conclusao
  // (completedDate ~ agora), entao passa normalmente. Liberacoes manuais (skipDebtCheck) sao
  // isentas para nao quebrar o release de bloqueados legitimos. Ajustavel: BILLING_HISTORY_MAX_AGE_DAYS.
  // 03/ago/2026 — ISENCAO DELIBERADA (opts.skipHistoryGuard). A trava existe para barrar a
  // reimportacao do historico do Omie, mas tambem engolia em silencio pedido REAL que passou
  // de 48h fora do pipeline — e NENHUMA rede de seguranca conseguia mais recupera-lo.
  // Agora um admin pode dispensa-la para ids especificos (POST reconcile-pending
  // {cardIds, skipHistoryGuard:true}). O comportamento automatico dos crons NAO muda:
  // sem o flag, a trava continua valendo exatamente como antes (zero risco de duplicata).
  if (!opts?.skipDebtCheck && !opts?.skipHistoryGuard && salesCard.completedDate) {
    const _cd = new Date(salesCard.completedDate).getTime();
    const _maxAgeMs = (parseInt(process.env.BILLING_HISTORY_MAX_AGE_DAYS || '2', 10) || 2) * 86400000;
    if (!isNaN(_cd) && (Date.now() - _cd) > _maxAgeMs) {
      await logOrderAudit(salesCard.id, 'skipped_historical_import');
      return null;
    }
  }

  try {
    const existing = await storage.getBillingPipelineItems();
    if (existing.find(i => i.salesCardId === salesCard.id && String(i.stage) !== 'lixeira')) { await logOrderAudit(salesCard.id, 'skipped_duplicate'); return null; }

    const customer = salesCard.customerId ? await storage.getCustomer(salesCard.customerId) : null;

    // BLOQUEIO (funil unico): cliente com DEBITO VENCIDO ou pedido de AMOSTRA/TROCA/
    // BONIFICACAO nao entra no pipeline — vai para blocked_orders (coluna "Bloqueados").
    // A liberacao manual (release) e a liberacao automatica (debito regularizado)
    // chamam com opts.skipDebtCheck=true, pulando esta checagem.
    if (!opts?.skipDebtCheck) {
      const blk = await evaluateOrderBlock(salesCard, customer);
      if (blk) {
        let blkIsNew = false;
        try { blkIsNew = await insertBlockedOrderIdempotent(salesCard, blk); }
        catch (e: any) { console.warn('⚠️ [BILLING-PIPELINE] Erro ao registrar bloqueio (segue):', e?.message); }
        await logOrderAudit(salesCard.id, blk.reason === 'overdue_debt' ? 'blocked_overdue_debt' : blk.reason === 'boleto_days_exceeded' ? 'blocked_boleto_days' : 'blocked_operation_type');
        console.log(`🚫 [BILLING-PIPELINE] Pedido ${salesCard.id} BLOQUEADO (${blk.reason}: ${(customer as any)?.fantasyName || (customer as any)?.name || salesCard.customerId}) - coluna Bloqueados`);

        // NOTIFICAÇÃO (mesma automação 'pedido.criado' da implantação), agora TAMBÉM quando o
        // pedido nasce BLOQUEADO — com um aviso de bloqueio anexado à mesma mensagem.
        // Dispara só quando o bloqueio é NOVO (blkIsNew), para não repetir a cada reprocessamento.
        if (blkIsNew) {
          try {
            const _cbeB = String(createdByEmail || '').trim();
            let regUserB: any = null;
            if (_cbeB && !/^(system|auto|reconcile)/i.test(_cbeB)) { try { regUserB = await storage.getUserByEmail(_cbeB); } catch {} }
            const sellerB = regUserB || (salesCard.sellerId ? await storage.getUser(salesCard.sellerId) : null);
            const motivo = blk.reason === 'overdue_debt'
              ? 'Débito vencido do cliente'
              : blk.reason === 'boleto_days_exceeded'
                ? 'Prazo do boleto acima de 7 dias aguardando aprovação'
                : 'Operação requer liberação manual (amostra / troca / bonificação)';
            // Para débito, anexa o valor e os dias de atraso (1ª frase do detalhe). Para os
            // demais motivos o detalhe só repete o que o aviso ja diz — fica de fora.
            const detalhe = blk.reason === 'overdue_debt'
              ? String(blk.details || '').split('. ')[0].trim().replace(/\.$/, '')
              : '';
            const blockNotice = `🚫 PEDIDO BLOQUEADO — ${motivo}. O Pedido não será faturado até liberação.`
              + (detalhe ? ` ${detalhe}.` : '');
            void fireAutomation('pedido.criado', {
              customer: { name: customer?.fantasyName || customer?.name || 'Cliente' },
              order: {
                id: `INT-${String(salesCard.id).substring(0, 8)}`,
                value: (Number(salesCard.saleValue) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
              },
              seller: { name: sellerB ? `${sellerB.firstName || ''} ${sellerB.lastName || ''}`.trim() : '' },
              sellerPhone: (sellerB as any)?.phone || null,
              blocked: true,
              blockReason: blk.reason,
              blockNotice,
            });
          } catch (e: any) { console.warn('⚠️ [BILLING-PIPELINE] Falha ao notificar bloqueio (segue):', e?.message); }
        }
        return null;
      }
    }

    // Vendedor do pedido = quem REGISTROU (createdByEmail); fallback = vendedor do cadastro do cliente (system/auto/reconcile)
    let registeringUser: any = null;
    const _cbe = String(createdByEmail || '').trim();
    if (_cbe && !/^(system|auto|reconcile)/i.test(_cbe)) { try { registeringUser = await storage.getUserByEmail(_cbe); } catch {} }
    // REGRA (Flavio, 11/set/2026): o pedido IMPLANTADO é SEMPRE de quem o colocou no sistema
    // (um vendedor/telemarketing). Admin, coordenação, sistema e varredura só EMPURRAM o pedido —
    // NUNCA herdam a venda/comissão. Por isso o "registrante atual" só é dono do pedido quando ele
    // é vendedor/telemarketing; caso contrário buscamos o implantador durável (order_history/card).
    const _registranteVendedor = !!registeringUser && ['vendedor', 'telemarketing'].includes(String(registeringUser.role));
    // DELEGAÇÃO: cliente sob delegação ativa para o registrante → o pedido é dele (o delegado),
    // qualquer que seja o papel. Ex.: PADA PAES SABORES (carteira Carlos, delegada ao Wilson).
    const _registranteDelegado = !!registeringUser && !_registranteVendedor
      && await isDelegadoAtivoDoCliente(String(registeringUser.id), String(salesCard.customerId || ''));
    const registeringIsSeller = _registranteVendedor || _registranteDelegado;
    if (_registranteDelegado) console.log(`🔁 [BILLING-PIPELINE] Delegação: pedido creditado ao delegado ${registeringUser.email}`);

    // ── IMPLANTADOR DURÁVEL (order_history) ─────────────────────────────────────
    // order_history.sellerId guarda QUEM REGISTROU o pedido — "pode ser diferente do
    // seller_id do sales_card/carteira" (schema). É a fonte de verdade quando o pedido
    // chega ao pipeline por um caminho SEM humano ativo (varreduras/reconcile): sem isto,
    // o pedido de um cliente da carteira de OUTRO vendedor acabava creditado ao dono da
    // carteira, e não a quem lançou (comissão errada). Só consultamos quando NÃO há um
    // implantador humano no createdByEmail (esse já é o registrante da ação atual).
    let histSellerId: string | null = null;
    let histSellerName: string | null = null;
    if (!registeringIsSeller) {
      try {
        // Card-filho (por pedido) não tem order_history próprio — herda o implantador do card de
        // origem (parentCardId). Assim o crédito continua sendo de QUEM LANÇOU, e não do dono da
        // carteira nem de quem apenas empurrou o pedido (admin/sistema/varredura).
        let _hist = await storage.getOrderHistoryByCard(salesCard.id);
        if ((!_hist || !_hist.length) && (salesCard as any).parentCardId) {
          try { _hist = await storage.getOrderHistoryByCard((salesCard as any).parentCardId); } catch {}
        }
        const _h = (_hist || []).find((h: any) => String(h.status) === 'completed'
          && h.sellerId && !['system', 'unknown-vendor', 'instagram', 'chatgpt-ai'].includes(String(h.sellerId)));
        if (_h) {
          // Só credita quem de fato lança pedido (vendedor/telemarketing). Um admin que fecha
          // o pedido em nome de alguém NÃO herda a comissão — mantém o vendedor do card.
          try {
            const _hu = await storage.getUser(String(_h.sellerId));
            if (_hu && (['vendedor', 'telemarketing'].includes(String(_hu.role))
                || await isDelegadoAtivoDoCliente(String(_hu.id), String(salesCard.customerId || '')))) {
              histSellerId = String(_h.sellerId);
              histSellerName = `${_hu.firstName || ''} ${_hu.lastName || ''}`.trim() || (_h.sellerName ? String(_h.sellerName) : null);
            }
          } catch {}
        }
      } catch (e: any) { console.warn('[BILLING-PIPELINE] order_history lookup (segue):', e?.message); }
    }
    // Quando o registrante atual NÃO é vendedor (admin/coord/sistema), NÃO o usamos aqui — caímos
    // no vendedor gravado no card (o implantador), nunca em quem só empurrou o pedido.
    const effectiveSellerId = registeringIsSeller ? registeringUser.id : (salesCard.sellerId || null);
    const seller = registeringIsSeller ? registeringUser : (salesCard.sellerId ? await storage.getUser(salesCard.sellerId) : null);

    // ROTEAMENTO POR CARTEIRA (Honest): SOMENTE para pedido de canal digital (Instagram /
    // Hotsite / IA / rotinas), onde nao existe um usuario humano implantando. Nesse caso o
    // pedido de um cliente ja cadastrado numa carteira REAL vai para o dono da carteira — e
    // nao para 'instagram'. Quando HA um implantador (registeringUser), a carteira NAO manda:
    // ver regra abaixo.
    let walletSellerId: string | null = null;
    let walletSellerName: string | null = null;
    if (customer && (customer as any).sellerId && !['chatgpt-ai', 'instagram', 'system'].includes(String((customer as any).sellerId))) {
      walletSellerId = String((customer as any).sellerId);
      try { const ws = await storage.getUser(walletSellerId); if (ws) walletSellerName = `${ws.firstName || ''} ${ws.lastName || ''}`.trim(); } catch {}
    }

    // ── REGRA DE IMPLANTACAO (Flavio) ────────────────────────────────────────
    // O pedido e de QUEM IMPLANTOU, mesmo que o cliente esteja na carteira de outro
    // vendedor. Ex.: ARMAZEM DO PESCADO e da carteira da Leticia; se a Cinthia lanca o
    // pedido, o card do pipeline e a comissao sao da Cinthia. O cadastro do cliente NAO
    // muda de carteira — so a atribuicao deste pedido.
    // Precedencia: 1) implantador humano  2) carteira real (canal digital)
    //              3) 'instagram'         4) vendedor do card
    // ATENCAO (regressao de 23/07/2026): antes esta linha era
    //   `sellerId: walletSellerId || (... : effectiveSellerId)`
    // e a carteira ganhava de TODO mundo, inclusive de quem tinha acabado de lancar o pedido.
    const isInstagram = String(salesCard.source || '') === 'instagram';
    // REGRA DE ATRIBUIÇÃO DE VENDEDOR (precedência):
    //  1) IMPLANTADOR HUMANO (registeringUser) — quem lançou o pedido leva a venda, mesmo que o
    //     cliente seja de outra carteira.
    //  2) CANAL DIGITAL (Hotsite / Instagram / Loja / IA), SEM implantador humano — a venda é do
    //     VENDEDOR DA CARTEIRA do cliente (customer.sellerId ATUAL). Assim, se o cliente comprou no
    //     Hotsite a 1ª vez (carteira padrão "HOTSITE") e depois foi rezoneado para um vendedor, os
    //     próximos pedidos do Hotsite passam a ser desse vendedor — nunca mais "HOTSITE".
    //  3) Pedido IMPLANTADO por humano mas reprocessado sem createdBy (ex.: LIBERAR um bloqueado
    //     'system-liberacao-manual', canal 'integra'/telemarketing) — mantém o vendedor gravado no
    //     card (o implantador). A carteira NÃO sobrescreve (ex.: amostra/troca de "Honest 1" não
    //     pode virar o dono da carteira ao mudar de etapa).
    // O que separa (2) de (3) é o CANAL: digital = carteira manda; implantado = card manda.
    const _src = String(salesCard.source || '').toLowerCase();
    const _isDigitalChannel = ['hotsite', 'instagram', 'website', 'chatgpt-ai', 'ia'].includes(_src);
    // Precedência: 1) humano que ESTÁ enviando agora (registeringUser)  2) implantador
    //   registrado no order_history (histSeller) — quem lançou a venda, mesmo em varredura
    //   3) canal digital -> dono da carteira  4) vendedor do card.
    const pedidoSellerId = registeringIsSeller
      ? registeringUser.id
      : (histSellerId
          ? histSellerId
          : (_isDigitalChannel ? (walletSellerId || (isInstagram ? 'instagram' : effectiveSellerId)) : effectiveSellerId));
    const pedidoSellerName = registeringIsSeller
      ? `${registeringUser.firstName || ''} ${registeringUser.lastName || ''}`.trim()
      : (histSellerId
          ? histSellerName
          : (_isDigitalChannel
              ? (walletSellerName || (isInstagram ? 'Instagram' : (seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null)))
              : (seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null)));
    console.log(`👤 [BILLING-PIPELINE] Vendedor do pedido: ${pedidoSellerName || pedidoSellerId} `
      + `(implantador=${registeringUser ? registeringUser.email : 'nenhum'}; carteira=${walletSellerName || '-'})`);

    let omieInstanceName = '';
    if (customer?.omieInstanceId) {
      const instance = await storage.getOmieInstance(customer.omieInstanceId);
      omieInstanceName = instance?.displayName || '';
    }

    // AGENDAMENTO: se veio uma data de agendamento no FUTURO (dia-calendário BRT), o item entra na
    // etapa 'agendado' e migra automaticamente para 'pedido' na data (via promoteDueScheduledOrders).
    let stage: 'pedido' | 'agendado' = 'pedido';
    let schedDate: Date | null = null;
    if (opts?.scheduledBillingDate) {
      const s = String(opts.scheduledBillingDate).slice(0, 10); // 'YYYY-MM-DD'
      if (/^\d{4}-\d{2}-\d{2}$/.test(s) && s > todayBrazilISO()) {
        stage = 'agendado';
        schedDate = new Date(`${s}T12:00:00-03:00`); // meio-dia BRT evita virada de dia
      }
    }

    // DISTRIBUIDOR (19/nov/2026): cliente final da carteira Amorix = sell-out. O item nasce
    // marcado; a partir de 'pedido' ele so' pode ir para a raia 'amorix' (nunca a_faturar/NF).
    const _infoDist = await infoDistribuidorDoCliente(salesCard.customerId);
    if (_infoDist.sellout) console.log(`🟣 [BILLING-PIPELINE] Pedido SELL-OUT (carteira ${_infoDist.distribuidorNome || 'distribuidor'}) — vai para a raia Amorix, sem NF.`);
    // BRASÍLIA VIA AMORIX (01/dez/2026): cliente de Brasília/DF da carteira OU lançado por um vendedor
    // da lista (ex.: Radilton) também vai para a raia Amorix — o vendedor segue dono e leva a venda.
    let _selloutDf = false;
    if (!_infoDist.sellout) {
      try { _selloutDf = await selloutPorVendedorDf(customer, pedidoSellerId, (customer as any)?.sellerId); } catch {}
      if (_selloutDf) console.log(`🟣 [BILLING-PIPELINE] Pedido de cidade/vendedor atendido pela Amorix (${pedidoSellerName || pedidoSellerId}) — vai para a raia Amorix, sem NF.`);
    }

    const item = await storage.createBillingPipelineItem({
      amorixSellout: _infoDist.sellout || _selloutDf,
      salesCardId: salesCard.id,
      customerId: salesCard.customerId,
      customerName: customer?.fantasyName || customer?.name || 'Cliente desconhecido',
      customerDocument: customer?.cnpj || customer?.cpf || null,
      sellerId: pedidoSellerId,
      sellerName: pedidoSellerName,
      stage: stage,
      scheduledBillingDate: schedDate,
      orderNumber: `INT-${salesCard.id.substring(0, 8)}`,
      saleValue: salesCard.saleValue || null,
      paymentMethod: salesCard.paymentMethod || null,
      operationType: salesCard.operationType || null,
      products: salesCard.products as any || null,
      // Ponto de entrega sem CNPJ escolhido no pedido: viaja com o card ate' a NF-e.
      deliveryPointId: (salesCard as any).deliveryPointId || null,
      notes: salesCard.notes || null,
      omieInstanceId: customer?.omieInstanceId || null,
      omieInstanceName: omieInstanceName || null,
      stageHistory: [{
        stage: stage,
        changedAt: paredeBR(salesCard.completedDate ? new Date(salesCard.completedDate) : agora()),
        // A 1ª entrada do histórico ("Pedido"/"Agendado") é a IMPLANTAÇÃO do pedido — deve mostrar
        // QUEM implantou (o vendedor/telemarketing atribuído), não "auto (system)". Cai no rótulo
        // automático só se não houver vendedor resolvido.
        changedBy: pedidoSellerName ? `${pedidoSellerName} (implantação)` : `auto (${_cbe || internalBillingActivatedBy || 'system'})`
      }],
      createdBy: `auto (${_cbe || internalBillingActivatedBy || 'system'})`,
      // DATA DE REGISTRO do pedido = quando a VENDA foi registrada (completedDate do sales_card).
      // NAO usar createdAt do card: em clientes AGENDADOS/RECORRENTES o card e criado semanas
      // antes (data da agenda) e a venda so e registrada na conclusao. Sem completedDate
      // (ex.: pedido 'agendado' para o futuro), fica o defaultNow() = momento do registro.
      ...(salesCard.completedDate ? { createdAt: new Date(salesCard.completedDate) } : {}),
    });

    await logOrderAudit(salesCard.id, stage === 'agendado' ? 'created_scheduled' : 'created');
    // ➕ PEDIDO FORA DA ROTA (dez/2026): pedido implantado pelo vendedor para cliente que não está
    // na Rota do Dia dele → o cliente entra na rota de hoje como incluído manualmente.
    void import('./pedido-fora-rota')
      .then(m => m.incluirNaRotaPorPedido({ customerId: salesCard.customerId, sellerId: pedidoSellerId, createdBy: createdByEmail, saleValue: salesCard.saleValue, operationType: salesCard.operationType }))
      .catch(() => { /* nunca atrapalha o pedido */ });
    if (stage === 'agendado') {
      console.log(`📅 [BILLING-PIPELINE] Pedido ${salesCard.id} AGENDADO para ${schedDate ? schedDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '?'} (etapa 'agendado')`);
    } else {
      console.log(`✅ [BILLING-PIPELINE] Pedido ${salesCard.id} auto-enviado para faturamento interno (modo ativo)`);
      // Automacao: pedido.criado (fire-and-forget) — apenas para pedidos NÃO agendados (dispara na promoção depois)
      void fireAutomation('pedido.criado', {
        customer: { name: customer?.fantasyName || customer?.name || 'Cliente' },
        order: { id: item.orderNumber, value: (Number(salesCard.saleValue) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) },
        // Nome do vendedor = o MESMO atribuído ao pedido (implantador), não o dono da carteira.
        seller: { name: pedidoSellerName || (seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : '') },
        sellerPhone: (seller as any)?.phone || null,
      });
    }
    // 📣 O cliente e avisado AGORA, nao na proxima varredura. Este e o momento em que o
    // pedido passa a existir para o faturamento — a "ocorrencia" do disparo.
    try { const { dispararAgora } = await import('./pipeline-dispatch'); dispararAgora('pedido roteado ao pipeline'); } catch {}
    // ENVIO AUTOMATICO DO ESPELHO DO PEDIDO (22/ago/2026). So para pedido que entra JA na
    // etapa 'pedido': o agendado ainda pode mudar antes da data (ele dispara na promocao).
    if (stage !== 'agendado') {
      void import('./doc-triggers')
        .then(m => m.dispararDocPedido(item))
        .catch((e: any) => console.error('[BILLING-PIPELINE] envio automatico do pedido (ignorado):', e?.message));
    }
    return item;
  } catch (error) {
    await logOrderAudit(salesCard.id, 'failed', String((error as any)?.message || error));
    console.error(`❌ [BILLING-PIPELINE] Erro ao auto-enviar pedido:`, error);
    return null;
  }
}

// ── FINALIZAR PEDIDO (card-filho por pedido) ────────────────────────────────
// Um CLIENTE tem UM card permanente reutilizado. A trava do pipeline é por
// salesCardId (1 card = 1 item): sem isto, um 2º pedido no mesmo cliente (com o
// 1º ainda não faturado) seria recusado como duplicado e sumiria.
// Solução: cada pedido de um card PERMANENTE vira um CARD-FILHO com id próprio
// (número/NF independentes), e o card permanente é ZERADO para liberar o próximo
// pedido. A trava suave (cliente+valor+produtos, 15 dias) continua no handler.
// Idempotência: após enviar, o card permanente fica sem venda (saleValue null),
// então um reenvio acidental é barrado pela checagem "sem venda registrada".
// Cards NÃO permanentes e SEM item no funil seguem o fluxo antigo (enviam a si mesmos).
// REAPROVEITAMENTO (11/set/2026): se o card — permanente OU não — JÁ possui um item vivo
// (não-lixeira) de um pedido anterior, um novo pedido finalizado nele NÃO pode reenviar o mesmo
// salesCardId — a trava de duplicidade descartava o 2º pedido e o finalize sobrescrevia o card,
// fazendo os pedidos se "fundirem" (ex.: venda R$197,80 + troca R$98 no mesmo card do NSA: a
// troca sumia do funil e reescrevia a venda). Nesse caso também geramos um CARD-FILHO por pedido
// (item/NF próprios) e zeramos o card de origem, liberando-o para o próximo pedido.
// ─────────────────────────────────────────────────────────────────────────────
// 09/set/2026 — TRAVA ANTI-DUPLICIDADE DO CARD-FILHO.
// Sintoma: pedidos chegando em DOBRO no funil (ex.: AROMA CAFE R$293,10 e THE BANGLA
// MINI MERCADO R$194,40, dois cards idênticos no mesmo minuto). Causa: desde o
// REAPROVEITAMENTO, todo finalize num card com item vivo cria um card-filho NOVO —
// e a trava dura do autoSend (1 salesCardId = 1 item) nunca dispara, porque o id do
// filho é sempre inédito. Dois POSTs /send-to-billing do mesmo card (duplo clique no
// botão "Finalizar e Enviar p/ Faturamento", que ficava reabilitado durante o envio,
// ou um retry de rede) geravam DOIS filhos e DOIS itens.
// Duas camadas, ambas necessárias:
//  1) LOCK POR CARD (em memória): serializa chamadas concorrentes do mesmo card.
//     Sem ele, as duas requisições leem "não existe" antes de qualquer insert.
//  2) JANELA CURTA: mesmo cliente + mesmo valor + mesmos produtos, item vivo criado
//     há menos de FINALIZE_DEDUP_WINDOW_MIN (default 10) minutos ⇒ é reenvio, devolve
//     o item que já existe em vez de criar outro. Pedido legítimo repetido no mesmo
//     dia continua passando: basta estar fora da janela ou ter valor/produtos diferentes.
const _finalizeLocks = new Map<string, Promise<any>>();

function _prodSig(prods: any): string {
  return (Array.isArray(prods) ? prods : [])
    .map((p: any) => `${String(p?.name || p?.productName || p?.id || '').trim().toLowerCase()}x${Number(p?.quantity ?? p?.qty ?? 0) || 0}`)
    .sort().join('|');
}

async function _acharItemRecenteIgual(card: any): Promise<any | null> {
  try {
    const janelaMs = (parseInt(process.env.FINALIZE_DEDUP_WINDOW_MIN || '10', 10) || 10) * 60000;
    const val = (parseFloat(String(card?.saleValue || 0)) || 0).toFixed(2);
    if (!card?.customerId || val === '0.00') return null;
    const sig = _prodSig(card?.products);
    const paiId = String(card?.parentCardId || card?.id || '');
    const itens = await storage.getBillingPipelineItems();
    for (const it of itens as any[]) {
      if (String(it.stage) === 'lixeira') continue;
      if (String(it.customerId || '') !== String(card.customerId)) continue;
      if ((parseFloat(String(it.saleValue || 0)) || 0).toFixed(2) !== val) continue;
      if (_prodSig(it.products) !== sig) continue;
      const t = it.createdAt ? new Date(it.createdAt).getTime() : 0;
      if (!t || (Date.now() - t) > janelaMs) continue;
      console.warn(`⛔ [FINALIZAR-PEDIDO] Reenvio detectado (card pai ${paiId}, cliente ${it.customerName}, R$ ${val}) — devolvendo item existente ${it.id} em vez de criar duplicata.`);
      return it;
    }
  } catch (e: any) {
    console.warn('[FINALIZAR-PEDIDO] falha na trava de janela (segue):', e?.message);
  }
  return null;
}

export async function finalizarPedidoParaPipeline(
  card: any,
  createdByEmail: string,
  opts?: { skipDebtCheck?: boolean; scheduledBillingDate?: string | Date | null; skipHistoryGuard?: boolean },
): Promise<{ item: any; alvo: any }> {
  // Camada 1: serializa por card de origem. Chamadas concorrentes esperam a primeira
  // terminar e, ao rodar, já enxergam o item criado (camada 2 barra).
  const chave = String(card?.id || '');
  const anterior = _finalizeLocks.get(chave);
  if (anterior) { try { await anterior; } catch { /* a anterior já reportou o erro */ } }
  const execucao = _finalizarPedidoParaPipelineInterno(card, createdByEmail, opts);
  _finalizeLocks.set(chave, execucao);
  try { return await execucao; }
  finally { if (_finalizeLocks.get(chave) === execucao) _finalizeLocks.delete(chave); }
}

async function _finalizarPedidoParaPipelineInterno(
  card: any,
  createdByEmail: string,
  opts?: { skipDebtCheck?: boolean; scheduledBillingDate?: string | Date | null; skipHistoryGuard?: boolean },
): Promise<{ item: any; alvo: any }> {
  // Camada 2: reenvio do mesmo pedido dentro da janela → devolve o item existente.
  const jaEnviado = await _acharItemRecenteIgual(card);
  if (jaEnviado) {
    try { await logOrderAudit(card.id, 'skipped_duplicate'); } catch { /* auditoria é best-effort */ }
    return { item: null, alvo: card };
  }
  // O card já carrega um pedido vivo no funil? (lixeira não conta). Se sim, é reaproveitamento.
  let jaTemItemVivo = false;
  try {
    const _existing = await storage.getBillingPipelineItems();
    jaTemItemVivo = !!_existing.find((i: any) => i.salesCardId === card?.id && String(i.stage) !== 'lixeira');
  } catch (e: any) { console.warn('[FINALIZAR-PEDIDO] falha ao checar item existente (segue):', e?.message); }

  if (!card?.isPermanent && !jaTemItemVivo) {
    // Fluxo antigo: card não-permanente e sem pedido no funil → o próprio card entra no pipeline.
    const item = await autoSendToBillingPipeline(card, createdByEmail, opts);
    return { item, alvo: card };
  }
  // Card permanente OU card reutilizado (já tem item vivo) → cria o card-filho do pedido e envia o FILHO.
  const filho = await storage.createSalesCard({
    customerId: card.customerId,
    sellerId: card.sellerId,
    status: 'completed',
    isPermanent: false,
    isRecurring: false,
    parentCardId: card.parentCardId || card.id,
    routeDay: card.routeDay || 'Seg',
    recurrenceType: card.recurrenceType || 'semanal',
    scheduledDate: card.scheduledDate || agora(),
    completedDate: agora(),
    saleValue: card.saleValue,
    products: card.products as any,
    paymentMethod: card.paymentMethod || 'a_vista',
    operationType: card.operationType || 'venda',
    boletoDays: card.boletoDays ?? 7,
    deliveryPointId: (card as any).deliveryPointId ?? null,
    customerLatitude: card.customerLatitude ?? null,
    customerLongitude: card.customerLongitude ?? null,
    deliveryWeekdays: (card.deliveryWeekdays as any) ?? [],
    deliveryTimeSlots: (card.deliveryTimeSlots as any) ?? [],
    deliverySaturdayTimeSlots: (card.deliverySaturdayTimeSlots as any) ?? [],
    exclusiveVehicle: card.exclusiveVehicle ?? false,
    vehicleTypes: (card.vehicleTypes as any) ?? [],
    notes: card.notes ?? null,
    source: card.source ?? 'integra',
  } as any);
  // Boleto parcelado (21/28, 28/35) e' do PEDIDO: vai junto para o card-filho.
  try { const { copiarParcelasBoleto } = await import('./boleto-parcelas'); await copiarParcelasBoleto(card.id, (filho as any)?.id); }
  catch (e: any) { console.warn('[FINALIZAR-PEDIDO] boleto parcelado no card-filho (segue):', e?.message); }
  const item = await autoSendToBillingPipeline(filho, createdByEmail, opts);
  // ZERA o card de origem (permanente ou reutilizado) para liberar um novo pedido — SOMENTE se o
  // pedido entrou (item criado). Se foi bloqueado/duplicado, mantém o card como está.
  // Obs.: o item do pedido ANTERIOR permanece intacto — ele guarda o próprio snapshot de
  // produtos/valor, então zerar o card não afeta a NF do pedido que já estava no funil.
  if (item) {
    try {
      await storage.updateSalesCard(card.id, {
        products: [], saleValue: null, completedDate: null, deliveryPointId: null, status: 'pending',
      } as any);
      // O parcelamento ja foi para o filho; o card de origem nao carrega para o proximo pedido.
      try { const { gravarParcelasBoleto } = await import('./boleto-parcelas'); await gravarParcelasBoleto(card.id, null); } catch {}
    } catch (e: any) { console.warn('[FINALIZAR-PEDIDO] falha ao zerar card de origem (segue):', e?.message); }
  }
  return { item, alvo: filho };
}

// 03/ago/2026 — DIAGNOSTICO HONESTO DO DRY-RUN.
// Antes, o dry-run das redes de seguranca respondia sempre 'would_route'/'would_recover',
// inclusive para pedidos que a trava anti-historico iria descartar em silencio. Resultado:
// o relatorio dizia que ia recuperar 35 pedidos e recuperava zero. Esta funcao devolve o
// motivo REAL pelo qual o card seria barrado (ou null quando ele passaria).
function motivoBloqueioHistorico(card: any, skipHistoryGuard?: boolean): string | null {
  if (skipHistoryGuard) return null;
  if (!card?.completedDate) return null;
  const cd = new Date(card.completedDate).getTime();
  const maxAgeMs = (parseInt(process.env.BILLING_HISTORY_MAX_AGE_DAYS || '2', 10) || 2) * 86400000;
  if (!isNaN(cd) && (Date.now() - cd) > maxAgeMs) return 'skipped_historical_import';
  return null;
}

// ============ Rede de seguranca #2: pedidos presos em 'pending' ============
// Um pedido pode ficar preso em sales_cards.status='pending' com a venda ja registrada
// (produtos + valor) quando a FINALIZACAO nao completa (ex.: o app do vendedor perdeu conexao
// ao confirmar). Nesse estado o card NUNCA gera item no pipeline (autoSend so roda na conclusao)
// e o pedido "some" do funil. Esta rede promove os presos: marca o card 'completed' preservando
// a DATA DE REGISTRO original e envia ao pipeline via autoSendToBillingPipeline (que aplica
// bloqueio de debito/tipo de operacao + dedup + auditoria). Idempotente.
//  - sem cardIds: varre automaticamente (parados ha >= minAgeMinutes, com produtos, sem item no pipeline).
//  - com cardIds: processa exatamente esses ids (recuperacao pontual).
//  - apply=false: dryRun (so relata o que faria).
export async function reconcilePendingOrders(opts?: { minAgeMinutes?: number; cardIds?: string[]; apply?: boolean; skipHistoryGuard?: boolean }): Promise<{ scanned: number; recovered: number; blockedOrSkipped: number; notEligible: number; details: any[] }> {
  const apply = opts?.apply !== false; // default: aplica
  const minAge = Number(opts?.minAgeMinutes ?? 60);
  const details: any[] = [];
  let recovered = 0, blockedOrSkipped = 0, notEligible = 0;
  let ids: string[] = [];
  try {
    if (opts?.cardIds?.length) {
      ids = opts.cardIds.filter(Boolean);
    } else {
      const q: any = await db.execute(sql`
        SELECT sc.id FROM sales_cards sc
        WHERE sc.status = 'pending'
          AND sc.sale_value IS NOT NULL AND sc.sale_value::numeric > 0
          AND sc.products IS NOT NULL AND jsonb_array_length(sc.products) > 0
          AND sc.parent_card_id IS NULL
          AND sc.updated_at < (now() - (${minAge} * interval '1 minute'))
          AND NOT EXISTS (SELECT 1 FROM billing_pipeline bp WHERE bp.sales_card_id = sc.id)`);
      ids = (q.rows || []).map((r: any) => r.id);
    }
  } catch (e: any) {
    return { scanned: 0, recovered: 0, blockedOrSkipped: 0, notEligible: 0, details: [{ error: e?.message || String(e) }] };
  }
  const scanned = ids.length;
  for (const id of ids) {
    try {
      const card: any = await storage.getSalesCard(id);
      if (!card) { notEligible++; details.push({ id, result: 'not_found' }); continue; }
      if (!card.saleValue || parseFloat(String(card.saleValue)) === 0) { notEligible++; details.push({ id, result: 'no_value' }); continue; }
      if (['no_sale', 'cancelled', 'canceled', 'transferred'].includes(String(card.status))) { notEligible++; details.push({ id, result: 'status_' + card.status }); continue; }
      if (!apply) { const _blk = motivoBloqueioHistorico(card, opts?.skipHistoryGuard); details.push({ id, val: card.saleValue, status: card.status, source: card.source || null, result: _blk ? 'would_skip_' + _blk : 'would_recover' }); continue; }
      // Preserva a data de registro do pedido (senao o item entraria no pipeline como "hoje").
      const completedDate = card.completedDate || card.createdAt || new Date();
      if (card.status === 'pending') {
        await db.execute(sql`UPDATE sales_cards SET status = 'completed', completed_date = ${completedDate}, updated_at = now() WHERE id = ${id} AND status = 'pending'`);
      }
      // NÃO impersonar o dono da carteira: passar o e-mail do card.sellerId aqui fazia a
      // varredura creditar o pedido ao dono da carteira (registeringUser), roubando a comissão
      // de quem lançou. Com a tag 'reconcile-pending', o autoSend usa o IMPLANTADOR gravado no
      // order_history (quem registrou a venda) e só cai no card.sellerId se não houver registro.
      const item = await autoSendToBillingPipeline({ ...card, status: 'completed', completedDate } as any, 'reconcile-pending', { skipHistoryGuard: opts?.skipHistoryGuard === true });
      if (item) { recovered++; details.push({ id, val: card.saleValue, result: 'recovered', pipelineId: item.id, stage: item.stage }); }
      else { blockedOrSkipped++; details.push({ id, val: card.saleValue, result: 'blocked_or_dup' }); }
    } catch (e: any) {
      blockedOrSkipped++; details.push({ id, result: 'error', error: e?.message || String(e) });
    }
  }
  console.log(`🛟 [RECONCILE-PENDING] scanned=${scanned} recovered=${recovered} blocked/dup=${blockedOrSkipped} notEligible=${notEligible} apply=${apply}`);
  return { scanned, recovered, blockedOrSkipped, notEligible, details };
}

// GARANTIA "NENHUM PEDIDO DESAPARECE": rede de seguranca abrangente.
// Diferente de reconcilePendingOrders (que so trata status='pending'), esta varredura
// pega QUALQUER sales_card com venda real (hotsite, instagram, vendedores) que:
//   - tenha valor de venda > 0 e produtos,
//   - nao seja filho (parent_card_id null) e nao esteja cancelado/sem-venda/transferido,
//   - foi criado nos ultimos N dias,
//   - e AINDA NAO esta no pipeline NEM em blocked_orders (coluna Bloqueados).
// Cada um e roteado por autoSendToBillingPipeline, que decide pipeline OU Bloqueados.
// Assim todo pedido registrado sempre chega a um lugar visivel, nunca some.
export async function sweepUnbilledOrdersToPipeline(opts?: { days?: number; pendingAgeMinutes?: number; apply?: boolean; skipHistoryGuard?: boolean }): Promise<{ scanned: number; routed: number; toBlocked: number; failed: number; apply: boolean; details: any[] }> {
  const apply = opts?.apply !== false; // default: aplica
  const days = Number(opts?.days ?? 30);
  const pendingAge = Number(opts?.pendingAgeMinutes ?? 30);
  const details: any[] = [];
  let routed = 0, toBlocked = 0, failed = 0;
  let ids: string[] = [];
  try {
    const q: any = await db.execute(sql`
      SELECT sc.id FROM sales_cards sc
      WHERE sc.sale_value IS NOT NULL AND sc.sale_value::numeric > 0
        AND sc.products IS NOT NULL AND jsonb_array_length(sc.products) > 0
        AND sc.parent_card_id IS NULL
        AND sc.status NOT IN ('no_sale','cancelled','canceled','transferred')
        AND sc.created_at > (now() - (${days} * interval '1 day'))
        AND (
              sc.status = 'completed'
              OR (sc.status = 'pending' AND sc.updated_at < (now() - (${pendingAge} * interval '1 minute')))
            )
        AND NOT EXISTS (SELECT 1 FROM billing_pipeline bp WHERE bp.sales_card_id = sc.id)
        AND NOT EXISTS (SELECT 1 FROM blocked_orders bo WHERE bo.sales_card_id = sc.id AND bo.status = 'blocked')`);
    ids = (q.rows || []).map((r: any) => r.id);
  } catch (e: any) {
    return { scanned: 0, routed: 0, toBlocked: 0, failed: 0, apply, details: [{ error: e?.message || String(e) }] };
  }
  const scanned = ids.length;
  // Snapshot dos itens VIVOS do pipeline p/ trava anti-duplicata CRUZADA (mesmo pedido, outro cliente).
  const _liveItems = (await storage.getBillingPipelineItems()).filter((i: any) => String(i.stage) !== 'lixeira');
  const _normProds = (p: any): string => { let a: any = p; try { if (typeof a === 'string') a = JSON.parse(a); } catch { /* noop */ } if (!Array.isArray(a)) return ''; return a.map((x: any) => `${String(x?.name || x?.descricao || x?.product || '').trim().toUpperCase()}x${Number(x?.quantity ?? x?.qtd ?? x?.qty ?? 0)}`).sort().join('|'); };
  let skippedDup = 0;
  for (const id of ids) {
    try {
      const card: any = await storage.getSalesCard(id);
      if (!card || !card.saleValue || parseFloat(String(card.saleValue)) === 0) { failed++; details.push({ id, result: 'not_eligible' }); continue; }
      if (['no_sale', 'cancelled', 'canceled', 'transferred'].includes(String(card.status))) { failed++; details.push({ id, result: 'status_' + card.status }); continue; }
      if (!apply) { const _blk = motivoBloqueioHistorico(card, opts?.skipHistoryGuard); details.push({ id, val: card.saleValue, status: card.status, source: card.source || null, result: _blk ? 'would_skip_' + _blk : 'would_route' }); continue; }
      // Preserva a data de registro (senao entraria no pipeline como "hoje").
      const completedDate = card.completedDate || card.createdAt || new Date();
      if (card.status === 'pending') {
        await db.execute(sql`UPDATE sales_cards SET status = 'completed', completed_date = ${completedDate}, updated_at = now() WHERE id = ${id} AND status = 'pending'`);
      }
      // TRAVA ANTI-DUPLICATA CRUZADA (23/set/2026): o MESMO pedido salvo por engano no card de
      // OUTRO cliente (rascunho no cliente errado) nao pode virar pedido fantasma. Se ja existe
      // item VIVO no pipeline do MESMO vendedor, MESMO valor e MESMOS produtos, porem de OUTRO
      // cliente, numa janela de 90 min, este orfao e' descartado (card -> 'no_sale') e nao roteado.
      // Os dedups existentes (NF, sales_card_id, cliente+valor) nao cobrem "mesmo pedido, outro cliente".
      try {
        const _ref = new Date(completedDate as any).getTime();
        const _cardProds = _normProds(card.products);
        const _cardVal = Math.round(Number(card.saleValue || 0));
        const _dup = _cardProds ? _liveItems.find((i: any) =>
          String(i.customerId || '') !== String(card.customerId || '') &&
          String(i.sellerId || '') === String(card.sellerId || '') &&
          Math.round(Number(i.saleValue || 0)) === _cardVal &&
          _normProds(i.products) === _cardProds &&
          i.createdAt && Math.abs(new Date(i.createdAt).getTime() - _ref) <= 90 * 60000) : null;
        if (_dup) {
          await db.execute(sql`UPDATE sales_cards SET status = 'no_sale', updated_at = now() WHERE id = ${id} AND status <> 'no_sale'`);
          try { await logOrderAudit(id, 'skipped_cross_customer_duplicate'); } catch { /* auditoria best-effort */ }
          skippedDup++; details.push({ id, val: card.saleValue, result: 'skipped_cross_dup', of: (_dup as any).id });
          console.warn(`⛔ [SWEEP-ORPHANS] Orfao descartado como duplicata cruzada: card ${id} (R$ ${card.saleValue}) == item vivo ${(_dup as any).id} de outro cliente.`);
          continue;
        }
      } catch (_e: any) { /* trava best-effort: se falhar, segue o fluxo normal do sweep */ }
      // NÃO impersonar o dono da carteira (ver reconcile acima): a tag 'sweep-orphans' deixa o
      // autoSend usar o IMPLANTADOR do order_history em vez do dono da carteira do card.
      const item = await autoSendToBillingPipeline({ ...card, status: 'completed', completedDate } as any, 'sweep-orphans', { skipHistoryGuard: opts?.skipHistoryGuard === true });
      if (item) { routed++; details.push({ id, val: card.saleValue, result: 'routed', pipelineId: item.id, stage: item.stage }); }
      else { toBlocked++; details.push({ id, val: card.saleValue, result: 'to_blocked_or_dup' }); }
    } catch (e: any) {
      failed++; details.push({ id, result: 'error', error: e?.message || String(e) });
    }
  }
  console.log(`[SWEEP-ORPHANS] scanned=${scanned} routed=${routed} toBlocked=${toBlocked} skippedDup=${skippedDup} failed=${failed} apply=${apply}`);
  return { scanned, routed, toBlocked, failed, apply, details };
}

function isAdminOnly(req: any, res: any, next: any) {
  const user = req.currentUser || req.user;
  if (!user || !['admin', 'coordinator', 'administrative'].includes(user.role)) {
    return res.status(403).json({ message: 'Access denied' });
  }
  next();
}

// Leitura do pipeline (consulta + filtros): admins + telemarketing (interno).
// Telemarketing tem acesso SOMENTE de leitura — as mutações seguem em isAdminOnly.
function isPipelineViewer(req: any, res: any, next: any) {
  const user = req.currentUser || req.user;
  if (!user || !['admin', 'coordinator', 'administrative', 'telemarketing', 'vendedor'].includes(user.role)) {
    return res.status(403).json({ message: 'Access denied' });
  }
  next();
}

function isFlavioOnly(req: any, res: any, next: any) {
  const user = req.currentUser || req.user;
  if (!user || user.email !== 'flavio@bebahonest.com.br') {
    return res.status(403).json({ message: 'Apenas FLAVIO pode realizar esta ação' });
  }
  next();
}

// Bloqueio manual de pedido: apenas os 3 admins (mesma lista da Rota do Dia).
const THREE_ADMINS = ['cinthiamarque90@gmail.com', 'flaviobaylao@gmail.com', 'flavio@bebahonest.com.br'];
function isThreeAdmins(req: any, res: any, next: any) {
  const user = req.currentUser || req.user;
  if (!user || !THREE_ADMINS.includes(String(user.email || '').toLowerCase())) {
    return res.status(403).json({ message: 'Apenas administradores podem bloquear pedidos.' });
  }
  next();
}

// REGRA (Flavio): trocar o VENDEDOR de um pedido no pipeline so pode admin (role) + os 3 admins + Lanucy.
const SELLER_EDIT_EMAILS = ['cinthiamarque90@gmail.com', 'flaviobaylao@gmail.com', 'flavio@bebahonest.com.br', 'lanucy@bebahonest.com.br'];
function canEditPedidoSeller(user: any): boolean {
  if (!user) return false;
  if (String(user.role || '') === 'admin') return true;
  return SELLER_EDIT_EMAILS.includes(String(user.email || '').toLowerCase());
}

export function registerBillingPipelineRoutes(app: Express) {
  // Regenera PIX EXPIRADOS para recebiveis AINDA EM ABERTO. A cob imediata do a-vista vencia
  // em 1h -> o cliente nao conseguia pagar depois. Cria um QR NOVO (validade 3 dias) e marca o
  // antigo como removido. PULA recebiveis cancelados, ja pagos (amount_paid >= amount) ou que ja
  // tem boleto ativo (boleto tem PIX proprio). dryRun=true so conta; processa no maximo `limit`
  // por chamada (default 25, max 100) -> chame em loop ate remaining=0.
  // DIAGNOSTICO CIELO (temporario): valida credenciais/ambiente do cartao SEM expor os
  // valores (so metadados + resposta crua da Cielo a uma sonda com cartao invalido).
  app.get('/api/admin/cielo/diag', authenticateUser, isAdminOnly, async (_req: any, res) => {
    try { res.json(await cieloDiag()); }
    catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  app.post('/api/admin/pix/regenerate-expired', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun === true;
      const limit = Math.min(Number(req.body?.limit) || 25, 100);
      const EXP = 259200; // 3 dias
      const cand: any = await db.execute(sql`
        SELECT pc.id AS pix_id, pc.receivable_id, pc.amount, pc.customer_id, pc.omie_instance_id, pc.description,
               r.customer_name, r.customer_document
        FROM pix_charges pc
        JOIN receivables r ON r.id = pc.receivable_id AND r.deleted_at IS NULL
        WHERE pc.status = 'ATIVA' AND pc.expires_at < now()
          AND r.status::text NOT IN ('cancelada','cancelado','recebida','paga','pago')
          AND COALESCE(NULLIF(r.amount_paid,'')::numeric, 0) < COALESCE(NULLIF(r.amount,'')::numeric, 0)
          AND NOT EXISTS (SELECT 1 FROM boleto_charges bc WHERE bc.receivable_id = r.id AND bc.status NOT IN ('cancelado','cancelada'))
        ORDER BY pc.created_at DESC`);
      const rows = (cand?.rows ?? cand ?? []) as any[];
      const eligible = rows.length;
      if (dryRun) return res.json({ ok: true, dryRun: true, eligible });
      const batch = rows.slice(0, limit);
      let regenerated = 0, failed = 0; const errors: string[] = [];
      for (const row of batch) {
        try {
          let accounts = await storage.getFinancialAccounts(row.omie_instance_id || undefined);
          let account = (accounts || []).find((a: any) => a.bbPixEnabled && a.pixKey);
          if (!account) { const all = await storage.getFinancialAccounts(); account = (all || []).find((a: any) => a.bbPixEnabled && a.pixKey); }
          if (!account) { failed++; if (errors.length < 10) errors.push('sem conta PIX p/ rec ' + row.receivable_id); continue; }
          const fresh: any = await createImmediateCharge(account.id, {
            amount: parseFloat(row.amount),
            debtorName: row.customer_name || undefined,
            debtorDocument: row.customer_document || undefined,
            description: row.description || undefined,
            expirationSeconds: EXP,
            receivableId: row.receivable_id,
            customerId: row.customer_id || undefined,
            createdBy: 'regenerate-expired',
          });
          if (fresh?.id) {
            await db.execute(sql`UPDATE pix_charges SET status = 'REMOVIDA_PELO_USUARIO_RECEBEDOR' WHERE id = ${row.pix_id} AND status = 'ATIVA'`);
            regenerated++;
          } else { failed++; }
        } catch (e: any) { failed++; if (errors.length < 10) errors.push(String(e?.message || e).slice(0, 90)); }
      }
      res.json({ ok: true, eligible, processed: batch.length, regenerated, failed, remaining: eligible - batch.length, errors });
    } catch (e: any) { res.status(500).json({ ok: false, error: e?.message || String(e) }); }
  });

  // Corrige o NUMERO DO TITULO das contas a receber que ficaram com "TIT-<pedido>"
  // (prefixo do salesCardId) em vez do numero da NF-e. Usa a NF-e vinculada
  // (fiscal_invoice_id). Idempotente: so mexe em titulos 'TIT-%' cuja NF-e tem numero.
  // Padrao: executa. Enviar {"dryRun":true} para apenas contar os elegiveis.
  app.post('/api/admin/pipeline/backfill-receivable-nf-titles', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun === true;
      const countQ: any = await db.execute(sql`SELECT COUNT(*)::int AS n FROM receivables r JOIN fiscal_invoices fi ON fi.id = r.fiscal_invoice_id WHERE r.title_number LIKE 'TIT-%' AND fi.invoice_number IS NOT NULL`);
      const eligible = (countQ?.rows?.[0]?.n ?? 0) as number;
      if (dryRun) return res.json({ ok: true, dryRun: true, eligible });
      const upd: any = await db.execute(sql`UPDATE receivables r SET title_number = 'NF-' || fi.invoice_number, updated_at = now() FROM fiscal_invoices fi WHERE fi.id = r.fiscal_invoice_id AND r.title_number LIKE 'TIT-%' AND fi.invoice_number IS NOT NULL`);
      res.json({ ok: true, eligible, updated: upd?.rowCount ?? upd?.rowsAffected ?? null });
    } catch (e: any) { res.status(500).json({ ok: false, error: e?.message || String(e) }); }
  });

  // Corrige a DATA DE REGISTRO de pedidos criados com a data errada: usa a data real da
  // venda (sales_cards.completed_date) no lugar da data de CRIACAO DO CARD. Afeta clientes
  // agendados/recorrentes (card criado semanas antes da venda). Atualiza created_at E a 1a
  // entrada do stage_history. So mexe onde a diferenca e > 1 dia. {"dryRun":true} so conta.
  app.post('/api/admin/pipeline/backfill-order-dates', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun === true;
      const countQ: any = await db.execute(sql`
        SELECT COUNT(*)::int AS n
        FROM billing_pipeline bp JOIN sales_cards sc ON sc.id = bp.sales_card_id
        WHERE sc.completed_date IS NOT NULL AND bp.created_at IS NOT NULL
          AND ABS(EXTRACT(EPOCH FROM (bp.created_at - sc.completed_date))) > 86400`);
      const eligible = (countQ?.rows?.[0]?.n ?? 0) as number;
      if (dryRun) return res.json({ ok: true, dryRun: true, eligible });
      const upd: any = await db.execute(sql`
        UPDATE billing_pipeline bp
        SET created_at = sc.completed_date,
            stage_history = CASE
              WHEN jsonb_typeof(bp.stage_history) = 'array' AND jsonb_array_length(bp.stage_history) > 0
              THEN jsonb_set(bp.stage_history, '{0,changedAt}', to_jsonb(to_char(sc.completed_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
              ELSE bp.stage_history END,
            updated_at = now()
        FROM sales_cards sc
        WHERE bp.sales_card_id = sc.id AND sc.completed_date IS NOT NULL AND bp.created_at IS NOT NULL
          AND ABS(EXTRACT(EPOCH FROM (bp.created_at - sc.completed_date))) > 86400`);
      res.json({ ok: true, eligible, updated: upd?.rowCount ?? upd?.rowsAffected ?? null });
    } catch (e: any) { res.status(500).json({ ok: false, error: e?.message || String(e) }); }
  });

  // REPARO: pedidos FATURADOS (NF emitida) que NAO geraram conta a receber. Causa: no
  // fluxo de faturamento a criacao do titulo roda em try/catch que ENGOLE o erro (a NF ja
  // saiu, o pedido vira 'faturado', mas o receivable nao e criado e ninguem e avisado).
  // Este endpoint acha esses orfaos (venda, com invoice_number, valor > 0, SEM nenhum
  // receivable pelo billing_pipeline_id nem pelo sales_card_id) e cria a conta a receber +
  // EMITE a cobranca (boleto/PIX) via createReceivableFromPipelineItem. dryRun por padrao.
  // Body: { dryRun?: boolean=true, id?: string (um pedido so), limit?: number }.
  app.post('/api/admin/pipeline/backfill-missing-receivables', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun !== false; // default TRUE (so conta)
      const onlyId = req.body?.id ? String(req.body.id) : null;
      const limit = Number(req.body?.limit) > 0 ? Number(req.body.limit) : 0;
      const user = req.currentUser || req.user;
      const cand: any = await db.execute(sql`
        SELECT bp.id, bp.customer_name, bp.invoice_number, bp.sale_value, bp.omie_instance_name, bp.updated_at, bp.created_at
        FROM billing_pipeline bp
        WHERE COALESCE(bp.operation_type, 'venda') = 'venda'
          AND bp.invoice_number IS NOT NULL
          AND COALESCE(bp.sale_value, 0) > 0
          AND NOT EXISTS (SELECT 1 FROM receivables r WHERE r.billing_pipeline_id = bp.id)
          AND NOT EXISTS (SELECT 1 FROM receivables r WHERE bp.sales_card_id IS NOT NULL AND r.sales_card_id = bp.sales_card_id)
          ${onlyId ? sql`AND bp.id = ${onlyId}` : sql``}
        ORDER BY bp.updated_at DESC NULLS LAST
        ${limit ? sql`LIMIT ${limit}` : sql``}`);
      const rows0: any[] = (cand?.rows ?? cand ?? []);
      const ids: string[] = rows0.map((r: any) => String(r.id));
      if (dryRun) return res.json({ ok: true, dryRun: true, candidatos: ids.length, detalhes: rows0.slice(0, 300).map((r: any) => ({ id: String(r.id), cliente: String(r.customer_name || ''), nf: r.invoice_number, valor: r.sale_value, instancia: r.omie_instance_name, faturadoEm: r.updated_at || r.created_at })) });
      let criados = 0; const erros: any[] = []; const exemplos: any[] = [];
      for (const id of ids) {
        try {
          const item = await storage.getBillingPipelineItem(id);
          if (!item) { erros.push({ id, err: 'item nao encontrado' }); continue; }
          // Resolve a NF-e do item A PROVA DE COLISAO (mesmo criterio do retry-invoice):
          // por sales_card_id COMPLETO, preferindo a autorizada; NUNCA so por numero.
          let fiscalInvoiceId: string | null = null;
          if (item.salesCardId) {
            const nfq: any = await db.execute(sql`SELECT id FROM fiscal_invoices WHERE sales_card_id = ${item.salesCardId} AND status NOT IN ('cancelled', 'cancelada') ORDER BY (status = 'authorized') DESC, created_at DESC LIMIT 1`);
            fiscalInvoiceId = (nfq?.rows ?? nfq ?? [])[0]?.id || null;
          }
          const rcv: any = await createReceivableFromPipelineItem(item, fiscalInvoiceId, user);
          if (rcv) { criados++; if (exemplos.length < 10) exemplos.push({ nf: rcv.titleNumber, valor: rcv.amount, cliente: String(item.customerName || '').slice(0, 28) }); }
          else erros.push({ id, err: 'nao gerou titulo (operationType != venda ou valor <= 0)' });
        } catch (e: any) { erros.push({ id, err: String(e?.message || e).slice(0, 140) }); }
      }
      res.json({ ok: true, dryRun: false, candidatos: ids.length, criados, erros: erros.slice(0, 20), exemplos });
    } catch (e: any) { res.status(500).json({ ok: false, error: e?.message || String(e) }); }
  });

  // BLOQUEIO MANUAL de um pedido do pipeline (somente os 3 admins). Move o item para
  // blocked_orders (motivo 'manual') e o remove do funil. So sai de la por liberacao manual.
  app.post('/api/billing-pipeline/:id/block', authenticateUser, isThreeAdmins, async (req: any, res) => {
    try {
      const id = req.params.id;
      const reason = String(req.body?.reason || '').trim();
      const items = await storage.getBillingPipelineItems();
      const item = items.find((i: any) => i.id === id);
      if (!item) return res.status(404).json({ message: 'Pedido nao encontrado no pipeline.' });
      if (!item.salesCardId) return res.status(400).json({ message: 'Este pedido nao tem card de venda vinculado e nao pode ser bloqueado por aqui.' });
      const details = `${reason || 'Bloqueio manual pelo administrador.'} (bloqueado por ${req.currentUser.email})`;
      const already = await db.select().from(blockedOrders)
        .where(and(eq(blockedOrders.salesCardId, item.salesCardId), eq(blockedOrders.status, 'blocked'))).limit(1);
      if (already.length === 0) {
        await db.insert(blockedOrders).values({
          salesCardId: item.salesCardId,
          customerId: item.customerId,
          sellerId: item.sellerId || 'system',
          blockReason: 'manual',
          blockDetails: details,
          operationType: item.operationType || 'venda',
          paymentMethod: item.paymentMethod || 'a_vista',
          totalAmount: String(parseFloat(String(item.saleValue)) || 0),
          products: (item.products as any) || [],
        } as any);
      }
      // Bloqueio = mudanca de representacao: o pedido passa a viver em blocked_orders
      // (coluna "Bloqueados") e volta ao pipeline na liberacao. Remove a linha do
      // pipeline SEM ir para a Lixeira (evita card duplicado em duas colunas).
      await storage.hardRemoveBillingPipelineItem(id);
      try { await logOrderAudit(item.salesCardId, 'blocked_manual', details); } catch {}
      console.log(`🚫 [BILLING-PIPELINE] Pedido ${id} BLOQUEADO MANUALMENTE por ${req.currentUser.email}`);
      res.json({ ok: true });
    } catch (e: any) {
      console.error('❌ [BILLING-PIPELINE] Erro no bloqueio manual:', e?.message);
      res.status(500).json({ message: e?.message || 'Erro ao bloquear pedido' });
    }
  });


  // RETROATIVO: preenche o NOME DE QUEM IMPLANTOU na 1a entrada do historico de etapas.
  // A entrada de implantacao ("Pedido"/"Agendado") era gravada como "auto (system)". Agora
  // reescrevemos SO essa 1a entrada, quando ainda esta como "auto (...)", usando o sellerName
  // do proprio item (que ja e o implantador pela regra de atribuicao). Demais entradas do
  // historico nao sao tocadas. Idempotente: rodar de novo nao muda nada (ja nao casa "auto (").
  app.post('/api/admin/pipeline/backfill-implantador-historico', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const items = await storage.getBillingPipelineItems();
      let fixed = 0, semVendedor = 0, jaOk = 0;
      for (const it of items as any[]) {
        const hist = Array.isArray(it.stageHistory) ? it.stageHistory : [];
        if (!hist.length) { jaOk++; continue; }
        const first = hist[0];
        const isAuto = first && typeof first.changedBy === 'string' && /^auto \(/i.test(first.changedBy);
        if (!isAuto) { jaOk++; continue; }
        const nome = String(it.sellerName || '').trim();
        if (!nome) { semVendedor++; continue; }
        const novo = hist.slice();
        novo[0] = { ...first, changedBy: `${nome} (implantação)` };
        try { await storage.updateBillingPipelineItem(it.id, { stageHistory: novo } as any); fixed++; }
        catch (e: any) { console.warn('[BACKFILL-IMPLANTADOR] falha no item ' + it.id + ' (segue):', e?.message); }
      }
      console.log(`[BACKFILL-IMPLANTADOR] total=${items.length} corrigidos=${fixed} sem_vendedor=${semVendedor} ja_ok=${jaOk}`);
      res.json({ ok: true, total: items.length, fixed, semVendedor, jaOk });
    } catch (e: any) {
      console.error('[BACKFILL-IMPLANTADOR] erro:', e?.message);
      res.status(500).json({ message: e?.message || 'Erro' });
    }
  });

  // Move para a LIXEIRA os itens criados pela reconciliacao (pedidos fantasmas).
  // NAO apaga: um card nunca some do pipeline. Vao para 'lixeira' (restauravel) —
  // assim, se um desses cards foi de fato faturado depois (ex.: Figueira Branca /
  // NF105209), ele nao e perdido; fica na Lixeira e pode ser restaurado.
  app.post('/api/admin/pipeline/remove-reconciled', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      await ensureLixeiraStage();
      const r: any = await db.execute(sql`
        UPDATE billing_pipeline
        SET stage = 'lixeira', updated_at = now(),
            stage_history = COALESCE(stage_history, '[]'::jsonb) || jsonb_build_object(
              'stage', 'lixeira',
              'changedAt', to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD"T"HH24:MI:SS'),
              'changedBy', 'remove-reconciled'
            )::jsonb
        WHERE created_by ILIKE '%reconcile%' AND stage <> 'lixeira'`);
      res.json({ ok: true, movedToLixeira: r?.rowCount ?? null });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Backfill: move para a LIXEIRA todo card cujo NF-e vinculada (por sales_card_id) esteja
  // CANCELADA. Idempotente. Regra: cancelado nao fica nas colunas ativas - vai para a Lixeira
  // (restauravel), sem sair do pipeline. Envie dryRun true no body para apenas contar.
  app.post('/api/admin/pipeline/cancelled-to-lixeira', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      await ensureLixeiraStage();
      const dryRun = req.body?.dryRun === true;
      const cond = sql`bp.stage <> 'lixeira' AND EXISTS (
        SELECT 1 FROM fiscal_invoices fi
        WHERE fi.sales_card_id = bp.sales_card_id
          AND LOWER(COALESCE(fi.status, '')) IN ('cancelled', 'canceled', 'cancelada'))`;
      if (dryRun) {
        const c: any = await db.execute(sql`SELECT COUNT(*)::int AS n FROM billing_pipeline bp WHERE ${cond}`);
        return res.json({ dryRun: true, wouldMove: c?.rows?.[0]?.n ?? 0 });
      }
      // So muda o stage (sem append em stage_history) - update sem parametro sem tipo,
      // a prova de falhas. O restore usa o historico existente e volta a etapa real anterior.
      const r2: any = await db.execute(sql`
        UPDATE billing_pipeline bp
        SET stage = 'lixeira', updated_at = now()
        WHERE ${cond}`);
      res.json({ ok: true, movedToLixeira: r2?.rowCount ?? null });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // FASE 2 - Limpeza: cancela contas a receber criadas indevidamente por operacoes que
  // NAO sao venda (amostra, troca, bonificacao, transferencia, remessa, devolucao).
  // So atinge titulos SEM pagamento e ainda nao cancelados. Cancela tambem a cobranca:
  // boleto e baixado no BB via API; PIX e marcado cancelado (a cob expira no BB).
  // Padrao: dryRun=true (so lista). Enviar {"dryRun":false} para executar.
  app.post('/api/admin/pipeline/cleanup-non-venda', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun !== false;
      const by = req.currentUser?.email || 'cleanup-non-venda';
      const q: any = await db.execute(sql`
        SELECT r.id, r.title_number, r.customer_name, r.amount, r.status, bp.operation_type AS op
        FROM receivables r JOIN billing_pipeline bp ON bp.id = r.billing_pipeline_id
        WHERE COALESCE(bp.operation_type, 'venda') <> 'venda'
          AND r.deleted_at IS NULL AND r.status <> 'cancelada'
          AND COALESCE(r.amount_paid, '0')::numeric = 0
        ORDER BY bp.operation_type, r.issue_date`);
      const titles: any[] = (q as any).rows || [];
      if (dryRun) return res.json({ ok: true, dryRun: true, count: titles.length, titles });
      const results: any[] = [];
      for (const t of titles) {
        const r: any = { id: t.id, title: t.title_number, op: t.op, boletosCancelados: 0, pixCancelados: 0, erros: [] as string[] };
        try {
          const bq: any = await db.execute(sql`SELECT * FROM boleto_charges WHERE receivable_id = ${t.id} AND status NOT IN ('cancelado','cancelada','liquidado','pago','recebido') ORDER BY created_at DESC`);
          for (const boleto of ((bq as any).rows || [])) {
            const accq: any = await db.execute(sql`SELECT id FROM financial_accounts WHERE bb_boleto_enabled = true AND bb_convenio IS NOT NULL LIMIT 1`);
            const accId = (accq as any).rows?.[0]?.id;
            if (accId) {
              const cancel = await cancelarBoleto(accId, boleto);
              if (!cancel.ok && !cancel.alreadyBaixado) { r.erros.push('boleto ' + (boleto.nosso_numero || boleto.id) + ': ' + (cancel.error || 'falha')); continue; }
            }
            await db.execute(sql`UPDATE boleto_charges SET status = 'cancelado' WHERE id = ${boleto.id}`);
            r.boletosCancelados++;
          }
          const pu: any = await db.execute(sql`UPDATE pix_charges SET status = 'REMOVIDA_PELO_USUARIO_RECEBEDOR' WHERE receivable_id = ${t.id} AND status = 'ATIVA'`);
          r.pixCancelados = ((pu as any)?.rowCount ?? 0) as number;
          if (!r.erros.length) {
            // TRAVA DE BAIXA (Honest): não cancela título conciliado (com vínculo bancário
            // ativo) — a conciliação precisa ser desfeita antes.
            const cj: any = await db.execute(sql`SELECT EXISTS(SELECT 1 FROM bank_statement_item_matches m WHERE m.receivable_id = ${t.id}) AS conciliado`);
            if (((cj as any).rows || cj)?.[0]?.conciliado === true) {
              r.erros.push('titulo conciliado — desfaca a conciliacao bancaria antes de cancelar');
            } else {
              await db.execute(sql`UPDATE receivables SET status = 'cancelada', cancel_reason = 'operacao_sem_cr', canceled_at = now(), canceled_by = ${by}, updated_at = now(), updated_by = ${by}, notes = COALESCE(notes || ' | ', '') || ${'Cancelada automaticamente - operacao ' + String(t.op) + ' nao gera conta a receber'} WHERE id = ${t.id}`);
              r.cancelada = true;
            }
          }
        } catch (e: any) { r.erros.push(String(e?.message || e)); }
        results.push(r);
      }
      res.json({ ok: true, dryRun: false, count: titles.length, results });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // FASE 2 - Classificacao DRE: aplica a conta de Receita Bruta (filha) nas contas a
  // receber de VENDA do pipeline ainda sem classificacao. dryRun=true (padrao) so conta.
  app.post('/api/admin/pipeline/classify-dre', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const dryRun = req.body?.dryRun !== false;
      // FASE 3.1 - escopo: 'pipeline' (vendas do pipeline), 'legados' (era Omie/conciliacao) ou 'todos'.
      const scope = String(req.body?.scope || 'pipeline');
      const scopeCond = scope === 'legados' ? sql`AND billing_pipeline_id IS NULL` : (scope === 'todos' ? sql`` : sql`AND billing_pipeline_id IS NOT NULL`);
      const accId = await resolveRevenueChartAccountId();
      if (!accId) return res.status(422).json({ error: 'nenhuma conta-filha de receita_bruta (code com ponto) ativa no plano de contas' });
      const cq: any = await db.execute(sql`
        SELECT count(*)::int AS n FROM receivables r
        WHERE r.chart_account_id IS NULL AND r.deleted_at IS NULL
          AND r.status <> 'cancelada' ${scopeCond}`);
      const n = (cq as any).rows?.[0]?.n ?? 0;
      if (dryRun) return res.json({ ok: true, dryRun: true, scope, chartAccountId: accId, candidatos: n });
      const u: any = await db.execute(sql`
        UPDATE receivables SET chart_account_id = ${accId}, updated_at = now(), updated_by = ${req.currentUser?.email || 'classify-dre'}
        WHERE chart_account_id IS NULL AND deleted_at IS NULL
          AND status <> 'cancelada' ${scopeCond}`);
      res.json({ ok: true, dryRun: false, scope, chartAccountId: accId, atualizados: ((u as any)?.rowCount ?? 0) as number });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Corrige a DATA DE CRIACAO dos itens ja reconciliados: usar a data de registro do pedido (sales_card.created_at)
  app.post('/api/admin/pipeline/fix-registration-dates', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const r: any = await db.execute(sql`
        UPDATE billing_pipeline bp
        SET created_at = sc.created_at
        FROM sales_cards sc
        WHERE bp.sales_card_id = sc.id
          AND sc.created_at IS NOT NULL
          AND bp.created_by ILIKE '%reconcile%'`);
      res.json({ ok: true, updated: r?.rowCount ?? null });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Rede de seguranca: reconciliar pedidos orfaos (com venda, sem item no pipeline)
  app.post('/api/admin/pipeline/reconcile-orphans', authenticateUser, isAdminOnly, async (req: any, res) => {
    try { const days = Number(req.body?.days) || 7; const r = await reconcileOrphanOrders(days); res.json({ ok: true, ...r }); }
    catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Rede de seguranca #2: recuperar pedidos presos em 'pending' (venda registrada, nunca finalizada,
  // sem item no pipeline). ?apply=1 aplica; sem apply = dryRun (so relata). Body opcional:
  // { cardIds: string[] } p/ recuperacao pontual; { minAge } minutos (default 60) p/ a varredura.
  app.post('/api/admin/pipeline/reconcile-pending', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.query.apply === '1' || req.body?.apply === true;
      const minAgeMinutes = Number(req.query.minAge ?? req.body?.minAge) || 60;
      const cardIds = Array.isArray(req.body?.cardIds) ? req.body.cardIds.map((x: any) => String(x)) : undefined;
      // Recuperacao DELIBERADA de admin: so com cardIds explicitos a trava anti-historico pode
      // ser dispensada (evita que uma varredura ampla ressuscite o historico do Omie).
      const skipHistoryGuard = req.body?.skipHistoryGuard === true && !!cardIds?.length;
      const r = await reconcilePendingOrders({ apply, minAgeMinutes, cardIds, skipHistoryGuard });
      res.json({ ok: true, apply, ...r });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // REDE DE SEGURANCA GERAL: varre TODOS os pedidos com venda real (qualquer origem:
  // hotsite, instagram, vendedores) que ainda nao chegaram ao pipeline nem a Bloqueados,
  // e os roteia. Garante que nenhum pedido registrado desapareca. dryRun por padrao;
  // {apply:true} (ou ?apply=1) executa. Parametros: days (janela, default 30),
  // pendingAge (min de inatividade p/ pendentes, default 30).
  app.post('/api/admin/pipeline/sweep-orphans', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.query.apply === '1' || req.body?.apply === true;
      const days = Number(req.query.days ?? req.body?.days) || 30;
      const pendingAgeMinutes = Number(req.query.pendingAge ?? req.body?.pendingAge) || 30;
      const skipHistoryGuard = req.body?.skipHistoryGuard === true;
      const r = await sweepUnbilledOrdersToPipeline({ apply, days, pendingAgeMinutes, skipHistoryGuard });
      res.json({ ok: true, ...r });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // DIAGNOSTICO + RECUPERACAO de pedidos PAGOS na loja (PIX/cartao/GooglePay) que NAO viraram
  // sales_card — ex.: pagamento aprovado mas o POST /api/public/orders falhou (status
  // 'paid_order_error'), ou o card foi criado e depois sumiu. dryRun por padrao (so relata);
  // {apply:true} recria o pedido a partir do PAYLOAD salvo na linha de pagamento e o envia ao
  // pipeline. Idempotente por linha (so age em linhas SEM card valido).
  app.post('/api/admin/hotsite/recover-paid-orders', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.body?.apply === true;
      const hoursRaw = Number(req.body?.hours);
      const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 && hoursRaw <= 2160 ? Math.floor(hoursRaw) : 72;
      const INTERNAL_BASE = 'http://127.0.0.1:' + (process.env.PORT || '8080');
      const report: any = { apply, hours, pix: [], card: [], orphansPix: 0, orphansCard: 0 };

      const cardExists = async (id: string | null): Promise<boolean> => {
        if (!id) return false;
        try { const c: any = await db.execute(sql`SELECT 1 FROM sales_cards WHERE id = ${id} LIMIT 1`); return ((c.rows || c) as any[]).length > 0; } catch { return false; }
      };

      const scan = async (table: 'pix' | 'card') => {
        const tbl = table === 'pix' ? 'hotsite_pending_pix' : 'hotsite_card_payments';
        let rows: any[] = [];
        try {
          const r: any = await db.execute(sql.raw(
            `SELECT id, status, order_id, order_number, amount, created_at, payload, error FROM ${tbl} ` +
            `WHERE created_at > now() - interval '${hours} hours' AND status IN ('paid','paid_order_error','error','finalizing') ` +
            `ORDER BY created_at DESC LIMIT 200`));
          rows = (r.rows || r) as any[];
        } catch (e: any) { report[table + 'Err'] = e?.message || String(e); return; }

        for (const row of rows) {
          const hasCard = await cardExists(row.order_id);
          const entry: any = { id: row.id, status: row.status, order_id: row.order_id || null, order_number: row.order_number || null, amount: row.amount, created_at: row.created_at, hasCard, error: row.error || null };
          if (!hasCard) {
            report[table === 'pix' ? 'orphansPix' : 'orphansCard']++;
            if (apply) {
              try {
                const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
                if (!payload || !payload.items) throw new Error('payload ausente/invalido');
                const resp = await fetch(`${INTERNAL_BASE}/api/public/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
                const data: any = await resp.json();
                if (!resp.ok || !data?.orderId) throw new Error(data?.message || `HTTP ${resp.status}`);
                if (table === 'pix') await db.execute(sql`UPDATE hotsite_pending_pix SET status='paid', order_id=${data.orderId}, order_number=${data.orderNumber || null}, updated_at=now() WHERE id=${row.id}`);
                else await db.execute(sql`UPDATE hotsite_card_payments SET status='paid', order_id=${data.orderId}, order_number=${data.orderNumber || null}, updated_at=now() WHERE id=${row.id}`);
                try { await db.execute(sql`UPDATE sales_cards SET notes = COALESCE(notes,'') || ${'\n[RECUPERADO] pedido pago na loja recriado por admin (pagamento ' + String(row.id) + ').'} WHERE id = ${data.orderId}`); } catch {}
                try { const rr = await reconcilePendingOrders({ apply: true, minAgeMinutes: 0, cardIds: [data.orderId] }); entry.pipeline = rr; } catch (e2: any) { entry.pipelineError = e2?.message || String(e2); }
                entry.recovered = { newOrderId: data.orderId, newOrderNumber: data.orderNumber };
                console.log(`♻️ [RECOVER] Pedido pago recriado: ${data.orderNumber} (pagamento ${table} ${row.id})`);
              } catch (e: any) { entry.recoverError = e?.message || String(e); }
            } else { entry.wouldRecover = true; }
          }
          report[table].push(entry);
        }
      };

      await scan('pix');
      await scan('card');
      res.json({ ok: true, ...report });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Busca o PAYLOAD de um pedido da loja pelo TELEFONE do cliente nas tabelas de pagamento
  // (PIX/cartao), em QUALQUER status (inclusive awaiting_payment/expired) — util quando o card
  // nao foi criado e precisamos recuperar o carrinho. {apply:true} recria o pedido a partir do
  // payload e envia ao pipeline (so nas linhas SEM card valido). Match por ultimos 8 digitos.
  app.post('/api/admin/hotsite/find-order-by-phone', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const phoneDigits = String(req.body?.phone || '').replace(/\D/g, '');
      if (phoneDigits.length < 8) return res.status(400).json({ message: 'telefone invalido (min 8 digitos)' });
      const last8 = phoneDigits.slice(-8);
      const apply = req.body?.apply === true;
      const daysRaw = Number(req.body?.days);
      const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? Math.floor(daysRaw) : 45;
      const INTERNAL_BASE = 'http://127.0.0.1:' + (process.env.PORT || '8080');
      const out: any = { phone: phoneDigits, last8, apply, days, matches: [] };

      const cardExists = async (id: string | null): Promise<boolean> => {
        if (!id) return false;
        try { const c: any = await db.execute(sql`SELECT 1 FROM sales_cards WHERE id = ${id} LIMIT 1`); return ((c.rows || c) as any[]).length > 0; } catch { return false; }
      };

      for (const tbl of ['hotsite_pending_pix', 'hotsite_card_payments'] as const) {
        let rows: any[] = [];
        try {
          const r: any = await db.execute(sql.raw(`SELECT id, status, order_id, order_number, amount, created_at, payload, error FROM ${tbl} WHERE created_at > now() - interval '${days} days' ORDER BY created_at DESC LIMIT 500`));
          rows = (r.rows || r) as any[];
        } catch (e: any) { out[tbl + '_err'] = e?.message || String(e); continue; }

        for (const row of rows) {
          let pl: any = null;
          try { pl = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload; } catch {}
          const plPhone = String(pl?.customer?.phone || '').replace(/\D/g, '');
          if (!plPhone || plPhone.slice(-8) !== last8) continue;
          const hasCard = await cardExists(row.order_id);
          const m: any = {
            table: tbl, id: row.id, status: row.status, order_id: row.order_id || null, order_number: row.order_number || null,
            amount: row.amount, created_at: row.created_at, hasCard, error: row.error || null,
            customer: pl?.customer ? { name: pl.customer.name, phone: pl.customer.phone, cpfCnpj: pl.customer.cpfCnpj, address: pl.customer.address } : null,
            items: (pl?.items || []).map((i: any) => `${i.productName} x${i.quantity}`), paymentMethod: pl?.paymentMethod, total: pl?.totalAmount,
          };
          if (apply && !hasCard && pl?.items) {
            try {
              const resp = await fetch(`${INTERNAL_BASE}/api/public/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pl) });
              const data: any = await resp.json();
              if (!resp.ok || !data?.orderId) throw new Error(data?.message || `HTTP ${resp.status}`);
              if (tbl === 'hotsite_pending_pix') await db.execute(sql`UPDATE hotsite_pending_pix SET status='paid', order_id=${data.orderId}, order_number=${data.orderNumber || null}, updated_at=now() WHERE id=${row.id}`);
              else await db.execute(sql`UPDATE hotsite_card_payments SET status='paid', order_id=${data.orderId}, order_number=${data.orderNumber || null}, updated_at=now() WHERE id=${row.id}`);
              try { await db.execute(sql`UPDATE sales_cards SET notes = COALESCE(notes,'') || ${'\n[RECUPERADO] pedido da loja recriado por admin via telefone (pagamento ' + String(row.id) + ').'} WHERE id = ${data.orderId}`); } catch {}
              try { const rr = await reconcilePendingOrders({ apply: true, minAgeMinutes: 0, cardIds: [data.orderId] }); m.pipeline = rr; } catch (e2: any) { m.pipelineError = e2?.message || String(e2); }
              m.recovered = { newOrderId: data.orderId, newOrderNumber: data.orderNumber };
            } catch (e: any) { m.recoverError = e?.message || String(e); }
          } else if (!hasCard) { m.wouldRecover = true; }
          out.matches.push(m);
        }
      }
      res.json({ ok: true, ...out });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Envia UM card especifico (por id) para o pipeline de faturamento. Idempotente
  // (dedup por sales_card_id) e respeita as regras de bloqueio (debito/tipo de operacao).
  // Util para reconciliar pontualmente um pedido orfao (ex.: pedido do hotsite finalizado
  // antes do fix) sem rodar o reconcile em lote.
  app.post('/api/admin/pipeline/send-card/:id', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const card = await storage.getSalesCard(req.params.id);
      if (!card) return res.status(404).json({ error: 'Card nao encontrado' });
      // Reconciliacao administrativa: NAO usa o e-mail do admin como implantador
      // (senao o pedido recuperado passaria a ser "do admin"). Cai na carteira/card.
      const item = await autoSendToBillingPipeline(card as any, 'system (send-card)');
      res.json({ ok: true, created: !!item, item: item || null });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // HOTSITE -> PIPELINE: acha pedidos da loja online (sales_cards com nota Pedido online via,
  // numero WEB-<timestamp> gravado no notes) e os DIRECIONA ao pipeline de faturamento.
  // O /api/public/orders cria o card como 'pending' e NAO envia ao pipeline; so os pagos
  // online (PIX/cartao) entram via reconcile. Este endpoint cobre o resto (regra: todo pedido
  // registrado tem de chegar ao pipeline). Uso:
  //   { orderNumber: 'WEB-123...' }            -> acha 1 pedido pelo numero (no notes)
  //   { orderNumbers: ['WEB-1','WEB-2'] }       -> varios
  //   { scanPending: true, days: 90 }           -> varre todos os pedidos da loja no periodo
  //   + { apply: true }                          -> efetiva o envio (sem apply = dryRun/lista)
  app.post('/api/admin/hotsite/route-orders-to-pipeline', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.body?.apply === true;
      const nums: string[] = (Array.isArray(req.body?.orderNumbers) ? req.body.orderNumbers : (req.body?.orderNumber ? [req.body.orderNumber] : []))
        .map((n: any) => String(n).trim()).filter(Boolean);
      const daysRaw = Number(req.body?.days);
      const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? Math.floor(daysRaw) : 90;

      const existing = await storage.getBillingPipelineItems();
      const inPipeline = new Set(existing.map((i: any) => i.salesCardId).filter(Boolean));

      let rows: any[] = [];
      if (nums.length) {
        for (const num of nums) {
          const r: any = await db.execute(sql`SELECT id, status, source, sale_value, customer_id, notes, created_at FROM sales_cards WHERE notes ILIKE ${'%' + num + '%'} ORDER BY created_at DESC LIMIT 10`);
          rows.push(...((r.rows || r) as any[]));
        }
      } else if (req.body?.scanPending === true) {
        const r: any = await db.execute(sql.raw(`SELECT id, status, source, sale_value, customer_id, notes, created_at FROM sales_cards WHERE notes ILIKE '%Pedido online via%' AND created_at > now() - interval '${days} days' ORDER BY created_at DESC LIMIT 1000`));
        rows = (r.rows || r) as any[];
      } else {
        return res.status(400).json({ error: 'informe orderNumber, orderNumbers[] ou scanPending:true' });
      }

      const seen = new Set<string>();
      rows = rows.filter((x: any) => (x && x.id && !seen.has(x.id)) ? (seen.add(x.id), true) : false);

      const orders: any[] = [];
      for (const row of rows) {
        const already = inPipeline.has(row.id);
        const orderNumber = (String(row.notes || '').match(/WEB-\d+/) || [])[0] || null;
        let cust: any = null;
        try { cust = row.customer_id ? await storage.getCustomer(row.customer_id) : null; } catch {}
        const entry: any = {
          salesCardId: row.id, orderNumber, status: row.status, source: row.source,
          saleValue: row.sale_value, createdAt: row.created_at,
          customer: (cust as any)?.fantasyName || (cust as any)?.name || null,
          alreadyInPipeline: already,
        };
        if (!already && apply) {
          try {
            const card: any = await storage.getSalesCard(row.id);
            const item: any = await autoSendToBillingPipeline(card, 'system (route-hotsite)');
            entry.routed = !!item;
            if (!item) entry.note = 'nao criou (bloqueado por debito/tipo, ou sem valor) - ver coluna Bloqueados';
          } catch (e: any) { entry.error = e?.message || String(e); }
        } else if (!already) {
          entry.wouldRoute = true;
        }
        orders.push(entry);
      }
      res.json({ ok: true, apply, found: orders.length, notInPipeline: orders.filter(o => !o.alreadyInPipeline).length, routed: orders.filter(o => o.routed).length, orders });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // RECUPERACAO: recoloca no funil um pedido que foi LIBERADO mas nao entrou (ex.: o card
  // recorrente ja tinha virado para o proximo ciclo e estava VAZIO no momento da liberacao,
  // entao autoSend pulou por 'sem venda' e o pedido sumiu). Le o SNAPSHOT imutavel do bloqueio
  // (valor + produtos, gravados em blocked_orders no momento do bloqueio) e reconstroi o item
  // do funil via autoSend (dedup por sales_card_id, skipDebtCheck). Body: { salesCardId }.
  app.post('/api/admin/pipeline/restore-from-blocked', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const salesCardId = String(req.body?.salesCardId || '');
      if (!salesCardId) return res.status(400).json({ ok: false, error: 'salesCardId obrigatorio' });
      const bq: any = await db.execute(sql`SELECT total_amount, products, operation_type, payment_method FROM blocked_orders WHERE sales_card_id = ${salesCardId} ORDER BY created_at DESC LIMIT 1`);
      const b = (bq?.rows ?? bq ?? [])[0];
      if (!b) return res.status(404).json({ ok: false, error: 'sem registro de bloqueio para este card' });
      const val = parseFloat(String(b.total_amount ?? '0')) || 0;
      if (val <= 0) return res.status(422).json({ ok: false, error: 'snapshot do bloqueio sem valor (nada a restaurar)' });
      const _op = String(b.operation_type || 'venda');
      const existing = await storage.getBillingPipelineItems();
      // Ja no funil? So conta como duplicata um item DO MESMO pedido: mesmo card + mesma operacao +
      // mesmo valor. Um item de OUTRA operacao (ex.: uma venda) no MESMO card de rota REUTILIZADO
      // NAO impede restaurar a troca (senao a troca fica presa fora do funil para sempre).
      if (existing.find((i: any) => i.salesCardId === salesCardId && String(i.stage) !== 'lixeira'
            && String((i as any).operationType || '') === _op
            && (parseFloat(String((i as any).saleValue || '0')) || 0) === val)) {
        return res.json({ ok: true, created: false, reason: 'ja_no_pipeline' });
      }
      const card: any = await storage.getSalesCard(salesCardId);
      if (!card) return res.status(404).json({ ok: false, error: 'sales card nao encontrado' });
      // SNAPSHOT do bloqueio e' a FONTE DA VERDADE (o card pode ter sido reutilizado por outro pedido,
      // ex.: uma venda — usar o card faria a troca "virar" a venda). Produtos/operacao/valor vem do snapshot.
      let _snapProds: any = b.products; try { if (typeof _snapProds === 'string') _snapProds = JSON.parse(_snapProds); } catch { /* noop */ }
      const cardProds = (Array.isArray(_snapProds) && _snapProds.length) ? _snapProds : ((Array.isArray(card.products) && card.products.length) ? card.products : (b.products || null));
      const synthetic: any = { ...card, saleValue: String(val), products: cardProds, operationType: b.operation_type || card.operationType || 'venda', paymentMethod: b.payment_method || card.paymentMethod || null };
      // Recuperacao: o admin que roda a restauracao NAO e o implantador do pedido.
      // finalizarPedidoParaPipeline (card-filho por pedido): se o card ja tem item vivo (ex.: a venda),
      // a troca restaurada vira um CARD-FILHO com item proprio, sem colidir no mesmo salesCardId.
      const item: any = (await finalizarPedidoParaPipeline(synthetic, 'system (restore-from-blocked)', { skipDebtCheck: true })).item;
      if (!item) return res.status(422).json({ ok: false, error: 'autoSend nao criou item (verifique regras/valor)' });
      res.json({ ok: true, created: true, orderNumber: item.orderNumber, saleValue: item.saleValue, cliente: String(item.customerName || '').slice(0, 30) });
    } catch (e: any) { res.status(500).json({ ok: false, error: e?.message || String(e) }); }
  });

  // CORRECAO RETROATIVA da atribuicao de vendedor no pipeline.
  // Entre 23/07/2026 e a correcao, `autoSendToBillingPipeline` gravava o dono da CARTEIRA
  // do cliente no lugar de quem IMPLANTOU o pedido. O e-mail do implantador ficou gravado
  // em `created_by` no formato "auto (email@dominio)", entao da para reconstruir.
  // Body: { apply?: boolean (default false = simulacao), since?: 'YYYY-MM-DD' (default 2026-07-23) }
  app.post('/api/admin/pipeline/fix-seller-implantador', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.body?.apply === true;
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.since || '')) ? String(req.body.since) : '2026-07-23';
      // Candidatos: created_by = "auto (<email>)" com e-mail de usuario real e seller_id != implantador
      const q: any = await db.execute(sql`
        WITH cand AS (
          SELECT bp.id, bp.order_number, bp.customer_name, bp.seller_id AS atual, bp.seller_name AS atual_nome,
                 LOWER(TRIM(SUBSTRING(bp.created_by FROM '\\(([^)]*)\\)'))) AS email_implantador,
                 bp.created_at, bp.sale_value
          FROM billing_pipeline bp
          WHERE bp.created_at >= ${since}::date
            AND bp.stage <> 'lixeira'
            AND bp.created_by LIKE 'auto (%'
        )
        SELECT c.id, c.order_number, c.customer_name, c.atual, c.atual_nome, c.email_implantador,
               c.created_at, c.sale_value,
               u.id AS novo, TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')) AS novo_nome
        FROM cand c
        JOIN users u ON LOWER(u.email) = c.email_implantador
        WHERE c.email_implantador !~ '^(system|auto|reconcile)'
          AND COALESCE(c.atual,'') <> u.id
        ORDER BY c.created_at DESC
      `);
      const rows: any[] = q?.rows || q || [];
      let updated = 0;
      if (apply) {
        for (const r of rows) {
          await db.execute(sql`
            UPDATE billing_pipeline
               SET seller_id = ${r.novo}, seller_name = ${r.novo_nome}, updated_at = now()
             WHERE id = ${r.id}
          `);
          updated++;
        }
      }
      res.json({
        ok: true,
        apply,
        since,
        encontrados: rows.length,
        atualizados: updated,
        amostra: rows.slice(0, 50).map((r) => ({
          pedido: r.order_number,
          cliente: r.customer_name,
          valor: r.sale_value,
          data: r.created_at,
          de: r.atual_nome || r.atual,
          para: r.novo_nome,
        })),
      });
    } catch (e: any) {
      console.error('[fix-seller-implantador]', e);
      res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
  });

  // CORRECAO RETROATIVA v2 — pela FONTE DE VERDADE (order_history.seller_id = quem REGISTROU
  // o pedido). Corrige itens do pipeline cujo vendedor gravado != implantador registrado no
  // order_history (ex.: varredura creditou o dono da carteira em vez de quem lancou). So
  // considera implantador com papel vendedor/telemarketing. Body: { apply?: bool=false,
  // since?: 'YYYY-MM-DD'=2026-07-23 }. apply=false = simulacao.
  app.post('/api/admin/pipeline/fix-seller-por-historico', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const apply = req.body?.apply === true;
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.since || '')) ? String(req.body.since) : '2026-07-23';
      const q: any = await db.execute(sql`
        WITH oh AS (
          SELECT DISTINCT ON (o.sales_card_id) o.sales_card_id, o.seller_id AS impl_id
          FROM order_history o
          WHERE o.status = 'completed'
            AND o.seller_id IS NOT NULL
            AND o.seller_id NOT IN ('system','unknown-vendor','instagram','chatgpt-ai')
          ORDER BY o.sales_card_id, o.order_date DESC, o.created_at DESC NULLS LAST
        )
        SELECT bp.id, bp.order_number, bp.customer_name, bp.sale_value, bp.created_at,
               bp.seller_id AS atual, bp.seller_name AS atual_nome,
               oh.impl_id AS novo,
               TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')) AS novo_nome
        FROM billing_pipeline bp
        JOIN oh ON oh.sales_card_id = bp.sales_card_id
        JOIN users u ON u.id = oh.impl_id AND u.role IN ('vendedor','telemarketing')
        WHERE bp.stage <> 'lixeira'
          AND bp.created_at >= ${since}::date
          AND COALESCE(bp.seller_id,'') <> oh.impl_id
        ORDER BY bp.created_at DESC
      `);
      const rows: any[] = q?.rows || q || [];
      let updated = 0;
      if (apply) {
        for (const r of rows) {
          await db.execute(sql`
            UPDATE billing_pipeline
               SET seller_id = ${r.novo}, seller_name = ${r.novo_nome}, updated_at = now()
             WHERE id = ${r.id}
          `);
          updated++;
        }
      }
      res.json({
        ok: true,
        apply,
        since,
        fonte: 'order_history.seller_id',
        encontrados: rows.length,
        atualizados: updated,
        amostra: rows.slice(0, 50).map((r) => ({
          pedido: r.order_number,
          cliente: r.customer_name,
          valor: r.sale_value,
          data: r.created_at,
          de: r.atual_nome || r.atual,
          para: r.novo_nome,
        })),
      });
    } catch (e: any) {
      console.error('[fix-seller-por-historico]', e);
      res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
  });

  // Forcar criacao de card 'faturado' p/ NFs ESPECIFICAS (sem dedup cliente+valor).
  // Recupera NF rejeitada/orfa que a rede de seguranca pulou por dedup. So evita duplicar pelo NUMERO exato da NF.
  app.post('/api/admin/pipeline/create-cards-for-nfs', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const numbers = (req.body?.numbers || []).map((n: any) => String(n).replace(/\D/g, '')).filter(Boolean);
      if (!numbers.length) return res.status(400).json({ error: 'informe numbers[]' });
      const existing = await storage.getBillingPipelineItems();
      const haveInv = new Set(existing.map((i: any) => String(i.invoiceNumber || '').replace(/\D/g, '')).filter(Boolean));
      let created = 0, skipped = 0; const errs: string[] = [];
      for (const num of numbers) {
        if (haveInv.has(num)) { skipped++; continue; }
        try {
          const rows: any = await db.select().from(fiscalInvoices).where(sql`${fiscalInvoices.invoiceNumber}::text = ${num}`).limit(1);
          const nf = rows?.[0];
          if (!nf) { errs.push(`NF ${num} nao encontrada`); continue; }
          const customer = nf.customerId ? await storage.getCustomer(nf.customerId) : null;
          const seller = (customer as any)?.sellerId ? await storage.getUser((customer as any).sellerId) : null;
          await storage.createBillingPipelineItem({
            salesCardId: null,
            customerId: nf.customerId || null,
            customerName: nf.customerName || (customer as any)?.fantasyName || (customer as any)?.name || 'Cliente',
            customerDocument: nf.customerCnpjCpf || (customer as any)?.cnpj || (customer as any)?.cpf || null,
            sellerId: (customer as any)?.sellerId || null,
            sellerName: seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null,
            stage: 'faturado',
            orderNumber: `NF-${nf.invoiceNumber}`,
            saleValue: nf.totalInvoice || null,
            invoiceNumber: `NF-${nf.invoiceNumber}`,
            omieInstanceId: nf.omieInstanceId || null,
            notes: nf.status === 'rejected' ? 'NF REJEITADA na SEFAZ - preencher UF do cliente e re-transmitir (nao re-faturar, evita NF duplicada)' : null,
            stageHistory: [{ stage: 'faturado', changedAt: paredeBR(nf.emissionDate ? new Date(nf.emissionDate) : agora()), changedBy: 'create-card-manual' }],
            createdBy: nf.status === 'rejected' ? 'reconcile-nf-rej' : 'reconcile-nf',
            ...(nf.emissionDate ? { createdAt: new Date(nf.emissionDate) } : {}),
          } as any);
          haveInv.add(num); created++;
        } catch (e: any) { errs.push(`${num}: ${e?.message || e}`); }
      }
      res.json({ ok: true, created, skipped, errs });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  // Religa cards do pipeline cujo customer_id NAO resolve (id sintetico 'billing-') casando por DOCUMENTO
  // com um cliente real do cadastro. Corrige rota (as coordenadas do cliente passam a ser encontradas).
  app.post('/api/admin/pipeline/heal-customer-links', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const items = await storage.getBillingPipelineItems();
      const custs = await storage.getCustomers();
      const custIds = new Set((custs as any[]).map((c: any) => c.id));
      const byDoc = new Map<string, string>();
      for (const c of custs as any[]) { const d = String((c as any).cnpj || (c as any).cpf || (c as any).document || '').replace(/\D/g, ''); if (d.length >= 11 && !byDoc.has(d)) byDoc.set(d, c.id); }
      let healed = 0, jaOk = 0, semMatch = 0; const amostra: any[] = [];
      for (const it of items as any[]) {
        if (it.stage === 'entregue') continue;
        if (it.customerId && custIds.has(it.customerId)) { jaOk++; continue; }
        const doc = String(it.customerDocument || '').replace(/\D/g, '');
        const real = doc.length >= 11 ? byDoc.get(doc) : null;
        if (real) {
          try { await db.execute(sql`UPDATE billing_pipeline SET customer_id = ${real} WHERE id = ${it.id}`); healed++; if (amostra.length < 15) amostra.push({ card: it.id, cliente: it.customerName, de: it.customerId, para: real }); }
          catch (e: any) { /* ignora */ }
        } else { semMatch++; }
      }
      res.json({ ok: true, healed, jaOk, semMatch, amostra });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Monitor: quantos orfaos nos ultimos N dias + resumo da auditoria
  app.get('/api/admin/pipeline/orphans-status', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const days = Number(req.query?.days) || 7;
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const o: any = await db.execute(sql`SELECT COUNT(*)::int AS n FROM sales_cards sc LEFT JOIN billing_pipeline bp ON bp.sales_card_id = sc.id WHERE bp.id IS NULL AND sc.sale_value IS NOT NULL AND sc.sale_value::numeric > 0 AND sc.created_at >= ${since}`);
      const a: any = await db.execute(sql`SELECT outcome, COUNT(*)::int AS n FROM order_pipeline_audit WHERE created_at >= ${since} GROUP BY outcome ORDER BY n DESC`);
      res.json({ days, orphans: o.rows?.[0]?.n ?? null, audit: a.rows });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Get internal billing mode status
  app.get('/api/billing-pipeline/mode', authenticateUser, isPipelineViewer, async (req: any, res) => {
    res.json({ active: internalBillingModeActive, activatedBy: internalBillingActivatedBy });
  });

  // RELATÓRIO "ITENS POR ETAPA" (20/out/2026) — quantidade de itens, por produto, somada sobre
  // TODOS os pedidos de cada etapa do pipeline. Devolve linhas já agregadas no grão
  // (etapa × produto × instância × vendedor × tipo de operação) e o front pivota/filtra à vontade.
  //   - billing_pipeline: todas as etapas, exceto Lixeira. 'entregue' só entra com ?diasEntregue=N
  //     (janela por updated_at), porque é 98% da tabela e não é "pedido em andamento".
  //   - blocked_orders (status='blocked'): entram como etapa 'bloqueado', igual ao board do Pipeline.
  //   - Produto agrupado pelo NOME gravado na linha do pedido (products jsonb), normalizado.
  // Vendedor vê só o próprio escopo (seller_id). Registrada ANTES de /:id.
  app.get('/api/billing-pipeline/itens-por-etapa', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      const user = req.currentUser || req.user;
      const diasEntregue = Math.max(0, Math.min(365, parseInt(String(req.query.diasEntregue || '0'), 10) || 0));
      const escopoVendedor = user?.role === 'vendedor' ? String(user.id) : null;
      const r: any = await db.execute(sql`
        WITH base AS (
          SELECT bp.stage::text AS stage,
                 COALESCE(bp.omie_instance_id, '') AS inst_id,
                 COALESCE(NULLIF(bp.omie_instance_name, ''), oi.display_name, '') AS inst_name,
                 COALESCE(NULLIF(TRIM(bp.seller_name), ''), '') AS seller,
                 COALESCE(bp.operation_type, '') AS op,
                 bp.id AS card_id,
                 bp.products AS products
            FROM billing_pipeline bp
            LEFT JOIN omie_instances oi ON oi.id = bp.omie_instance_id
           WHERE bp.stage::text <> 'lixeira'
             AND (bp.stage::text <> 'entregue'
                  OR (${diasEntregue} > 0 AND COALESCE(bp.updated_at, bp.created_at) >= NOW() - (${diasEntregue} * INTERVAL '1 day')))
             AND (${escopoVendedor}::text IS NULL OR bp.seller_id = ${escopoVendedor}::text)
          UNION ALL
          SELECT 'bloqueado' AS stage,
                 COALESCE(c.omie_instance_id, '') AS inst_id,
                 COALESCE(oi.display_name, '') AS inst_name,
                 COALESCE(NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), '') AS seller,
                 COALESCE(bo.operation_type::text, '') AS op,
                 bo.id AS card_id,
                 bo.products AS products
            FROM blocked_orders bo
            LEFT JOIN customers c ON c.id = bo.customer_id
            LEFT JOIN omie_instances oi ON oi.id = c.omie_instance_id
            LEFT JOIN users u ON u.id = bo.seller_id
           WHERE bo.status = 'blocked'
             AND (${escopoVendedor}::text IS NULL OR bo.seller_id = ${escopoVendedor}::text)
        )
        SELECT b.stage, b.inst_id, b.inst_name, b.seller, b.op,
               MAX(p->>'id') AS product_id,
               MAX(TRIM(p->>'name')) AS product_name,
               SUM(COALESCE(NULLIF(p->>'quantity', '')::numeric, 0)) AS qty,
               SUM(COALESCE(NULLIF(p->>'totalPrice', '')::numeric, 0)) AS valor,
               COUNT(DISTINCT b.card_id) AS pedidos
          FROM base b, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b.products) = 'array' THEN b.products ELSE '[]'::jsonb END) p
         WHERE COALESCE(TRIM(p->>'name'), '') <> ''
         GROUP BY b.stage, b.inst_id, b.inst_name, b.seller, b.op, LOWER(TRIM(p->>'name'))
         ORDER BY product_name, b.stage
      `);
      const rows = ((r.rows || r) as any[]).map(x => ({
        stage: String(x.stage),
        instId: String(x.inst_id || ''),
        instName: String(x.inst_name || ''),
        seller: String(x.seller || ''),
        op: String(x.op || ''),
        productId: x.product_id ? String(x.product_id) : null,
        productName: String(x.product_name || ''),
        qty: Number(x.qty || 0),
        valor: Number(x.valor || 0),
        pedidos: Number(x.pedidos || 0),
      }));
      res.json({ geradoEm: new Date().toISOString(), diasEntregue, rows });
    } catch (error: any) {
      console.error('❌ [BILLING-PIPELINE] itens-por-etapa:', error);
      res.status(500).json({ message: error.message });
    }
  });

  // Rascunhos para o painel do pipeline (agrupados por vendedor no front).
  // ACESSO: admin (role) + 3 admins + Lanucy veem TODOS; vendedor ve so os seus.
  // Registrada ANTES de /:id para nao ser capturada como :id='drafts'.
  app.get('/api/billing-pipeline/drafts', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      const user = req.currentUser || req.user;
      // Pipeline managers (admin/coordinator/administrative) see ALL drafts from
      // every seller; sellers see only their own. Keeps admin-role + SELLER_EDIT
      // emails (e.g. Lanucy) too, for backward compatibility.
      const seeAll = ['admin', 'coordinator', 'administrative'].includes(String(user.role || '')) || canEditPedidoSeller(user);
      // PERF (11/out/2026): consulta enxuta no lugar de getSalesCards (que traz a linha inteira,
      // inclusive check_in_photo_url em base64 — 850 KB para 6 rascunhos). Mesma regra de
      // visibilidade: vendedor ve os cards dele OU de clientes da carteira dele.
      const uid = String(user.id || '');
      const rows: any = await db.execute(sql`
        SELECT sc.id, sc.seller_id, sc.sale_value, sc.operation_type, sc.updated_at, sc.created_at,
               c.fantasy_name, c.name AS customer_name, u.first_name, u.last_name
        FROM sales_cards sc
        JOIN customers c ON c.id = sc.customer_id
        LEFT JOIN users u ON u.id = sc.seller_id
        WHERE sc.status = 'draft'
          AND (${seeAll} OR sc.seller_id = ${uid} OR c.seller_id = ${uid})
        ORDER BY sc.scheduled_date DESC NULLS LAST`);
      const drafts = ((rows?.rows ?? rows ?? []) as any[]).map((c: any) => ({
        id: c.id,
        customerName: c.fantasy_name || c.customer_name || 'Cliente',
        sellerId: c.seller_id || null,
        sellerName: (c.first_name || c.last_name) ? `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Sem vendedor' : 'Sem vendedor',
        saleValue: c.sale_value || null,
        operationType: c.operation_type || 'venda',
        updatedAt: c.updated_at || c.created_at || null,
      }));
      res.json({ seeAll, total: drafts.length, drafts });
    } catch (error) {
      console.error('Error fetching pipeline drafts:', error);
      res.status(500).json({ message: 'Failed to fetch drafts' });
    }
  });

  // FLAVIO-ONLY: Toggle internal billing mode ON/OFF
  app.post('/api/billing-pipeline/mode', authenticateUser, isFlavioOnly, async (req: any, res) => {
    const { active } = req.body;
    const user = req.currentUser || req.user;
    internalBillingModeActive = !!active;
    internalBillingActivatedBy = active ? user.email : null;
    console.log(`🔄 [BILLING-PIPELINE] Modo faturamento interno ${internalBillingModeActive ? 'ATIVADO' : 'DESATIVADO'} por ${user.email}`);
    res.json({ active: internalBillingModeActive, activatedBy: internalBillingActivatedBy });
  });

  // Get all billing pipeline items (optionally filter by stage)
  // Situacao do ESTOQUE EM USO dos pedidos ainda nao faturados (pedido, a faturar,
  // agendado): o card mostra antes do clique se o faturamento vai travar.
  // Somente leitura — a filial resolvida (pedido -> cliente -> GYN) NAO e gravada.
  // PERF (11/out/2026): antes esta rota fazia, POR PEDIDO e EM SERIE, ~6-10 consultas
  // (item, instancias, cliente, baixa vigente, lotes por produto) e era chamada a cada
  // 60 s por cada aba aberta — 9 s por chamada segurando uma conexao do pool de 10.
  // Agora: cache de 30 s com single-flight (todas as abas compartilham um calculo),
  // itens carregados numa consulta so', e a validacao (mesma regra do faturamento,
  // nao duplicada) roda com paralelismo limitado.
  let _stockStatusCache: { at: number; data: Record<string, { ok: boolean; details: string; filial: string | null }> } | null = null;
  let _stockStatusInflight: Promise<Record<string, { ok: boolean; details: string; filial: string | null }>> | null = null;
  const STOCK_STATUS_TTL_MS = 30_000;
  async function calcularStockStatus(): Promise<Record<string, { ok: boolean; details: string; filial: string | null }>> {
    const itens: any[] = await storage.getBillingPipelineItems({ ativosApenas: true });
    const pendentes = itens.filter((i: any) => ['pedido', 'a_faturar', 'agendado'].includes(String(i.stage)));
    const out: Record<string, { ok: boolean; details: string; filial: string | null }> = {};
    const CONC = 4;
    let idx = 0;
    const worker = async () => {
      while (idx < pendentes.length) {
        const item = pendentes[idx++];
        const id = String(item.id);
        try {
          const copia = { ...item };
          await garantirInstanciaEstoque(copia, { persist: false });
          const v = await validateStockForBilling(copia);
          out[id] = { ok: v.valid, details: v.details, filial: copia.omieInstanceName || null };
        } catch {
          out[id] = { ok: true, details: '', filial: null };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONC, pendentes.length) }, () => worker()));
    return out;
  }
  export_invalidarStockStatus = () => { _stockStatusCache = null; };
  app.get('/api/billing-pipeline/stock-status', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      const force = String(req.query.force || '') === '1';
      if (!force && _stockStatusCache && Date.now() - _stockStatusCache.at < STOCK_STATUS_TTL_MS) {
        return res.json(_stockStatusCache.data);
      }
      if (!_stockStatusInflight) {
        _stockStatusInflight = calcularStockStatus()
          .then((data) => { _stockStatusCache = { at: Date.now(), data }; return data; })
          .finally(() => { _stockStatusInflight = null; });
      }
      res.json(await _stockStatusInflight);
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  app.get('/api/billing-pipeline', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      // Promove pedidos agendados vencidos antes de listar (throttle 60s para não custar a cada request).
      if (Date.now() - _lastScheduledPromoteAt > 60_000) {
        _lastScheduledPromoteAt = Date.now();
        await promoteDueScheduledOrders();
      }
      const stage = req.query.stage as string | undefined;
      // PERF (11/out/2026): sem parametros a resposta traz SO' os cards ativos (~110 linhas).
      // Antes vinha a tabela inteira (6.900+ cards, 98% entregue/lixeira = 14,5 MB por carga).
      // Entregue e lixeira sao pedidos pela tela com ?stage=...&dias=N (janela por updated_at).
      // ?all=1 devolve tudo, para quem precisar do comportamento antigo.
      const dias = req.query.dias ? parseInt(String(req.query.dias), 10) : undefined;
      const all = String(req.query.all || '') === '1';
      const items = await storage.getBillingPipelineItems(
        stage ? { stage, dias: dias && dias > 0 ? dias : undefined } : (all ? undefined : { ativosApenas: true })
      );
      // FOTOS DA TROCA no card do pipeline: anexadas em order_pipeline_audit por sales_card_id. Só
      // enriquecemos itens de troca/amostra/bonificacao (os que têm foto) para não pesar. O card-filho
      // (por pedido) tem id próprio, mas a foto foi gravada no card de ORIGEM (parentCardId) — por isso
      // resolvemos os dois ids. Sem isto a troca liberada perde a foto no card do pipeline.
      try {
        const comFoto = (items as any[]).filter(i => i.salesCardId
          && ['troca', 'amostra', 'bonificacao'].includes(String(i.operationType || '').toLowerCase()));
        const scIds = Array.from(new Set(comFoto.map((i: any) => String(i.salesCardId))));
        if (scIds.length) {
          const parentById = new Map<string, string>();
          const allIds = new Set<string>(scIds);
          try {
            const scs: any = await db.execute(sql`SELECT id, parent_card_id FROM sales_cards WHERE id IN (${sql.join(scIds.map((c: any) => sql`${c}`), sql`, `)})`);
            for (const s of (scs.rows || scs) as any[]) { if (s.parent_card_id) { parentById.set(String(s.id), String(s.parent_card_id)); allIds.add(String(s.parent_card_id)); } }
          } catch {}
          const photosById = new Map<string, string[]>();
          const idArr = Array.from(allIds);
          const tp: any = await db.execute(sql`SELECT sales_card_id, error AS url FROM order_pipeline_audit WHERE outcome = 'troca_photo' AND sales_card_id IN (${sql.join(idArr.map((c: any) => sql`${c}`), sql`, `)}) ORDER BY sales_card_id, created_at ASC`);
          for (const x of (tp.rows || tp) as any[]) {
            if (!x.url) continue;
            const k = String(x.sales_card_id);
            const lista = photosById.get(k) || [];
            if (!lista.includes(String(x.url))) lista.push(String(x.url));
            photosById.set(k, lista);
          }
          for (const it of comFoto) {
            const own = photosById.get(String(it.salesCardId)) || [];
            const par = parentById.get(String(it.salesCardId));
            const fotos = own.length ? own : (par ? (photosById.get(par) || []) : []);
            if (fotos.length) { (it as any).trocaPhotoUrls = fotos; (it as any).trocaPhotoUrl = fotos[0]; }
          }
        }
      } catch (e: any) { console.warn('[BILLING-PIPELINE] enriquecimento de fotos da troca (segue):', e?.message); }
      // PRAZO DO BOLETO no detalhe do pedido: vem do card do pedido (prazo unico e parcelado 21/28, 28/35).
      try {
        const bol = (items as any[]).filter(i => i.salesCardId && String(i.paymentMethod || '') === 'boleto');
        if (bol.length) {
          const { garantirColunaBoletoParcelas, normalizarParcelas } = await import('./boleto-parcelas');
          await garantirColunaBoletoParcelas();
          const ids = Array.from(new Set(bol.map((i: any) => String(i.salesCardId))));
          const r: any = await db.execute(sql`SELECT id, boleto_days, boleto_parcelas FROM sales_cards WHERE id IN (${sql.join(ids.map((c: any) => sql`${c}`), sql`, `)})`);
          const porId = new Map<string, any>();
          for (const x of (r.rows || r) as any[]) porId.set(String(x.id), x);
          for (const it of bol) {
            const x = porId.get(String(it.salesCardId));
            if (!x) continue;
            (it as any).boletoDays = x.boleto_days != null ? Number(x.boleto_days) : null;
            (it as any).boletoParcelas = normalizarParcelas(x.boleto_parcelas);
          }
        }
      } catch (e: any) { console.warn('[BILLING-PIPELINE] prazo do boleto no detalhe (segue):', e?.message); }
      // Recorrência das trocas (selo no card), só para trocas ainda não entregues.
      // Selo "Troca - Desconto em Boleto" (05/11/2026): vale em TODAS as etapas — o financeiro
      // precisa enxergá-lo depois do faturamento para aplicar o desconto manualmente.
      try {
        const trocas = (items as any[]).filter(i => i.salesCardId && String(i.operationType || '').toLowerCase() === 'troca');
        if (trocas.length) {
          const { recorrenciaPorCards } = await import('./troca-registros-routes.js');
          const m = await recorrenciaPorCards(trocas.map((i: any) => String(i.salesCardId)));
          for (const it of trocas) {
            const r = m.get(String(it.salesCardId));
            if (!r) continue;
            if (r.descontoBoleto) (it as any).trocaDescontoBoleto = true;
            if (!['entregue', 'lixeira'].includes(String(it.stage || ''))) (it as any).trocaRecorrencia = r;
          }
        }
      } catch (e: any) { console.warn('[BILLING-PIPELINE] recorrencia troca (segue):', e?.message); }
      res.json(items);
    } catch (error: any) {
      console.error('❌ [BILLING-PIPELINE] Error fetching items:', error);
      res.status(500).json({ message: error.message });
    }
  });

  // Get single billing pipeline item
  app.get('/api/billing-pipeline/:id', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ message: 'Item não encontrado' });
      res.json(item);
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // FLAVIO-ONLY: Bypass order from Omie to internal billing pipeline
  app.post('/api/billing-pipeline/bypass', authenticateUser, isFlavioOnly, async (req: any, res) => {
    try {
      const { salesCardId } = req.body;
      if (!salesCardId) {
        return res.status(400).json({ message: 'salesCardId é obrigatório' });
      }

      const card = await storage.getSalesCard(salesCardId);
      if (!card) {
        return res.status(404).json({ message: 'Pedido não encontrado' });
      }

      const existing = await storage.getBillingPipelineItems();
      const alreadyExists = existing.find(i => i.salesCardId === salesCardId);
      if (alreadyExists) {
        return res.status(409).json({ message: 'Pedido já está no pipeline de faturamento', item: alreadyExists });
      }

      const user = req.currentUser || req.user;
      const customer = card.customerId ? await storage.getCustomer(card.customerId) : null;
      const seller = card.sellerId ? await storage.getUser(card.sellerId) : null;

      let omieInstanceName = '';
      if (customer?.omieInstanceId) {
        const instance = await storage.getOmieInstance(customer.omieInstanceId);
        omieInstanceName = instance?.displayName || '';
      }

      const item = await storage.createBillingPipelineItem({
        salesCardId,
        customerId: card.customerId,
        customerName: customer?.fantasyName || customer?.name || 'Cliente desconhecido',
        customerDocument: customer?.cnpj || customer?.cpf || null,
        sellerId: card.sellerId || null,
        sellerName: seller ? `${seller.firstName || ''} ${seller.lastName || ''}`.trim() : null,
        stage: 'pedido',
        orderNumber: card.omieOrderId ? `WEB-${card.id.substring(0, 8)}` : null,
        saleValue: card.saleValue || null,
        paymentMethod: card.paymentMethod || null,
        operationType: card.operationType || null,
        products: card.products as any || null,
        notes: card.notes || null,
        omieInstanceId: customer?.omieInstanceId || null,
        omieInstanceName: omieInstanceName || null,
        stageHistory: [{
          stage: 'pedido',
          changedAt: paredeBR(agora()),
          changedBy: user.email
        }],
        createdBy: user.email,
      });

      console.log(`✅ [BILLING-PIPELINE] Pedido ${salesCardId} bypassed para faturamento interno por ${user.email}`);

      res.json({ success: true, item });
    } catch (error: any) {
      console.error('❌ [BILLING-PIPELINE] Bypass error:', error);
      res.status(500).json({ message: error.message });
    }
  });

  // DUPLICAR PEDIDO: cria um NOVO item do pipeline (etapa 'pedido') copiando os dados do original.
  // ⚠️ Gera salesCardId e orderNumber NOVOS e ÚNICOS para que a cópia seja faturável como NF-e
  // INDEPENDENTE. A trava de idempotência (commit a0723fe) casa por sales_card_id/orderNumber — se o
  // duplicado reusasse os do original, o faturamento devolveria a NF já existente em vez de emitir outra.
  app.post('/api/billing-pipeline/:id/duplicate', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const original = await storage.getBillingPipelineItem(req.params.id);
      if (!original) return res.status(404).json({ message: 'Pedido não encontrado' });

      const user = req.currentUser || req.user;
      const newCardId = randomUUID();

      const dup = await storage.createBillingPipelineItem({
        salesCardId: newCardId,
        customerId: original.customerId,
        customerName: original.customerName,
        customerDocument: original.customerDocument || null,
        sellerId: original.sellerId || null,
        sellerName: original.sellerName || null,
        stage: 'pedido',
        orderNumber: `INT-${newCardId.substring(0, 8)}`,
        invoiceNumber: null,
        saleValue: original.saleValue || null,
        paymentMethod: original.paymentMethod || null,
        operationType: original.operationType || null,
        products: (original.products as any) || null,
        notes: `Duplicado de ${original.orderNumber || original.salesCardId || 'pedido'}${original.notes ? ' — ' + original.notes : ''}`,
        omieInstanceId: original.omieInstanceId || null,
        omieInstanceName: original.omieInstanceName || null,
        stageHistory: [{
          stage: 'pedido',
          changedAt: paredeBR(agora()),
          changedBy: user?.email || 'system',
        }],
        createdBy: user?.email || null,
      });

      console.log(`📋 [BILLING-PIPELINE] Pedido ${original.id} duplicado → ${dup.id} (novo card ${newCardId}) por ${user?.email}`);
      res.json({ success: true, item: dup });
    } catch (error: any) {
      console.error('❌ [BILLING-PIPELINE] Duplicate error:', error);
      res.status(500).json({ message: error.message });
    }
  });

  // Move item to next/specific stage
  app.patch('/api/billing-pipeline/:id/stage', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      invalidarStockStatus();
      const { stage: _stagePedido, scheduledBillingDate } = req.body;
      if (!_stagePedido || !BILLING_STAGES.includes(_stagePedido)) {
        return res.status(400).json({ message: `Stage inválido. Valores aceitos: ${BILLING_STAGES.join(', ')}` });
      }

      const item = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ message: 'Item não encontrado' });

      // RAIA AMORIX (19/nov/2026): pedido sell-out (cliente da carteira do distribuidor, sem a
      // excecao "faturar pela Honest") nao passa pelo faturamento/entrega da Honest.
      //  - pedir 'a_faturar' => vai para 'amorix' (e' o "Faturar" desse tipo de pedido)
      //  - demais etapas fiscais/logisticas => recusado
      // Pedido comum nao entra na raia 'amorix'.
      let stage: string = String(_stagePedido);
      // RAIA AMORIX MANEJÁVEL (02/dez/2026, Flavio): admin/administrativo/coordenação (esta rota já é
      // isAdminOnly) podem INCLUIR qualquer card na raia e RETIRAR cards dela.
      //  - INCLUIR: pedido ainda antes do faturamento (agendado/pedido/a_faturar) e sem NF → passa a ter as
      //    regras da raia (amorix_sellout = true, sai a exceção "faturar pela Honest"): PDF, envio à Amorix,
      //    entregue pela Amorix, sem NF/estoque da Honest.
      //  - RETIRAR: card que está NA raia e vai para outra etapa (exceto Entregue/Lixeira) volta ao fluxo
      //    normal da Honest (amorix_sellout = false).
      let _amorixFlag: { incluir?: boolean; retirar?: boolean; faturarHonest?: boolean } = {};
      {
        let _sellout = !!(item as any).amorixSellout && !(item as any).faturarHonestPor;
        if (stage === 'amorix' && !_sellout) {
          const _pre = ['agendado', 'pedido', 'a_faturar'].includes(String(item.stage));
          if (!_pre || (item.invoiceNumber && String(item.invoiceNumber).trim())) {
            return res.status(403).json({ code: 'AMORIX_JA_FATURADO', message: 'Só entram na raia Amorix pedidos ainda não faturados (Agendado, Pedido ou A Faturar, sem NF).' });
          }
          _amorixFlag.incluir = true; _sellout = true;
        } else if (_sellout && String(item.stage) === 'amorix' && !['amorix', 'entregue', 'lixeira'].includes(stage)) {
          _amorixFlag.retirar = true; _sellout = false;
        }
        // FATURAR PEDIDO AMORIX (04/dez/2026, Flavio): pedido de cliente da Amorix PODE ser faturado pela
        // Honest. Mover para A Faturar/Faturado/etapas logísticas não é mais recusado nem desviado para a
        // raia: vira a exceção "Faturar pela Honest" (faturar_honest_por = quem moveu), segue o fluxo normal
        // e o card continua marcado como Amorix. A raia Amorix fica para quem quiser mandar só o PDF.
        if (_sellout && ESTAGIOS_PROIBIDOS_SELLOUT.has(stage)) {
          _amorixFlag.faturarHonest = true; _sellout = false;
        }
      }

      const user = req.currentUser || req.user;
      const history = (item.stageHistory as any[]) || [];
      history.push({
        stage,
        changedAt: paredeBR(agora()),
        changedBy: user.email
      });

      let invoiceNumber = item.invoiceNumber;
      let fiscalInvoiceId: string | null = null;
      let balcaoConcluido = false;

      if (stage === 'faturado' && item.stage !== 'faturado') {
        // 📋 ABERTURA DE ESTOQUE DO DIA (22/out/2026): sem a contagem física do dia
        // registrada, nenhum faturamento começa. Pop-up no Pipeline + chamado aos
        // responsáveis (ver server/abertura-estoque-routes.ts).
        {
          const { exigirAberturaDoDia } = await import('./abertura-estoque-routes');
          const ab = await exigirAberturaDoDia(user, { rota: 'PATCH /api/billing-pipeline/:id/stage', pedidos: [{ id: item.id, orderNumber: item.orderNumber, customerName: item.customerName }] });
          if (!ab.ok) {
            console.log(`🚫 [BILLING-PIPELINE] Faturamento bloqueado para item ${req.params.id} - abertura de estoque do dia pendente`);
            return res.status(ab.status).json(ab.body);
          }
        }

        // 📦 ESTOQUE EM USO: so lotes em uso podem ser faturados; faltou para qualquer
        // produto → o pedido inteiro fica parado ate entrar estoque em uso / correcao.
        const stockCheck = await validateStockForBilling(item);
        if (!stockCheck.valid) {
          console.log(`🚫 [BILLING-PIPELINE] Faturamento bloqueado para item ${req.params.id} - estoque em uso insuficiente`);
          return res.status(400).json({
            message: 'Faturamento bloqueado: estoque em uso insuficiente',
            stockError: true,
            shortages: stockCheck.shortages,
            details: `Este pedido só pode ser faturado quando houver estoque suficiente (em uso + bloqueado, que é liberado automaticamente quando o em uso acaba).\n${stockCheck.details}`,
          });
        }

        // 🚫 Item sem quantidade → barra ANTES do claim/baixa de estoque/criacao da nota.
        // (camada 2 — ver server/order-lines.ts; foi assim que as NF 104366/104367
        //  sairam com QUANT 0,0000 em 31/ago/2026)
        const linesCheck = validateOrderLines((item as any).products);
        if (!linesCheck.valid) {
          console.log(`🚫 [BILLING-PIPELINE] Faturamento bloqueado para item ${req.params.id} — item sem quantidade`);
          return res.status(400).json({ message: linesCheck.message, zeroQuantityError: true, details: linesCheck.message });
        }

        // Cadastro fiscal incompleto (sem UF/CEP) → barra antes de travar/baixar estoque/criar a nota.
        const fiscalCheck = await validateCustomerFiscalData(item);
        if (!fiscalCheck.valid) {
          console.log(`🚫 [BILLING-PIPELINE] Faturamento bloqueado para item ${req.params.id} - cadastro sem UF/CEP`);
          return res.status(400).json({ message: fiscalCheck.message, fiscalDataError: true, details: fiscalCheck.message });
        }

        // 🔒 TRAVA DE IDEMPOTÊNCIA (evita NF-e e baixa de estoque duplicadas em faturamento concorrente).
        // UPDATE atômico: só o 1º request que "reivindicar" o item (stage != faturado) prossegue; os demais param.
        const __claim: any = await db.execute(sql`UPDATE billing_pipeline SET stage = 'faturado', updated_at = now() WHERE id = ${req.params.id} AND stage <> 'faturado'`);
        if (((__claim?.rowCount ?? __claim?.rowsAffected ?? 0) as number) !== 1) {
          console.warn(`🔁 [BILLING-PIPELINE] Faturamento duplicado evitado para item ${req.params.id} (já faturado/em faturamento).`);
          return res.status(409).json({ message: 'Item já faturado ou em faturamento — NF-e duplicada evitada.', duplicatePrevented: true });
        }

        let invoiceDraft: any = null;
        let lotMap: MapaLotes = {};
        try {
          lotMap = await deductStockForBilling(item, user);
          console.log(`📦 [BILLING-PIPELINE] Baixa de estoque (em uso) realizada para item ${req.params.id}`);
        } catch (stockError: any) {
          // Baixa e tudo-ou-nada: nada saiu do estoque. Devolve o card para a etapa
          // em que estava e NAO cria NF — nota sem baixa/sem lote nao pode sair.
          await db.execute(sql`UPDATE billing_pipeline SET stage = ${item.stage}::billing_pipeline_stage, updated_at = now() WHERE id = ${req.params.id}`);
          if (ehBloqueioEstoque(stockError)) {
            console.log(`🚫 [BILLING-PIPELINE] Faturamento bloqueado na baixa para item ${req.params.id}: ${stockError.message}`);
            return res.status(400).json({
              message: 'Faturamento bloqueado: estoque em uso insuficiente',
              stockError: true,
              shortages: stockError.faltas,
              details: `Este pedido só pode ser faturado quando houver estoque suficiente (em uso + bloqueado, que é liberado automaticamente quando o em uso acaba).\n${stockError.details}`,
            });
          }
          console.error(`❌ [BILLING-PIPELINE] Erro ao dar baixa no estoque (faturamento abortado):`, stockError.message);
          return res.status(500).json({ message: `Erro ao dar baixa no estoque — faturamento não realizado: ${stockError.message}` });
        }

        // TRANSFERENCIA ENTRE FILIAIS: fechar o ciclo dando ENTRADA na filial de
        // destino. Ate aqui isso era feito na mao (os lotes com obs. "Remanejamento
        // GYN -> IND" sao disso), e o que se perdia na digitacao era justamente o
        // CMV — a filial recebia mercadoria sem custo e o estoque dela deixava de
        // valer alguma coisa. Falha aqui nao desfaz o faturamento: a NF ja saiu e a
        // baixa ja aconteceu; o erro fica no log e a entrada pode ser refeita.
        try {
          await mirrorTransferToDestination(item, user);
        } catch (mirrorError: any) {
          console.error(`❌ [BILLING-PIPELINE] Erro na entrada espelho da transferencia:`, mirrorError.message);
        }

        try {
          // skipEmit: a NF e criada em rascunho, os TITULOS sao gerados e SO ENTAO a NF e
          // transmitida — assim o <cobr> (fatura/duplicatas) sai espelhado nos titulos/boletos.
          invoiceDraft = await createInvoiceFromPipelineItem(item, user, lotMap, { skipEmit: true });
          if (invoiceDraft) {
            invoiceNumber = `${invoiceDraft.invoiceModel === '65' ? 'NFC-' : 'NF-'}${invoiceDraft.invoiceNumber}`;
            fiscalInvoiceId = invoiceDraft.id;
            console.log(`📄 [BILLING-PIPELINE] NF-e #${invoiceDraft.invoiceNumber} criada automaticamente para item ${req.params.id}`);
          }
        } catch (invoiceError: any) {
          console.error(`❌ [BILLING-PIPELINE] Erro ao criar NF-e automática:`, invoiceError.message);
        }

        try {
          await createReceivableFromPipelineItem(item, fiscalInvoiceId, user);
          console.log(`💰 [BILLING-PIPELINE] Conta a receber criada para item ${req.params.id}`);
        } catch (recError: any) {
          console.error(`❌ [BILLING-PIPELINE] Erro ao criar conta a receber:`, recError.message);
        }

        if (invoiceDraft) balcaoConcluido = (await transmitirNfeAuto(invoiceDraft)).balcaoConcluido;
      }

      // BALCAO: quando a NFC-e e autorizada, o hook ja moveu o pedido para
      // "Entregue" (venda de balcao termina na autorizacao — ver
      // concluirBalcaoAposAutorizacao). Sem refletir isso aqui, o update abaixo
      // regravaria "faturado" por cima e desfaria a conclusao — foi o que
      // aconteceu com a NFC-e n. 3. O historico local tambem recebe a etapa, senao
      // este update sobrescreveria o stage_history que o hook acabou de gravar.
      if (balcaoConcluido) {
        history.push({ stage: 'entregue', changedAt: paredeBR(agora()), changedBy: 'nfce-balcao' });
      }
      const updateData: any = { stage: balcaoConcluido ? 'entregue' : stage, stageHistory: history };
      if (invoiceNumber) updateData.invoiceNumber = invoiceNumber;
      // Raia Amorix: inclusão/retirada manual (ver _amorixFlag acima). Marca no histórico quem fez.
      if (_amorixFlag.incluir) {
        updateData.amorixSellout = true; updateData.faturarHonestPor = null;
        if (history.length) history[history.length - 1] = { ...history[history.length - 1], changedBy: `${user.email} (incluído na raia Amorix)` };
      } else if (_amorixFlag.retirar) {
        updateData.amorixSellout = false;
        if (history.length) history[history.length - 1] = { ...history[history.length - 1], changedBy: `${user.email} (retirado da raia Amorix)` };
      } else if (_amorixFlag.faturarHonest) {
        updateData.faturarHonestPor = user.email;
        if (history.length) history[history.length - 1] = { ...history[history.length - 1], changedBy: `${user.email} (pedido Amorix faturado pela Honest)` };
      }

      // "Faturar em" (scheduled_billing_date): ao mover o pedido para "Agendado" pela tela,
      // gravamos a data escolhida. Antes o /stage só gravava a etapa e a data ficava NULL
      // (card e detalhe mostravam "-"). Aceita 'YYYY-MM-DD'; vazio/invalido limpa a data.
      if (scheduledBillingDate !== undefined) {
        const __s = String(scheduledBillingDate || '').slice(0, 10);
        updateData.scheduledBillingDate = /^\d{4}-\d{2}-\d{2}$/.test(__s) ? new Date(`${__s}T12:00:00-03:00`) : null;
      }

      // REGRA: "Agendado" SEMPRE exige a data "Faturar em". Sem data (nova no corpo ou já
      // existente no item), recusamos — evita pedido em Agendado com "Faturar em" vazio.
      if (stage === 'agendado') {
        const _eff = (scheduledBillingDate !== undefined) ? updateData.scheduledBillingDate : item.scheduledBillingDate;
        if (!_eff) {
          return res.status(400).json({ message: 'Informe a data "Faturar em" para agendar o pedido.', scheduledBillingDateRequired: true });
        }
        if (scheduledBillingDate === undefined && item.scheduledBillingDate) {
          updateData.scheduledBillingDate = item.scheduledBillingDate;
        }
      }

      const updated = await storage.updateBillingPipelineItem(req.params.id, updateData);

      console.log(`📦 [BILLING-PIPELINE] Item ${req.params.id} movido para ${stage} por ${user.email}`);
      res.json({ ...updated, fiscalInvoiceId });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Update item details (notes, invoice number, etc.)
  app.patch('/api/billing-pipeline/:id', authenticateUser, async (req: any, res) => {
    try {
      invalidarStockStatus();
      // AUTORIZACAO: managers (admin/coord/adm) editam tudo, como antes. Vendedor externo e
      // Telemarketing so editam o PROPRIO pedido (sellerId == user.id), so nos status Agendado/
      // Pedido, e SOMENTE produtos/quantidades, forma de pagamento e 'Faturar em'. Nunca outros
      // campos e nunca troca de status/raia manual (unica variacao e' agendado<->pedido pela data).
      const _u = req.currentUser || req.user;
      const _role = String(_u?.role || '');
      const _isManager = ['admin', 'coordinator', 'administrative'].includes(_role);
      const _isSeller = ['vendedor', 'telemarketing'].includes(_role);
      if (!_isManager && !_isSeller) return res.status(403).json({ message: 'Access denied' });
      if (!_isManager) {
        const _cur = await storage.getBillingPipelineItem(req.params.id);
        if (!_cur) return res.status(404).json({ message: 'Pedido nao encontrado' });
        if (String(_cur.sellerId || '') !== String(_u.id)) {
          return res.status(403).json({ message: 'Voce so pode editar pedidos sob sua responsabilidade.' });
        }
        if (!['agendado', 'pedido'].includes(String(_cur.stage))) {
          return res.status(403).json({ message: 'Edicao permitida apenas nos status Agendado ou Pedido.' });
        }
        // Reancoragem de precos (vendedor NUNCA define preco): mantem o preco unitario original das
        // linhas ja existentes no pedido; para linhas NOVAS usa o preco do catalogo. Ignora qualquer
        // preco vindo do cliente. So a QUANTIDADE e o incluir/excluir de produtos sao do vendedor.
        const _norm = (x: any) => String(x || '').trim().toLowerCase();
        const _origLines: any[] = Array.isArray((_cur as any).products) ? (_cur as any).products : [];
        const _origById = new Map<string, number>();
        const _origByName = new Map<string, number>();
        for (const o of _origLines) {
          const _q = parseFloat(String(o?.quantity ?? 1)) || 1;
          const _up = (o?.unitPrice != null && String(o.unitPrice) !== '')
            ? (parseFloat(String(o.unitPrice)) || 0)
            : ((parseFloat(String(o?.totalPrice ?? 0)) || 0) / (_q || 1));
          if (o?.id != null && String(o.id) !== '') _origById.set(String(o.id), _up);
          if (o?.name) _origByName.set(_norm(o.name), _up);
        }
        let _catalog: any[] = [];
        try { _catalog = await storage.getProducts(); } catch (_e) { _catalog = []; }
        const _catById = new Map<string, { price: number; name: string }>();
        for (const c of _catalog) {
          const _cp = parseFloat(String((c as any)?.price ?? '0')) || 0;
          if ((c as any)?.id != null) _catById.set(String((c as any).id), { price: _cp, name: (c as any)?.name });
        }
        if (req.body?.products !== undefined) {
          const _incoming: any[] = Array.isArray(req.body.products) ? req.body.products : [];
          const _repriced: any[] = [];
          for (const _l of _incoming) {
            const _qty = parseFloat(String(_l?.quantity ?? 0)) || 0;
            let _up: number | undefined;
            let _nm = _l?.name;
            if (_l?.id != null && _origById.has(String(_l.id))) _up = _origById.get(String(_l.id));
            else if (_l?.name && _origByName.has(_norm(_l.name))) _up = _origByName.get(_norm(_l.name));
            else if (_l?.id != null && _catById.has(String(_l.id))) { const _c = _catById.get(String(_l.id))!; _up = _c.price; _nm = _c.name || _nm; }
            if (_up === undefined) {
              return res.status(400).json({ message: 'Produto sem preco de referencia - adicione a partir do catalogo.' });
            }
            const _total = Math.round(_qty * _up * 100) / 100;
            _repriced.push({ ..._l, name: _nm, quantity: _qty, unitPrice: _up, totalPrice: _total });
          }
          req.body = { products: _repriced, paymentMethod: req.body?.paymentMethod, scheduledBillingDate: req.body?.scheduledBillingDate, notes: req.body?.notes };
        } else {
          req.body = { paymentMethod: req.body?.paymentMethod, scheduledBillingDate: req.body?.scheduledBillingDate, notes: req.body?.notes };
        }
      }
      const { notes, invoiceNumber, saleValue, paymentMethod, operationType, sellerId, sellerName, products, customerName, customerDocument, scheduledBillingDate, omieInstanceId, omieInstanceName } = req.body;
      const updates: any = {};
      if (notes !== undefined) updates.notes = notes;
      if (invoiceNumber !== undefined) updates.invoiceNumber = invoiceNumber;
      if (saleValue !== undefined) updates.saleValue = (saleValue === null || saleValue === '') ? null : String(saleValue);
      if (paymentMethod !== undefined) updates.paymentMethod = paymentMethod || null;
      if (operationType !== undefined) updates.operationType = operationType || null;
      const _canSeller = canEditPedidoSeller(req.currentUser || req.user);
      if (sellerId !== undefined && _canSeller) updates.sellerId = sellerId || null;
      if (sellerName !== undefined && _canSeller) updates.sellerName = sellerName || null;
      if (products !== undefined) {
        updates.products = products;
        // Valor Total = soma dos produtos (fonte da verdade). Ao duplicar e editar um
        // pedido, o total ficava defasado (mantinha o valor do pedido original). Aqui
        // recalculamos sempre que os produtos mudam, para o total (e a NF) baterem com os itens.
        if (Array.isArray(products)) {
          const _sum = products.reduce((t: number, p: any) => {
            const line = (p && p.totalPrice != null && String(p.totalPrice) !== '')
              ? parseFloat(String(p.totalPrice))
              : (parseFloat(String(p?.quantity ?? 0)) || 0) * (parseFloat(String(p?.unitPrice ?? 0)) || 0);
            return t + (isNaN(line) ? 0 : line);
          }, 0);
          updates.saleValue = _sum.toFixed(2);
        }
      }
      if (customerName !== undefined) updates.customerName = customerName;
      if (customerDocument !== undefined) updates.customerDocument = customerDocument;
      // INSTÂNCIA (filial emitente da NF): só managers alteram. Antes o backend IGNORAVA este
      // campo, então o seletor "Instância" do card não salvava e o item ficava "sem instância"
      // (a NF caía no fallback GYN). Agora persiste — corrige pedidos que entraram sem instância.
      if (omieInstanceId !== undefined && _isManager) {
        updates.omieInstanceId = omieInstanceId || null;
        if (omieInstanceName !== undefined) updates.omieInstanceName = omieInstanceName || null;
      }

      // "Faturar em" (scheduled_billing_date): data em que o pedido deve seguir para a etapa
      // "Pedido". Editavel no pipeline. Reavalia a etapa entre 'agendado'/'pedido':
      //  - data futura           -> volta/permanece em 'agendado' (aguarda a data)
      //  - data <= hoje ou vazia  -> segue para 'pedido' agora
      // (nao mexe em pedidos ja adiante no funil: a_faturar, faturado, etc.)
      if (scheduledBillingDate !== undefined) {
        const s = String(scheduledBillingDate || '').slice(0, 10);
        const valid = /^\d{4}-\d{2}-\d{2}$/.test(s);
        const todayBR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        updates.scheduledBillingDate = valid ? new Date(`${s}T12:00:00-03:00`) : null;
        const current = await storage.getBillingPipelineItem(req.params.id);
        if (current && (current.stage === 'agendado' || current.stage === 'pedido')) {
          const newStage = (valid && s > todayBR) ? 'agendado' : 'pedido';
          if (newStage !== current.stage) {
            updates.stage = newStage as any;
            const hist = Array.isArray((current as any).stageHistory) ? (current as any).stageHistory : [];
            updates.stageHistory = [...hist, { stage: newStage, changedAt: paredeBR(agora()), changedBy: (req.currentUser?.email || 'pipeline-edit') }] as any;
          }
        }
      }

      // REGRA: troca/amostra/bonificação SEMPRE em Bloqueados. Se o tipo de operação for
      // alterado para uma dessas em um pedido que está no pipeline, movemos para Bloqueados
      // (cria o bloqueio operation_type e remove do funil) em vez de deixar no faturamento.
      // A liberação manual (Bloqueados -> Liberar) segue sendo a única forma de aprovar.
      // ⚠️ SÓ quando o tipo MUDOU: o formulário de edição reenvia o tipo atual em TODO salvar. Sem esta
      // checagem, salvar qualquer troca/amostra/bonificação JÁ LIBERADA recriava o bloqueio e mandava o
      // card para a LIXEIRA (ex.: LOJA DE CONVENIENCIA JK, troca em Ag. Rota BSB, 23/out/2026).
      if (updates.operationType && NON_SALE_BLOCK_OPS.has(String(updates.operationType).toLowerCase().trim())) {
        try {
          const _item: any = await storage.getBillingPipelineItem(req.params.id);
          const _opAtual = String(_item?.operationType || '').toLowerCase().trim();
          const _mudouTipo = !!_item && _opAtual !== String(updates.operationType).toLowerCase().trim();
          const _card: any = (_mudouTipo && _item?.salesCardId) ? await storage.getSalesCard(_item.salesCardId) : null;
          if (_card) {
            const _op = String(updates.operationType).toLowerCase().trim();
            const _label = _op === 'troca' ? 'troca' : _op === 'bonificacao' ? 'bonificação' : 'amostra';
            const _sv = (updates.saleValue !== undefined ? updates.saleValue : _card.saleValue);
            const _pr = (updates.products !== undefined ? updates.products : _card.products);
            try { await storage.updateSalesCard(_card.id, { operationType: _op, saleValue: _sv, products: _pr } as any); } catch {}
            await insertBlockedOrderIdempotent({ ..._card, operationType: _op, saleValue: _sv, products: _pr }, { reason: 'operation_type', details: `Pedido de ${_label} requer aprovação manual de um administrador antes do faturamento.` });
            // Bloqueio = mudança de REPRESENTAÇÃO (o pedido passa a viver em blocked_orders / coluna
            // Bloqueados). Remove a linha do pipeline SEM ir para a Lixeira — igual ao POST /:id/block.
            // (deleteBillingPipelineItem virou soft-delete → Lixeira, e o card ficava nas duas colunas.)
            await storage.hardRemoveBillingPipelineItem(req.params.id);
            try { await logOrderAudit(_card.id, 'blocked_operation_type'); } catch {}
            console.log(`🚫 [BILLING-PIPELINE] Item ${req.params.id} (${_card.id}) reetiquetado como ${_label} -> movido para Bloqueados`);
            return res.json({ movedToBlocked: true, reason: 'operation_type', operationType: _op });
          }
        } catch (e: any) {
          console.error('[BILLING-PIPELINE] Falha ao mover reetiquetado para Bloqueados (segue update normal):', e?.message);
        }
      }

      // HISTÓRICO: toda alteração de CAMPO do card entra no "Histórico de Etapas" (quem alterou,
      // quando e QUAIS campos). Só grava quando houve mudança REAL de valor (compara antes/depois).
      try {
        const _before: any = await storage.getBillingPipelineItem(req.params.id);
        if (_before) {
          const _labels: Record<string, string> = {
            saleValue: 'Valor', paymentMethod: 'Forma de pagamento', operationType: 'Operação',
            sellerName: 'Vendedor', invoiceNumber: 'Nota fiscal', omieInstanceName: 'Instância',
            products: 'Produtos', customerName: 'Cliente', customerDocument: 'CPF/CNPJ',
            scheduledBillingDate: 'Faturar em', notes: 'Observações',
          };
          const _norm = (k: string, v: any): string => {
            if (v == null) return '';
            if (k === 'products') { try { return JSON.stringify((Array.isArray(v) ? v : []).map((p: any) => ({ n: p?.name, q: p?.quantity, u: p?.unitPrice }))); } catch { return String(v); } }
            if (k === 'scheduledBillingDate') { try { return new Date(v).toISOString().slice(0, 10); } catch { return String(v).slice(0, 10); } }
            if (k === 'saleValue') return (parseFloat(String(v)) || 0).toFixed(2);
            return String(v);
          };
          const _mudou: string[] = [];
          for (const k of Object.keys(_labels)) {
            if ((updates as any)[k] === undefined) continue;
            if (_norm(k, (_before as any)[k]) !== _norm(k, (updates as any)[k])) _mudou.push(_labels[k]);
          }
          if (_mudou.length) {
            const _quem = _u?.email || (`${_u?.firstName || ''} ${_u?.lastName || ''}`.trim()) || 'edição';
            const _edit: any = { stage: 'edicao', changedAt: paredeBR(agora()), changedBy: String(_quem), detalhe: _mudou.join(', ') };
            const _hist = Array.isArray((updates as any).stageHistory) ? (updates as any).stageHistory
              : (Array.isArray((_before as any).stageHistory) ? (_before as any).stageHistory : []);
            (updates as any).stageHistory = [..._hist, _edit];
          }
        }
      } catch (e: any) { console.warn('[BILLING-PIPELINE] historico de edicao (segue):', e?.message); }

      const updated = await storage.updateBillingPipelineItem(req.params.id, updates);
      // PRAZO DO BOLETO (gestor): fica no card do pedido. So antes de faturar — depois disso os
      // titulos/duplicatas ja existem e mudar aqui nao mudaria os boletos.
      if (_isManager && (req.body?.boletoDays !== undefined || req.body?.boletoParcelas !== undefined || paymentMethod !== undefined)) {
        try {
          const _it: any = updated || await storage.getBillingPipelineItem(req.params.id);
          const _stg = String(_it?.stage || '');
          if (_it?.salesCardId && ['agendado', 'pedido', 'a_faturar', 'amorix'].includes(_stg)) {
            const { gravarParcelasBoleto, normalizarParcelas, diasDasParcelas } = await import('./boleto-parcelas');
            const _ehBoleto = String(_it.paymentMethod || '') === 'boleto';
            const _parc = _ehBoleto ? normalizarParcelas(req.body?.boletoParcelas) : null;
            if (req.body?.boletoParcelas !== undefined || !_ehBoleto) await gravarParcelasBoleto(_it.salesCardId, _parc);
            const _bdRaw = _parc ? diasDasParcelas(_parc)[0] : parseInt(String(req.body?.boletoDays ?? ''), 10);
            if (_ehBoleto && Number.isFinite(_bdRaw) && _bdRaw > 0) {
              await db.execute(sql`UPDATE sales_cards SET boleto_days = ${_bdRaw} WHERE id = ${String(_it.salesCardId)}`);
            }
          }
        } catch (e: any) { console.warn('[BILLING-PIPELINE] prazo do boleto (segue):', e?.message); }
      }
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Delete item from pipeline
  // ==========================================================================
  // PRIORIDADE NA ROTEIRIZAÇÃO
  // Marcada no card enquanto ele aguarda rota. Vira `isUrgent` no planejamento
  // (o pedido é atribuído primeiro e vai para o início da rota do motorista) e
  // `is_priority` na parada salva, que o app do entregador destaca.
  // ==========================================================================
  const STAGES_PRIORIZAVEIS = ['aguardando_rota', 'aguardando_rota_bsb', 'impresso', 'bsb', 'anapolis'];

  // Adiciona uma OBSERVAÇÃO carimbada (data/hora/quem incluiu) ao card. Append-only: nunca
  // apaga o que já existe. Vale para os cards em Bloqueados, Agendado, Pedido e A Faturar.
  // - Item do pipeline (agendado/pedido/a_faturar): grava em billing_pipeline.notes.
  // - Pedido bloqueado (blocked_orders): grava em sales_cards.notes (fonte das observações do
  //   card bloqueado). Managers (admin/coord/adm) em qualquer das 4 etapas; vendedor só no
  //   próprio pedido (Agendado/Pedido).
  // GET .../card-notes (faltava no servidor -> lista "Registros internos" vazia, obs parecia "nao gravada").
  app.get('/api/billing-pipeline/:id/card-notes', authenticateUser, async (req: any, res) => {
    try {
      let raw = '';
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (item) {
        raw = String((item as any).notes || '');
      } else {
        const _bo = await db.select().from(blockedOrders).where(eq(blockedOrders.id, req.params.id)).limit(1);
        if (_bo.length) {
          const _sc: any = await storage.getSalesCard((_bo[0] as any).salesCardId);
          raw = String(_sc?.notes || '');
        }
      }
      const entradas = raw.split('\n').map((s) => s.trim())
        .filter((l) => /^\[\d{2}\/\d{2}\/\d{4}\b/.test(l));
      return res.json(entradas);
    } catch (e: any) {
      return res.json([]);
    }
  });

  // RECUSAR TROCA (03/nov/2026): num card de TROCA ainda não faturado (Bloqueados, Agendado,
  // Pedido, A Faturar), o gestor recusa com um motivo. Duas ações: o card vai para a LIXEIRA
  // (restaurável, como a exclusão) e o vendedor do pedido recebe no WhatsApp que a troca foi
  // recusada e por quê. O motivo fica registrado no card (data, hora e quem recusou).
  // Reparo único (04/nov/2026): trocas recusadas antes desta correção foram para a Lixeira só com a
  // linha da recusa. Recompõe as observações com as do card de vendas (vendedor + recusa).
  setTimeout(async () => {
    try {
      const r: any = await db.execute(sql`
        UPDATE billing_pipeline bp SET notes = sc.notes
        FROM sales_cards sc
        WHERE sc.id = bp.sales_card_id AND bp.stage = 'lixeira'
          AND bp.notes LIKE '[%] Troca recusada. Motivo:%' AND bp.notes NOT LIKE '%' || E'\n' || '%'
          AND sc.notes IS NOT NULL AND sc.notes <> bp.notes AND sc.notes LIKE '%' || bp.notes
        RETURNING bp.id`);
      const n = (r.rows || r || []).length;
      if (n) console.log(`[RECUSAR-TROCA] observações do vendedor restauradas em ${n} card(s) da Lixeira`);
    } catch (e: any) { console.warn('[RECUSAR-TROCA] reparo das observações:', e?.message || e); }
  }, 30000);

  app.post('/api/billing-pipeline/:id/recusar-troca', authenticateUser, async (req: any, res) => {
    try {
      const _u = req.currentUser || req.user;
      if (!['admin', 'coordinator', 'administrative'].includes(String(_u?.role || ''))) return res.status(403).json({ message: 'Só gestores podem recusar trocas' });
      const motivo = String(req.body?.motivo ?? '').trim();
      if (motivo.length < 3) return res.status(400).json({ message: 'Informe o motivo da recusa' });
      if (motivo.length > 1000) return res.status(400).json({ message: 'Motivo muito longo (máx. 1000 caracteres)' });
      await ensureLixeiraStage();
      const quem = (`${_u?.firstName || ''} ${_u?.lastName || ''}`.trim()) || _u?.email || 'Usuário';
      const _p = paredeBR(agora());
      const dt = `${_p.slice(8, 10)}/${_p.slice(5, 7)}/${_p.slice(0, 4)} ${_p.slice(11, 16)}`;
      const entrada = `[${dt} — ${quem}] Troca recusada. Motivo: ${motivo}`;
      let sellerId: string | null = null; let cliente = 'Cliente'; let valor = 0; let salesCardId: string | null = null; let produtos: any[] = [];

      const item: any = await storage.getBillingPipelineItem(req.params.id);
      if (item) {
        if (String(item.operationType || '').toLowerCase() !== 'troca') return res.status(400).json({ message: 'Este card não é de troca' });
        if (!['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(String(item.stage || '')) || item.invoiceNumber) {
          return res.status(409).json({ message: 'A troca já foi faturada ou está em etapa posterior; não dá para recusar por aqui' });
        }
        sellerId = item.sellerId || null; cliente = item.customerName || cliente; valor = Number(item.saleValue || 0) || 0;
        salesCardId = item.salesCardId || null; produtos = Array.isArray(item.products) ? item.products : [];
        await storage.updateBillingPipelineItem(req.params.id, { notes: (item.notes ? String(item.notes) + '\n' : '') + entrada } as any);
        await storage.deleteBillingPipelineItem(req.params.id); // soft: vai para a Lixeira
        try {
          const { estornarBaixaDeCardSemNf } = await import('./estoque-em-uso.js');
          await estornarBaixaDeCardSemNf(req.params.id, _u?.email || null);
        } catch (e: any) { console.error('[RECUSAR-TROCA] estorno da baixa falhou:', e?.message); }
      } else {
        const bo = await db.select().from(blockedOrders).where(eq(blockedOrders.id, req.params.id)).limit(1);
        const order: any = bo[0];
        if (!order) return res.status(404).json({ message: 'Pedido não encontrado' });
        if (order.status !== 'blocked') return res.status(409).json({ message: 'Pedido não está bloqueado' });
        if (String(order.operationType || '').toLowerCase() !== 'troca') return res.status(400).json({ message: 'Este card não é de troca' });
        const cust: any = await storage.getCustomer(order.customerId).catch(() => null);
        cliente = cust?.fantasyName || cust?.name || cliente;
        const seller: any = order.sellerId ? await storage.getUser(order.sellerId).catch(() => null) : null;
        const sellerName = seller ? ([seller.firstName, seller.lastName].filter(Boolean).join(' ').trim() || null) : null;
        sellerId = order.sellerId || null; valor = Number(order.totalAmount || 0) || 0; salesCardId = order.salesCardId || null;
        produtos = Array.isArray(order.products) ? order.products : [];
        const histJson = JSON.stringify([{ stage: 'lixeira', changedAt: paredeBR(agora()), changedBy: `${_u?.email || 'sistema'} (troca recusada)` }]);
        // O card na Lixeira guarda as observações do vendedor (e o motivo do bloqueio) antes da
        // recusa, para o registro das ocorrências — não só a linha da recusa.
        let obsVendedor = '';
        try { const _sc: any = order.salesCardId ? await storage.getSalesCard(order.salesCardId) : null; obsVendedor = _sc?.notes ? String(_sc.notes).trim() : ''; } catch { /* segue */ }
        const notasLixeira = [obsVendedor, String(order.blockDetails || '').trim(), entrada].filter(Boolean).join('\n\n');
        await db.execute(sql`
          INSERT INTO billing_pipeline (sales_card_id, customer_id, customer_name, seller_id, seller_name, stage, sale_value, payment_method, operation_type, products, stage_history, created_by, notes)
          VALUES (${order.salesCardId}, ${order.customerId}, ${cust?.name || cliente}, ${order.sellerId || null}, ${sellerName},
                  'lixeira', ${order.totalAmount ?? null}, ${order.paymentMethod || null}, ${order.operationType || null},
                  ${produtos.length ? JSON.stringify(produtos) : null}::jsonb, ${histJson}::jsonb, ${_u?.email || 'sistema'}, ${notasLixeira})`);
        await db.delete(blockedOrders).where(eq(blockedOrders.id, req.params.id));
      }
      // Registro também nas observações do card de vendas (histórico do cliente).
      if (salesCardId) {
        try {
          const sc: any = await storage.getSalesCard(salesCardId);
          if (sc) await storage.updateSalesCard(salesCardId, { notes: (sc.notes ? String(sc.notes) + '\n\n' : '') + entrada } as any);
        } catch { /* não bloqueia */ }
        try { await logOrderAudit(salesCardId, 'troca_recusada'); } catch { /* auditoria */ }
      }

      // WhatsApp para o vendedor do pedido.
      let whatsapp: 'enviado' | 'sem_telefone' | 'falhou' | 'sem_vendedor' = 'sem_vendedor';
      if (sellerId) {
        try {
          const r: any = await db.execute(sql`SELECT phone, first_name FROM users WHERE id = ${sellerId} LIMIT 1`);
          const u: any = (r.rows || r)[0];
          const fone = String(u?.phone || '').replace(/\D/g, '');
          if (fone.length < 10) whatsapp = 'sem_telefone';
          else {
            const itens = produtos.slice(0, 8).map((p: any) => `• ${p.quantity} × ${p.name}`).join('\n');
            const texto = `❌ *Troca recusada*\n\nCliente: *${cliente}*\nValor: R$ ${valor.toFixed(2).replace('.', ',')}\n${itens ? itens + '\n' : ''}\n*Motivo:* ${motivo}\n\nRecusada por ${quem} em ${dt}.`;
            const { enviarInterno } = await import('./envio-texto');
            const env = await enviarInterno(fone.startsWith('55') ? fone : '55' + fone, texto);
            whatsapp = env?.success ? 'enviado' : 'falhou';
            if (!env?.success) console.warn('[RECUSAR-TROCA] WhatsApp não enviado:', env?.error);
          }
        } catch (e: any) { console.error('[RECUSAR-TROCA] WhatsApp falhou:', e?.message || e); whatsapp = 'falhou'; }
      }
      console.log(`🚫 [RECUSAR-TROCA] ${cliente} — ${motivo} (por ${quem}; WhatsApp: ${whatsapp})`);
      res.json({ ok: true, movedTo: 'lixeira', whatsapp });
    } catch (error: any) {
      console.error('[RECUSAR-TROCA]', error?.message || error);
      res.status(500).json({ message: error?.message || 'Falha ao recusar a troca' });
    }
  });

  app.post('/api/billing-pipeline/:id/note', authenticateUser, async (req: any, res) => {
    try {
      const _u = req.currentUser || req.user;
      const _role = String(_u?.role || '');
      const _isManager = ['admin', 'coordinator', 'administrative'].includes(_role);
      const _isSeller = ['vendedor', 'telemarketing'].includes(_role);
      if (!_isManager && !_isSeller) return res.status(403).json({ message: 'Access denied' });
      const _text = String(req.body?.text ?? '').trim();
      if (!_text) return res.status(400).json({ message: 'Observação vazia' });
      if (_text.length > 2000) return res.status(400).json({ message: 'Observação muito longa (máx. 2000 caracteres)' });
      const _who = (`${_u?.firstName || ''} ${_u?.lastName || ''}`.trim()) || _u?.email || 'Usuário';
      const _p = paredeBR(agora()); // 2026-08-20T14:30:15
      const _dt = `${_p.slice(8, 10)}/${_p.slice(5, 7)}/${_p.slice(0, 4)} ${_p.slice(11, 16)}`;
      const _entry = `[${_dt} — ${_who}] ${_text}`;

      // 1) Item do pipeline (agendado / pedido / a_faturar / ...)
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (item) {
        const _stage = String(item.stage || '');
        if (!_isManager) {
          if (String(item.sellerId || '') !== String(_u.id) || !['agendado', 'pedido'].includes(_stage)) {
            return res.status(403).json({ message: 'Você só pode adicionar observações no seu próprio pedido (Agendado/Pedido).' });
          }
        } else if (!['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(_stage)) {
          return res.status(403).json({ message: 'Observação disponível apenas em Bloqueados, Agendado, Pedido e A Faturar.' });
        }
        const _newNotes = (item.notes ? String(item.notes) + '\n' : '') + _entry;
        const updated = await storage.updateBillingPipelineItem(req.params.id, { notes: _newNotes } as any);
        return res.json({ ok: true, notes: _newNotes, entry: _entry, item: updated });
      }

      // 2) Pedido bloqueado (blocked_orders): a observação do card vem do sales_card.
      const _bo = await db.select().from(blockedOrders).where(eq(blockedOrders.id, req.params.id)).limit(1);
      if (_bo.length) {
        const _order: any = _bo[0];
        if (!_isManager && String(_order.sellerId || '') !== String(_u.id)) {
          return res.status(403).json({ message: 'Você só pode adicionar observações no seu próprio pedido.' });
        }
        const _sc: any = await storage.getSalesCard(_order.salesCardId);
        if (!_sc) return res.status(404).json({ message: 'Pedido (sales card) não encontrado' });
        const _cur = _sc.notes ? String(_sc.notes) : '';
        const _newNotes = (_cur ? _cur + '\n' : '') + _entry;
        try { await storage.updateSalesCard(_order.salesCardId, { notes: _newNotes } as any); }
        catch (e: any) { return res.status(500).json({ message: 'Falha ao gravar observação' }); }
        return res.json({ ok: true, notes: _newNotes, entry: _entry });
      }

      return res.status(404).json({ message: 'Pedido não encontrado' });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // ==========================================================================
  // DESCONTO EXTRA NO BOLETO (13/out/2026) — ver server/boleto-desconto-pipeline.ts
  // Valor em R$ que vale SO para o boleto deste pedido (a NF-e sai cheia) e soma com o
  // "Desconto de Cobranca (%)" do cadastro do cliente. Fica registrado quem lancou.
  // ==========================================================================
  async function previewDescontoBoleto(item: any, extra: number) {
    const total = parseFloat(String(item.saleValue ?? '0')) || 0;
    let effForma = String(item.paymentMethod || 'a_vista');
    let cadastroPct = 0;
    try {
      const cond = await resolveCondicaoPagamento(item);
      effForma = cond.effForma;
      const cid = cond.custCond?.id || item.customerId;
      if (cid) {
        const dq: any = await db.execute(sql`SELECT collection_discount FROM customers WHERE id = ${cid} LIMIT 1`);
        cadastroPct = parseFloat(String((dq?.rows ?? dq ?? [])[0]?.collection_discount ?? '0')) || 0;
      }
    } catch {}
    if (!(cadastroPct > 0 && cadastroPct < 100)) cadastroPct = 0;
    const cadastroValor = Number((total * cadastroPct / 100).toFixed(2));
    const valorBoleto = Number((total - cadastroValor - extra).toFixed(2));
    return {
      total, formaEfetiva: effForma, aplicaNoBoleto: effForma === 'boleto',
      cadastroPct, cadastroValor, extra: Number(extra.toFixed(2)),
      tituloSemCadastro: Number((total - extra).toFixed(2)), valorBoleto,
    };
  }
  async function tituloVivoDoPedido(item: any): Promise<any | null> {
    try {
      const r: any = await db.execute(sql`
        SELECT id, title_number FROM receivables
         WHERE deleted_at IS NULL
           AND COALESCE(status::text,'') NOT IN ('cancelada','cancelado','cancelled','canceled')
           AND billing_pipeline_id = ${item.id}
         LIMIT 1`);
      return ((r?.rows ?? r ?? []) as any[])[0] || null;
    } catch { return null; }
  }

  app.get('/api/billing-pipeline/:id/desconto-boleto', authenticateUser, isPipelineViewer, async (req: any, res) => {
    try {
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ message: 'Pedido não encontrado' });
      const ativo = await getDescontoBoletoAtivo(item.id);
      const historico = await getDescontoBoletoHistorico(item.id);
      const titulo = await tituloVivoDoPedido(item);
      res.json({
        ativo, historico,
        preview: await previewDescontoBoleto(item, ativo?.valor || 0),
        travado: !!titulo, titulo,
      });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  app.put('/api/billing-pipeline/:id/desconto-boleto', authenticateUser, async (req: any, res) => {
    try {
      const _u = req.currentUser || req.user;
      if (!['admin', 'coordinator', 'administrative'].includes(String(_u?.role || ''))) {
        return res.status(403).json({ message: 'Só administradores, coordenadores e administrativo lançam desconto no boleto.' });
      }
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ message: 'Pedido não encontrado' });
      if (String(item.operationType || 'venda').toLowerCase().trim() !== 'venda') {
        return res.status(422).json({ message: 'Desconto no boleto só vale para pedido de VENDA (os demais não geram cobrança).' });
      }
      const titulo = await tituloVivoDoPedido(item);
      if (titulo) {
        return res.status(409).json({ message: `O pedido já foi faturado (título ${titulo.title_number || titulo.id}). Para dar desconto agora, use a baixa com desconto em Contas a Receber.` });
      }
      const raw = String(req.body?.valor ?? '').trim().replace(/\s/g, '');
      const norm = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
      const valor = raw === '' ? 0 : Number(norm);
      if (!isFinite(valor) || valor < 0) return res.status(400).json({ message: 'Valor de desconto inválido.' });
      const valor2 = Math.round(valor * 100) / 100;
      const motivo = String(req.body?.motivo ?? '').trim().slice(0, 500) || null;
      const prev = await previewDescontoBoleto(item, valor2);
      if (valor2 > 0 && prev.valorBoleto < 0.01) {
        return res.status(422).json({ message: `Desconto alto demais: pedido R$ ${prev.total.toFixed(2)} − cadastro R$ ${prev.cadastroValor.toFixed(2)} − desconto R$ ${valor2.toFixed(2)} deixaria o boleto zerado ou negativo.` });
      }
      const anterior = await getDescontoBoletoAtivo(item.id);
      if (!anterior && valor2 <= 0) return res.json({ ativo: null, preview: prev, travado: false });
      const nome = (`${_u?.firstName || ''} ${_u?.lastName || ''}`.trim()) || _u?.email || 'Usuário';
      const ativo = await salvarDescontoBoleto({
        billingPipelineId: item.id, salesCardId: item.salesCardId || null, valor: valor2, motivo,
        user: { id: _u?.id || null, email: _u?.email || null, name: nome },
      });
      // Carimbo nas observações internas do card (mesmo formato do POST /note).
      try {
        const _p = paredeBR(agora());
        const _dt = `${_p.slice(8, 10)}/${_p.slice(5, 7)}/${_p.slice(0, 4)} ${_p.slice(11, 16)}`;
        const _txt = valor2 > 0
          ? `Desconto no boleto: R$ ${valor2.toFixed(2)}${anterior ? ` (antes R$ ${anterior.valor.toFixed(2)})` : ''}${motivo ? ' — ' + motivo : ''}`
          : `Desconto no boleto removido (era R$ ${anterior!.valor.toFixed(2)})`;
        const _entry = `[${_dt} — ${nome}] ${_txt}`;
        await storage.updateBillingPipelineItem(item.id, { notes: (item.notes ? String(item.notes) + '\n' : '') + _entry } as any);
      } catch (e: any) { console.warn('[DESCONTO-BOLETO] carimbo nas observações falhou (segue):', e?.message); }
      res.json({ ativo, historico: await getDescontoBoletoHistorico(item.id), preview: prev, travado: false });
    } catch (e: any) { res.status(500).json({ message: e?.message || String(e) }); }
  });

  app.patch('/api/billing-pipeline/:id/priority', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const isPriority = req.body?.isPriority === true;
      const q: any = await db.execute(sql`SELECT stage FROM billing_pipeline WHERE id = ${req.params.id} LIMIT 1`);
      const row = (q?.rows || [])[0];
      if (!row) return res.status(404).json({ message: 'Card não encontrado' });
      if (isPriority && !STAGES_PRIORIZAVEIS.includes(String(row.stage))) {
        return res.status(400).json({ message: 'A prioridade só pode ser marcada em pedidos aguardando rota.' });
      }
      await db.execute(sql`UPDATE billing_pipeline SET is_priority = ${isPriority}, updated_at = NOW() WHERE id = ${req.params.id}`);
      const user = req.currentUser || req.user;
      console.log(`${isPriority ? '⭐' : '☆'} [PRIORIDADE] Card ${req.params.id} → ${isPriority ? 'prioritário' : 'normal'} (${user?.email || '?'})`);
      res.json({ ok: true, id: req.params.id, isPriority });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  app.post('/api/billing-pipeline/batch/priority', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter(Boolean) : [];
      const isPriority = req.body?.isPriority === true;
      if (!ids.length) return res.status(400).json({ message: 'ids obrigatórios' });
      const filtroEtapa = isPriority
        ? sql` AND stage IN (${sql.join(STAGES_PRIORIZAVEIS.map((st) => sql`${st}`), sql`, `)})`
        : sql``;
      const r: any = await db.execute(sql`
        UPDATE billing_pipeline SET is_priority = ${isPriority}, updated_at = NOW()
        WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})${filtroEtapa}
      `);
      const updated = r?.rowCount ?? r?.rows?.length ?? 0;
      const user = req.currentUser || req.user;
      console.log(`${isPriority ? '⭐' : '☆'} [PRIORIDADE] ${updated}/${ids.length} card(s) → ${isPriority ? 'prioritário' : 'normal'} (${user?.email || '?'})`);
      res.json({ ok: true, updated, total: ids.length, ignorados: ids.length - updated });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // BACKFILL: recalcula o snapshot de classe e liga a estrela de prioridade nos
  // cards que JÁ estão no pipeline hoje cujo cliente é Classe A+ ou B+ (uma vez).
  // Só liga (nunca rebaixa); ignora a Lixeira. Admin only.
  app.post('/api/billing-pipeline/classe-prioridade/backfill', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const snap = await runSnapshotClasses();
      const r: any = await db.execute(sql`
        UPDATE billing_pipeline SET is_priority = true, updated_at = NOW()
        WHERE is_priority = false
          AND stage <> 'lixeira'
          AND customer_id IN (SELECT customer_id FROM customer_classe WHERE classe IN ('A+','B+'))
      `);
      const marcados = r?.rowCount ?? r?.rows?.length ?? 0;
      const user = req.currentUser || req.user;
      console.log(`⭐ [BACKFILL-CLASSE] ${marcados} card(s) marcados como prioritário (A+/B+) por ${user?.email || '?'}.`);
      res.json({ ok: true, snapshot: snap, cardsMarcados: marcados });
    } catch (error: any) {
      console.error('Erro no backfill de classe/prioridade:', error);
      res.status(500).json({ message: error.message });
    }
  });

  app.delete('/api/billing-pipeline/:id', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      await ensureLixeiraStage();
      // Soft-delete: move para a Lixeira (nunca apaga a linha). Restauravel.
      await storage.deleteBillingPipelineItem(req.params.id);
      // Pedido que baixou estoque mas nao tem NF autorizada: a mercadoria nao saiu,
      // o estoque volta (pelos movimentos reais). Com NF autorizada, nada muda aqui.
      let estoque: any = null;
      try {
        const { estornarBaixaDeCardSemNf } = await import('./estoque-em-uso.js');
        estoque = await estornarBaixaDeCardSemNf(req.params.id, (req.currentUser || req.user)?.email || null);
      } catch (e: any) { console.error('[LIXEIRA] estorno da baixa falhou:', e?.message); estoque = { erro: e?.message }; }
      res.json({ success: true, movedTo: 'lixeira', estoque });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Restaurar um card da LIXEIRA de volta para a etapa que ele tinha antes de ser
  // excluido (ou 'pedido' como padrao). UPDATE direto -> NAO re-dispara faturamento/NF.
  app.post('/api/billing-pipeline/:id/restore', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      await ensureLixeiraStage();
      const item: any = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ message: 'Item não encontrado' });
      if (item.stage !== 'lixeira') return res.status(400).json({ message: 'Item não está na Lixeira' });
      const hist = (item.stageHistory as any[]) || [];
      // Volta para a última ETAPA real do funil. Eventos do histórico que não são etapa
      // ('edicao' = alteração de campos, 'liberado' = saída de Bloqueados) são pulados — antes,
      // um card editado antes de ir para a Lixeira era restaurado em "Pedido".
      let prev = 'pedido';
      for (let i = hist.length - 1; i >= 0; i--) {
        const s = hist[i]?.stage;
        if (s && s !== 'lixeira' && (BILLING_STAGES as readonly string[]).includes(s)) { prev = s; break; }
      }
      if (!(BILLING_STAGES as readonly string[]).includes(prev) || prev === 'lixeira') prev = 'pedido';
      const user = req.currentUser || req.user;
      const newHist = [...hist, { stage: prev, changedAt: paredeBR(agora()), changedBy: `${user?.email || 'sistema'} (restaurado da lixeira)` }];
      await db.execute(sql`
        UPDATE billing_pipeline
        SET stage = ${prev}::billing_pipeline_stage, updated_at = now(), stage_history = ${JSON.stringify(newHist)}::jsonb
        WHERE id = ${req.params.id}`);
      res.json({ ok: true, restoredTo: prev });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Batch move items to a stage
  app.post('/api/billing-pipeline/batch/stage', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      invalidarStockStatus();
      const { ids: _idsReq, stage } = req.body;
      // RAIA AMORIX: em lote, pedidos sell-out (sem excecao) sao ignorados nas etapas fiscais/logisticas
      // e pedidos comuns nao entram em 'amorix' (devolvidos em `ignorados`).
      let ids: any = _idsReq;
      let ignorados: string[] = [];
      // RAIA AMORIX MANEJÁVEL (02/dez/2026): em lote, mover para 'amorix' INCLUI na raia os pedidos ainda
      // não faturados (agendado/pedido/a_faturar, sem NF); mover para outra etapa (exceto Entregue/Lixeira)
      // RETIRA da raia os cards que estão nela. Feito antes do filtro abaixo, que então já vê as marcas novas.
      if (Array.isArray(_idsReq) && _idsReq.length) {
        try {
          const _lista = sql.join(_idsReq.map((i: string) => sql`${String(i)}`), sql`, `);
          if (stage === 'amorix') {
            await db.execute(sql`UPDATE billing_pipeline SET amorix_sellout = true, faturar_honest_por = NULL, updated_at = now()
              WHERE id IN (${_lista}) AND stage::text IN ('agendado', 'pedido', 'a_faturar')
                AND (invoice_number IS NULL OR invoice_number = '')
                AND (COALESCE(amorix_sellout, false) = false OR faturar_honest_por IS NOT NULL)`);
          } else if (stage && !['entregue', 'lixeira'].includes(String(stage))) {
            await db.execute(sql`UPDATE billing_pipeline SET amorix_sellout = false, updated_at = now()
              WHERE id IN (${_lista}) AND stage::text = 'amorix' AND COALESCE(amorix_sellout, false) = true`);
          }
        } catch (e: any) { console.warn('[BILLING-PIPELINE] raia Amorix em lote (segue):', e?.message); }
      }
      // FATURAR PEDIDO AMORIX (04/dez/2026): em lote, pedidos de cliente da Amorix movidos para etapas
      // fiscais/logísticas NÃO são mais ignorados: viram a exceção "Faturar pela Honest" (quem moveu) e seguem.
      if (Array.isArray(_idsReq) && _idsReq.length && ESTAGIOS_PROIBIDOS_SELLOUT.has(String(stage))) {
        try {
          const _email = String((req.currentUser || req.user)?.email || 'admin');
          await db.execute(sql`UPDATE billing_pipeline SET faturar_honest_por = ${_email}, updated_at = now()
            WHERE id IN (${sql.join(_idsReq.map((i: string) => sql`${String(i)}`), sql`, `)})
              AND COALESCE(amorix_sellout, false) = true AND faturar_honest_por IS NULL`);
        } catch (e: any) { console.warn('[BILLING-PIPELINE] faturar pedido Amorix em lote (segue):', e?.message); }
      }
      if (Array.isArray(_idsReq) && _idsReq.length && stage === 'amorix') {
        try {
          const r: any = await db.execute(sql`SELECT id, amorix_sellout, faturar_honest_por FROM billing_pipeline WHERE id IN (${sql.join(_idsReq.map((i: string) => sql`${String(i)}`), sql`, `)})`);
          const so = new Set((r.rows || []).filter((x: any) => x.amorix_sellout && !x.faturar_honest_por).map((x: any) => String(x.id)));
          ids = _idsReq.filter((i: string) => so.has(String(i)));
          ignorados = _idsReq.filter((i: string) => !ids.includes(i));
        } catch {}
      }
      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        if (ignorados.length) return res.status(403).json({ code: 'NAO_E_SELLOUT', message: 'Só pedidos ainda não faturados (Agendado, Pedido ou A Faturar, sem NF) entram na raia Amorix.', ignorados });
        return res.status(400).json({ message: 'ids é obrigatório (array)' });
      }
      if (!stage || !BILLING_STAGES.includes(stage)) {
        return res.status(400).json({ message: `Stage inválido. Valores aceitos: ${BILLING_STAGES.join(', ')}` });
      }

      const user = req.currentUser || req.user;
      const results: Array<{ id: string; success: boolean; fiscalInvoiceId?: string; error?: string; stockError?: boolean }> = [];

      // 📋 ABERTURA DE ESTOQUE DO DIA (22/out/2026): faturamento em lote só começa com a
      // contagem física do dia registrada — bloqueia o lote inteiro antes de tocar em qualquer card.
      if (stage === 'faturado') {
        const { exigirAberturaDoDia } = await import('./abertura-estoque-routes');
        let pedidos: Array<{ id: string; orderNumber?: string | null; customerName?: string | null }> = [];
        try {
          const r: any = await db.execute(sql`SELECT id, order_number, customer_name FROM billing_pipeline WHERE id IN (${sql.join(ids.map((i: string) => sql`${String(i)}`), sql`, `)}) AND stage <> 'faturado'`);
          pedidos = ((r?.rows ?? r ?? []) as any[]).map((x) => ({ id: String(x.id), orderNumber: x.order_number, customerName: x.customer_name }));
        } catch { pedidos = ids.map((i: string) => ({ id: String(i) })); }
        if (pedidos.length) {
          const ab = await exigirAberturaDoDia(user, { rota: 'POST /api/billing-pipeline/batch/stage', pedidos });
          if (!ab.ok) {
            console.log(`🚫 [BILLING-PIPELINE] Faturamento em lote bloqueado (${ids.length} itens) - abertura de estoque do dia pendente`);
            return res.status(ab.status).json(ab.body);
          }
        }
      }

      for (const id of ids) {
        try {
          const item = await storage.getBillingPipelineItem(id);
          if (!item) {
            results.push({ id, success: false, error: 'Item não encontrado' });
            continue;
          }

          const history = (item.stageHistory as any[]) || [];
          history.push({
            stage,
            changedAt: paredeBR(agora()),
            changedBy: user.email
          });

          let invoiceNumber = item.invoiceNumber;
          let fiscalInvoiceId: string | undefined;
          let balcaoConcluido = false;

          if (stage === 'faturado' && item.stage !== 'faturado') {
            // Cadastro fiscal incompleto (sem UF/CEP) → não fatura este item.
            // 🚫 Item sem quantidade — mesma trava do faturamento individual.
            const linesCheck = validateOrderLines((item as any).products);
            if (!linesCheck.valid) {
              results.push({ id, success: false, error: linesCheck.message });
              continue;
            }
            const fiscalCheck = await validateCustomerFiscalData(item);
            if (!fiscalCheck.valid) {
              results.push({ id, success: false, error: fiscalCheck.message });
              continue;
            }
            // 📦 ESTOQUE EM USO — faltava AQUI: o faturamento em lote nao conferia
            // estoque nenhum e a NF saia mesmo com o produto zerado.
            const stockCheck = await validateStockForBilling(item);
            if (!stockCheck.valid) {
              results.push({ id, success: false, stockError: true, error: `Faturamento bloqueado: estoque em uso insuficiente. ${stockCheck.details.replace(/\n/g, ' ')}` });
              continue;
            }
            // 🔒 TRAVA DE IDEMPOTÊNCIA (claim atômico) — evita NF-e/estoque duplicados em faturamento concorrente.
            const __claim: any = await db.execute(sql`UPDATE billing_pipeline SET stage = 'faturado', updated_at = now() WHERE id = ${id} AND stage <> 'faturado'`);
            if (((__claim?.rowCount ?? __claim?.rowsAffected ?? 0) as number) !== 1) {
              console.warn(`🔁 [BATCH] Faturamento duplicado evitado para item ${id}.`);
              results.push({ id, success: false, error: 'Já faturado — NF-e duplicada evitada' });
              continue;
            }
            let invoiceDraft: any = null;
            let lotMap: MapaLotes = {};
            try {
              lotMap = await deductStockForBilling(item, user);
            } catch (stockError: any) {
              // Nada foi baixado (tudo-ou-nada): devolve o card e nao cria NF.
              await db.execute(sql`UPDATE billing_pipeline SET stage = ${item.stage}::billing_pipeline_stage, updated_at = now() WHERE id = ${id}`);
              console.error(`❌ [BATCH] Baixa de estoque recusada para ${id} (faturamento abortado):`, stockError.message);
              results.push({ id, success: false, stockError: ehBloqueioEstoque(stockError), error: stockError.message });
              continue;
            }

            // ENTRADA ESPELHO NA FILIAL DE DESTINO — faltava AQUI (Flavio 20/set).
            // O faturamento individual (rota acima) chamava o espelho; o faturamento
            // EM LOTE nao. Resultado: transferencia faturada pela selecao multipla
            // baixava o estoque da IND e nunca creditava a filial — a mercadoria
            // sumia do sistema no meio do caminho. A funcao e no-op para pedido que
            // nao e de transferencia, entao chamar aqui e seguro para todo item.
            try {
              await mirrorTransferToDestination(item, user);
            } catch (mirrorError: any) {
              console.error(`❌ [BATCH] Erro na entrada espelho da transferencia para ${id}:`, mirrorError.message);
            }

            try {
              invoiceDraft = await createInvoiceFromPipelineItem(item, user, lotMap, { skipEmit: true });
              if (invoiceDraft) {
                invoiceNumber = `${invoiceDraft.invoiceModel === '65' ? 'NFC-' : 'NF-'}${invoiceDraft.invoiceNumber}`;
                fiscalInvoiceId = invoiceDraft.id;
              }
            } catch (invoiceError: any) {
              console.error(`❌ [BATCH] Erro NF-e para ${id}:`, invoiceError.message);
            }

            try {
              await createReceivableFromPipelineItem(item, fiscalInvoiceId || null, user);
            } catch (recError: any) {
              console.error(`❌ [BATCH] Erro conta a receber para ${id}:`, recError.message);
            }

            // Titulos criados -> transmite a NF com <cobr> espelhado nos titulos/boletos.
            if (invoiceDraft) balcaoConcluido = (await transmitirNfeAuto(invoiceDraft)).balcaoConcluido;
          }

              // BALCAO: quando a NFC-e e autorizada, o hook ja moveu o pedido para
              // "Entregue" (venda de balcao termina na autorizacao — ver
              // concluirBalcaoAposAutorizacao). Sem refletir isso aqui, o update abaixo
              // regravaria "faturado" por cima e desfaria a conclusao — foi o que
              // aconteceu com a NFC-e n. 3. O historico local tambem recebe a etapa, senao
              // este update sobrescreveria o stage_history que o hook acabou de gravar.
          if (balcaoConcluido) {
            history.push({ stage: 'entregue', changedAt: paredeBR(agora()), changedBy: 'nfce-balcao' });
          }
          const updateData: any = { stage: balcaoConcluido ? 'entregue' : stage, stageHistory: history };
          if (invoiceNumber) updateData.invoiceNumber = invoiceNumber;

          await storage.updateBillingPipelineItem(id, updateData);
          results.push({ id, success: true, fiscalInvoiceId });
        } catch (err: any) {
          results.push({ id, success: false, error: err.message });
        }
      }

      const successCount = results.filter(r => r.success).length;
      console.log(`📦 [BATCH] ${successCount}/${ids.length} itens movidos para ${stage} por ${user.email}`);
      res.json({ results, successCount, totalCount: ids.length });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Batch delete items
  // RE-TENTAR FATURAMENTO: re-transmite a MESMA NF (rascunho/rejeitada) do item — NÃO cria outra (evita duplicata).
  // Usado pelo botão do card vermelho quando a emissão falhou e o problema foi sanado.
  app.post('/api/billing-pipeline/:id/retry-invoice', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const item = await storage.getBillingPipelineItem(req.params.id);
      if (!item) return res.status(404).json({ success: false, message: 'Item não encontrado' });
      const user = req.currentUser || req.user;
      // 📋 ABERTURA DE ESTOQUE DO DIA (22/out/2026): re-tentar o faturamento também é faturar.
      {
        const { exigirAberturaDoDia } = await import('./abertura-estoque-routes');
        const ab = await exigirAberturaDoDia(user, { rota: 'POST /api/billing-pipeline/:id/retry-invoice', pedidos: [{ id: item.id, orderNumber: item.orderNumber, customerName: item.customerName }] });
        if (!ab.ok) return res.status(ab.status).json({ success: false, ...ab.body });
      }
      const { sefazService } = await import('./sefaz-service.js');

      // Localiza a NF do item de forma A PROVA DE COLISAO. O numero da NF-e SE REPETE entre
      // emitentes/clientes (e ate e reaproveitado apos uma emissao que falhou), entao NUNCA
      // casar so por numero: (1) sales_card_id COMPLETO; (2) numero + MESMO cliente; (3) ref por notes.
      const numRef = String(item.invoiceNumber || '').replace(/\D/g, '');
      let nf: any = null;
      if (item.salesCardId) {
        const byCard: any = await db.execute(sql`SELECT id, status FROM fiscal_invoices WHERE sales_card_id = ${item.salesCardId} AND status NOT IN ('cancelled','cancelada','denied','inutilizada') ORDER BY created_at DESC LIMIT 1`);
        nf = (byCard?.rows ?? byCard ?? [])[0] || null;
      }
      if (!nf && numRef && item.customerId) {
        const byNum: any = await db.execute(sql`SELECT id, status FROM fiscal_invoices WHERE invoice_number = ${Number(numRef)} AND customer_id = ${item.customerId} AND status NOT IN ('cancelled','cancelada','denied','inutilizada') ORDER BY created_at DESC LIMIT 1`);
        nf = (byNum?.rows ?? byNum ?? [])[0] || null;
      }
      if (!nf && !item.salesCardId && item.orderNumber) {
        const byRef: any = await db.execute(sql`SELECT id, status FROM fiscal_invoices WHERE notes = ${'Pedido pipeline interno - ' + item.orderNumber} AND sales_card_id IS NULL AND status NOT IN ('cancelled','cancelada','denied','inutilizada') ORDER BY created_at DESC LIMIT 1`);
        nf = (byRef?.rows ?? byRef ?? [])[0] || null;
      }

      // Sem NF nenhuma → o faturamento falhou antes de criar a nota: cria + emite (dedup interno evita duplicar).
      if (!nf) {
        const created: any = await createInvoiceFromPipelineItem(item, user);
        if (created?.invoiceNumber) await storage.updateBillingPipelineItem(item.id, { invoiceNumber: `NF-${created.invoiceNumber}` });
        const chk: any = await db.execute(sql`SELECT status FROM fiscal_invoices WHERE id = ${created.id} LIMIT 1`);
        const st = (chk?.rows ?? chk ?? [])[0]?.status;
        if (st === 'authorized') return res.json({ success: true, invoiceNumber: created.invoiceNumber });
        return res.status(422).json({ success: false, message: 'NF-e criada mas ainda não autorizada — verifique o cadastro do cliente e tente de novo.' });
      }

      if (String(nf.status) === 'authorized') {
        return res.json({ success: true, already: true, message: 'NF-e já está autorizada.' });
      }

      // 🔄 REFRESH do destinatário: a NF guardou os dados no momento da emissão (IE/UF podiam estar vazios).
      // Antes de re-transmitir, atualiza IE/UF/endereço a partir do CADASTRO ATUAL do cliente
      // (casa por DOCUMENTO da nota p/ pegar a unidade certa; fallback customerId). Sem isso, corrigir o
      // cadastro não surtia efeito e a SEFAZ rejeitava de novo (ex.: "IE do destinatário não informada").
      try {
        const nfFull: any = await storage.getFiscalInvoice(nf.id);
        const digits = (v: any) => String(v || '').replace(/\D/g, '');
        let cust: any = null;
        const nfDoc = digits(nfFull?.customerCnpjCpf);
        if (nfDoc.length >= 11) cust = await storage.getCustomerByDocument(nfDoc);
        if (!cust && nfFull?.customerId) cust = await storage.getCustomer(nfFull.customerId);
        if (!cust && item.customerId) cust = await storage.getCustomer(item.customerId);
        if (cust) {
          const ie = (cust as any).stateRegistration || (cust as any).state_registration || '';
          const upd: any = {};
          if (ie) upd.customerIe = ie;
          if ((cust as any).state) upd.customerUf = (cust as any).state;
          if ((cust as any).zipCode) upd.customerCep = (cust as any).zipCode;
          if ((cust as any).address) upd.customerAddress = (cust as any).address;
          if ((cust as any).city) upd.customerCity = (cust as any).city;
          if ((cust as any).neighborhood) upd.customerBairro = (cust as any).neighborhood;
          if ((cust as any).phone) upd.customerPhone = (cust as any).phone;
          if (Object.keys(upd).length) { await storage.updateFiscalInvoice(nf.id, upd); console.log(`[RETRY-NFE] destinatário atualizado da NF ${nf.id}:`, Object.keys(upd).join(',')); }
        }
      } catch (e: any) { console.warn('[RETRY-NFE] falha ao atualizar destinatário (segue):', e?.message); }

      // 🧩 NF-e INCOMPLETA: itens gravados nao batem com o pedido -> remonta antes de retransmitir.
      try { await reconstruirItensSeIncompletos(nf.id, item); }
      catch (e: any) { console.warn('[RETRY-NFE][ITENS] falha ao remontar itens (segue):', e?.message); }

      // [DESCONTO NA NF] NFs criadas ANTES da correcao gravaram totalProducts = valor LIQUIDO
      // enquanto os itens ficaram BRUTOS e com discount '0' -> a SEFAZ rejeita
      // "Total do Produto / Servico difere do somatorio dos itens" (531) e o botao Re-tentar
      // so retransmitia a MESMA nota errada. Aqui os totais sao recalculados a partir dos itens
      // antes de retransmitir. Idempotente: se ja estiver coerente, nao mexe em nada.
      try {
        const nfItems: any[] = await storage.getFiscalInvoiceItems(nf.id);
        const nfFull2: any = await storage.getFiscalInvoice(nf.id);
        if (nfItems && nfItems.length > 0 && nfFull2) {
          const gross = +nfItems.reduce((s, it) => s + (parseFloat(String(it.totalPrice ?? 0)) || 0), 0).toFixed(2);
          const liq = (parseFloat(String(nfFull2.totalInvoice ?? 0)) || 0) - (parseFloat(String((nfFull2 as any).totalFreight ?? 0)) || 0);
          if (gross > 0 && liq > 0 && gross - liq >= 0.01) {
            const desc = +(gross - liq).toFixed(2);
            await storage.updateFiscalInvoice(nf.id, { totalProducts: gross.toFixed(2), totalDiscount: desc.toFixed(2) } as any);
            let acc = 0;
            for (let i = 0; i < nfItems.length; i++) {
              const v = (i === nfItems.length - 1)
                ? +(desc - acc).toFixed(2)
                : +(desc * ((parseFloat(String(nfItems[i].totalPrice ?? 0)) || 0) / gross)).toFixed(2);
              acc = +(acc + v).toFixed(2);
              await storage.updateFiscalInvoiceItem(nfItems[i].id, { discount: v.toFixed(2) } as any);
            }
            console.log(`[RETRY-NFE][DESC] NF ${nf.id}: totais corrigidos - bruto ${gross.toFixed(2)}, desconto ${desc.toFixed(2)}, liquido ${liq.toFixed(2)}`);
          }
        }
      } catch (e: any) { console.warn('[RETRY-NFE][DESC] falha ao recalcular totais (segue):', e?.message); }

      // 📦 ESTOQUE EM USO antes de re-transmitir: NF criada quando a baixa falhava
      // em silencio (antes da regra de 04/out) sairia sem baixa e sem lote. Garante
      // a baixa do PEDIDO (ou reaproveita a que existe) e grava os lotes nos itens.
      try {
        await deductStockForBilling(item, user);
        const { prepararEstoqueParaEmissao } = await import('./nfe-routes.js');
        const prep = await prepararEstoqueParaEmissao(nf.id, user?.email || null, { pipelineItem: item });
        if (prep.bloqueio) return res.status(400).json({ success: false, stockError: true, message: prep.bloqueio.message, details: prep.bloqueio.details });
      } catch (e: any) {
        if (ehBloqueioEstoque(e)) return res.status(400).json({ success: false, stockError: true, message: e.message, details: e.details });
        throw e;
      }

      // Re-transmite a MESMA NF (draft/rejected).
      const emitRes: any = await sefazService.emitNfe(nf.id);
      if (emitRes?.success) return res.json({ success: true });

      // 🔌 FALHA DE COMUNICACAO (ECONNRESET/timeout/SEFAZ fora do ar): a nota NAO foi
      // rejeitada e pode ate ter sido autorizada do outro lado. NUNCA reemitir aqui —
      // era exatamente assim que nasciam as NF-e DUPLICADAS. So devolve o aviso.
      if (emitRes?.errorCode === 'NETWORK_ERROR') {
        return res.status(503).json({
          success: false,
          network: true,
          message: emitRes?.errorMessage || 'SEFAZ indisponivel. A NF-e NAO foi rejeitada — tente novamente em alguns minutos.',
        });
      }

      // REEMISSAO SO PARA COLISAO DE NUMERO (rejeicao 539 / duplicidade): o numero da NF ja
      // foi autorizado para OUTRA nota, entao a unica saida e uma NF-e NOVA com numero livre.
      // Para qualquer OUTRA rejeicao (cadastro, CFOP, endereco, IE...) reemitir so criaria uma
      // 2a nota rejeitada para o mesmo pedido — o certo e corrigir a causa e retentar a MESMA NF.
      const rejCode = String(emitRes?.errorCode || '');
      const rejMsg = String(emitRes?.errorMessage || '');
      const ehColisaoDeNumero = rejCode === '539' || /duplicidade de nf-e|n[uú]mero j[aá] usado|colis[aã]o/i.test(rejMsg);
      if (!ehColisaoDeNumero) {
        return res.status(422).json({ success: false, message: rejMsg || 'Falha ao transmitir a NF-e.' });
      }

      // createInvoiceFromPipelineItem tem dedup por sales_card_id e ja transmite a SEFAZ;
      // so cria nova quando NAO ha NF (nao-cancelada) com este card
      // (o createdNew.id !== nf.id evita reprocessar a mesma nota).
      try {
        const createdNew: any = await createInvoiceFromPipelineItem(item, user);
        if (createdNew?.id && createdNew.id !== nf.id) {
          if (createdNew?.invoiceNumber) await storage.updateBillingPipelineItem(item.id, { invoiceNumber: `NF-${createdNew.invoiceNumber}` });
          const chk2: any = await db.execute(sql`SELECT status FROM fiscal_invoices WHERE id = ${createdNew.id} LIMIT 1`);
          const st2 = (chk2?.rows ?? chk2 ?? [])[0]?.status;
          if (st2 === 'authorized') return res.json({ success: true, invoiceNumber: createdNew.invoiceNumber, reissued: true });
        }
      } catch (e: any) { console.warn('[RETRY-NFE] falha ao reemitir NF nova:', e?.message); }
      return res.status(422).json({ success: false, message: emitRes?.errorMessage || 'Falha ao transmitir a NF-e.' });
    } catch (err: any) {
      // Pedido com item zerado e erro do PEDIDO (400), nao falha do servidor (500).
      if (err instanceof ZeroQuantityLineError || err?.code === 'ZERO_QTY_LINE') {
        return res.status(400).json({ success: false, message: err.message, zeroQuantityError: true });
      }
      if (ehBloqueioEstoque(err)) {
        return res.status(400).json({ success: false, message: err.message, stockError: true, details: err.details });
      }
      if (err?.code === 'NF_PENDENTE_MESMA_ORIGEM') {
        return res.status(409).json({ success: false, message: err.message, invoiceId: err.invoiceId, invoiceNumber: err.invoiceNumber });
      }
      res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/billing-pipeline/batch/delete', authenticateUser, isAdminOnly, async (req: any, res) => {
    try {
      const { ids } = req.body;
      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ message: 'ids é obrigatório (array)' });
      }

      let successCount = 0;
      for (const id of ids) {
        try {
          await storage.deleteBillingPipelineItem(id);
          try {
            const { estornarBaixaDeCardSemNf } = await import('./estoque-em-uso.js');
            await estornarBaixaDeCardSemNf(id, (req.currentUser || req.user)?.email || null);
          } catch (e: any) { console.error(`[BATCH-DELETE] estorno da baixa de ${id} falhou:`, e?.message); }
          successCount++;
        } catch (err: any) {
          console.error(`❌ [BATCH-DELETE] Erro ao remover ${id}:`, err.message);
        }
      }

      const user = req.currentUser || req.user;
      console.log(`🗑️ [BATCH] ${successCount}/${ids.length} itens removidos por ${user?.email}`);
      res.json({ successCount, totalCount: ids.length });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });
}

// FILIAL DO ESTOQUE do pedido. Regra geral: a filial do pedido (= emitente).
// VENDA DE BALCAO (NFC-e): o produto sai SEMPRE do estoque da GYN — a mesma
// filial que emite a NFC-e (CSC/serie 65), seja qual for a filial do pedido.
// Pedido de balcao = sales_cards.source = 'balcao' (mesmo criterio do modelo 65).
export const INSTANCIA_ESTOQUE_BALCAO = 'GYN';
export async function instanciaDeEstoque(item: any): Promise<string | null> {
  try {
    if (item?.salesCardId) {
      const r: any = await db.execute(sql`SELECT source FROM sales_cards WHERE id = ${item.salesCardId} LIMIT 1`);
      const src = String(((r?.rows ?? r ?? []) as any[])[0]?.source || '').toLowerCase();
      if (src === 'balcao') {
        const inst: any = (await storage.getOmieInstances()).find((i: any) => String(i?.name || '').toUpperCase().trim() === INSTANCIA_ESTOQUE_BALCAO);
        if (inst) return inst.id;
        console.warn('[STOCK] instancia GYN nao encontrada para o estoque do balcao; usando a do pedido.');
      }
    }
  } catch (e: any) {
    console.warn('[STOCK] nao foi possivel ler a origem do card (usa a filial do pedido):', e?.message);
  }
  return item?.omieInstanceId || null;
}

// Deixa o bloqueio por estoque VISIVEL no proprio pedido (observacao + historico),
// para quem abrir o card saber por que a nota nao saiu e fatura-lo apos corrigir
// o estoque em uso. Nao repete a mesma anotacao no mesmo dia.
export async function registrarBloqueioEstoqueNoPedido(item: any, details: string, oQue: string): Promise<void> {
  try {
    if (!item?.id) return;
    const hoje = hojeBR();
    const marca = `[BLOQUEIO ESTOQUE ${hoje}]`;
    const notas = String(item.notes || '');
    if (notas.includes(marca)) return;
    const linha = `${marca} ${oQue}: estoque em uso insuficiente. ${String(details || '').replace(/\s*\n\s*/g, '; ')} — faturar pelo pipeline após corrigir o estoque.`;
    const historico = Array.isArray(item.stageHistory) ? [...item.stageHistory] : [];
    historico.push({ stage: item.stage, changedAt: paredeBR(agora()), changedBy: 'bloqueio-estoque', note: linha.slice(0, 500) });
    const novasNotas = notas ? `${notas}\n${linha}` : linha;
    await storage.updateBillingPipelineItem(item.id, { notes: novasNotas, stageHistory: historico } as any);
    item.notes = novasNotas; item.stageHistory = historico;
  } catch (e: any) {
    console.warn('[STOCK] nao registrou o bloqueio no pedido:', e?.message);
  }
}

// INSTANCIA DE ESTOQUE do pedido — a MESMA que vai emitir a NF.
// Ordem: instancia do pedido -> instancia do cadastro do cliente -> GYN.
// A GYN e o fallback do emitente (createInvoiceFromPipelineItem); sem isto,
// os pedidos sem filial (metade dos faturados de set/26) ficariam bloqueados
// por "pedido sem filial" ou sairiam da GYN sem baixar estoque. A instancia
// resolvida e GRAVADA no item, para baixa, emitente e ambiente fiscal
// sairem todos da mesma filial. Muta o objeto recebido.
// PERF: invalida o cache do stock-status (chamado ao mover/faturar card).
let export_invalidarStockStatus: () => void = () => {};
export function invalidarStockStatus() { try { export_invalidarStockStatus(); } catch {} }

export async function garantirInstanciaEstoque(item: any, opts?: { persist?: boolean }): Promise<void> {
  if (!item || item.omieInstanceId) return;
  const persist = opts?.persist !== false;
  try {
    const instancias: any[] = await storage.getOmieInstances();
    let alvo: any = null;
    if (item.customerId) {
      const cli: any = await storage.getCustomer(item.customerId).catch(() => null);
      const cid = cli?.omieInstanceId;
      if (cid) alvo = instancias.find((i: any) => i.id === cid) || null;
    }
    if (!alvo) alvo = instancias.find((i: any) => String(i?.name || '').toUpperCase().trim() === 'GYN') || null;
    if (!alvo) return;
    const patch = { omieInstanceId: alvo.id, omieInstanceName: alvo.displayName || alvo.name };
    if (persist && item.id) await storage.updateBillingPipelineItem(item.id, patch).catch((e: any) => console.warn('[STOCK] nao gravou instancia no pedido:', e?.message));
    Object.assign(item, patch);
    if (persist) console.log(`📦 [STOCK] pedido ${item.orderNumber || item.id} sem filial -> ${patch.omieInstanceName} (fallback do emitente)`);
  } catch (e: any) {
    console.warn('[STOCK] falha ao resolver instancia do pedido:', e?.message);
  }
}

// Trava de estoque do faturamento: so lotes EM USO contam (ver server/estoque-em-uso.ts).
// Linha sem produto do cadastro tambem bloqueia — sem produto nao ha lote para a NF.
async function validateStockForBilling(item: any): Promise<{ valid: boolean; shortages: FaltaEstoque[]; semProduto: string[]; details: string }> {
  const products = item.products as any[] | null;
  if (!products || products.length === 0) return { valid: true, shortages: [], semProduto: [], details: '' };
  await garantirInstanciaEstoque(item);
  if (instanciaSemControleDeEstoque(item.omieInstanceName)) {
    console.log(`📦 [STOCK] Instancia ${item.omieInstanceName} nao controla estoque - validacao dispensada (item ${item.id})`);
    return { valid: true, shortages: [], semProduto: [], details: '' };
  }
  // Refaturamento de pedido que ja teve baixa (e nao foi estornada): o estoque ja saiu.
  if (await baixaVigenteDoPedido(item)) return { valid: true, shortages: [], semProduto: [], details: '' };
  const instanceId = await instanciaDeEstoque(item);
  if (!instanceId) {
    return { valid: false, shortages: [], semProduto: [], details: 'Pedido sem filial/instância de estoque definida — não há de onde baixar o estoque em uso.' };
  }
  const r = await verificarEstoqueEmUso(instanceId, products);
  const partes: string[] = [];
  if (r.shortages.length) partes.push(`Produtos sem estoque em uso suficiente:\n${descreverFaltas(r.shortages)}`);
  if (r.semProduto.length) partes.push(`Itens sem vínculo com produto do cadastro: ${r.semProduto.join(', ')}`);
  return { valid: r.valid, shortages: r.shortages, semProduto: r.semProduto, details: partes.join('\n') };
}

// ===========================================================================
// TRANSFERENCIA ENTRE FILIAIS — entrada espelho no destino
//
// Cria na filial de destino um lote com o MESMO numero de lote e o MESMO CMV do
// lote que saiu da origem. Mesmo numero porque e a mesma mercadoria fisica: a
// rastreabilidade so serve se um recall conseguir seguir o lote pelas duas filiais.
// Mesmo CMV porque o custo de producao nao muda ao atravessar a rua — e sem ele a
// filial venderia sem saber a propria margem.
//
// Idempotente por lote: se ja existe lote ativo com aquele numero, aquele produto e
// aquele destino, SOMA nele em vez de criar um segundo. Duas transferencias do mesmo
// lote em dias diferentes tem de convergir num saldo so.
// ===========================================================================
// CMV do lote que SAIU da origem, pelo numero do lote. Usado quando a linha da
// transferencia nao trouxe o custo. Nao filtra por stock_type nem por is_active de
// proposito: o lote de origem costuma estar zerado (ou ja desativado) no momento em
// que a entrada no destino e processada, e o custo continua valendo.
async function cmvDoLoteDeOrigem(productId: string, origemId: string | null, lotNumber: string): Promise<string | null> {
  if (!productId || !origemId || !lotNumber) return null;
  try {
    const { db } = await import('./db');
    const { sql } = await import('drizzle-orm');
    const r: any = await db.execute(sql`
      SELECT unit_cost FROM inventory_lots
       WHERE product_id = ${productId}
         AND instance_id = ${origemId}
         AND TRIM(lot_number) = ${lotNumber}
         AND unit_cost IS NOT NULL
       ORDER BY updated_at DESC NULLS LAST
       LIMIT 1`);
    const v = ((r.rows || r)[0] || {}).unit_cost;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n.toFixed(4) : null;
  } catch (e: any) {
    console.warn('[TRANSFER] falha ao buscar CMV do lote de origem:', e?.message);
    return null;
  }
}

/** true quando o pedido de transferência tem como destino uma instância de OUTRO
 *  CNPJ raiz (outra empresa do grupo, ex.: SERV) — aí a NF sai como venda. */
export async function isTransferenciaIntercompany(item: any, issuerCnpj: any): Promise<boolean> {
  try {
    const products = (item?.products as any[]) || [];
    const destinoId = products.map((p: any) => p?.transferToInstanceId).find(Boolean);
    if (!destinoId) return false;
    const destino: any = await storage.getOmieInstance(String(destinoId));
    const raizDestino = String(destino?.cnpj || '').replace(/\D/g, '').slice(0, 8);
    const raizEmitente = String(issuerCnpj || '').replace(/\D/g, '').slice(0, 8);
    if (!raizDestino || !raizEmitente) return false;
    return raizDestino !== raizEmitente;
  } catch (e: any) {
    console.warn('[TRANSFER] intercompany check falhou:', e?.message);
    return false;
  }
}

// exportada para o harness server/__tests__/harness-mirror.ts
export async function mirrorTransferToDestination(item: any, user: any): Promise<void> {
  // Auditoria 04/out/2026: o espelho credita no destino EXATAMENTE os lotes que a
  // baixa tirou da origem (movimentos reais), com o mesmo numero e o mesmo CMV,
  // entrando como BLOQUEADO (fila de reposicao). O destino vem da linha (pedido
  // TRF) ou do CNPJ do destinatario — a transferencia GYN -> BSB feita como pedido
  // comum nao tinha transferToInstanceId e nunca creditava a BSB. Idempotente.
  const { espelharTransferenciaPelosMovimentos } = await import('./estoque-em-uso.js');
  const r = await espelharTransferenciaPelosMovimentos(item, user);
  for (const a of r.avisos) console.warn(`⚠️ [TRANSFER] ${item?.orderNumber || item?.id}: ${a}`);
}

// Baixa de estoque do faturamento — SOMENTE lotes em uso, tudo-ou-nada.
// Lanca EstoqueInsuficienteError / LinhaSemProdutoError (nada e baixado) quando
// o pedido nao cabe no estoque em uso; o chamador DEVE abortar o faturamento.
// Retorna, por produto, os lotes consumidos e quanto saiu de cada um.
export async function deductStockForBilling(item: any, user: any): Promise<MapaLotes> {
  const products = item.products as any[] | null;
  if (!products || products.length === 0) return {};

  await garantirInstanciaEstoque(item);
  if (instanciaSemControleDeEstoque(item.omieInstanceName)) {
    console.log(`📦 [STOCK] Instancia ${item.omieInstanceName} nao controla estoque - baixa dispensada (item ${item.id})`);
    return {};
  }

  // ── 🔁 UMA BAIXA POR PEDIDO ─────────────────────────────────────────────────
  // O card que volta para "Faturado" refazia todo o faturamento e consumia o lote
  // outra vez. Se ja existe baixa VIGENTE (nao estornada) para este pedido, ela nao
  // se repete — e os lotes dela continuam indo para a NF.
  const desde = await ultimoEstornoDoPedido(item);
  const vigente = await lotesJaBaixados([item.id], desde);
  if (vigente) {
    console.warn(`[STOCK-DEDUP] pedido ${item.orderNumber || item.salesCardId || item.id} ja teve baixa de estoque — reaproveitando os lotes dela.`);
    return vigente;
  }

  const instanceId = await instanciaDeEstoque(item);
  if (!instanceId) {
    throw new SemInstanciaEstoqueError();
  }

  try {
    return await baixarEstoqueEmUso({
      instanceId,
      products,
      sourceId: item.id,
      rotulo: `Faturamento ${item.orderNumber || item.salesCardId || item.id}`,
      createdBy: user?.email || null,
      impedirDuplicadaDesde: desde,
    });
  } catch (e: any) {
    // Chamada concorrente (duplo clique, retentativa) baixou primeiro: usa a baixa dela.
    if (e?.baixaJaFeita) return (await lotesJaBaixados([item.id], desde)) || {};
    throw e;
  }
}

// CONDICAO DE PAGAMENTO efetiva do faturamento — UNICA fonte para a NF-e (pag/cobr) e para os
// titulos/boletos: se o cliente tem forma+prazo cadastrados, eles sobrepoem a forma da venda;
// senao forma da venda + default (pix=5, boleto=7, a vista=0). Usada por
// createInvoiceFromPipelineItem E createReceivableFromPipelineItem para que NF, DANFE e
// boleto nascam com a MESMA forma/prazo (espelho exigido pelo Flavio, 22/ago/2026).
async function resolveCondicaoPagamento(item: any): Promise<{ effForma: string; prazoDays: number; hasCadastro: boolean; custCond: any; parcelasPedido: number[]; prazoDoPedido?: boolean }> {
  let custCond: any = null;
  try {
    // Rede: quem paga e' o DESTINATARIO, entao a condicao de pagamento e' a dele —
    // o local de entrega nao tem titulo proprio.
    const dest = await resolveDestinoFiscal(item.customerId);
    if (dest) custCond = await storage.getCustomer(dest.destinatario.id);
    else if (item.customerId) custCond = await storage.getCustomer(item.customerId);
  } catch {}
  const hasCadastro = !!(custCond && custCond.paymentMethod);
  const effForma = hasCadastro ? String(custCond.paymentMethod) : String(item.paymentMethod || 'a_vista');
  const defaultDays = (fm: string) => (fm === 'pix' ? 5 : fm === 'boleto' ? 7 : 0);
  const prazoDaysRaw = (hasCadastro && custCond.boletoDays != null) ? Number(custCond.boletoDays) : defaultDays(effForma);
  const prazoDays = isNaN(prazoDaysRaw) ? 0 : prazoDaysRaw;
  // BOLETO PARCELADO NO PEDIDO (08/dez/2026): o vendedor escolheu 21/28 ou 28/35 no lancamento
  // (pedido aprovado em Bloqueados). Vale sobre o cadastro: NF com 2 duplicatas e 2 boletos.
  if (String(item?.paymentMethod || '') === 'boleto' && item?.salesCardId) {
    try {
      const { lerPrazoBoletoDoCard, diasDasParcelas, PRAZO_DO_PEDIDO_DESDE } = await import('./boleto-parcelas');
      const pz = await lerPrazoBoletoDoCard(item.salesCardId);
      const parcelasPedido = diasDasParcelas(pz.parcelas);
      if (parcelasPedido.length >= 2) return { effForma: 'boleto', prazoDays: parcelasPedido[0], hasCadastro, custCond, parcelasPedido, prazoDoPedido: true };
      // PRAZO UNICO escolhido no pedido (08/dez/2026): diferente de 7 (o padrao da tela), vale no
      // vencimento. 7 mantem o cadastro. So para pedidos que entraram no funil depois do corte.
      const entrou = item?.createdAt ? new Date(item.createdAt) : new Date();
      const bd = Number(pz.boletoDays);
      if (entrou >= PRAZO_DO_PEDIDO_DESDE && Number.isFinite(bd) && bd > 0 && bd !== 7) {
        return { effForma: 'boleto', prazoDays: bd, hasCadastro, custCond, parcelasPedido: [], prazoDoPedido: true };
      }
    } catch (e: any) { console.warn('[BOLETO-PARCELAS] leitura do pedido (segue pelo cadastro):', e?.message); }
  }
  return { effForma, prazoDays, hasCadastro, custCond, parcelasPedido: [] };
}

async function createInvoiceFromPipelineItem(item: any, user: any, lotMap?: MapaLotes | null, opts?: { skipEmit?: boolean }) {
  // 🚫 REDE FINAL: nenhuma NF nasce com item de quantidade zero, venha o pedido
  //    de onde vier (retentativa, balcao, reconciliacao, dado legado).
  assertNoZeroQuantityLines((item as any)?.products, `pedido ${item?.orderNumber || item?.salesCardId || item?.id}`);
  // Emitente e estoque saem da MESMA filial (pedido -> cliente -> GYN), gravada no item.
  await garantirInstanciaEstoque(item);
  // 🔁 IDEMPOTÊNCIA: se já existe NF-e (não cancelada) para o MESMO pedido do pipeline, não cria outra.
  // ⚠️ CHAVE À PROVA DE COLISÃO: casa pelo sales_card_id COMPLETO. O ref textual do pedido
  //    (orderNumber = 'INT-<8 hex>') TRUNCA o UUID em 8 caracteres e COLIDE entre cartões distintos
  //    → um pedido de um cliente acabava vinculado à NF de OUTRO cliente (mesmo 'INT-xxxxxxxx').
  //    Só cai no ref por notes quando o item não tem salesCardId (e restringe a NFs sem card).
  try {
    let __row: any = null;
    if (item.salesCardId) {
      const __ex: any = await db.execute(sql`SELECT id, invoice_number FROM fiscal_invoices WHERE sales_card_id = ${item.salesCardId} AND status NOT IN ('cancelled','cancelada','denied','inutilizada') ORDER BY created_at DESC LIMIT 1`);
      __row = (__ex?.rows ?? __ex ?? [])[0];
    } else if (item.orderNumber) {
      const __ex: any = await db.execute(sql`SELECT id, invoice_number FROM fiscal_invoices WHERE notes = ${'Pedido pipeline interno - ' + item.orderNumber} AND sales_card_id IS NULL AND status NOT IN ('cancelled','cancelada','denied','inutilizada') ORDER BY created_at DESC LIMIT 1`);
      __row = (__ex?.rows ?? __ex ?? [])[0];
    }
    if (__row && __row.id) {
      console.warn('[NFE-DEDUP] NF-e já existe p/ pedido (card ' + (item.salesCardId || item.orderNumber) + ', id ' + __row.id + ') — emissão duplicada evitada.');
      return { id: __row.id, invoiceNumber: __row.invoice_number };
    }
  } catch (e: any) { console.warn('[NFE-DEDUP] falha ao checar duplicata (segue):', e?.message); }

  // 📦 LOTES DA NF. Nenhuma NF de pedido sai sem a baixa do estoque em uso e sem
  // os lotes: quem chamou sem o mapa (retentativa/reemissao) reaproveita a baixa
  // vigente do pedido; se nao houve baixa nenhuma, ela e feita AGORA — e se faltar
  // estoque em uso, deductStockForBilling lanca e a NF nao e criada.
  if (!lotMap || Object.keys(lotMap).length === 0) {
    lotMap = (await baixaVigenteDoPedido(item)) || (await deductStockForBilling(item, user));
  }
  const customer = item.customerId ? await storage.getCustomer(item.customerId) : null;

  // ── REDE DE CLIENTES: destinatario x local de entrega ──────────────────────
  // Pedido de um CNPJ marcado como LOCAL DE ENTREGA numa rede: a nota sai no CNPJ
  // do DESTINATARIO da rede (dados fiscais e financeiros dele) e este cliente vai
  // no grupo <entrega>. Fora desse caso __destino e' null e nada muda.
  const __destino = await resolveDestinoFiscal(item.customerId);
  if (__destino) {
    console.log(`[NFE-REDE] Pedido de "${__destino.entrega.nome}" fatura no destinatario "${__destino.destinatario.nome}" (${__destino.destinatario.doc}); mercadoria entregue em ${__destino.entrega.cidade}/${__destino.entrega.uf}.`);
  }
  // Cadastro que responde pelos campos de DESTINATARIO da nota.
  const __cliFiscal: any = __destino ? {
    id: __destino.destinatario.id,
    cnpj: __destino.destinatario.doc,
    cpf: null,
    stateRegistration: __destino.destinatario.ie,
    address: __destino.destinatario.endereco,
    neighborhood: __destino.destinatario.bairro,
    zipCode: __destino.destinatario.cep,
    city: __destino.destinatario.cidade,
    state: __destino.destinatario.uf,
    phone: __destino.destinatario.telefone,
  } : customer;

  // ── PONTO DE ENTREGA SEM CNPJ ──────────────────────────────────────────────
  // Cliente de CNPJ unico que recebe em varios enderecos. O destinatario NAO muda
  // (e' o proprio cliente do pedido); muda so' onde a mercadoria desce. Como o
  // ponto nao tem documento e o grupo <entrega> exige CNPJ/CPF, vai o documento do
  // PROPRIO destinatario com o endereco do ponto — o caso "mesma empresa, outro
  // endereco de descarga" previsto no layout 4.0.
  // Tem precedencia sobre a rede de CNPJs: se o vendedor escolheu um ponto, foi
  // ali que ele combinou a entrega.
  const __ponto = await resolvePontoEntrega((item as any).deliveryPointId);
  if (__ponto) {
    console.log(`[NFE-PONTO] Pedido de "${item.customerName}" entrega no ponto "${__ponto.nome}" (${__ponto.cidade}/${__ponto.uf}); a nota continua no CNPJ do cliente.`);
  }

  let issuerName = '', issuerCnpj = '', issuerIe = '', issuerAddress = '', issuerUf = '', issuerCityCode = '', issuerCity = '', issuerPhone = '';

  if (item.omieInstanceId) {
    const instance = await storage.getOmieInstance(item.omieInstanceId);
    if (instance && INSTANCE_COMPANY_DATA[instance.name]) {
      const cd = INSTANCE_COMPANY_DATA[instance.name];
      issuerName = cd.name;
      issuerCnpj = cd.cnpj;
      issuerIe = cd.ie;
      issuerAddress = cd.address;
      issuerUf = cd.uf;
      issuerCityCode = cd.cityCode;
      issuerCity = cd.city;
      issuerPhone = cd.phone;
    }
  }

  if (!issuerName) {
    const cd = INSTANCE_COMPANY_DATA['GYN'];
    issuerName = cd.name;
    issuerCnpj = cd.cnpj;
    issuerIe = cd.ie;
    issuerAddress = cd.address;
    issuerUf = cd.uf;
    issuerCityCode = cd.cityCode;
    issuerCity = cd.city;
    issuerPhone = cd.phone;
  }

  const customerUf = customer?.state || 'GO';
  const isWithinState = issuerUf === customerUf;
  const operationType = item.operationType || 'venda';

  // Venda padrão 5101/6101 (set/2026). EXCEÇÃO: Puro Serviços (SERV) revende
  // mercadoria adquirida da GYN → 5102/6102 (Flavio 30/nov/2026).
  const _isServIssuer = String(issuerCnpj || '').replace(/\D/g, '') === '52921727000105';
  let cfop = _isServIssuer ? (isWithinState ? '5102' : '6102') : (isWithinState ? '5101' : '6101');
  let natureOfOperation = _isServIssuer ? 'Venda de mercadoria adquirida de terceiros' : 'Venda de mercadoria';
  let fiscalScenarioId: string | null = null;
  if (operationType === 'bonificacao') {
    cfop = isWithinState ? '5910' : '6910';
    natureOfOperation = 'Bonificação';
  } else if (operationType === 'troca') {
    cfop = isWithinState ? '5949' : '6949';
    natureOfOperation = 'Troca de mercadoria';
  } else if (operationType === 'amostra') {
    cfop = isWithinState ? '5911' : '6911';
    natureOfOperation = 'Amostra grátis';
  } else if (operationType === 'transferencia' && await isTransferenciaIntercompany(item, issuerCnpj)) {
    // Transferência para OUTRA EMPRESA do grupo (ex.: GYN -> SERV / Puro Serviços,
    // CNPJ raiz diferente): fiscalmente é VENDA (CFOP 5101/6101), precificada a
    // CMV pelo pedido de transferência. A natureza carrega "transferência" de
    // propósito: faturamento-oficial.ts (DRE/Painel) exclui naturezas com
    // TRANSFER, então essa venda intercompany não vira receita nem demanda no
    // Integra, e o estoque espelho entra no destino pelo mesmo caminho da
    // transferência entre filiais (mirrorTransferToDestination). Flavio 04/out/2026.
    natureOfOperation = 'Venda de mercadoria - transferencia entre empresas do grupo';
    // Flavio 01/dez/2026: venda GYN -> Puro Serviços sai em 5102/6102.
    cfop = isWithinState ? '5102' : '6102';
  } else if (operationType === 'transferencia') {
    // Transferência entre filiais: usa o CENÁRIO FISCAL de transferência
    // (CFOP/CST/natureza configurados em Cenários Fiscais), preferindo o cenário
    // da instância emitente. A NF é criada como rascunho para conferência antes de emitir.
    // Flavio 19/out/2026: o cenário é escolhido pela DIREÇÃO REAL da operação
    // (dentro de GO = 5151; GO -> DF/BSB = 6409). Antes caía em "qualquer cenário
    // de transferência" — só existia o do BSB (6409) e a nota IND -> GYN saía 5409.
    const _escolha = escolherCenarioTransferencia(
      await storage.getFiscalScenarios().catch(() => [] as any[]),
      isWithinState,
    );
    cfop = _escolha.cfop;
    natureOfOperation = _escolha.natureOfOperation;
    fiscalScenarioId = _escolha.fiscalScenarioId;
  }

  // BSB (CNPJ 28295493000315, filial DF, Simples Nacional sob ST): a VENDA
  // onerosa sai como contribuinte SUBSTITUIDO - CFOP 5405 (interno DF) / 6404
  // (interestadual) e CSOSN 500 (ICMS-ST ja recolhido). Espelha a regra de
  // bsbStSaleOverride() do sefaz-service para o registro salvo + DANFE nascerem
  // iguais ao XML. So afeta a venda padrao (5101/6101); bonificacao/amostra/
  // troca/transferencia mantem o CFOP proprio.
  const _isBsbIssuer = String(issuerCnpj || '').replace(/\D/g, '') === '28295493000315';
  if (_isBsbIssuer && /^[56]10[12]$/.test(cfop)) {
    cfop = isWithinState ? '5405' : '6404';
  }

  const totalValue = item.saleValue ? parseFloat(item.saleValue) : 0;

  // [DESCONTO NA NF] O saleValue do card ja vem LIQUIDO (desconto abatido), mas os itens
  // (products[].totalPrice) sao BRUTOS. Gravar totalProducts = saleValue fazia o <ICMSTot>/vProd
  // do XML ficar diferente do somatorio de <det>/<prod>/<vProd> -> SEFAZ rejeita
  // "Total do Produto / Servico difere do somatorio dos itens" (531) sempre que ha desconto.
  // Correto: totalProducts = BRUTO, totalDiscount = diferenca, totalInvoice = LIQUIDO (vNF),
  // e o desconto rateado por item (vDesc de cada det) para fechar tambem a validacao 533.
  const _prodsForTotals = (item.products as Array<{ totalPrice: number }> | null) || [];
  const grossProducts = _prodsForTotals.reduce((s, p) => s + (parseFloat(String(p?.totalPrice ?? 0)) || 0), 0);
  // [FRETE NA NF] (nov/2026) Taxa de entrega da loja: o saleValue ja inclui o frete. Ele sai
  // como vFrete (rateado nos itens) e o desconto e calculado sobre o valor SO dos produtos:
  // vNF = vProd - vDesc + vFrete = saleValue.
  let freightTotal = 0;
  try { const { freteDoPedido } = await import('./taxa-entrega'); freightTotal = await freteDoPedido(item.salesCardId); } catch {}
  if (!(freightTotal > 0) || freightTotal >= totalValue) freightTotal = 0;
  const _liquidoProdutos = +(totalValue - freightTotal).toFixed(2);
  // Se nao ha itens (ou o bruto nao supera o liquido) mantem o comportamento antigo: sem desconto.
  const hasGross = grossProducts > 0 && grossProducts >= _liquidoProdutos;
  const productsTotal = hasGross ? +grossProducts.toFixed(2) : _liquidoProdutos;
  const discountTotal = hasGross ? +(grossProducts - _liquidoProdutos).toFixed(2) : 0;
  if (discountTotal > 0) {
    console.log(`[NFE-DESC] Pedido ${item.orderNumber || item.salesCardId}: bruto ${productsTotal.toFixed(2)} - desconto ${discountTotal.toFixed(2)} = liquido ${totalValue.toFixed(2)}`);
  }

  // Ambiente de emissao POR CNPJ EMITENTE (system_settings fiscal_env_<instanceId>).
  // ANTES estava fixo 'homologacao' -> NF do pipeline saia SEM VALOR FISCAL mesmo com o CNPJ em producao.
  // Resolve a instancia pelo omieInstanceId do item ou, se vazio, pelo CNPJ do emitente
  // (quando o cliente nao tem instancia, o emitente cai no fallback GYN). Default homologacao.
  let invEnv: 'homologacao' | 'producao' = 'homologacao';
  try {
    const __settings = await storage.getSystemSettings();
    const __instances = await storage.getOmieInstances();
    const __issuerDigits = String(issuerCnpj || '').replace(/\D/g, '');
    let __inst: any = item.omieInstanceId ? __instances.find((i: any) => i.id === item.omieInstanceId) : null;
    if (!__inst) __inst = __instances.find((i: any) => String(i.cnpj || '').replace(/\D/g, '') === __issuerDigits);
    const __v = __inst ? (__settings || []).find((x: any) => x.key === 'fiscal_env_' + __inst.id)?.value : null;
    if (__v && String(__v).replace(/\"/g, '') === 'producao') invEnv = 'producao';
  } catch {}

  // ── MODELO DO DOCUMENTO: venda de balcao e NFC-e (65), nao NF-e (55) ────────
  //
  // A venda da maquininha nasce para o CONSUMIDOR BALCAO, um cliente sintetico
  // que por definicao NAO tem CPF — no balcao ninguem pede documento de quem
  // compra um suco. NF-e modelo 55 exige destinatario identificado, entao toda
  // venda de balcao parava em MISSING_CUSTOMER_DOC (422) na hora de emitir.
  // Documento de venda presencial a consumidor final e NFC-e: dispensa o CPF
  // (consumidor nao identificado), nao leva enderDest e imprime com QR Code.
  //
  // SERIE PROPRIA (65). A numeracao aqui e MAX(invoice_number) por (CNPJ, serie).
  // Se a NFC-e usasse a serie 1 da NF-e, os dois documentos disputariam a mesma
  // sequencia — cada modelo tem a sua na SEFAZ, e misturar geraria buraco de
  // numeracao dos dois lados. Serie separada resolve sem tocar na numeracao da
  // NF-e, que continua exatamente como esta.
  let modeloDoc = '55';
  let serieDoc = '1';
  try {
    if (item.salesCardId) {
      const _sc: any = await db.execute(sql`SELECT source FROM sales_cards WHERE id = ${item.salesCardId} LIMIT 1`);
      const _src = String(((_sc.rows || _sc) as any[])[0]?.source || '').toLowerCase();
      if (_src === 'balcao') { modeloDoc = '65'; serieDoc = '65'; }
    }
  } catch (e: any) {
    // Sem conseguir ler a origem, mantem 55: emitir NF-e a mais e recuperavel;
    // emitir NFC-e por engano para um cliente identificado, nao.
    console.warn('[NFE] falha ao resolver a origem do card (segue como modelo 55):', e?.message);
  }

  // ── Documento e CEP do destinatario: o CADASTRO e a fonte de verdade ────────
  // ANTES o documento saia de `item.customerDocument || customer?.cnpj || ...`,
  // dando prioridade a COPIA CONGELADA do card. Copia errada (ZOI: 15 digitos) ou
  // vazia fazia a nota nascer ruim, e corrigir o cadastro depois nao adiantava:
  // a nota ja tinha a copia. Agora o cadastro valido vence sempre.
  // Com rede, a copia congelada do card e' o documento do LOCAL DE ENTREGA — nunca
  // pode servir de fallback para o destinatario.
  const __docFiscal = escolherDocumentoFiscal(
    (__cliFiscal as any)?.cnpj || (__cliFiscal as any)?.cpf || '',
    __destino ? '' : (item.customerDocument || '')
  );
  if (!__docFiscal) {
    console.warn(`[NFE] ⚠️ Cliente "${item.customerName}" sem CPF/CNPJ valido (nem no cadastro, nem no card).`);
  }

  // CEP ausente no cadastro faz a NF-e sair com "00000000" e a SEFAZ rejeita.
  // Herdamos o CEP da ultima NF-e AUTORIZADA do mesmo cliente: ela ja passou pela
  // SEFAZ, entao aquele CEP e comprovadamente aceito.
  let __cepFiscal = String((__cliFiscal as any)?.zipCode || '').replace(/\D/g, '');
  const __cepClienteId = __destino ? __destino.destinatario.id : item.customerId;
  if (__cepFiscal.length !== 8 && __cepClienteId) {
    try {
      const __r: any = await db.execute(sql`
        SELECT regexp_replace(COALESCE(customer_cep, ''), '[^0-9]', '', 'g') AS cep
          FROM fiscal_invoices
         WHERE customer_id = ${__cepClienteId}
           AND status = 'authorized'
           AND length(regexp_replace(COALESCE(customer_cep, ''), '[^0-9]', '', 'g')) = 8
         ORDER BY created_at DESC
         LIMIT 1`);
      const __cepAnterior = String(__r?.rows?.[0]?.cep || '');
      if (__cepAnterior.length === 8) {
        __cepFiscal = __cepAnterior;
        console.log(`[NFE] 🔧 CEP herdado da ultima NF-e autorizada do cliente ${__cepClienteId}: ${__cepFiscal}`);
      }
    } catch (e: any) {
      console.warn('[NFE] falha ao herdar CEP de NF-e anterior:', e?.message);
    }
  }

  const invoice = await storage.createFiscalInvoiceAtomic({
    series: serieDoc,
    status: 'draft',
    operationType: 'saida',
    issuerName,
    issuerCnpj,
    issuerIe,
    issuerAddress,
    issuerUf,
    issuerCityCode,
    issuerCity,
    issuerPhone,
    customerId: (__destino ? __destino.destinatario.id : item.customerId) || null,
    customerName: (__destino ? __destino.destinatario.nome : item.customerName) || '',
    customerCnpjCpf: __docFiscal,
    customerIe: (__cliFiscal as any)?.stateRegistration || (__cliFiscal as any)?.state_registration || (__cliFiscal as any)?.ie || '',
    customerAddress: __cliFiscal?.address || '',
    customerBairro: __cliFiscal?.neighborhood || '',
    customerCep: __cepFiscal,
    customerCity: __cliFiscal?.city || '',
    customerUf: __cliFiscal?.state || '',
    customerPhone: __cliFiscal?.phone || '',
    // LOCAL DE ENTREGA — so' existe no caso de rede; nota comum grava tudo NULL e
    // o XML sai sem o grupo <entrega>, identico ao de hoje.
    // Ponto sem CNPJ vence a rede de CNPJs: o vendedor combinou a entrega ali.
    // Sem documento proprio, o <entrega> leva o CNPJ do proprio destinatario.
    deliveryCustomerId: __ponto ? null : (__destino ? __destino.entrega.id : null),
    deliveryName: __ponto ? __ponto.nome : (__destino ? __destino.entrega.nome : null),
    deliveryCnpjCpf: __ponto ? __docFiscal : (__destino ? __destino.entrega.doc : null),
    deliveryIe: __ponto ? null : (__destino ? (__destino.entrega.ie || null) : null),
    deliveryAddress: __ponto
      ? [__ponto.endereco, __ponto.complemento].filter(Boolean).join(' - ')
      : (__destino ? __destino.entrega.endereco : null),
    deliveryNumber: __ponto ? (__ponto.numero || null) : null, // sem numero, e' extraido do endereco no XML
    deliveryBairro: __ponto ? __ponto.bairro : (__destino ? __destino.entrega.bairro : null),
    deliveryCep: __ponto
      ? String(__ponto.cep || '').replace(/\D/g, '')
      : (__destino ? String(__destino.entrega.cep || '').replace(/\D/g, '') : null),
    deliveryCity: __ponto ? __ponto.cidade : (__destino ? __destino.entrega.cidade : null),
    deliveryCityCode: null, // resolvido pela UF+cidade na montagem do XML
    deliveryUf: __ponto ? __ponto.uf : (__destino ? __destino.entrega.uf : null),
    deliveryPhone: __ponto ? (__ponto.telefone || null) : (__destino ? __destino.entrega.telefone : null),
    natureOfOperation,
    cfop,
    fiscalScenarioId,
    totalProducts: productsTotal.toFixed(2),
    totalDiscount: discountTotal.toFixed(2),
    totalFreight: freightTotal.toFixed(2),
    totalInvoice: totalValue.toFixed(2),
    // Forma de pagamento EFETIVA (cadastro do cliente sobrepoe a venda) — a mesma dos titulos/boleto.
    // EXCECAO (25/ago/2026): pedido PRE-PAGO na loja (hotsite/Google Pay/link/maquininha) ja esta
    // quitado. A condicao cadastrada do cliente (ex.: boleto 7 dias) NAO pode valer aqui: faria a
    // NF-e sair com tPag=15 e bloco <cobr>/<dup> de um titulo que nasce baixado — a SEFAZ rejeita
    // ("Dados de cobranca nao devem ser informadas para pagamento a vista"). Ver getHotsitePaidMethod.
    paymentMethod: (await (async () => {
      const pago = await getHotsitePaidMethod(item.salesCardId);
      // Debito e credito eram achatados em 'cartao' (tPag 03). Num documento
      // fiscal isso e informacao errada, e a NFC-e do balcao sabe a diferenca:
      // a maquininha devolve a forma real. Preserva o que veio quando o mapa de
      // tPag ja o reconhece; o resto continua caindo em 'cartao'.
      if (pago) {
        if (pago === 'pix' || pago === 'cartao_debito' || pago === 'cartao_credito') return pago;
        return 'cartao';
      }
      return (await resolveCondicaoPagamento(item)).effForma || item.paymentMethod || 'a_vista';
    })()),
    salesCardId: item.salesCardId || null,
    notes: `Pedido pipeline interno - ${item.orderNumber || item.salesCardId}`,
    // INSTANTE -> UTC real. Era nowBrazil(), que gravava hora de parede de Brasilia
    // e fazia o dhEmi da NF-e sair 3h antes do real. Ver shared/tempo.ts.
    emissionDate: agora(),
    environment: invEnv,
    omieInstanceId: item.omieInstanceId || null,
    createdBy: user?.email || null,
  }, serieDoc, issuerCnpj);

  // invoice_model gravado por SQL cru: a coluna nasce por ensure no boot e nao
  // esta no schema Drizzle (ver server/ensure-nfce.ts). Se o UPDATE falhar, a
  // nota fica como 55 e o erro aparece no log — nunca uma NFC-e meio criada.
  if (modeloDoc !== '55') {
    try {
      await db.execute(sql`UPDATE fiscal_invoices SET invoice_model = ${modeloDoc} WHERE id = ${invoice.id}`);
      console.log(`🧾 [NFE] ${invoice.id} nasce como NFC-e (modelo 65, serie ${serieDoc}, n. ${invoice.invoiceNumber}) — venda de balcao.`);
    } catch (e: any) {
      console.error('❌ [NFE] nao foi possivel marcar a nota como NFC-e:', e?.message || e);
    }
  }

  // CSOSN do cliente (Simples): padrao '102'; '101' se marcado no cadastro. pCredSN (p/ 101) vem de system_settings 'fiscal_pcredsn'.
  // BSB sob ST -> CSOSN 500 (ICMS cobrado anteriormente por ST); demais
  // instancias seguem o padrao Simples: '102' (ou '101' com credito).
  const custCsosn = _isBsbIssuer ? '500' : (((customer as any)?.icmsCsosn === '101') ? '101' : '102');
  let custPcred = '0';
  if (custCsosn === '101') {
    try {
      const settings = await storage.getSystemSettings();
      const v = (settings || []).find((x: any) => x.key === 'fiscal_pcredsn')?.value;
      if (v) custPcred = String(v).replace(/"/g, '');
    } catch {}
  }

  const products = item.products as Array<{ id?: string; name: string; quantity: number; unitPrice: number; totalPrice: number }> | null;
  // [DESCONTO NA NF] rateio proporcional do desconto entre os itens; o residuo de centavos vai
  // no ultimo item para que a soma dos vDesc feche exatamente com o vDesc do <ICMSTot>.
  let _descAcum = 0;
  const __lotesDasLinhas = distribuirLotes(lotMap, (products || []) as any[]);
  // NF-e INCOMPLETA (22/out/2026): as linhas sao montadas em memoria e gravadas num
  // UNICO INSERT no fim — ou entram todas, ou nenhuma. Antes cada linha era um insert
  // separado e uma queda no meio deixava a nota com parte dos itens (rejeicao 564).
  const __linhasNf: any[] = [];
  // [FRETE NA NF] rateio do frete pelo valor de cada item (soma = vFrete do total).
  let __fretePorItem: number[] = [];
  if (freightTotal > 0 && products && products.length > 0) {
    const { ratear } = await import('./taxa-entrega');
    __fretePorItem = ratear(freightTotal, products.map((p: any) => parseFloat(String(p?.totalPrice ?? 0)) || 0));
  }
  if (products && products.length > 0) {
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      let itemDiscount = 0;
      if (discountTotal > 0) {
        itemDiscount = (i === products.length - 1)
          ? +(discountTotal - _descAcum).toFixed(2)
          : +(discountTotal * ((parseFloat(String(p.totalPrice ?? 0)) || 0) / grossProducts)).toFixed(2);
        if (itemDiscount < 0) itemDiscount = 0;
        _descAcum = +(_descAcum + itemDiscount).toFixed(2);
      }
      let productCode = `PROD-${i + 1}`;
      let itemNcm = NCM_SUCO_MISTO;
      // Pedido do hotsite/PDV grava o produto em `productId`: sem isto o item saia
      // sem vinculo com o produto e com codigo "PROD-n" (NFs 107277, 107362...).
      const __pid: string | null = (p as any).id || (p as any).productId || null;
      if (__pid) {
        const productData = await storage.getProduct(__pid);
        if (productData) {
          productCode = (productData as any).omieCode || (productData as any).omieCodigo || `PROD-${i + 1}`;
          itemNcm = ncmDoProduto((productData as any).ncm);
        }
      }
      // LOTE NA NF: cada produto sai com o(s) lote(s) EM USO de onde a baixa saiu
      // (e a quantidade de cada um quando foi mais de um). O sefaz-service leva o
      // lot_number do item para o infAdProd da NF-e e a DANFE imprime.
      let productName = p.name;
      const lotesDoItem = __lotesDasLinhas[i] || [];
      const lotTxt = textoLotes(lotesDoItem);
      if (lotTxt) productName = `${p.name} - ${lotTxt}`;
      __linhasNf.push({
        invoiceId: invoice.id,
        itemNumber: i + 1,
        productName,
        productCode,
        productId: __pid,
        lotNumber: lotTxt ? lotTxt.replace(/^Lote:\s*/, '').slice(0, 250) : null,
        lotId: lotesDoItem.length === 1 ? lotesDoItem[0].lotId : null,
        ncm: itemNcm,
        cfop,
        unit: 'UN',
        quantity: p.quantity.toString(),
        unitPrice: p.unitPrice.toString(),
        totalPrice: p.totalPrice.toString(),
        discount: itemDiscount.toFixed(2),
        ...(__fretePorItem[i] > 0 ? { valorFrete: __fretePorItem[i].toFixed(2) } : {}),
        csosn: custCsosn,
        aliqIcms: custPcred,
      });
    }
  }
  if (__linhasNf.length) {
    try {
      await db.insert(fiscalInvoiceItems).values(__linhasNf);
    } catch (e: any) {
      // Nota sem itens nao pode ficar para tras como rascunho valido: registra o erro
      // na nota (o Re-tentar remonta os itens a partir do pedido) e propaga.
      console.error(`❌ [NFE] falha ao gravar os itens da NF ${invoice.invoiceNumber}:`, e?.message || e);
      try {
        await storage.createFiscalInvoiceEvent({
          invoiceId: invoice.id, eventType: 'erro', status: 'error',
          description: `Falha ao gravar os itens da NF-e: ${String(e?.message || e).slice(0, 300)}`,
          createdBy: user?.email || null,
        });
      } catch {}
      throw e;
    }
  }

  await storage.createFiscalInvoiceEvent({
    invoiceId: invoice.id,
    eventType: 'criacao',
    status: 'success',
    description: `NF-e #${invoice.invoiceNumber} criada automaticamente via pipeline de faturamento interno`,
    createdBy: user?.email || null,
  });

  // AUTO-EMISSAO: transmite a NF-e para a SEFAZ (autoriza) logo apos criar o rascunho.
  // Sem isto a NF fica em 'draft' (Rascunho) e NAO tem valor fiscal. Robusto: falha nao bloqueia
  // o faturamento (a NF fica em rascunho e pode ser transmitida manualmente pelo botao Transmitir).
  if (!opts?.skipEmit) await transmitirNfeAuto(invoice, invEnv);

  // O modelo viaja junto para quem rotula o pedido no pipeline. Sem isto a NFC-e
  // n. 1 apareceria como "NF-1" ao lado das NF-e da serie 1 — dois documentos
  // diferentes com o mesmo rotulo e numeracoes independentes, exatamente o tipo de
  // ambiguidade que faz alguem procurar a nota errada numa conferencia.
  return Object.assign(invoice as any, { invoiceModel: modeloDoc });
}

// Transmite a NF-e a SEFAZ (auto-emissao). Separado de createInvoiceFromPipelineItem para
// que o faturamento possa criar os TITULOS antes de transmitir: o <cobr> (fatura/duplicatas)
// da NF e espelhado nos titulos (ver loadDuplicatasDaNf em sefaz-service). Falha nao bloqueia
// o faturamento (a NF fica em rascunho e pode ser transmitida pelo botao Transmitir).
/**
 * VENDA DE BALCAO TERMINA NA AUTORIZACAO DA NFC-e.
 *
 * O pipeline foi desenhado para venda com ENTREGA: fatura, imprime, separa, sobe
 * na rota, entrega. A venda de balcao nao tem nada disso — o cliente pagou na
 * maquininha e saiu da loja com o suco na mao. Deixar o card parado em "Faturado"
 * criaria uma fila de pedidos que ninguem vai entregar, e o operador teria que
 * arrastar cada um a mao ate "Entregue" — trabalho manual para registrar algo que
 * ja aconteceu antes mesmo de a nota existir.
 *
 * Entao, assim que a NFC-e e AUTORIZADA, o card vai direto para "Entregue" e o
 * sales_card vira 'completed'.
 *
 * SO APOS A AUTORIZACAO, nunca antes: enquanto a SEFAZ nao respondeu, a venda nao
 * tem documento fiscal e precisa continuar visivel para quem cuida do faturamento.
 * Um card em "Entregue" com a nota rejeitada seria uma venda esquecida sem nota.
 *
 * SO PARA BALCAO (source = 'balcao'). Venda de rota autorizada continua seguindo o
 * caminho inteiro — la a entrega e um evento futuro e real, que alguem precisa
 * confirmar.
 *
 * Idempotente e nunca lanca: e um passo de conveniencia depois do ato que importa
 * (a nota autorizada). Se falhar, o card fica em Faturado e alguem move a mao —
 * chato, mas nao perde nem dinheiro nem documento.
 */
/**
 * FATURA A VENDA DE BALCAO NA HORA, ENQUANTO O CLIENTE AINDA ESTA NO CAIXA.
 *
 * Venda presencial exige documento fiscal ENTREGUE ao consumidor no ato. Nao da
 * para o cliente sair da loja e a nota ser emitida horas depois, quando alguem
 * lembrar de clicar em Faturar — e era isso que acontecia: a venda esperava a
 * rede de seguranca (reconcilePendingOrders) coloca-la no pipeline, e a NFC-e so
 * saia por acao humana.
 *
 * Este e o mesmo caminho de faturamento de sempre, apenas disparado sozinho:
 * pipeline -> baixa de estoque -> NFC-e -> titulo (ja quitado) -> transmissao.
 * Nao existe um segundo caminho de faturamento no sistema, e nao e aqui que ele
 * vai nascer.
 *
 * NUNCA LANCA. O dinheiro JA entrou na maquininha antes desta funcao rodar. Se
 * qualquer etapa falhar, a venda continua registrada e paga, e o pedido fica no
 * pipeline para tratamento humano — o pior desfecho aceitavel e "nota atrasada",
 * jamais "venda perdida".
 *
 * Devolve o que a maquininha precisa para imprimir o DANFE NFC-e, ou null quando
 * a nota nao chegou a ser autorizada.
 */
export async function faturarVendaBalcao(salesCardId: string, quem = 'balcao (maquininha)'): Promise<any | null> {
  try {
    const card: any = await storage.getSalesCard(salesCardId);
    if (!card) return null;

    // 1) Coloca no pipeline. skipDebtCheck porque o CONSUMIDOR BALCAO nunca tem
    //    debito (e um cliente sintetico) e a venda ja esta paga — nao ha o que
    //    bloquear. skipHistoryGuard porque a trava de 48h existe contra
    //    reimportacao de historico do Omie, e esta venda acabou de acontecer.
    let item: any = null;
    const existente: any = await db.execute(sql`SELECT id FROM billing_pipeline WHERE sales_card_id = ${salesCardId} LIMIT 1`);
    const linha = ((existente.rows || existente) as any[])[0];
    if (linha) {
      item = await storage.getBillingPipelineItem(String(linha.id));
    } else {
      item = await autoSendToBillingPipeline(
        { ...card, status: 'completed', completedDate: card.completedDate || card.createdAt || new Date() },
        quem,
        { skipDebtCheck: true, skipHistoryGuard: true },
      );
    }
    if (!item) {
      console.warn(`[BALCAO] venda ${salesCardId} nao entrou no pipeline; NFC-e nao emitida.`);
      return null;
    }
    if (String(item.stage) === 'faturado' || String(item.stage) === 'entregue') {
      return await danfeNfceDoCard(salesCardId); // idempotente: ja faturado
    }

    // 1b) GYN. A NFC-e sai pelo CNPJ da GYN (CSC/serie 65) e o estoque
    //     baixado tambem e o da GYN — ver instanciaDeEstoque().
    //     O CONSUMIDOR BALCAO e sintetico e nao tem instancia, entao o item
    //     nascia sem omieInstanceId e deductStockForBilling pulava a baixa
    //     inteira ("sem omieInstanceId"). Alem disso o card do PDV grava o
    //     produto em `productId`, e a baixa/NF leem `id`. Fixa as duas coisas
    //     no item do pipeline ANTES do claim, para baixa, emitente e ambiente
    //     fiscal sairem todos da GYN (o emitente ja caia no fallback GYN).
    try {
      const gyn: any = (await storage.getOmieInstances()).find((i: any) => String(i?.name || '').toUpperCase().trim() === 'GYN');
      const prods = Array.isArray(item.products) ? item.products : [];
      const prodsNorm = prods.map((p: any) => (p && !p.id && p.productId ? { ...p, id: p.productId } : p));
      const precisaProd = prodsNorm.some((p: any, i: number) => p !== prods[i]);
      const precisaInst = !!gyn && item.omieInstanceId !== gyn.id;
      if (precisaInst || precisaProd) {
        const patch: any = {};
        if (precisaInst) { patch.omieInstanceId = gyn.id; patch.omieInstanceName = gyn.displayName || 'GYN'; }
        if (precisaProd) patch.products = prodsNorm;
        await storage.updateBillingPipelineItem(item.id, patch);
        item = { ...item, ...patch };
      }
      if (!gyn) console.warn('[BALCAO] instancia GYN nao encontrada; baixa de estoque pode nao ocorrer.');
    } catch (e: any) {
      console.warn('[BALCAO] nao foi possivel fixar a instancia GYN (segue):', e?.message);
    }

    // 1c) ESTOQUE EM USO — mesma regra de todo faturamento: sem saldo em lote em
    //     uso na GYN para todos os itens, a NFC-e NAO sai. A venda continua paga e
    //     registrada; o pedido fica no pipeline (a faturar) e e faturado pela tela
    //     assim que o estoque em uso for corrigido.
    const stockCheckBalcao = await validateStockForBilling(item);
    if (!stockCheckBalcao.valid) {
      console.warn(`🚫 [BALCAO] NFC-e da venda ${salesCardId} bloqueada — estoque em uso insuficiente: ${stockCheckBalcao.details.replace(/\n/g, ' ')}`);
      await registrarBloqueioEstoqueNoPedido(item, stockCheckBalcao.details, 'NFC-e do balcão não emitida');
      return null;
    }

    // 2) Claim atomico — mesma trava do faturamento manual. Duas chamadas
    //    concorrentes (reenvio do app, dedo duplo) nao emitem duas notas.
    const claim: any = await db.execute(sql`UPDATE billing_pipeline SET stage = 'faturado', updated_at = now()
      WHERE id = ${item.id} AND stage <> 'faturado' AND stage <> 'entregue'`);
    if (((claim?.rowCount ?? claim?.rowsAffected ?? 0) as number) !== 1) {
      return await danfeNfceDoCard(salesCardId);
    }

    let lotMap: MapaLotes = {};
    try { lotMap = await deductStockForBilling(item, { email: quem }); }
    catch (e: any) {
      // tudo-ou-nada: nada baixou. Devolve o card e nao emite a NFC-e.
      await db.execute(sql`UPDATE billing_pipeline SET stage = ${item.stage}::billing_pipeline_stage, updated_at = now() WHERE id = ${item.id}`);
      console.warn(`🚫 [BALCAO] baixa de estoque recusada — NFC-e da venda ${salesCardId} nao emitida:`, e?.message);
      if (ehBloqueioEstoque(e)) await registrarBloqueioEstoqueNoPedido(item, e.details || e.message, 'NFC-e do balcão não emitida');
      return null;
    }

    // No-op para venda de balcao (so age em operationType='transferencia'), mas fica
    // aqui para a regra valer sem excecao: toda baixa de estoque tem o seu espelho.
    try { await mirrorTransferToDestination(item, { email: quem }); }
    catch (e: any) { console.warn('[BALCAO] entrada espelho falhou (segue):', e?.message); }

    let invoiceDraft: any = null;
    try {
      // skipEmit: a nota nasce em rascunho, o titulo e criado e SO ENTAO ela e
      // transmitida — mesma ordem do faturamento manual.
      invoiceDraft = await createInvoiceFromPipelineItem(item, { email: quem }, lotMap, { skipEmit: true });
    } catch (e: any) {
      console.error('[BALCAO] nao foi possivel criar a NFC-e:', e?.message || e);
    }

    try { await createReceivableFromPipelineItem(item, invoiceDraft?.id || null, { email: quem }); }
    catch (e: any) { console.warn('[BALCAO] titulo do financeiro falhou (segue):', e?.message); }

    let concluido = false;
    if (invoiceDraft) concluido = (await transmitirNfeAuto(invoiceDraft)).balcaoConcluido;

    const rotulo = invoiceDraft
      ? `${invoiceDraft.invoiceModel === '65' ? 'NFC-' : 'NF-'}${invoiceDraft.invoiceNumber}`
      : null;
    const historico = Array.isArray(item.stageHistory) ? [...item.stageHistory] : [];
    historico.push({ stage: 'faturado', changedAt: paredeBR(agora()), changedBy: quem });
    if (concluido) historico.push({ stage: 'entregue', changedAt: paredeBR(agora()), changedBy: 'nfce-balcao' });
    await storage.updateBillingPipelineItem(item.id, {
      stage: concluido ? 'entregue' : 'faturado',
      stageHistory: historico,
      ...(rotulo ? { invoiceNumber: rotulo } : {}),
    } as any);

    return await danfeNfceDoCard(salesCardId);
  } catch (e: any) {
    console.error('[BALCAO] faturamento automatico falhou (venda segue paga e registrada):', e?.message || e);
    return null;
  }
}

/**
 * Dados do DANFE NFC-e para a maquininha imprimir.
 *
 * O QR Code e a URL de consulta NAO tem coluna propria: eles ja vem prontos e
 * ASSINADOS dentro do XML autorizado, no grupo infNFeSupl. Extrair de la e a
 * unica fonte que nao pode divergir do que a SEFAZ recebeu — copiar para uma
 * coluna criaria um segundo lugar onde o QR pode estar errado, e um QR errado no
 * cupom e um documento que o consumidor nao consegue consultar.
 *
 * Devolve null enquanto a nota nao estiver autorizada: sem autorizacao nao ha
 * DANFE, e imprimir um cupom com chave de nota rejeitada seria pior que nao
 * imprimir nada.
 */
export async function danfeNfceDoCard(salesCardId: string): Promise<any | null> {
  try {
    const r: any = await db.execute(sql`
      SELECT invoice_number, series, access_key, protocol_number, authorization_date,
             emission_date, xml_autorizacao, total_invoice, issuer_name, issuer_cnpj,
             issuer_address, issuer_city, issuer_uf
        FROM fiscal_invoices
       WHERE sales_card_id = ${salesCardId} AND status = 'authorized'
         AND COALESCE(invoice_model, '55') = '65'
       ORDER BY created_at DESC LIMIT 1`);
    const nf = ((r.rows || r) as any[])[0];
    if (!nf) return null;

    const xml = String(nf.xml_autorizacao || '');
    const qr = /<qrCode>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/qrCode>/.exec(xml);
    const url = /<urlChave>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/urlChave>/.exec(xml);

    return {
      numero: nf.invoice_number,
      serie: nf.series,
      chave: String(nf.access_key || ''),
      protocolo: String(nf.protocol_number || ''),
      autorizadaEm: nf.authorization_date,
      emitidaEm: nf.emission_date,
      total: nf.total_invoice,
      qrCode: qr ? qr[1].trim() : null,
      urlConsulta: url ? url[1].trim() : null,
      emitente: {
        nome: nf.issuer_name,
        cnpj: nf.issuer_cnpj,
        endereco: nf.issuer_address,
        cidade: nf.issuer_city,
        uf: nf.issuer_uf,
      },
    };
  } catch (e: any) {
    console.warn('[BALCAO] nao foi possivel montar o DANFE da NFC-e:', e?.message || e);
    return null;
  }
}

export async function concluirBalcaoAposAutorizacao(invoiceId: string): Promise<boolean> {
  try {
    const r: any = await db.execute(sql`
      SELECT bp.id AS pipeline_id, bp.stage, bp.stage_history, sc.id AS card_id, sc.source, sc.completed_date, sc.created_at
        FROM fiscal_invoices fi
        JOIN sales_cards sc ON sc.id = fi.sales_card_id
        JOIN billing_pipeline bp ON bp.sales_card_id = sc.id
       WHERE fi.id = ${invoiceId} AND fi.status = 'authorized'
       LIMIT 1`);
    const row = ((r.rows || r) as any[])[0];
    if (!row) return false;
    if (String(row.source || '').toLowerCase() !== 'balcao') return false;
    if (String(row.stage) === 'entregue') return true; // ja concluido

    let historico: any[] = [];
    try {
      historico = Array.isArray(row.stage_history) ? row.stage_history
        : JSON.parse(String(row.stage_history || '[]'));
    } catch { historico = []; }
    historico.push({ stage: 'entregue', changedAt: paredeBR(agora()), changedBy: 'nfce-balcao' });

    await db.execute(sql`UPDATE billing_pipeline
        SET stage = 'entregue', stage_history = ${JSON.stringify(historico)}::jsonb, updated_at = now()
      WHERE id = ${row.pipeline_id}`);

    // A data de conclusao e a da VENDA, nao a de agora: o card ja existia e o
    // dinheiro entrou quando o cliente passou o cartao. Datar com "agora" jogaria
    // a venda para o dia da emissao nos relatorios.
    const concluidoEm = row.completed_date || row.created_at || new Date();
    await db.execute(sql`UPDATE sales_cards
        SET status = 'completed', completed_date = ${concluidoEm}, updated_at = now()
      WHERE id = ${row.card_id} AND status <> 'cancelled'`);

    console.log(`🧾 [BALCAO] NFC-e autorizada — card ${row.card_id} concluido (${row.stage} → entregue).`);
    return true;
  } catch (e: any) {
    console.warn('[BALCAO] nao foi possivel concluir o card apos a NFC-e (fica em Faturado):', e?.message || e);
    return false;
  }
}

export async function transmitirNfeAuto(invoice: any, invEnv?: string): Promise<{ autorizada: boolean; balcaoConcluido: boolean }> {
  try {
    const { sefazService } = await import('./sefaz-service.js');
    const emitRes = await sefazService.emitNfe(invoice.id);
    if (emitRes?.success) {
      console.log(`[NFE-AUTO] NF-e #${invoice.invoiceNumber} AUTORIZADA automaticamente (${invEnv || invoice.environment || ''})`);
      return { autorizada: true, balcaoConcluido: await concluirBalcaoAposAutorizacao(invoice.id) };
    } else {
      console.warn(`[NFE-AUTO] NF-e #${invoice.invoiceNumber} nao autorizada (fica em rascunho): ${emitRes?.errorCode || ''} ${emitRes?.errorMessage || ''}`);
    }
  } catch (e: any) {
    console.warn(`[NFE-AUTO] erro ao transmitir NF-e #${invoice.invoiceNumber} (fica em rascunho):`, e?.message);
  }
  return { autorizada: false, balcaoConcluido: false };
}


// Hook boleto BB: gera boleto p/ um recebivel de faturamento.
// Gated por bbBoletoEnabled na conta financeira; default HOMOLOGACAO (BB_BOLETO_SANDBOX).
// Fire-and-forget: nunca lanca, nunca bloqueia o faturamento.
export async function generateBoletoForReceivable(receivable: any, item: any): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  try {
    // [22/out/2026] SERV (PURO SERVIÇOS, CNPJ ...0105) VOLTA a emitir boleto, pelo convenio/conta
    // do IND (mesmo fallback de GYN e BSB) — decisao do Flavio. O guard de 06/jul foi removido.
    // ---- TRAVA ANTI-COBRANCA DUPLA -------------------------------------
    // Se o titulo JA tem cobranca viva — boleto REGISTRADO/VENCIDO (no BB o
    // vencido segue pagavel ate a baixa) ou PIX ATIVA — nao gera outra. Sem
    // isto o pipeline e o garantir-cobranca criavam uma SEGUNDA cobranca para o
    // mesmo titulo e o cliente conseguia pagar as duas: foi assim que se
    // acumularam os casos limpos em 03/08, e 5 titulos ja tinham voltado a essa
    // situacao no dia seguinte.
    // Emissao MANUAL pela tela nao passa por aqui (e ato deliberado do operador,
    // e o boleto unificado ja cancela as cobrancas anteriores).
    try {
      const viva: any = await db.execute(sql`
        SELECT 1 FROM boleto_charges
         WHERE receivable_id = ${receivable.id} AND deleted_at IS NULL
           AND upper(COALESCE(status, '')) IN ('REGISTRADO', 'VENCIDO')
        UNION ALL
        SELECT 1 FROM pix_charges
         WHERE receivable_id = ${receivable.id} AND deleted_at IS NULL
           AND status::text = 'ATIVA'
        LIMIT 1`);
      if (((viva.rows || viva) as any[]).length) {
        console.log(`[COBRANCA] titulo ${receivable.id} ja tem cobranca viva - nao gera outra (anti-duplicidade)`);
        return { ok: false, skipped: true };
      }
    } catch (e: any) { /* na duvida NAO bloqueia a emissao: faltar cobranca e pior que checar */ }

    let accounts = await storage.getFinancialAccounts(item.omieInstanceId || undefined);
    let account = (accounts || []).find((a: any) => a.bbBoletoEnabled && a.bbConvenio);
    if (!account) {
      const all = await storage.getFinancialAccounts();
      account = (all || []).find((a: any) => a.bbBoletoEnabled && a.bbConvenio);
    }
    if (!account) return { ok: false, skipped: true }; // nenhuma conta com boleto BB habilitado -> no-op silencioso
    let customer: any = null;
    try { if (item.customerId) customer = await storage.getCustomer(item.customerId); } catch {}
    // Desconto de cobranca (%) do cadastro do cliente -> desconto ate o vencimento no boleto.
    // customers.collection_discount nao esta no schema drizzle; busca via SQL cru.
    let descontoPct = 0;
    try {
      const cid = receivable.customerId || item.customerId;
      if (cid) { const dq: any = await db.execute(sql`SELECT collection_discount FROM customers WHERE id = ${cid} LIMIT 1`); descontoPct = parseFloat(String((dq?.rows ?? dq ?? [])[0]?.collection_discount ?? '0')) || 0; }
    } catch {}
    // Desconto extra do PIPELINE ja abatido no titulo: o % do cadastro incide sobre o
    // valor cheio do pedido (saldo + abatimento), nao sobre o saldo ja reduzido.
    let descontoBase: number | undefined;
    try { descontoBase = await baseDescontoCadastro(receivable.id, parseFloat(receivable.amount), parseFloat(receivable.amountPaid || '0')); } catch {}
    // % do cadastro JA abatido no titulo (faturamento a partir de 13/out/2026): o boleto vai
    // pelo valor final, sem "desconto ate o vencimento" — senao o desconto sairia em dobro.
    try { if (await descontoCadastroJaAbatido(receivable.id)) { descontoPct = 0; descontoBase = undefined; } } catch {}
    const r = await registrarBoleto(account.id, {
      amount: parseFloat(receivable.amount),
      dueDate: receivable.dueDate ? new Date(receivable.dueDate) : new Date(Date.now() + 30 * 864e5),
      debtorName: receivable.customerName || customer?.name || 'Cliente',
      debtorDocument: receivable.customerDocument || customer?.cnpj || customer?.cpf || '',
      debtorAddress: customer?.address,
      debtorCity: customer?.city,
      debtorNeighborhood: customer?.neighborhood,
      debtorState: customer?.state,
      debtorZip: customer?.zipCode,
      receivableId: receivable.id,
      fiscalInvoiceId: receivable.fiscalInvoiceId,
      customerId: receivable.customerId,
      billingPipelineId: item.id,
      descontoPct,
      descontoBase,
    });
    if (r.success) console.log(`[BB-BOLETO] hook: boleto gerado p/ receivable ${receivable.id} (${r.sandbox ? 'homolog' : 'PRODUCAO'})`);
    else console.warn(`[BB-BOLETO] hook: nao gerou boleto (${r.error})`);
    return r.success ? { ok: true } : { ok: false, error: r.error };
  } catch (e: any) {
    console.warn('[BB-BOLETO] hook erro (ignorado):', e?.message);
    return { ok: false, error: e?.message || String(e) };
  }
}

// Hook PIX BB: gera cobranca PIX para um recebivel de faturamento (forma pix ou a vista).
// Gated por bbPixEnabled+pixKey na conta; fire-and-forget: nunca lanca, nunca bloqueia o faturamento.
export async function generatePixForReceivable(receivable: any, item: any): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  try {
    // [22/out/2026] SERV (PURO SERVIÇOS, CNPJ ...0105) VOLTA a emitir PIX, pelo convenio/conta
    // do IND (mesmo fallback de GYN e BSB) — decisao do Flavio. O guard de 06/jul foi removido.
    // ---- TRAVA ANTI-COBRANCA DUPLA -------------------------------------
    // Se o titulo JA tem cobranca viva — boleto REGISTRADO/VENCIDO (no BB o
    // vencido segue pagavel ate a baixa) ou PIX ATIVA — nao gera outra. Sem
    // isto o pipeline e o garantir-cobranca criavam uma SEGUNDA cobranca para o
    // mesmo titulo e o cliente conseguia pagar as duas: foi assim que se
    // acumularam os casos limpos em 03/08, e 5 titulos ja tinham voltado a essa
    // situacao no dia seguinte.
    // Emissao MANUAL pela tela nao passa por aqui (e ato deliberado do operador,
    // e o boleto unificado ja cancela as cobrancas anteriores).
    try {
      const viva: any = await db.execute(sql`
        SELECT 1 FROM boleto_charges
         WHERE receivable_id = ${receivable.id} AND deleted_at IS NULL
           AND upper(COALESCE(status, '')) IN ('REGISTRADO', 'VENCIDO')
        UNION ALL
        SELECT 1 FROM pix_charges
         WHERE receivable_id = ${receivable.id} AND deleted_at IS NULL
           AND status::text = 'ATIVA'
        LIMIT 1`);
      if (((viva.rows || viva) as any[]).length) {
        console.log(`[COBRANCA] titulo ${receivable.id} ja tem cobranca viva - nao gera outra (anti-duplicidade)`);
        return { ok: false, skipped: true };
      }
    } catch (e: any) { /* na duvida NAO bloqueia a emissao: faltar cobranca e pior que checar */ }

    let accounts = await storage.getFinancialAccounts(item.omieInstanceId || undefined);
    let account = (accounts || []).find((a: any) => a.bbPixEnabled && a.pixKey);
    if (!account) {
      const all = await storage.getFinancialAccounts();
      account = (all || []).find((a: any) => a.bbPixEnabled && a.pixKey);
    }
    if (!account) return { ok: false, skipped: true }; // nenhuma conta com PIX BB habilitado -> no-op silencioso
    let customer: any = null;
    try { if (item.customerId) customer = await storage.getCustomer(item.customerId); } catch {}
    const r = await createImmediateCharge(account.id, {
      amount: parseFloat(receivable.amount),
      debtorName: receivable.customerName || customer?.name || 'Cliente',
      debtorDocument: receivable.customerDocument || customer?.cnpj || customer?.cpf || undefined,
      description: `Pedido ${item.orderNumber || item.salesCardId || ''}`.trim(),
      expirationSeconds: Math.max(259200, Math.round((new Date(receivable.dueDate).getTime() - Date.now()) / 1000)), // min 3 DIAS (a vista vencia em 1h e o cliente nao conseguia pagar), ou ate o vencimento se for maior
      receivableId: receivable.id,
      customerId: receivable.customerId || undefined,
      createdBy: 'auto-faturamento',
    });
    if (r) console.log(`[BB-PIX] hook: cobranca PIX gerada p/ receivable ${receivable.id} (txid ${r.txid})`);
    return r ? { ok: true } : { ok: false, error: 'sem retorno do PIX' };
  } catch (e: any) {
    console.warn('[BB-PIX] hook erro (ignorado):', e?.message);
    return { ok: false, error: e?.message || String(e) };
  }
}

// FASE 2 - Classificacao DRE automatica: vendas do pipeline entram na conta-filha de
// Receita Bruta (dre_group='receita_bruta', code com ponto, ex: 1.1). Cache de 60s.
let __revAccCache: { id: string | null; at: number } = { id: null, at: 0 };
export async function resolveRevenueChartAccountId(): Promise<string | null> {
  const now = Date.now();
  if (now - __revAccCache.at < 60000 && __revAccCache.id) return __revAccCache.id;
  try {
    const q: any = await db.execute(sql`SELECT id FROM chart_of_accounts WHERE dre_group = 'receita_bruta' AND code LIKE '%.%' AND is_active = true ORDER BY code LIMIT 1`);
    const id = (q as any).rows?.[0]?.id || null;
    __revAccCache = { id, at: now };
    return id;
  } catch { return __revAccCache.id; }
}

// Cronograma de parcelas do cliente: "7/14/21" -> [7,14,21] (cada numero = dias ate o vencimento).
function parseInstallmentSchedule(raw: any): number[] {
  if (raw == null) return [];
  return String(raw).split(/[^0-9]+/).map(s => s.trim()).filter(Boolean).map(s => parseInt(s, 10)).filter(n => Number.isFinite(n) && n > 0 && n <= 3650);
}
let __instSchedColReady = false;
async function ensureInstallmentScheduleColumn(): Promise<void> {
  if (__instSchedColReady) return;
  try { await db.execute(sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS installment_schedule text`); __instSchedColReady = true; } catch (e: any) { console.warn('[BILLING-PIPELINE] ensure installment_schedule:', e?.message); }
}

// Detecta se o pedido (sales_card) foi PAGO ONLINE na loja/hotsite (Cielo cartao/GooglePay
// ou PIX). Retorna o metodo p/ a baixa ('cartao'|'pix') ou null se nao houve pagamento online
// confirmado. As tabelas sao criadas sob demanda pela loja (CREATE TABLE IF NOT EXISTS), entao
// cada consulta tem try/catch proprio (tabela pode nao existir se nunca houve pagamento).
// ---------------------------------------------------------------------------
// CARTAO — cobranca do titulo pelo LINK de pagamento (Cielo Link, MATRIZ).
// Espelha generateBoletoForReceivable/generatePixForReceivable: fire-and-forget,
// nunca lanca, nunca bloqueia o faturamento. Ao pagar, o webhook da Cielo baixa
// o titulo (settleReceivableByLink) e cancela boleto/PIX antigos.
// ---------------------------------------------------------------------------
async function generatePaymentLinkForReceivable(rcv: any, item: any): Promise<void> {
  try {
    const { createPaymentLink, mensagemLinkPagamento, enviarLinkPorWhatsapp } = await import('./payment-link');
    const saldo = Math.round((parseFloat(rcv.amount || '0') - parseFloat(rcv.amountPaid || '0')) * 100) / 100;
    if (!(saldo > 0)) return;
    const out = await createPaymentLink({
      kind: 'receivable',
      receivableId: rcv.id,
      orderNumber: rcv.titleNumber || item?.orderNumber || null,
      channel: 'faturamento',
      customerName: rcv.customerName || item?.customerName || null,
      customerDocument: rcv.customerDocument || item?.customerDocument || null,
      amount: saldo,
      description: `Titulo ${rcv.titleNumber || ''}`.trim(),
      createdBy: 'sistema (faturamento cartao)',
    });
    if (!out.ok || !out.url) { console.warn('[BILLING-PIPELINE] link de cartao do titulo nao gerado:', out.error); return; }
    // Telefone: o do cadastro do cliente (mesma ordem do envio de documentos).
    let phone: string | null = null;
    try {
      const q: any = await db.execute(sql`SELECT COALESCE(NULLIF(notification_whatsapp, ''), phone) AS p
        FROM customers WHERE id = ${rcv.customerId} LIMIT 1`);
      phone = (q.rows || q)[0]?.p || null;
    } catch {}
    void enviarLinkPorWhatsapp(phone, mensagemLinkPagamento({
      customerName: rcv.customerName, orderNumber: rcv.titleNumber, amount: saldo, url: out.url,
    }));
    console.log(`\u{1F4B3} [BILLING-PIPELINE] link de cartao gerado p/ titulo ${rcv.titleNumber || rcv.id}`);
  } catch (e: any) {
    console.warn('[BILLING-PIPELINE] generatePaymentLinkForReceivable (segue):', e?.message || e);
  }
}

export async function getHotsitePaidMethod(salesCardId: string | null | undefined): Promise<string | null> {
  if (!salesCardId) return null;
  try {
    const c: any = await db.execute(sql`SELECT 1 FROM hotsite_card_payments WHERE order_id = ${salesCardId} AND status = 'paid' LIMIT 1`);
    if (((c.rows || c) as any[]).length) return 'cartao';
  } catch {}
  try {
    const p: any = await db.execute(sql`SELECT 1 FROM hotsite_pending_pix WHERE order_id = ${salesCardId} AND status = 'paid' LIMIT 1`);
    if (((p.rows || p) as any[]).length) return 'pix';
  } catch {}
  // BALCAO: a maquininha ja registrou COMO o cliente pagou (pix, debito ou
  // credito). Sem esta consulta a venda caia no fallback 'a_vista' e a NFC-e
  // saia com tPag=01 (dinheiro) — forma de pagamento errada num documento
  // fiscal, e logo divergente do extrato da Cielo na conciliacao.
  try {
    const b: any = await db.execute(sql`SELECT forma_pagamento FROM lio_pedidos
      WHERE sales_card_id = ${salesCardId} AND liquidado = true LIMIT 1`);
    const forma = String(((b.rows || b) as any[])[0]?.forma_pagamento || '').toLowerCase();
    if (forma) return forma; // 'pix' | 'cartao_debito' | 'cartao_credito' | 'cartao'
  } catch {}
  return null;
}

// ABATIMENTO NO TITULO antes de registrar o boleto (13/out/2026). Mesmo mecanismo do
// "desconto na baixa" (Contas a Receber): linha em receivable_payments com amount 0 +
// discount, amount do titulo reduzido e original_amount guardando o valor cheio, mais
// financial_audit_log. A NF-e NAO muda (desconto e so da cobranca). Assim o boleto e
// registrado no BB JA pelo valor final e o cliente ve no DDA o valor com todos os
// descontos. Devolve o titulo atualizado (e ele que vai para o boleto). Lanca em erro.
async function abaterNoTitulo(rcv: any, valor: number, now: Date, o: {
  reference: string; texto: (v: number, antes: number, depois: number) => string;
  userId?: string | null; userEmail?: string | null; createdBy?: string | null; role: string; extra?: any;
}): Promise<any> {
  if (!rcv?.id || !(valor > 0.004)) return rcv;
  const antes = parseFloat(String(rcv.amount));
  const v = Math.min(Number(valor.toFixed(2)), Number((antes - 0.01).toFixed(2)));
  if (!(v > 0.004)) return rcv;
  const depois = Number((antes - v).toFixed(2));
  const texto = o.texto(v, antes, depois);
  const pay: any = await storage.createReceivablePayment({
    receivableId: rcv.id, paidAt: now, amount: '0.00', discount: v.toFixed(2),
    paymentMethod: null, financialAccountId: null,
    reference: o.reference, notes: texto, createdBy: o.createdBy || null,
  } as any);
  let upd: any = null;
  try {
    upd = await storage.updateReceivable(rcv.id, {
      amount: depois.toFixed(2),
      originalAmount: rcv.originalAmount || antes.toFixed(2),
      notes: (rcv.notes ? String(rcv.notes) + '\n' : '') + texto,
    } as any);
  } catch (e: any) {
    // sem o abatimento no titulo, a linha de desconto nao pode ficar sozinha
    try { await db.execute(sql`DELETE FROM receivable_payments WHERE id = ${pay?.id}`); } catch {}
    throw e;
  }
  try {
    await db.execute(sql`
      INSERT INTO financial_audit_log (action, entity, entity_id, user_id, user_email, user_role, amount, before_json, after_json, note, ip)
      VALUES ('update', 'receivable', ${rcv.id}, ${o.userId || null}, ${o.userEmail || null}, ${o.role}, ${v},
              ${JSON.stringify({ amount: antes.toFixed(2) })}::jsonb,
              ${JSON.stringify({ amount: depois.toFixed(2), desconto: v.toFixed(2), origem: o.reference, ...(o.extra || {}) })}::jsonb,
              ${texto}, null)`);
  } catch (e: any) { console.warn('[ABATIMENTO] auditoria falhou (segue):', e?.message); }
  return { ...rcv, ...(upd || {}), amount: depois.toFixed(2), originalAmount: rcv.originalAmount || antes.toFixed(2) };
}

// DESCONTO DE COBRANCA (%) DO CADASTRO -> abatido no titulo (antes ia ao BB como "desconto
// ate o vencimento", e o DDA mostrava o valor sem ele). Base = valor cheio do titulo/parcela.
// Em falha, devolve o titulo intacto: o boleto cai na regra antiga (desconto ate o
// vencimento no BB), ou seja, o cliente nunca perde o desconto do cadastro.
async function aplicarDescontoCadastroNoTitulo(rcv: any, pct: number, now: Date): Promise<any> {
  try {
    if (!(pct > 0 && pct < 100)) return rcv;
    const base = parseFloat(String(rcv.amount));
    const v = Number((base * pct / 100).toFixed(2));
    const pctTxt = String(pct).replace('.', ',');
    const r = await abaterNoTitulo(rcv, v, now, {
      reference: 'desconto-cobranca-cadastro', role: 'sistema', createdBy: 'sistema (cadastro do cliente)',
      extra: { pct },
      texto: (vv, a, d) => `Desconto de cobrança do cadastro (${pctTxt}%) de R$ ${vv.toFixed(2)} abatido no faturamento — boleto registrado já pelo valor final. Título R$ ${a.toFixed(2)} -> R$ ${d.toFixed(2)}.`,
    });
    console.log(`[DESCONTO-CADASTRO] titulo ${rcv.titleNumber || rcv.id}: abatimento ${pctTxt}% = R$ ${v.toFixed(2)}`);
    return r;
  } catch (e: any) {
    console.error(`[DESCONTO-CADASTRO] FALHA ao abater ${pct}% no titulo ${rcv?.id} — boleto sai com o desconto ate o vencimento (regra antiga):`, e?.message || e);
    return rcv;
  }
}

// DESCONTO EXTRA NO BOLETO (lançado no card do pipeline) -> abatimento no titulo.
// Nunca lanca: em falha o boleto sai sem ele (e o erro fica no log).
async function aplicarDescontoBoletoPipeline(rcv: any, valor: number, desc: any, now: Date): Promise<any> {
  try {
    const quem = desc.userName ? `${desc.userName}${desc.userEmail ? ' <' + desc.userEmail + '>' : ''}` : (desc.userEmail || 'usuario');
    let quando = '';
    try {
      const p = paredeBR(new Date(desc.createdAt));
      quando = ` em ${p.slice(8, 10)}/${p.slice(5, 7)}/${p.slice(0, 4)} ${p.slice(11, 16)}`;
    } catch {}
    const motivo = desc.motivo ? ` — motivo: ${desc.motivo}` : '';
    const r = await abaterNoTitulo(rcv, valor, now, {
      reference: 'desconto-boleto-pipeline', role: 'pipeline',
      userId: desc.userId, userEmail: desc.userEmail, createdBy: desc.userEmail || desc.userName || null,
      extra: { descontoId: desc.id },
      texto: (v, a, d) => `Desconto no boleto de R$ ${v.toFixed(2)} lançado no Pipeline por ${quem}${quando}${motivo}. Título R$ ${a.toFixed(2)} -> R$ ${d.toFixed(2)}.`,
    });
    if (r !== rcv) {
      await marcarDescontoAplicado(desc.id, rcv.id);
      console.log(`[DESCONTO-BOLETO] titulo ${rcv.titleNumber || rcv.id}: abatimento R$ ${valor.toFixed(2)} (pipeline ${desc.billingPipelineId}, por ${quem})`);
    }
    return r;
  } catch (e: any) {
    console.error(`[DESCONTO-BOLETO] FALHA ao abater R$ ${valor} no titulo ${rcv?.id} — boleto sai SEM o desconto do pipeline:`, e?.message || e);
    return rcv;
  }
}

export async function createReceivableFromPipelineItem(item: any, fiscalInvoiceId: string | null, user: any) {
  // FASE 2 - Somente VENDA gera conta a receber. Amostra, troca, bonificacao,
  // transferencia, remessa e devolucao nao geram titulo nem cobranca (boleto/PIX).
  const opTypeReceivable = String(item.operationType || 'venda').toLowerCase().trim();
  if (opTypeReceivable !== 'venda') {
    console.log(`\u{1F6AB} [BILLING-PIPELINE] operationType='${opTypeReceivable}' nao gera conta a receber (item ${item.id || '-'})`);
    return null;
  }
  const totalValue = item.saleValue ? parseFloat(item.saleValue) : 0;
  if (totalValue <= 0) return null;

  // ── 🔁 UM PEDIDO, UM TÍTULO (trava de reprocessamento) ──────────────────────
  // Mover o card entre as raias NÃO pode gerar título novo. A trava de etapa
  // (`UPDATE ... WHERE stage <> 'faturado'`) só protege contra dois faturamentos
  // SIMULTÂNEOS; quando o card sai de "Faturado" e volta — reimprimir, trocar de
  // rota, corrigir algo — ela deixa passar e o faturamento rodava inteiro de novo.
  // A NF-e não duplicava (createInvoiceFromPipelineItem tem dedup por
  // sales_card_id), mas o TÍTULO sim: foi assim que nasceram os 52 títulos
  // repetidos de jul a set/2026 (R$ 25.299,00), cada um com boleto próprio.
  //
  // Aqui a dedup é a mesma da NF-e: já existe título VIVO deste pedido (pelo card
  // do pipeline, pelo pedido de venda ou pela própria nota) → não cria outro.
  // Título CANCELADO não conta: refaturar de propósito depois de cancelar o
  // título continua funcionando, e um faturamento que falhou (sem título nenhum)
  // roda normalmente na retentativa.
  try {
    const jaTem: any = await db.execute(sql`
      SELECT id, title_number, created_at FROM receivables
       WHERE deleted_at IS NULL
         AND COALESCE(status::text,'') NOT IN ('cancelada','cancelado','cancelled','canceled')
         AND (
           billing_pipeline_id = ${item.id}
           ${item.salesCardId ? sql`OR sales_card_id = ${item.salesCardId}` : sql``}
           ${fiscalInvoiceId ? sql`OR fiscal_invoice_id = ${fiscalInvoiceId}` : sql``}
         )
       ORDER BY created_at LIMIT 1`);
    const achado = ((jaTem?.rows ?? jaTem ?? []) as any[])[0];
    if (achado) {
      console.warn(`[TITULO-DEDUP] pedido ${item.orderNumber || item.salesCardId || item.id} ja tem titulo vivo `
        + `(${achado.title_number || achado.id}, de ${achado.created_at}) — titulo duplicado evitado.`);
      return null;
    }
  } catch (e: any) {
    // Na duvida NAO bloqueia: faltar titulo e pior do que checar de novo.
    console.warn('[TITULO-DEDUP] falha ao checar titulo existente (segue):', e?.message || e);
  }

  // issue_date / due_date / paid_at sao DATA DE CALENDARIO: gravam meia-noite UTC do dia
  // corrente NO BRASIL. Antes vinha de nowBrazil(), que carregava junto a hora de parede
  // (ex.: 2026-08-11T14:00Z) — o dia saia certo no ::date, mas o vencimento ficava com
  // hora e escapava dos filtros por faixa (dueDateStart/dueDateEnd usam meia-noite UTC).
  // Ver shared/tempo.ts.
  const now = dataCalendario(hojeBR());

  // PEDIDO PAGO NA LOJA (hotsite): o dinheiro ja foi recebido (cartao/GooglePay/PIX na Cielo).
  // Nesse caso NAO emitimos boleto/PIX de cobranca e, ao faturar, o titulo ja nasce QUITADO
  // (baixa automatica -> status 'recebida'). Pagamento na loja e sempre a vista (1x) -> sem
  // cronograma de parcelas.
  const paidMethod = await getHotsitePaidMethod(item.salesCardId);
  const paidOnline = !!paidMethod;

  // Vencimento por PRAZO: se o cliente tem condicao cadastrada (forma+prazo), usa AMBOS
  // do cadastro; senao usa a forma da venda + default (pix=5, boleto=7, a vista=0).
  const { effForma, prazoDays, parcelasPedido, prazoDoPedido } = await resolveCondicaoPagamento(item);

  // DESCONTO EXTRA NO BOLETO (card do pipeline): so vale quando a cobranca sai em BOLETO.
  let descBoleto: any = null;
  try { descBoleto = await getDescontoBoletoAtivo(item.id); } catch (e: any) {
    console.error('[DESCONTO-BOLETO] nao foi possivel ler o desconto do pedido', item.id, e?.message);
  }
  // DESCONTO DE COBRANCA (%) do cadastro: no boleto, vai ABATIDO no titulo (valor final no DDA).
  // Quem paga e' o destinatario (rede) -> cadastro dele.
  let pctCadastro = 0;
  if (!paidOnline && effForma === 'boleto') {
    try {
      const cidPct = (await resolveDestinoFiscal(item.customerId))?.destinatario?.id || item.customerId;
      if (cidPct) {
        const dq: any = await db.execute(sql`SELECT collection_discount FROM customers WHERE id = ${cidPct} LIMIT 1`);
        pctCadastro = parseFloat(String((dq?.rows ?? dq ?? [])[0]?.collection_discount ?? '0')) || 0;
      }
    } catch (e: any) { console.warn('[DESCONTO-CADASTRO] nao leu o % do cadastro (boleto cai na regra antiga):', e?.message); }
    if (!(pctCadastro > 0 && pctCadastro < 100)) pctCadastro = 0;
  }
  if (descBoleto && (paidOnline || effForma !== 'boleto')) {
    console.warn(`[DESCONTO-BOLETO] pedido ${item.orderNumber || item.id} tem desconto de R$ ${descBoleto.valor.toFixed(2)}, mas a cobranca nao sai em boleto (forma=${effForma}${paidOnline ? ', pago na loja' : ''}) — desconto NAO aplicado`);
    descBoleto = null;
  }

  // 'card' e a forma que o VENDEDOR escolhe na tela de pedido (mesmo valor do enum do
  // banco usado pela loja). Sem ele o titulo nascia como 'outros' e sem cobranca nenhuma.
  const methodMap: Record<string, string> = { 'a_vista': 'dinheiro', 'dinheiro': 'dinheiro', 'boleto': 'boleto', 'pix': 'pix', 'card': 'cartao', 'cartao': 'cartao' };
  const paymentMethod: string | null = methodMap[effForma] || 'outros';

  // O numero do TITULO deve ser o numero da NF-e (nao o id do pedido). Busca o
  // numero real na NF-e vinculada (fiscalInvoiceId); so cai para NF do item ou
  // TIT-<pedido> quando nao ha NF-e emitida.
  let titleNumber: string;
  let nfNum: any = null;
  if (fiscalInvoiceId) {
    try { const nf = await storage.getFiscalInvoice(fiscalInvoiceId); if (nf && nf.invoiceNumber != null) nfNum = nf.invoiceNumber; } catch {}
  }
  // Rotulo por MODELO: a NFC-e tem numeracao propria (serie 65, comecou do 1) e
  // chamar as duas de "NF-" faria o titulo do balcao n. 1 colidir visualmente com
  // a NF-e n. 1 da serie 1 na conferencia do financeiro.
  let nfModelo = '55';
  if (fiscalInvoiceId) {
    try {
      const m: any = await db.execute(sql`SELECT COALESCE(invoice_model,'55') AS m FROM fiscal_invoices WHERE id = ${fiscalInvoiceId} LIMIT 1`);
      nfModelo = String(((m.rows || m) as any[])[0]?.m || '55');
    } catch { /* banco sem a coluna: segue como 55 */ }
  }
  if (nfNum != null) titleNumber = `${nfModelo === '65' ? 'NFC-' : 'NF-'}${nfNum}`;
  else if (item.invoiceNumber) titleNumber = String(item.invoiceNumber);
  else titleNumber = `TIT-${item.salesCardId?.substring(0, 8)}`;

  const chartAccountId = await resolveRevenueChartAccountId();
  // Rede: o titulo nasce no CNPJ do DESTINATARIO — e' ele quem recebe a nota e paga.
  // O local de entrega aparece na nota, nao no financeiro.
  const __destTitulo = await resolveDestinoFiscal(item.customerId);
  const baseReceivable: any = {
    customerId: (__destTitulo ? __destTitulo.destinatario.id : item.customerId) || null,
    customerName: (__destTitulo ? __destTitulo.destinatario.nome : item.customerName) || 'Cliente',
    customerDocument: (__destTitulo ? __destTitulo.destinatario.doc : item.customerDocument) || null,
    amountPaid: '0',
    status: 'a_vencer',
    chartAccountId,
    paymentMethod: paymentMethod as any,
    fiscalInvoiceId: fiscalInvoiceId,
    billingPipelineId: item.id,
    salesCardId: item.salesCardId || null,
    omieInstanceId: item.omieInstanceId || null,
    createdBy: user?.email || null,
  };
  const emitCharge = (rcv: any) => {
    if (paidOnline) return; // dinheiro ja recebido na loja -> sem boleto/PIX de cobranca
    if (effForma === 'boleto') { void generateBoletoForReceivable(rcv, item); }
    // CARTAO (25/ago/2026): a cobranca do titulo e o LINK de pagamento. Sem isto o
    // titulo de um pedido no cartao nascia em aberto e sem nenhuma forma de pagar.
    else if (effForma === 'card' || effForma === 'cartao') { void generatePaymentLinkForReceivable(rcv, item); }
    else if (effForma === 'pix' || effForma === 'a_vista' || effForma === 'dinheiro') { void generatePixForReceivable(rcv, item); }
  };

  // CRONOGRAMA DE PARCELAS (cadastro do cliente): "7/14/21" => 3 titulos, um por parcela,
  // cada um vencendo em N dias e com o valor total dividido igualmente (a ultima parcela
  // absorve o arredondamento). Sem cronograma, mantem 1 titulo pelo PRAZO (comportamento atual).
  let scheduleDays: number[] = parcelasPedido.length >= 2 ? [...parcelasPedido] : [];
  try {
    if (item.customerId && !scheduleDays.length && !prazoDoPedido) {
      await ensureInstallmentScheduleColumn();
      const rs: any = await db.execute(sql`SELECT installment_schedule FROM customers WHERE id = ${item.customerId} LIMIT 1`);
      scheduleDays = parseInstallmentSchedule(rs?.rows?.[0]?.installment_schedule);
    }
  } catch (e: any) { console.warn('[BILLING-PIPELINE] cronograma de parcelas indisponivel:', e?.message); }

  if (!paidOnline && scheduleDays.length >= 1) {
    const nParc = scheduleDays.length;
    const totalCents = Math.round(totalValue * 100);
    const baseCents = Math.floor(totalCents / nParc);
    let firstRcv: any = null;
    // Desconto do pipeline rateado entre as parcelas do mesmo jeito que o valor
    // (a ultima absorve o arredondamento).
    const descTotalCents = descBoleto ? Math.round(descBoleto.valor * 100) : 0;
    const descBaseCents = Math.floor(descTotalCents / nParc);
    for (let i = 0; i < nParc; i++) {
      const cents = i < nParc - 1 ? baseCents : (totalCents - baseCents * (nParc - 1));
      const descCents = i < nParc - 1 ? descBaseCents : (descTotalCents - descBaseCents * (nParc - 1));
      const due = new Date(now);
      due.setUTCDate(due.getUTCDate() + (isNaN(scheduleDays[i]) ? 0 : scheduleDays[i]));
      let rcv: any = await storage.createReceivable({
        ...baseReceivable,
        titleNumber: `${titleNumber}/${i + 1}`,
        description: `Faturamento pipeline - ${item.orderNumber || item.salesCardId} (parcela ${i + 1}/${nParc})`,
        issueDate: now,
        dueDate: due,
        amount: (cents / 100).toFixed(2),
      });
      if (pctCadastro > 0) rcv = await aplicarDescontoCadastroNoTitulo(rcv, pctCadastro, now);
      if (descBoleto && descCents > 0) rcv = await aplicarDescontoBoletoPipeline(rcv, descCents / 100, descBoleto, now);
      if (!firstRcv) firstRcv = rcv;
      emitCharge(rcv);
    }
    console.log(`\u{1F4B3} [BILLING-PIPELINE] ${nParc} parcela(s) geradas (cronograma ${scheduleDays.join('/')} dias) p/ pedido ${item.orderNumber || item.salesCardId}`);
    return firstRcv;
  }

  // Sem cronograma: 1 titulo com vencimento pelo PRAZO (comportamento padrao).
  // Pedido pago na loja (paidOnline) -> vencimento hoje (a vista, ja quitado).
  const dueDate = new Date(now);
  dueDate.setUTCDate(dueDate.getUTCDate() + (paidOnline ? 0 : prazoDays));
  let receivable: any = await storage.createReceivable({
    ...baseReceivable,
    titleNumber: titleNumber,
    description: `Faturamento pipeline - ${item.orderNumber || item.salesCardId}`,
    issueDate: now,
    dueDate: dueDate,
    amount: totalValue.toFixed(2),
    ...(paidOnline ? { paymentMethod: (paidMethod === 'pix' ? 'pix' : 'cartao') as any } : {}),
  });

  // BAIXA AUTOMATICA: pedido pago na loja nasce QUITADO ao ser faturado. Reusa o mesmo
  // mecanismo do "Registrar Pagamento" (createReceivablePayment + status 'recebida'). Se a
  // baixa falhar, o titulo fica aberto (recuperavel manualmente) e o faturamento nao quebra.
  if (paidOnline) {
    try {
      await storage.createReceivablePayment({
        receivableId: receivable.id,
        paidAt: now,
        amount: totalValue.toFixed(2),
        paymentMethod: (paidMethod === 'pix' ? 'pix' : 'cartao') as any,
        financialAccountId: null,
        // A ORIGEM PRECISA SER VERDADEIRA. Dizer "hotsite" numa venda de balcao
        // manda quem concilia procurar o dinheiro no extrato errado: a venda da
        // maquininha cai no repasse da Cielo do balcao, nao no da loja online.
        reference: item.source === 'balcao' ? 'Pagamento na maquininha (balcao)' : 'Pagamento na loja (hotsite)',
        notes: `Baixa automatica - pedido pago ${item.source === 'balcao' ? 'na maquininha do balcao' : 'online na loja/hotsite'}`
             + ` (${paidMethod === 'pix' ? 'PIX' : 'cartao'}). Faturamento gerou o titulo ja quitado.`,
        createdBy: user?.email || 'sistema (loja)',
      } as any);
      await storage.updateReceivable(receivable.id, { amountPaid: totalValue.toFixed(2), status: 'recebida' as any });
      console.log(`✅ [BILLING-PIPELINE] Recebivel ${receivable.id} BAIXADO automaticamente (pago na loja, ${paidMethod}) - pedido ${item.orderNumber || item.salesCardId}`);
    } catch (e: any) {
      console.warn('⚠️ [BILLING-PIPELINE] Falha na baixa automatica do pedido pago na loja (titulo fica aberto):', e?.message || e);
    }
  }

  if (pctCadastro > 0) receivable = await aplicarDescontoCadastroNoTitulo(receivable, pctCadastro, now);
  if (descBoleto) receivable = await aplicarDescontoBoletoPipeline(receivable, descBoleto.valor, descBoleto, now);

  emitCharge(receivable);
  return receivable;
}
