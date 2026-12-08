import { db } from './db';
import { customers, visitAgenda } from '../shared/schema';
import { eq, and, gte, lte, lt, isNotNull, sql } from 'drizzle-orm';
import { toBrazilTime, formatBrazilDateTime, BRAZIL_TZ } from './brazilTimezone';
// Hora oficial do Brasil — regra unica em shared/tempo.ts.
import { agora, hojeBR, dataCalendario } from '@shared/tempo';

// 🛡️ Um sales_card com VALOR DE VENDA ou com PRODUTOS e um PEDIDO REAL, nao um slot de agenda.
// Rotinas de agenda/inativacao jamais podem apaga-lo. (28/jul/2026)
export function cardTemVenda(card: any): boolean {
  const v = parseFloat(String(card?.saleValue ?? card?.sale_value ?? '0'));
  const p = card?.products;
  const nProd = Array.isArray(p) ? p.length : (p && typeof p === 'object' ? Object.keys(p).length : 0);
  return (Number.isFinite(v) && v > 0) || nProd > 0;
}

// Função para calcular a próxima data de visita baseada na periodicidade
function getNextVisitDate(lastDate: Date, periodicity: string): Date {
  const nextDate = new Date(lastDate);
  
  switch (periodicity) {
    case 'semanal':
      nextDate.setDate(nextDate.getDate() + 7);
      break;
    case 'quinzenal':
      nextDate.setDate(nextDate.getDate() + 14);
      break;
    case 'mensal':
      nextDate.setMonth(nextDate.getMonth() + 1);
      break;
    case 'bimestral':
      nextDate.setMonth(nextDate.getMonth() + 2);
      break;
    default:
      nextDate.setDate(nextDate.getDate() + 7); // Default semanal
  }

  // 🗓️ DIAS ÚTEIS (seg–sex): nunca agendar sábado/domingo. Se a data cair no fim
  // de semana, avança para a próxima segunda-feira, preservando a periodicidade.
  while (nextDate.getDay() === 0 || nextDate.getDay() === 6) {
    nextDate.setDate(nextDate.getDate() + 1);
  }

  return nextDate;
}

// Função para verificar se um cliente tem visitas agendadas futuras
async function hasUpcomingVisits(customerId: string): Promise<boolean> {
  const today = getBrazilToday();
  const upcomingVisits = await db.select()
    .from(visitAgenda)
    .where(
      and(
        eq(visitAgenda.customerId, customerId),
        gte(visitAgenda.scheduledDate, today),
        eq(visitAgenda.visitStatus, 'pending')
      )
    )
    .limit(1);
    
  return upcomingVisits.length > 0;
}

// Função para calcular o dia da semana em português (formato abreviado)
function getRouteDay(date: Date): string {
  const days = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
  return days[date.getDay()];
}

// Função para gerar visitas para um cliente específico
async function generateVisitsForCustomer(customer: any): Promise<number> {
  let generatedCount = 0;
  const today = getBrazilToday();
  
  // Verificar se já tem visitas futuras
  if (await hasUpcomingVisits(customer.id)) {
    return 0;
  }
  
  // Importar calculateNextVisitDate do módulo compartilhado
  const { calculateNextVisitDate } = await import('../shared/visitSchedule');
  
  // Parse weekdays (pode vir como JSON string ou array)
  let weekdays = [];
  try {
    weekdays = typeof customer.weekdays === 'string' 
      ? JSON.parse(customer.weekdays) 
      : customer.weekdays || [];
  } catch (e) {
    console.warn(`⚠️ Cliente ${customer.id} tem weekdays inválido, usando lógica antiga`);
    weekdays = [];
  }
  
  // Se não tem weekdays configurados, usar lógica antiga de soma fixa
  if (!weekdays || weekdays.length === 0) {
    return generateVisitsForCustomerLegacy(customer);
  }
  
  // Âncora de início do fornecimento: quando presente, a periodicidade começa a
  // partir dela (o núcleo garante que nada seja agendado antes dessa data).
  const serviceStart = customer.serviceStartDate ? normalizeToBrazilDate(new Date(customer.serviceStartDate)) : undefined;

  // Usar calculateNextVisitDate para encontrar a próxima data válida
  const firstVisitResult = calculateNextVisitDate({
    weekdays,
    periodicity: customer.visitPeriodicity || 'semanal',
    referenceDate: today,
    serviceStartDate: serviceStart,
  });
  
  // Gerar a primeira visita
  await db.insert(visitAgenda).values({
    customerId: customer.id,
    sellerId: customer.sellerId,
    scheduledDate: firstVisitResult.nextDate,
    routeDay: getRouteDay(firstVisitResult.nextDate),
    recurrenceType: customer.visitPeriodicity || 'semanal',
    isVirtual: customer.virtualService || false,
    visitStatus: 'pending',
    customerName: customer.name,
    customerLatitude: customer.latitude || null,
    customerLongitude: customer.longitude || null,
    customerAddress: customer.address || null,
  }).onConflictDoNothing();
  generatedCount++;
  
  // Gerar as próximas 3 visitas usando calculateNextVisitDate
  let lastDate = firstVisitResult.nextDate;
  for (let i = 0; i < 3; i++) {
    const nextVisitResult = calculateNextVisitDate({
      weekdays,
      periodicity: customer.visitPeriodicity || 'semanal',
      lastCompletedDate: lastDate,
      serviceStartDate: serviceStart,
    });
    
    await db.insert(visitAgenda).values({
      customerId: customer.id,
      sellerId: customer.sellerId,
      scheduledDate: nextVisitResult.nextDate,
      routeDay: getRouteDay(nextVisitResult.nextDate),
      recurrenceType: customer.visitPeriodicity || 'semanal',
      isVirtual: customer.virtualService || false,
      visitStatus: 'pending',
      customerName: customer.name,
      customerLatitude: customer.latitude || null,
      customerLongitude: customer.longitude || null,
      customerAddress: customer.address || null,
    }).onConflictDoNothing();
    generatedCount++;
    
    lastDate = nextVisitResult.nextDate;
  }
  
  return generatedCount;
}

// =============================================================================
//  🧭 CLIENTE SEM DIA DE ROTA — FALLBACK "REGRA DOS LEADS" + FLAG P/ INBOX
//  ---------------------------------------------------------------------------
//  Quando o cadastro do cliente perde o dia de rota (weekdays = []), a agenda
//  antiga ficava como RESÍDUO e o cliente reaparecia num dia que o cadastro já
//  não define. Regra nova (set/2026):
//   1) SEMPRE limpar as visitas futuras pendentes (nada de resíduo);
//   2) SEM dia de rota → alocar como LEAD: dia de rota da REGIÃO (coordenada do
//      cliente vs. clientes do vendedor) + periodicidade SEMANAL, até o cadastro
//      ser regularizado. Sem coordenada/vendedor não há como rotear → só a Inbox;
//   3) Faltando dia de rota / periodicidade / vendedor / coordenada → abrir uma
//      SOLICITAÇÃO DE ALTERAÇÃO automática (Inbox de Administração), sem duplicar.
// =============================================================================
const __AGENDA_WD_NUM: Record<string, number> = { dom: 0, domingo: 0, seg: 1, segunda: 1, ter: 2, terca: 2, qua: 3, quarta: 3, qui: 4, quinta: 4, sex: 5, sexta: 5, sab: 6, sabado: 6 };
function __agendaWdToNum(s: any): number | null {
  const k = String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (k in __AGENDA_WD_NUM) return __AGENDA_WD_NUM[k];
  const k3 = k.slice(0, 3);
  return (k3 in __AGENDA_WD_NUM) ? __AGENDA_WD_NUM[k3] : null;
}
function __agendaParseWeekdays(raw: any): number[] {
  let arr: any[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === 'string') { try { const p = JSON.parse(raw); arr = Array.isArray(p) ? p : [p]; } catch { arr = raw.split(/[,;\/]/); } }
  const nums = arr.map(__agendaWdToNum).filter((n): n is number => n !== null);
  return Array.from(new Set(nums));
}
function __agendaHaversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371, toRad = (d: number) => d * Math.PI / 180;
  const dLat = toRad(bLat - aLat), dLng = toRad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
// Dia de rota (0=Dom..6=Sáb) mais adequado a (lat,lng), por voto ponderado pela
// proximidade dos K clientes mais próximos do vendedor (com coord+dias), ou null.
function __agendaRegionWeekday(custs: Array<{ latitude: any; longitude: any; weekdays: any }>, lat: number, lng: number, maxKm = 15, k = 8): number | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !custs || !custs.length) return null;
  const near = custs
    .map(c => ({ d: __agendaHaversineKm(lat, lng, Number(c.latitude), Number(c.longitude)), wds: __agendaParseWeekdays(c.weekdays) }))
    .filter(o => Number.isFinite(o.d) && o.wds.length > 0)
    .sort((a, b) => a.d - b.d)
    .slice(0, k)
    .filter(o => o.d <= maxKm);
  if (!near.length) return null;
  const score: Record<number, number> = {};
  for (const o of near) { const w = 1 / (o.d + 0.3); for (const wd of o.wds) score[wd] = (score[wd] || 0) + w; }
  let best: number | null = null, bestScore = -1;
  for (const wd of Object.keys(score).map(Number)) { if (score[wd] > bestScore) { bestScore = score[wd]; best = wd; } }
  return best;
}
// Clientes ativos (com coord+dias) de um vendedor — base do "dia de rota da região".
async function __agendaSellerCustomers(sellerId: string, excludeId?: string): Promise<Array<{ latitude: any; longitude: any; weekdays: any }>> {
  if (!sellerId) return [];
  const r: any = await db.execute(sql`
    SELECT CAST(latitude AS DOUBLE PRECISION) AS latitude, CAST(longitude AS DOUBLE PRECISION) AS longitude, weekdays
    FROM customers
    WHERE seller_id = ${sellerId} AND is_active = true AND (is_lead IS NOT TRUE)
      AND latitude IS NOT NULL AND longitude IS NOT NULL
      AND weekdays IS NOT NULL AND weekdays NOT IN ('[]','null','')
      ${excludeId ? sql`AND id <> ${excludeId}` : sql``}
  `);
  return (r.rows || []) as any[];
}
// Retorna a lista de campos de cadastro FALTANTES entre: dia de rota,
// periodicidade, vendedor e coordenada. Vazio = cadastro completo.
function __detectCadastroIncompleto(c: any, weekdayNums: number[]): string[] {
  const faltando: string[] = [];
  if (!weekdayNums || weekdayNums.length === 0) faltando.push('dia de rota');
  if (!c.visitPeriodicity || !String(c.visitPeriodicity).trim()) faltando.push('periodicidade');
  if (!c.sellerId || !String(c.sellerId).trim()) faltando.push('vendedor');
  const lat = Number(c.latitude), lng = Number(c.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) faltando.push('coordenada');
  return faltando;
}
// Abre uma SOLICITAÇÃO DE ALTERAÇÃO automática na Inbox de Administração para um
// cliente com cadastro incompleto. Idempotente por entidade (o índice único parcial
// ux_cr_pending garante no máximo 1 pendente por cliente). Nunca lança / bloqueia.
async function __flagCadastroIncompletoInbox(c: any, faltando: string[]): Promise<void> {
  try {
    const cid = String(c.id);
    const nome = String(c.fantasyName || c.name || cid).slice(0, 300);
    // Tipos mapeados p/ os do card de solicitação; o resto entra em "outro".
    const types: string[] = [];
    if (faltando.includes('dia de rota')) types.push('dia_rota');
    if (faltando.includes('periodicidade')) types.push('periodicidade');
    if (faltando.includes('vendedor') || faltando.includes('coordenada')) types.push('outro');
    if (types.length === 0) types.push('outro');
    const resumo = `Cadastro incompleto (automático): faltando ${faltando.join(', ')}. ` +
      `Enquanto isso, o cliente é roteado pela regra dos leads (coordenada + periodicidade semanal) quando possível. ` +
      `Regularize o cadastro para ele voltar à rota normal.`;
    const details: any = { outro: resumo };
    if (faltando.includes('dia de rota')) details.diaRota = [];
    const msg = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'admin', by: null, byName: 'Sistema (automático)',
      text: resumo, at: new Date().toISOString(), kind: 'request',
    };
    // Só insere se NãO houver pendente para o cliente (o índice único também protege).
    await db.execute(sql`
      INSERT INTO change_requests
        (entity_type, entity_id, customer_id, entity_name, seller_id,
         types, details, status, requested_by, requested_by_name, messages)
      SELECT 'customer', ${cid}, ${cid}, ${nome}, ${c.sellerId || null},
             ${JSON.stringify(types)}::jsonb, ${JSON.stringify(details)}::jsonb, 'pending', NULL, 'Sistema (automático)',
             ${JSON.stringify([msg])}::jsonb
      WHERE NOT EXISTS (
        SELECT 1 FROM change_requests
        WHERE entity_type = 'customer' AND entity_id = ${cid} AND status = 'pending'
      )
        -- 02/nov/2026: cliente INATIVO não gera solicitação automática no Inbox.
        AND EXISTS (SELECT 1 FROM customers WHERE id = ${cid} AND is_active = true)
    `);
  } catch (e: any) {
    // Corrida com o índice único parcial OU tabela ainda não criada → ignora silenciosamente.
    if (!String(e?.message || '').includes('ux_cr_pending')) {
      console.warn('[agenda] flag cadastro incompleto (Inbox) não aplicada:', e?.message);
    }
  }
}

// Regenera a agenda FUTURA de um cliente ancorada na Data de Início do Fornecimento.
// Usada quando o serviceStartDate muda (ex.: edição em massa): apaga as visitas
// futuras ainda PENDENTES (preserva o que já passou / foi realizado) e gera 4 novas
// ocorrências a partir da nova data. Usa o núcleo calculateNextVisitDate (mesmo motor
// da regeneração de telemarketing), que já respeita o serviceStartDate como âncora.
// SEM dia de rota → alocação pela "regra dos leads" (coordenada + semanal) + flag Inbox.
// Retorna a quantidade de visitas criadas (0 = nada gerado).

// 📞 Carteiras de TELEMARKETING: o atendimento é sempre VIRTUAL (a regeneração semanal de
// telemarketing gravava is_virtual=true). Cache curto dos ids de usuários telemarketing para o
// motor único aplicar a mesma regra sem consultar users a cada cliente.
// 📌 VISITA FORÇADA (27/out/2026): linhas da agenda incluídas por uma ação do admin (ex.: "não
// positivados do mês entram na rota desta semana") têm visit_agenda.forcada preenchido. A
// regeneração NÃO apaga essas linhas — senão a geração da meia-noite as removeria.
let __forcadaReady: Promise<void> | null = null;
export function ensureAgendaForcadaColumn(): Promise<void> {
  if (!__forcadaReady) {
    __forcadaReady = db.execute(sql`ALTER TABLE visit_agenda ADD COLUMN IF NOT EXISTS forcada varchar`)
      .then(() => undefined)
      .catch((e: any) => { __forcadaReady = null; throw e; });
  }
  return __forcadaReady;
}
const __naoForcada = sql`COALESCE(forcada, '') = ''`;

// ============================================================================
// 🏢 CICLO PRESENCIAL DO CLIENTE VIRTUAL (nov/2026 — regra do Flávio)
// Cliente virtual de vendedor externo (presential_monthly=true) recebe visita PRESENCIAL
// dentro da própria cadência — a visita presencial SUBSTITUI uma visita virtual do ciclo
// (não é visita a mais). Contagem em MESES (dez/2026): a 1ª visita do mês-alvo é presencial:
//   • semanal   → 1 presencial por mês;
//   • quinzenal → 1 presencial a cada 2 meses;
//   • mensal    → 1 mês virtual, o seguinte presencial.
// A contagem parte da ÚLTIMA visita presencial REALIZADA (check-in no cliente ou visita
// presencial concluída). Quem nunca teve presencial começa pela próxima visita. Se a
// presencial não acontece, o job das 22:50 converte o cliente para PRESENCIAL e aqui ele
// passa a ter TODA a periodicidade presencial — até a 1ª visita com check-in (volta a virtual).
// As visitas do ciclo ficam marcadas em visit_agenda.ciclo_presencial (selo "Virtual – Ciclo
// presencial" na Rota do Dia, no Fechar Rota e no report de não-visita do Inbox).
// Só mexe em visitas PENDENTES de AMANHÃ em diante (a de hoje só ganha a marca), nunca nas
// forçadas pelo admin. Idempotente.
// ============================================================================
// (dez/2026, Flavio) Carteiras-canal fora do ciclo presencial: HOTSITE, INSTAGRAM, Honest
// Colaboradores, Honest Fornecedores e Honest Admin. Só carteira de vendedor e só PJ.
export const CARTEIRAS_CANAL_IDS = new Set<string>([
  'a0903a77-a217-4989-8e0c-7d9ca2ac36cf', // HOTSITE
  'bcdda258-90cb-408a-9d40-dfc0ced2d481', // INSTAGRAM
  'c5868c11-790a-46d1-ba87-2023452c8303', // Honest Colaboradores
  'f87166f7-0431-4bd1-8c8c-074d13b2c861', // Honest Fornecedores
  '58f7ba0b-dcd1-4d0e-abc2-458cdddb2794', // Honest Admin
]);
/** Cliente pode ter ciclo presencial? Carteira de vendedor (não canal) e pessoa jurídica (CNPJ). */
export function cicloPresencialElegivel(c: { sellerId?: any; cnpj?: any; tipo?: any }): boolean {
  if (!c.sellerId || CARTEIRAS_CANAL_IDS.has(String(c.sellerId))) return false;
  const doc = String(c.cnpj || '').replace(/\D/g, '');
  return doc.length === 14; // sem CNPJ = pessoa física (ou cadastro incompleto) → fora da regra
}
// Intervalo, em MESES, entre as visitas presenciais do ciclo (cliente virtual de vendedor externo).
const CICLO_PRESENCIAL_MESES: Record<string, number> = { semanal: 1, quinzenal: 2, mensal: 2 };
let __cicloReady: Promise<void> | null = null;
export function ensureCicloPresencialColumn(): Promise<void> {
  if (!__cicloReady) {
    __cicloReady = db.execute(sql`ALTER TABLE visit_agenda ADD COLUMN IF NOT EXISTS ciclo_presencial boolean DEFAULT false`)
      .then(() => undefined)
      .catch((e: any) => { __cicloReady = null; throw e; });
  }
  return __cicloReady;
}

export async function aplicarCicloPresencial(customerId: string): Promise<{ modo: string; n?: number; padrao: string; alterados: number } | null> {
  await ensureAgendaForcadaColumn();
  await ensureCicloPresencialColumn();
  const rr = (r: any) => ((r?.rows ?? r ?? []) as any[]);
  const cr = rr(await db.execute(sql`SELECT presential_monthly AS pm, virtual_service AS vs, visit_periodicity AS per, seller_id AS sid, is_active AS ativo, cnpj, customer_type::text AS tipo FROM customers WHERE id = ${customerId} LIMIT 1`))[0];
  if (!cr) return null;
  const HOJE = sql`(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
  let pm = cr.pm === true && cr.ativo !== false;
  // Carteira de telemarketing é sempre virtual — a regra é só de vendedor externo.
  try { if (pm && cr.sid && (await __telemarketingSellerIds()).has(String(cr.sid))) pm = false; } catch { /* noop */ }
  // (dez/2026) Só carteira de VENDEDOR (fora as carteiras-canal) e só PESSOA JURÍDICA.
  if (pm && !cicloPresencialElegivel({ sellerId: cr.sid, cnpj: cr.cnpj, tipo: cr.tipo })) pm = false;

  const futuras = rr(await db.execute(sql`
    SELECT id, to_char(scheduled_date::date, 'YYYY-MM-DD') AS d, COALESCE(is_virtual, false) AS v, COALESCE(ciclo_presencial, false) AS cp
      FROM visit_agenda
     WHERE customer_id = ${customerId}
       AND COALESCE(visit_status, 'pending') = 'pending'
       AND COALESCE(forcada, '') = ''
       AND scheduled_date::date > ${HOJE}
     ORDER BY scheduled_date`));
  let alterados = 0;
  const gravar = async (row: any, virtual: boolean, ciclo: boolean) => {
    if (row.v === virtual && row.cp === ciclo) return;
    await db.execute(sql`UPDATE visit_agenda SET is_virtual = ${virtual}, ciclo_presencial = ${ciclo}, updated_at = now() WHERE id = ${row.id}`);
    alterados++;
  };

  if (!pm) {
    // Fora da regra: só tira a marca de ciclo (o tipo da visita é do motor normal).
    await db.execute(sql`UPDATE visit_agenda SET ciclo_presencial = false WHERE customer_id = ${customerId} AND COALESCE(ciclo_presencial, false) = true AND COALESCE(visit_status, 'pending') = 'pending' AND scheduled_date::date >= ${HOJE}`);
    return { modo: 'fora', padrao: '', alterados: 0 };
  }

  if (cr.vs !== true) {
    // DEMOVIDO: toda a periodicidade presencial até a 1ª visita com check-in.
    for (const row of futuras) await gravar(row, false, false);
    return { modo: 'demovido', padrao: futuras.map(() => 'P').join(' '), alterados };
  }

  // 🗓️ CICLO PRESENCIAL POR MÊS (dez/2026, regra do Flavio): conta em MESES de calendário,
  // não em número de visitas. A 1ª visita do mês-alvo (ou a 1ª depois dele) é a PRESENCIAL:
  //   semanal  → presencial todo mês;
  //   quinzenal → presencial a cada 2 meses;
  //   mensal   → 1 mês virtual, o seguinte presencial (a cada 2 meses).
  // O mês-alvo conta da última presencial REALIZADA (check-in ou concluída; a de HOJE pendente
  // também conta). Sem nenhuma presencial, a próxima visita já é presencial.
  const N = CICLO_PRESENCIAL_MESES[String(cr.per || 'semanal')] || 1;
  const mesIdx = (d: string) => { const [y, m] = String(d).slice(0, 10).split('-').map(Number); return y * 12 + (m - 1); };
  const ult = rr(await db.execute(sql`
    SELECT to_char(GREATEST(
      (SELECT MAX(scheduled_date::date) FROM visit_agenda
        WHERE customer_id = ${customerId} AND COALESCE(is_virtual, false) = false
          AND COALESCE(visit_status, 'pending') <> 'cancelled' AND scheduled_date::date <= ${HOJE}
          AND (actual_check_in IS NOT NULL OR visit_status = 'completed' OR scheduled_date::date = ${HOJE})),
      (SELECT MAX((checkpoint_time AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date) FROM route_checkpoints
        WHERE customer_id = ${customerId} AND checkpoint_type = 'check_in')
    ), 'YYYY-MM-DD') AS d`))[0]?.d;
  let mesAlvo: number | null = ult ? mesIdx(ult) + N : null;
  // A visita presencial de HOJE (se houver) ganha a marca do ciclo — selo no Fechar Rota/Inbox.
  try {
    await db.execute(sql`UPDATE visit_agenda SET ciclo_presencial = true
      WHERE customer_id = ${customerId} AND COALESCE(is_virtual, false) = false
        AND COALESCE(visit_status, 'pending') = 'pending' AND scheduled_date::date = ${HOJE}
        AND COALESCE(ciclo_presencial, false) = false`);
  } catch { /* noop */ }

  const padrao: string[] = [];
  let diaAnt = ''; let presDia = false;
  for (const row of futuras) {
    if (row.d !== diaAnt) {
      diaAnt = row.d;
      const mi = mesIdx(row.d);
      presDia = mesAlvo === null || mi >= mesAlvo;
      if (presDia) mesAlvo = mi + N;
      padrao.push(presDia ? 'P' : 'V');
    }
    await gravar(row, !presDia, presDia);
  }
  return { modo: 'virtual', n: N, padrao: padrao.join(' '), alterados };
}

let __tmIdsCache: { at: number; ids: Set<string> } | null = null;
async function __telemarketingSellerIds(): Promise<Set<string>> {
  if (__tmIdsCache && Date.now() - __tmIdsCache.at < 10 * 60 * 1000) return __tmIdsCache.ids;
  const ids = new Set<string>();
  try {
    const r: any = await db.execute(sql`SELECT id, omie_vendor_code FROM users WHERE role = 'telemarketing'`);
    for (const u of ((r.rows || r) as any[])) { if (u.id) ids.add(String(u.id)); if (u.omie_vendor_code) ids.add(String(u.omie_vendor_code)); }
  } catch { /* sem cache: segue sem forçar virtual */ }
  __tmIdsCache = { at: Date.now(), ids };
  return ids;
}

export async function regenerateCustomerAgenda(customerId: string): Promise<number> {
  const n = await __regenerateCustomerAgendaCore(customerId);
  // 🏢 Ciclo presencial do cliente virtual: aplica SEMPRE depois de regravar a agenda.
  try { await aplicarCicloPresencial(customerId); } catch (e: any) { console.warn('[agenda] ciclo presencial:', e?.message); }
  return n;
}

async function __regenerateCustomerAgendaCore(customerId: string): Promise<number> {
  const { calculateNextVisitDate, datasPelaRegra, normalizarSemana } = await import('../shared/visitSchedule');
  await ensureAgendaForcadaColumn();
  const rows = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!rows.length) return 0;
  const c: any = { ...rows[0] };
  // Cliente de carteira de telemarketing → agenda sempre virtual (mesma regra da antiga regen TM).
  try { if (c.sellerId && (await __telemarketingSellerIds()).has(String(c.sellerId))) c.virtualService = true; } catch { /* noop */ }
  // 🚫 LEADS não geram agenda por periodicidade — aparecem só pela DATA do próximo contato.
  if (c.isLead === true) return 0;
  // 🚫 FORNECEDOR / COLABORADOR não entram em rota nem em agenda de visitas.
  if (c.isSupplier === true || c.isColaborador === true) return 0;

  // Dias cadastrados: versão bruta (p/ o motor calculateNextVisitDate) + numérica (p/ checagem).
  let weekdaysRaw: any[] = [];
  try { const p = typeof c.weekdays === 'string' ? JSON.parse(c.weekdays) : c.weekdays; weekdaysRaw = Array.isArray(p) ? p : (p != null ? [p] : []); } catch { weekdaysRaw = []; }
  const weekdayNums = __agendaParseWeekdays(c.weekdays);

  // 📥 CADASTRO INCOMPLETO → solicitação automática p/ a Inbox (não bloqueia, não duplica).
  try {
    const faltando = __detectCadastroIncompleto(c, weekdayNums);
    if (faltando.length) void __flagCadastroIncompletoInbox(c, faltando);
  } catch (e: any) { console.warn('[agenda] checagem de cadastro incompleto falhou:', e?.message); }

  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const tomorrow = new Date(today); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const serviceStart = c.serviceStartDate ? new Date(c.serviceStartDate) : undefined;
  // 🏁 INÍCIO DO FORNECIMENTO FUTURO: o cliente ainda NÃO é atendido, então NÃO pode ter visita
  // antes dessa data — nem a de HOJE. Remove as pendentes anteriores ao início (inválidas) antes
  // de recriar a agenda a partir do início. (Ex.: Início 28/10 não pode manter uma visita de 14/10.)
  if (serviceStart && serviceStart.getTime() > today.getTime()) {
    const ss = new Date(serviceStart); ss.setUTCHours(0, 0, 0, 0);
    await db.delete(visitAgenda).where(and(
      eq(visitAgenda.customerId, customerId),
      eq(visitAgenda.visitStatus, 'pending'),
      lt(visitAgenda.scheduledDate, ss),
      __naoForcada,
    ));
  }
  // 🛡️ NUNCA remove a ocorrência de HOJE (nem o passado) — exceto o caso de início futuro acima:
  // só limpa o resíduo pendente de AMANHÃ em diante. Assim a Rota do Dia não encolhe quando a
  // regeneração roda no meio do dia — mesma proteção da regeneração de telemarketing.
  await db.delete(visitAgenda).where(and(
    eq(visitAgenda.customerId, customerId),
    eq(visitAgenda.visitStatus, 'pending'),
    gte(visitAgenda.scheduledDate, tomorrow),
    __naoForcada,
  ));

  let periodicity = c.visitPeriodicity || 'semanal';
  let targetWeekdays: any[] = weekdaysRaw;

  // 🧭 FALLBACK "regra dos leads": cliente SEM dia de rota é alocado pela COORDENADA
  // (dia de rota da região dos clientes do vendedor) com periodicidade SEMANAL, até o
  // cadastro ser regularizado. Sem coordenada/vendedor não há como rotear → só a Inbox trata.
  if (weekdayNums.length === 0) {
    const lat = Number(c.latitude), lng = Number(c.longitude);
    let wd: number | null = null;
    if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && c.sellerId) {
      const sellerCusts = await __agendaSellerCustomers(String(c.sellerId), customerId);
      wd = __agendaRegionWeekday(sellerCusts, lat, lng);
    }
    if (wd === null) return 0; // sem coordenada/vendedor/região → aguarda regularização (Inbox)
    targetWeekdays = [['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'][wd]];
    periodicity = 'semanal'; // regra dos leads
  }

  // 🏢 VISITA PRESENCIAL POR CICLO (cliente virtual de vendedor externo, presential_monthly):
  // a agenda é gerada normalmente (cadência da periodicidade) e, ao final, aplicarCicloPresencial()
  // decide QUAIS dessas visitas são presenciais (ver regra lá). Cliente DEMOVIDO (virtualService=
  // false, por falta de check-in) segue a periodicidade inteira como presencial.

  // 🏙️ BRASÍLIA (DF): a âncora do agendamento é a ÚLTIMA ENTREGA (swimlane "Entregue" do
  // Pipeline de Faturamento), NÃO o calendário. Ex.: cliente quinzenal na seg que só recebeu
  // o produto 10 dias depois → o próximo ciclo parte da data de entrega (+ periodicidade),
  // caindo no dia de rota mais próximo (pode dar 14 ou 16 dias). Sem entrega registrada,
  // cai nas regras normais (calendário / semana do mês) abaixo.
  const __chave = (v: any) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s*\([^)]*\)\s*$/, '').trim();
  const isBrasilia = __chave(c.city) === 'BRASILIA' || __chave(c.state) === 'DF';
  if (isBrasilia) {
    try {
      const er: any = await db.execute(sql`
        SELECT MAX(h->>'changedAt') AS ultima
          FROM billing_pipeline bp,
               jsonb_array_elements(COALESCE(bp.stage_history, '[]'::jsonb)) h
         WHERE bp.customer_id = ${customerId}
           AND h->>'stage' = 'entregue'`);
      const ultimaStr = ((er.rows || er) as any[])[0]?.ultima || null;
      const entrega = ultimaStr ? new Date(String(ultimaStr).slice(0, 10) + 'T00:00:00') : null;
      if (entrega && !isNaN(entrega.getTime())) {
        const bsbDatas: Date[] = [];
        let cursor = entrega;
        // Encadeia a partir da entrega até juntar 4 visitas futuras. O dia de rota mais próximo
        // ao fim da periodicidade sai do próprio calculateNextVisitDate (findNearestWeekday).
        for (let i = 0; i < 200 && bsbDatas.length < 4; i++) {
          const nx = calculateNextVisitDate({ weekdays: targetWeekdays, periodicity, lastCompletedDate: cursor, serviceStartDate: serviceStart }).nextDate;
          if (nx <= cursor) break; // trava anti-loop
          cursor = nx;
          if (nx >= today) bsbDatas.push(nx);
        }
        if (bsbDatas.length) {
          console.log(`🏙️ [agenda][BSB] ${c.fantasyName || c.name}: âncora=entrega ${String(ultimaStr).slice(0,10)} → ${bsbDatas.map(d=>d.toISOString().slice(0,10)).join(', ')}`);
          return await __gravarAgendaDatas(c, periodicity, bsbDatas);
        }
      }
    } catch (e: any) { console.warn('[agenda][BSB] última entrega (pipeline) falhou:', e?.message); }
    // sem entrega registrada → segue as regras normais abaixo.
  }

  // 📅 SEMANA DE ATENDIMENTO: cliente com semana fixa ("última terça") tem as
  // datas vindas do CALENDÁRIO, não do encadeamento por intervalo —
  // calculateNextVisitDate não tem como respeitar "qual semana do mês".
  // Mesma regra de reprogramarAgenda (carteira-reclassificacao-routes), senão a Rota do
  // Dia e a Agenda da Carteira mostrariam datas diferentes para o mesmo cliente.
  const semanaRegra = normalizarSemana(c.semanaAtendimento);
  if (semanaRegra !== 'toda') {
    const DIA_NUM_REGRA: Record<string, number> = { Dom: 0, Seg: 1, Ter: 2, Qua: 3, Qui: 4, Sex: 5, Sab: 6 };
    const alvos = (targetWeekdays as any[])
      .map((d) => DIA_NUM_REGRA[String(d)])
      .filter((n) => n !== undefined && n >= 1 && n <= 5);
    if (alvos.length) {
      const fimJanela = new Date(today);
      fimJanela.setMonth(fimJanela.getMonth() + 5); // 5 meses cobrem 4 visitas até no mensal
      const daRegra = datasPelaRegra(today, fimJanela, alvos, semanaRegra)
        .filter((d) => !serviceStart || d >= serviceStart)
        .slice(0, 4);
      if (daRegra.length) return await __gravarAgendaDatas(c, periodicity, daRegra);
    }
  }

  // 📅 SEMANAL "toda semana" (30/nov/2026): pelo CALENDÁRIO — TODOS os dias de rota de cada
  // semana. O encadeamento por intervalo (+7 dias a partir da última visita) só repetia o 1º dia
  // e o cliente com 2+ dias de rota (ex.: ter a sex) perdia os outros dias da semana.
  if (semanaRegra === 'toda' && String(periodicity || '').toLowerCase().startsWith('seman')) {
    const DIA_NUM_S: Record<string, number> = { Dom: 0, Seg: 1, Ter: 2, Qua: 3, Qui: 4, Sex: 5, Sab: 6 };
    let alvosS = (targetWeekdays as any[])
      .map((d) => DIA_NUM_S[String(d)])
      .filter((n) => n !== undefined && n >= 1 && n <= 5);
    if (!alvosS.length && targetWeekdays === weekdaysRaw) alvosS = weekdayNums.filter((n: number) => n >= 1 && n <= 5);
    alvosS = Array.from(new Set(alvosS));
    if (alvosS.length) {
      const fimJanela = new Date(today);
      fimJanela.setDate(fimJanela.getDate() + 42);
      const daRegra = datasPelaRegra(today, fimJanela, alvosS, 'toda')
        .filter((d) => !serviceStart || d >= serviceStart)
        .slice(0, 4 * alvosS.length); // 4 semanas
      if (daRegra.length) return await __gravarAgendaDatas(c, periodicity, daRegra);
    }
  }

  // Sem semana fixa: encadeia por intervalo. ÂNCORA (regra unificada com a geração em massa):
  //   1) Data de Início do Fornecimento (serviceStart) — o núcleo faseia nela;
  //   2) em branco → ÚLTIMO DIA DE VISITA agendado (<= hoje), para continuar a cadência conforme
  //      periodicidade e dia de rota (NÃO o último atendimento real do cliente);
  //   3) sem nenhum → a partir de hoje pela regra.
  let ancoraUV: Date | null = null;
  if (!serviceStart) {
    try {
      const uv: any = await db.execute(sql`SELECT MAX(scheduled_date) AS d FROM visit_agenda WHERE customer_id = ${customerId} AND scheduled_date::date <= CURRENT_DATE`);
      const d = ((uv.rows || uv) as any[])[0]?.d;
      if (d) ancoraUV = new Date(d);
    } catch { /* noop */ }
  }
  let dates: Date[] = [];
  try {
    // 1ª data futura: avança a partir da âncora (última visita) até cair em >= hoje; ou parte de hoje.
    let cursor: Date | null = ancoraUV ? new Date(ancoraUV) : null;
    let first: Date | null = null; let guard = 0;
    while (guard++ < 400) {
      const nx = calculateNextVisitDate(cursor
        ? { weekdays: targetWeekdays, periodicity, lastCompletedDate: cursor, serviceStartDate: serviceStart }
        : { weekdays: targetWeekdays, periodicity, referenceDate: today, serviceStartDate: serviceStart }).nextDate;
      if (cursor && nx.getTime() <= cursor.getTime()) break; // trava anti-loop
      cursor = nx;
      if (nx >= today) { first = nx; break; }
    }
    if (!first) return 0;
    dates.push(first);
    let last = first;
    for (let i = 0; i < 3; i++) {
      const nx = calculateNextVisitDate({ weekdays: targetWeekdays, periodicity, lastCompletedDate: last, serviceStartDate: serviceStart }).nextDate;
      dates.push(nx); last = nx;
    }
  } catch { return 0; }

  return await __gravarAgendaDatas(c, periodicity, dates);
}

/** Grava as datas na visit_agenda. Meio-dia UTC para nao virar o dia no fuso BRT. */
async function __gravarAgendaDatas(c: any, periodicity: string, dates: Date[]): Promise<number> {
  const days = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
  let created = 0;
  for (const dt of dates) {
    const ds = new Date(dt); ds.setUTCHours(12, 0, 0, 0);
    // 🛡️ Não duplica um dia que já tem linha (ex.: a visita de HOJE preservada no delete acima).
    const isoDay = ds.toISOString().slice(0, 10);
    let linhasDia: any[] = [];
    try {
      const jaTem: any = await db.execute(sql`SELECT id, visit_status, holiday_note FROM visit_agenda WHERE customer_id = ${c.id} AND scheduled_date::date = ${isoDay}::date`);
      linhasDia = (jaTem.rows || jaTem || []) as any[];
    } catch {
      const jaTem: any = await db.execute(sql`SELECT id, visit_status, NULL AS holiday_note FROM visit_agenda WHERE customer_id = ${c.id} AND scheduled_date::date = ${isoDay}::date`);
      linhasDia = (jaTem.rows || jaTem || []) as any[];
    }
    if (linhasDia.length > 0) {
      // Já tem visita válida, ou foi cancelada por decisão de FERIADO → mantém como está.
      if (linhasDia.some((r) => r.visit_status !== 'cancelled' || r.holiday_note)) continue;
      // (30/nov/2026) Só há linha CANCELADA antiga (sem feriado — resíduo de geração anterior):
      // ela bloqueava a data e o cliente perdia a visita (ex.: Mapah 02/12). Reativa a linha.
      try {
        await db.execute(sql`
          UPDATE visit_agenda
             SET visit_status = 'pending', scheduled_date = ${ds}, route_day = ${days[ds.getUTCDay()]},
                 recurrence_type = ${periodicity}, is_virtual = ${c.virtualService || false}, seller_id = ${c.sellerId},
                 customer_name = ${c.fantasyName || c.name}, actual_check_in = NULL, actual_check_out = NULL, updated_at = now()
           WHERE id = ${linhasDia[0].id}`);
        created++;
      } catch (e: any) { console.warn('[agenda] reativar linha cancelada:', e?.message); }
      continue;
    }
    await db.insert(visitAgenda).values({
      customerId: c.id,
      sellerId: c.sellerId,
      scheduledDate: ds,
      routeDay: days[ds.getUTCDay()],
      recurrenceType: periodicity,
      isVirtual: c.virtualService || false,
      visitStatus: 'pending',
      customerName: c.fantasyName || c.name,
      customerLatitude: c.latitude || null,
      customerLongitude: c.longitude || null,
      customerAddress: c.address || null,
    }).onConflictDoNothing();
    created++;
  }
  // 🎌 Feriados: reaplica os deslocamentos (antecipação/postergação) às datas que
  // caíram em feriado desta região. Auto-cura a cada regeneração. Nunca derruba.
  try {
    const { applyHolidayShiftsForCustomer } = await import('./holidays-routes');
    await applyHolidayShiftsForCustomer(c.id);
  } catch (e: any) { console.warn('[agenda] holiday shift:', e?.message); }
  return created;
}

// Função LEGACY para gerar visitas (apenas para clientes sem weekdays configurados)
async function generateVisitsForCustomerLegacy(customer: any): Promise<number> {
  let generatedCount = 0;
  const today = getBrazilToday();
  
  // Calcular a data base para gerar próximas visitas
  let baseDate = customer.serviceStartDate ? normalizeToBrazilDate(new Date(customer.serviceStartDate)) : today;
  
  // Se a data de início é no futuro, usar ela como base
  if (baseDate > today) {
    // Gerar a primeira visita na data de início do fornecimento
    await db.insert(visitAgenda).values({
      customerId: customer.id,
      sellerId: customer.sellerId,
      scheduledDate: baseDate,
      routeDay: getRouteDay(baseDate),
      recurrenceType: customer.visitPeriodicity || 'semanal',
      isVirtual: customer.virtualService || false,
      visitStatus: 'pending',
      customerName: customer.name,
      customerLatitude: customer.latitude || null,
      customerLongitude: customer.longitude || null,
      customerAddress: customer.address || null,
    }).onConflictDoNothing();
    generatedCount++;
    
    // Gerar as próximas 3 visitas baseado na periodicidade
    let nextDate = baseDate;
    for (let i = 0; i < 3; i++) {
      nextDate = getNextVisitDate(nextDate, customer.visitPeriodicity);
      await db.insert(visitAgenda).values({
        customerId: customer.id,
        sellerId: customer.sellerId,
        scheduledDate: nextDate,
        routeDay: getRouteDay(nextDate),
        recurrenceType: customer.visitPeriodicity || 'semanal',
        isVirtual: customer.virtualService || false,
        visitStatus: 'pending',
        customerName: customer.name,
        customerLatitude: customer.latitude || null,
        customerLongitude: customer.longitude || null,
        customerAddress: customer.address || null,
      }).onConflictDoNothing();
      generatedCount++;
    }
  } else {
    // Para clientes que já deveriam ter início do fornecimento, calcular próxima visita
    const daysSinceStart = Math.floor((today.getTime() - baseDate.getTime()) / (1000 * 60 * 60 * 24));
    let intervalDays = 7; // Default semanal
    
    switch (customer.visitPeriodicity) {
      case 'quinzenal':
        intervalDays = 14;
        break;
      case 'mensal':
        intervalDays = 30;
        break;
      case 'bimestral':
        intervalDays = 60;
        break;
    }
    
    // Calcular quantas visitas já deveriam ter acontecido
    const missedVisits = Math.floor(daysSinceStart / intervalDays);
    
    // Gerar próxima visita baseada no ciclo
    const nextVisitDate = new Date(baseDate);
    nextVisitDate.setDate(nextVisitDate.getDate() + ((missedVisits + 1) * intervalDays));
    
    // Se a próxima visita é hoje ou no futuro, gerar ela e mais algumas
    if (nextVisitDate >= today) {
      await db.insert(visitAgenda).values({
        customerId: customer.id,
        sellerId: customer.sellerId,
        scheduledDate: nextVisitDate,
        routeDay: getRouteDay(nextVisitDate),
        recurrenceType: customer.visitPeriodicity || 'semanal',
        isVirtual: customer.virtualService || false,
        visitStatus: 'pending',
        customerName: customer.name,
        customerLatitude: customer.latitude || null,
        customerLongitude: customer.longitude || null,
        customerAddress: customer.address || null,
      }).onConflictDoNothing();
      generatedCount++;
      
      // Gerar mais 2 visitas futuras
      let subsequentDate = nextVisitDate;
      for (let i = 0; i < 2; i++) {
        subsequentDate = getNextVisitDate(subsequentDate, customer.visitPeriodicity);
        await db.insert(visitAgenda).values({
          customerId: customer.id,
          sellerId: customer.sellerId,
          scheduledDate: subsequentDate,
          routeDay: getRouteDay(subsequentDate),
          recurrenceType: customer.visitPeriodicity || 'semanal',
          isVirtual: customer.virtualService || false,
          visitStatus: 'pending',
          customerName: customer.name,
          customerLatitude: customer.latitude || null,
          customerLongitude: customer.longitude || null,
          customerAddress: customer.address || null,
        }).onConflictDoNothing();
        generatedCount++;
      }
    }
  }
  
  return generatedCount;
}

// Função principal para gerar agenda de visitas
export async function generateVisitAgenda(): Promise<{ processed: number; generated: number }> {
  console.log('🗓️ Iniciando geração automática de agenda de visitas...');
  
  try {
    // Buscar todos os clientes ativos que têm data de início do fornecimento e vendedor associado
    const eligibleCustomers = await db.select()
      .from(customers)
      .where(
        and(
          eq(customers.isActive, true),
          sql`(${customers.isSupplier} IS NOT TRUE)`, // fornecedor nao gera agenda de visitas
          sql`(${customers.isLead} IS NOT TRUE)`, // 🚫 lead nao gera agenda de periodicidade
          isNotNull(customers.serviceStartDate),
          isNotNull(customers.sellerId)
        )
      );
    
    console.log(`📋 Encontrados ${eligibleCustomers.length} clientes elegíveis para geração de agenda`);
    
    let totalGenerated = 0;
    
    for (const customer of eligibleCustomers) {
      try {
        const generated = await generateVisitsForCustomer(customer);
        totalGenerated += generated;
        
        if (generated > 0) {
          console.log(`✅ Cliente ${customer.name}: ${generated} visitas geradas`);
        }
      } catch (error) {
        console.error(`❌ Erro ao gerar visitas para cliente ${customer.name}:`, error);
      }
    }
    
    console.log(`🎉 Geração concluída: ${totalGenerated} visitas criadas para ${eligibleCustomers.length} clientes`);
    
    return {
      processed: eligibleCustomers.length,
      generated: totalGenerated
    };
    
  } catch (error) {
    console.error('❌ Erro na geração automática de agenda:', error);
    throw error;
  }
}

// Função para sincronizar COMPLETAMENTE os cards futuros (deletar incorretos e criar faltantes)
export async function syncFutureSalesCards(monthsAhead: number = 2): Promise<{
  processed: number;
  created: number;
  deleted: number;
  errors: number;
}> {
  console.log(`🔄 [SYNC-CARDS] Sincronizando cards futuros para ${monthsAhead} meses...`);
  
  const startTime = Date.now();
  const today = dataCalendario(hojeBR());
  today.setHours(0, 0, 0, 0);
  
  const targetDate = new Date(today);
  targetDate.setMonth(targetDate.getMonth() + monthsAhead);
  
  console.log(`📊 [SYNC-CARDS] Janela: ${today.toISOString().split('T')[0]} até ${targetDate.toISOString().split('T')[0]}`);
  
  const stats = {
    processed: 0,
    created: 0,
    deleted: 0,
    errors: 0
  };
  
  try {
    const { salesCards } = await import('../shared/schema');
    const { calculateNextVisitDate } = await import('../shared/visitSchedule');
    const { storage } = await import('./storage');
    const { inArray, notInArray } = await import('drizzle-orm');
    
    // Buscar todos os clientes ativos com periodicidade e weekdays configurados
    const activeCustomers = await db.select({
      id: customers.id,
      name: customers.name,
      sellerId: customers.sellerId,
      visitPeriodicity: customers.visitPeriodicity,
      weekdays: customers.weekdays,
      serviceStartDate: customers.serviceStartDate
    })
    .from(customers)
    .where(
      and(
        eq(customers.isActive, true),
        sql`(${customers.isSupplier} IS NOT TRUE)`, // fornecedor nao gera agenda de visitas
        isNotNull(customers.visitPeriodicity),
        isNotNull(customers.weekdays)
      )
    );
    
    console.log(`📊 [SYNC-CARDS] Encontrados ${activeCustomers.length} clientes ativos`);
    
    for (const customer of activeCustomers) {
      try {
        stats.processed++;
        
        // Parsear weekdays com fallback para formato legado
        let parsedWeekdays;
        try {
          if (typeof customer.weekdays === 'string') {
            // Tentar JSON.parse primeiro
            parsedWeekdays = JSON.parse(customer.weekdays);
          } else {
            parsedWeekdays = customer.weekdays;
          }
        } catch (parseError) {
          // Fallback: tentar converter formato legado "segunda,terça,quarta" para array
          if (typeof customer.weekdays === 'string' && customer.weekdays.includes(',')) {
            parsedWeekdays = customer.weekdays.split(',').map(d => d.trim());
            console.log(`⚠️ [SYNC-CARDS] ${customer.name}: weekdays em formato legado, convertido automaticamente`);
          } else {
            console.log(`❌ [SYNC-CARDS] ${customer.name}: weekdays inválido, pulando`);
            continue;
          }
        }
        
        if (!Array.isArray(parsedWeekdays) || parsedWeekdays.length === 0) {
          continue;
        }
        
        // Calcular todas as datas corretas para este cliente nos próximos 2 meses
        const correctDates: Date[] = [];
        
        const svcStart = customer.serviceStartDate ? new Date(customer.serviceStartDate) : undefined;
        // PRIMEIRA visita: próximo dia da semana (sem considerar periodicidade),
        // respeitando a data de início do fornecimento como âncora quando houver.
        const firstVisit = calculateNextVisitDate({
          weekdays: parsedWeekdays as any[],
          periodicity: customer.visitPeriodicity as any,
          lastCompletedDate: undefined, // Sem última visita = próximo dia da semana
          referenceDate: today, // Usar hoje como referência (inclui hoje se for dia válido)
          serviceStartDate: svcStart,
        });
        
        if (firstVisit.nextDate <= targetDate) {
          correctDates.push(new Date(firstVisit.nextDate));
        }
        
        // VISITAS SEGUINTES: aplicar periodicidade a partir da primeira
        let currentDate = new Date(firstVisit.nextDate);
        while (currentDate <= targetDate) {
          const result = calculateNextVisitDate({
            weekdays: parsedWeekdays as any[],
            periodicity: customer.visitPeriodicity as any,
            lastCompletedDate: currentDate,
            serviceStartDate: svcStart,
          });

          if (result.nextDate > targetDate) break;
          
          // Evitar duplicar a primeira visita
          if (result.nextDate.getTime() !== firstVisit.nextDate.getTime()) {
            correctDates.push(new Date(result.nextDate));
          }
          
          currentDate = new Date(result.nextDate);
        }
        
        // Buscar todos os cards futuros pendentes deste cliente
        const existingCards = await db.select()
          .from(salesCards)
          .where(
            and(
              eq(salesCards.customerId, customer.id),
              inArray(salesCards.status, ['pending', 'in_progress']),
              gte(salesCards.scheduledDate, today),
              lte(salesCards.scheduledDate, targetDate)
            )
          );
        
        // Identificar cards a deletar (que não estão nas datas corretas)
        const correctDateStrings = correctDates.map(d => {
          const normalized = new Date(d);
          normalized.setHours(0, 0, 0, 0);
          return normalized.toISOString().split('T')[0];
        });
        
        // 🛡️ BLINDAGEM "CARD COM VENDA E UM PEDIDO, NAO E AGENDA" (28/jul/2026)
        // Card de visita nasce VAZIO (sem valor e sem produtos). Card com sale_value > 0 ou
        // com produtos e um PEDIDO REAL (hotsite/instagram/vendedor) — a rotina de agenda
        // NUNCA pode apaga-lo. Causa do sumico do pedido WEB-1785189596269 (27/jul/2026):
        // pedido do hotsite nasce status='pending' e caia nesta varredura da meia-noite.
        const cardsToDelete = existingCards.filter(card => {
          if (cardTemVenda(card)) return false; // pedido real: PRESERVA
          const cardDate = new Date(card.scheduledDate);
          cardDate.setHours(0, 0, 0, 0);
          const cardDateStr = cardDate.toISOString().split('T')[0];
          return !correctDateStrings.includes(cardDateStr);
        });

        // Deletar cards incorretos em batch
        if (cardsToDelete.length > 0) {
          const cardIds = cardsToDelete.map(c => c.id);
          // 2a trava, no proprio SQL: mesmo que a lista acima venha errada, o banco recusa
          // apagar qualquer card que tenha venda ou produtos.
          await db.delete(salesCards).where(and(
            inArray(salesCards.id, cardIds),
            sql`(${salesCards.saleValue} IS NULL OR ${salesCards.saleValue}::numeric = 0)`,
            sql`(${salesCards.products} IS NULL OR jsonb_typeof(${salesCards.products}) <> 'array' OR jsonb_array_length(${salesCards.products}) = 0)`
          ));
          stats.deleted += cardsToDelete.length;
        }
        
        // Identificar datas faltantes
        const existingDateStrings = existingCards
          .filter(card => !cardsToDelete.find(c => c.id === card.id))
          .map(card => {
            const d = new Date(card.scheduledDate);
            d.setHours(0, 0, 0, 0);
            return d.toISOString().split('T')[0];
          });
        
        const datesToCreate = correctDates.filter(date => {
          const dateStr = new Date(date).toISOString().split('T')[0];
          return !existingDateStrings.includes(dateStr);
        });
        
        // Criar cards faltantes em batch
        if (datesToCreate.length > 0) {
          const cardsToInsert = datesToCreate.map(date => ({
            customerId: customer.id,
            sellerId: customer.sellerId,
            status: 'pending' as const,
            scheduledDate: date,
            routeDay: getRouteDay(date),
            recurrenceType: customer.visitPeriodicity || 'semanal',
            isRecurring: true,
            createdAt: agora(),
            updatedAt: agora()
          }));
          
          await db.insert(salesCards).values(cardsToInsert).onConflictDoNothing();
          stats.created += datesToCreate.length;
        }
        
        // Log apenas se houver mudanças significativas (mais de 5 cards)
        if (cardsToDelete.length > 5 || datesToCreate.length > 5) {
          console.log(`📝 [SYNC-CARDS] ${customer.name}: +${datesToCreate.length} criados, -${cardsToDelete.length} deletados`);
        }
        
      } catch (error) {
        console.error(`❌ [SYNC-CARDS] Erro ao processar ${customer.name}:`, error);
        stats.errors++;
      }
    }
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    
    console.log(`✨ [SYNC-CARDS] Sincronização concluída em ${duration}s:`);
    console.log(`   - Clientes processados: ${stats.processed}`);
    console.log(`   - Cards criados: ${stats.created}`);
    console.log(`   - Cards deletados: ${stats.deleted}`);
    console.log(`   - Erros: ${stats.errors}`);
    
    return stats;
    
  } catch (error) {
    console.error('❌ [SYNC-CARDS] Erro na sincronização:', error);
    throw error;
  }
}

// Função para garantir cobertura de 2 meses de agenda futura (usando sales_cards)
export async function ensureFutureAgendaCoverage(monthsAhead: number = 2): Promise<{
  processed: number;
  generated: number;
  skipped: number;
  errors: number;
}> {
  console.log(`📅 [FUTURE-AGENDA] Verificando cobertura de ${monthsAhead} meses futuros...`);
  
  const startTime = Date.now();
  const today = dataCalendario(hojeBR());
  today.setHours(0, 0, 0, 0);
  
  // Data limite: hoje + monthsAhead meses
  const targetDate = new Date(today);
  targetDate.setMonth(targetDate.getMonth() + monthsAhead);
  
  console.log(`📊 [FUTURE-AGENDA] Janela de geração: ${today.toISOString().split('T')[0]} até ${targetDate.toISOString().split('T')[0]}`);
  
  const stats = {
    processed: 0,
    generated: 0,
    skipped: 0,
    errors: 0
  };
  
  try {
    const { salesCards } = await import('../shared/schema');
    const { storage } = await import('./storage');
    const { sql } = await import('drizzle-orm');
    const { calculateNextVisitDate } = await import('../shared/visitSchedule');
    
    // Buscar todos os clientes ativos com periodicidade configurada
    const activeCustomers = await db.select({
      id: customers.id,
      name: customers.name,
      visitPeriodicity: customers.visitPeriodicity,
      weekdays: customers.weekdays
    })
    .from(customers)
    .where(
      and(
        eq(customers.isActive, true),
        sql`(${customers.isSupplier} IS NOT TRUE)`, // fornecedor nao gera agenda de visitas
        isNotNull(customers.visitPeriodicity),
        isNotNull(customers.weekdays)
      )
    );
    
    console.log(`📊 [FUTURE-AGENDA] Encontrados ${activeCustomers.length} clientes ativos com periodicidade`);
    
    for (const customer of activeCustomers) {
      try {
        stats.processed++;
        
        // Validar e parsear weekdays com tratamento de erros robusto
        let parsedWeekdays;
        try {
          if (typeof customer.weekdays === 'string') {
            // Tentar parsear como JSON
            parsedWeekdays = JSON.parse(customer.weekdays);
          } else {
            parsedWeekdays = customer.weekdays;
          }
        } catch (parseError) {
          console.log(`⚠️ [FUTURE-AGENDA] ${customer.name}: weekdays inválido (não é JSON válido), pulando`);
          stats.skipped++;
          continue;
        }
        
        if (!parsedWeekdays || !Array.isArray(parsedWeekdays) || parsedWeekdays.length === 0) {
          console.log(`⚠️ [FUTURE-AGENDA] ${customer.name}: weekdays vazio ou inválido, pulando`);
          stats.skipped++;
          continue;
        }
        
        // Buscar último card pendente do cliente
        const lastCards = await db.select()
          .from(salesCards)
          .where(
            and(
              eq(salesCards.customerId, customer.id),
              eq(salesCards.status, 'pending')
            )
          )
          .orderBy(sql`${salesCards.scheduledDate} DESC`)
          .limit(1);
        
        if (lastCards.length === 0) {
          stats.skipped++;
          continue;
        }
        
        const lastCard = lastCards[0];
        let currentCardId = lastCard.id;
        let currentDate = new Date(lastCard.scheduledDate);
        let cardsGenerated = 0;
        
        // Seguir a cadeia de next_card_id até o último card
        let currentCard = lastCard;
        let chainLength = 0;
        const maxChainLength = 100; // Prevenir loops infinitos
        
        while (currentCard.nextCardId && chainLength < maxChainLength) {
          chainLength++;
          const nextCards = await db.select()
            .from(salesCards)
            .where(eq(salesCards.id, currentCard.nextCardId))
            .limit(1);
          
          if (nextCards.length === 0) break;
          
          currentCard = nextCards[0];
          currentCardId = currentCard.id;
          currentDate = new Date(currentCard.scheduledDate);
        }
        
        // Normalizar datas para comparação (remover horas/minutos)
        const currentDateOnly = new Date(currentDate);
        currentDateOnly.setHours(0, 0, 0, 0);
        const targetDateOnly = new Date(targetDate);
        targetDateOnly.setHours(0, 0, 0, 0);
        
        // Se o último card já está além ou igual à janela de 2 meses, pular este cliente
        if (currentDateOnly >= targetDateOnly) {
          console.log(`⏭️ [FUTURE-AGENDA] ${customer.name}: último card em ${currentDateOnly.toISOString().split('T')[0]} (janela até ${targetDateOnly.toISOString().split('T')[0]}), pulando`);
          stats.skipped++;
          continue;
        }
        
        console.log(`🔄 [FUTURE-AGENDA] ${customer.name}: último card em ${currentDateOnly.toISOString().split('T')[0]}, gerando até ${targetDateOnly.toISOString().split('T')[0]}`);
        
        // Gerar cards até cobrir targetDate
        while (currentDate < targetDate) {
          try {
            // Calcular próxima data
            const result = calculateNextVisitDate({
              weekdays: parsedWeekdays as any[],
              periodicity: customer.visitPeriodicity as any,
              lastCompletedDate: currentDate
            });
            
            const nextDate = result.nextDate;
            
            // Se próxima data ultrapassa targetDate, parar
            if (nextDate > targetDate) break;
            
            // Gerar próximo card usando storage
            const newCard = await storage.generateNextSalesCard(currentCardId);
            
            if (!newCard) {
              console.log(`⚠️ [FUTURE-AGENDA] Cliente ${customer.name}: generateNextSalesCard retornou NULL`);
              break;
            }
            
            currentCardId = newCard.id;
            currentDate = new Date(newCard.scheduledDate);
            cardsGenerated++;
            stats.generated++;
            
          } catch (error) {
            console.error(`❌ [FUTURE-AGENDA] Erro ao gerar card para ${customer.name}:`, error);
            stats.errors++;
            break;
          }
        }
        
        if (cardsGenerated > 0) {
          console.log(`✅ [FUTURE-AGENDA] ${customer.name}: ${cardsGenerated} cards gerados`);
        }
        
      } catch (error) {
        console.error(`❌ [FUTURE-AGENDA] Erro ao processar ${customer.name}:`, error);
        stats.errors++;
      }
    }
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    
    console.log(`✨ [FUTURE-AGENDA] Verificação concluída em ${duration}s:`);
    console.log(`   - Clientes processados: ${stats.processed}`);
    console.log(`   - Cards gerados: ${stats.generated}`);
    console.log(`   - Clientes pulados: ${stats.skipped}`);
    console.log(`   - Erros: ${stats.errors}`);
    
    // Registrar histórico no systemSettings
    try {
      const { systemSettings } = await import('../shared/schema');
      const historyKey = 'future_agenda_history';
      
      console.log('💾 [FUTURE-AGENDA] Salvando histórico de execução...');
      
      const existingSettings = await db.select()
        .from(systemSettings)
        .where(eq(systemSettings.key, historyKey))
        .limit(1);
      
      const newEntry = {
        timestamp: agora().toISOString(),
        monthsAhead,
        processed: stats.processed,
        generated: stats.generated,
        skipped: stats.skipped,
        errors: stats.errors,
        durationSeconds: parseFloat(duration)
      };
      
      if (existingSettings.length > 0) {
        console.log('📝 [FUTURE-AGENDA] Atualizando histórico existente...');
        const history = JSON.parse(existingSettings[0].value || '[]');
        history.unshift(newEntry);
        
        // Manter apenas últimas 30 execuções
        const trimmedHistory = history.slice(0, 30);
        
        await db.update(systemSettings)
          .set({ 
            value: JSON.stringify(trimmedHistory),
            updatedAt: agora()
          })
          .where(eq(systemSettings.key, historyKey));
        
        console.log('✅ [FUTURE-AGENDA] Histórico atualizado com sucesso');
      } else {
        console.log('📝 [FUTURE-AGENDA] Criando novo registro de histórico...');
        await db.insert(systemSettings).values({
          key: historyKey,
          value: JSON.stringify([newEntry]),
          description: 'Histórico de execuções automáticas de geração de agenda futura',
          updatedBy: 'system'
        });
        
        console.log('✅ [FUTURE-AGENDA] Histórico criado com sucesso');
      }
    } catch (historyError: any) {
      console.error('⚠️ [FUTURE-AGENDA] Erro ao salvar histórico:');
      console.error('   Mensagem:', historyError.message);
      console.error('   Stack:', historyError.stack);
    }
    
    return stats;
    
  } catch (error) {
    console.error('❌ [FUTURE-AGENDA] Erro crítico:', error);
    throw error;
  }
}

/**
 * Atualiza o permanent card do cliente quando há mudanças em weekdays, periodicidade, etc.
 * Com a arquitetura de permanent cards, cada cliente ativo tem apenas UM card permanente
 */
export async function updateExistingSalesCardsFromCustomer(customerId: string): Promise<{
  updated: number;
  reallocated: number;
}> {
  console.log(`🔄 [UPDATE-PERMANENT-CARD] Atualizando permanent card do cliente: ${customerId}`);
  
  try {
    const { salesCards, orderHistory } = await import('../shared/schema');
    const { calculateNextVisitDate } = await import('../shared/visitSchedule');
    const { desc } = await import('drizzle-orm');
    
    // Buscar dados atualizados do cliente
    const customer = await db.select()
      .from(customers)
      .where(eq(customers.id, customerId))
      .limit(1);
    
    if (!customer || customer.length === 0) {
      console.log(`⚠️ [UPDATE-PERMANENT-CARD] Cliente ${customerId} não encontrado`);
      return { updated: 0, reallocated: 0 };
    }
    
    const customerData = customer[0];
    
    // Buscar o permanent card deste cliente (deve ter apenas um)
    const permanentCards = await db.select()
      .from(salesCards)
      .where(
        and(
          eq(salesCards.customerId, customerId),
          eq(salesCards.isPermanent, true)
        )
      );
    
    if (!permanentCards || permanentCards.length === 0) {
      console.log(`ℹ️ [UPDATE-PERMANENT-CARD] Nenhum permanent card encontrado para cliente ${customerId}`);
      return { updated: 0, reallocated: 0 };
    }
    
    if (permanentCards.length > 1) {
      console.warn(`⚠️ [UPDATE-PERMANENT-CARD] Cliente ${customerId} tem ${permanentCards.length} permanent cards! Deveria ter apenas 1.`);
    }
    
    const card = permanentCards[0];
    console.log(`📊 [UPDATE-PERMANENT-CARD] Encontrado permanent card: ${card.id}`);
    
    // Preparar dados de atualização
    const updateData: any = {
      updatedAt: agora()
    };
    
    // Atualizar vendedor se mudou
    if (customerData.sellerId && customerData.sellerId !== card.sellerId) {
      updateData.sellerId = customerData.sellerId;
      console.log(`   🔄 Atualizando vendedor: ${card.sellerId} → ${customerData.sellerId}`);
    }
    
    // Atualizar coordenadas GPS se mudaram
    if (customerData.latitude !== null && customerData.latitude !== card.customerLatitude) {
      updateData.customerLatitude = customerData.latitude;
    }
    if (customerData.longitude !== null && customerData.longitude !== card.customerLongitude) {
      updateData.customerLongitude = customerData.longitude;
    }
    
    // Atualizar endereço se mudou
    if (customerData.address && customerData.address !== card.customerAddress) {
      updateData.customerAddress = customerData.address;
    }
    
    // Parsear weekdays do cliente
    let customerWeekdays: string[] = [];
    try {
      if (typeof customerData.weekdays === 'string') {
        customerWeekdays = JSON.parse(customerData.weekdays);
      } else if (Array.isArray(customerData.weekdays)) {
        customerWeekdays = customerData.weekdays;
      }
    } catch (e) {
      console.warn(`⚠️ [UPDATE-PERMANENT-CARD] Erro ao parsear weekdays do cliente ${customerId}`);
    }
    
    // RECALCULAR nextVisitDate se weekdays ou periodicidade mudaram
    let recalculatedNextVisit = false;
    if (customerWeekdays.length > 0 && customerData.visitPeriodicity) {
      console.log(`   📅 Recalculando nextVisitDate com weekdays: ${JSON.stringify(customerWeekdays)}, periodicidade: ${customerData.visitPeriodicity}`);
      
      // 🗓️ AGENDA POR PERIODICIDADE — NUNCA POR FATURAMENTO.
      // A próxima visita do card segue o CADASTRO (dia da semana + periodicidade + data de início
      // do fornecimento), não a data da última venda. A visit_agenda (fonte da Rota do Dia) é
      // regenerada pela regra de calendário logo após esta atualização (regenerateCustomerAgenda),
      // que respeita também a semana do mês.
      const scheduleResult = calculateNextVisitDate({
        weekdays: customerWeekdays,
        periodicity: customerData.visitPeriodicity as 'semanal' | 'quinzenal' | 'mensal',
        referenceDate: dataCalendario(hojeBR()),
        serviceStartDate: customerData.serviceStartDate ? new Date(customerData.serviceStartDate) : undefined
      });
      
      const oldNextVisit = card.nextVisitDate ? new Date(card.nextVisitDate).toLocaleDateString('pt-BR') : 'N/A';
      const newNextVisit = scheduleResult.nextDate.toLocaleDateString('pt-BR');
      
      if (oldNextVisit !== newNextVisit) {
        updateData.nextVisitDate = scheduleResult.nextDate;
        console.log(`   ✅ nextVisitDate atualizado: ${oldNextVisit} → ${newNextVisit}`);
        recalculatedNextVisit = true;
      } else {
        console.log(`   ℹ️ nextVisitDate não mudou: ${newNextVisit}`);
      }
    }
    
    // Atualizar card no banco se houver mudanças
    if (Object.keys(updateData).length > 1) { // Mais que só updatedAt
      await db.update(salesCards)
        .set(updateData)
        .where(eq(salesCards.id, card.id));
      
      console.log(`✅ [UPDATE-PERMANENT-CARD] Permanent card atualizado com ${Object.keys(updateData).length - 1} mudanças`);
      
      return {
        updated: 1,
        reallocated: recalculatedNextVisit ? 1 : 0
      };
    } else {
      console.log(`ℹ️ [UPDATE-PERMANENT-CARD] Nenhuma mudança detectada`);
      return {
        updated: 0,
        reallocated: 0
      };
    }
    
  } catch (error: any) {
    console.error(`❌ [UPDATE-PERMANENT-CARD] Erro ao atualizar permanent card do cliente ${customerId}:`, error);
    throw error;
  }
}

/**
 * Propaga mudanças de recorrência ajustando cards futuros
 * Cria novos cards se mudou para periodicidade maior (mensal→semanal)
 * Remove cards extras se mudou para periodicidade menor (semanal→mensal)
 */
export async function propagateRecurrenceChange(params: {
  cardId: string;
  oldRecurrence: string;
  newRecurrence: string;
  baseDate: Date;
  userName: string;
}): Promise<{
  cardsCreated: number;
  cardsRemoved: number;
  cardsUpdated: number;
}> {
  const { cardId, oldRecurrence, newRecurrence, baseDate, userName } = params;
  
  console.log(`🔄 [RECURRENCE-CHANGE] Iniciando propagação de mudança de recorrência`);
  console.log(`   Card: ${cardId}`);
  console.log(`   Mudança: ${oldRecurrence} → ${newRecurrence}`);
  console.log(`   Data base: ${baseDate.toISOString().split('T')[0]}`);
  
  try {
    const { salesCards } = await import('../shared/schema');
    const { calculateNextVisitDate } = await import('../shared/visitSchedule');
    const { inArray, sql } = await import('drizzle-orm');
    
    // 1. Buscar o card e cliente
    const card = await db.select()
      .from(salesCards)
      .where(eq(salesCards.id, cardId))
      .limit(1);
    
    if (!card || card.length === 0) {
      console.log(`⚠️ [RECURRENCE-CHANGE] Card ${cardId} não encontrado`);
      return { cardsCreated: 0, cardsRemoved: 0, cardsUpdated: 0 };
    }
    
    const currentCard = card[0];
    
    const customer = await db.select()
      .from(customers)
      .where(eq(customers.id, currentCard.customerId))
      .limit(1);
    
    if (!customer || customer.length === 0) {
      console.log(`⚠️ [RECURRENCE-CHANGE] Cliente não encontrado`);
      return { cardsCreated: 0, cardsRemoved: 0, cardsUpdated: 0 };
    }
    
    const customerData = customer[0];
    
    // 2. Parsear weekdays do cliente
    let weekdays: string[] = [];
    try {
      if (typeof customerData.weekdays === 'string') {
        weekdays = JSON.parse(customerData.weekdays);
      } else if (Array.isArray(customerData.weekdays)) {
        weekdays = customerData.weekdays;
      }
    } catch (e) {
      console.warn(`⚠️ [RECURRENCE-CHANGE] Erro ao parsear weekdays, usando lógica default`);
      // Usar o routeDay do card como fallback
      weekdays = currentCard.routeDay ? [currentCard.routeDay] : ['Seg'];
    }
    
    if (!weekdays || weekdays.length === 0) {
      console.warn(`⚠️ [RECURRENCE-CHANGE] Cliente sem weekdays configurados, usando routeDay do card`);
      weekdays = currentCard.routeDay ? [currentCard.routeDay] : ['Seg'];
    }
    
    // 3. Gerar cronograma alvo de datas futuras (60 dias / ~2 meses)
    const HORIZON_DAYS = 60;
    const today = dataCalendario(hojeBR());
    today.setHours(0, 0, 0, 0);
    
    // Usar a data do card como base (ou hoje se o card for no passado)
    let startDate = new Date(baseDate);
    startDate.setHours(0, 0, 0, 0);
    
    // Se a data base é no passado, usar hoje
    if (startDate < today) {
      startDate = new Date(today);
    }
    
    // Calcular endDate a partir de startDate (não de today!)
    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + HORIZON_DAYS);
    
    console.log(`📅 [RECURRENCE-CHANGE] Gerando cronograma de ${startDate.toISOString().split('T')[0]} até ${endDate.toISOString().split('T')[0]}`);
    
    const targetSchedule: Date[] = [];
    let currentDate = new Date(startDate);
    
    // Gerar primeira data
    targetSchedule.push(new Date(currentDate));
    
    // Gerar datas subsequentes até o horizonte
    while (currentDate < endDate) {
      const { nextDate } = calculateNextVisitDate({
        weekdays,
        periodicity: newRecurrence as any,
        lastCompletedDate: currentDate
      });
      
      if (nextDate > endDate) break;
      
      targetSchedule.push(new Date(nextDate));
      currentDate = nextDate;
    }
    
    console.log(`📊 [RECURRENCE-CHANGE] Cronograma alvo gerado: ${targetSchedule.length} datas`);
    
    // 4. Buscar cards futuros existentes do cliente (a partir da data base)
    const existingCards = await db.select()
      .from(salesCards)
      .where(
        and(
          eq(salesCards.customerId, currentCard.customerId),
          gte(salesCards.scheduledDate, startDate),
          inArray(salesCards.status, ['pending', 'scheduled', 'in_progress'])
        )
      )
      .orderBy(salesCards.scheduledDate);
    
    console.log(`📋 [RECURRENCE-CHANGE] Cards existentes encontrados: ${existingCards.length}`);
    
    // 5. Comparar cronogramas
    // Normalizar datas para comparação (apenas data, sem hora)
    const normalizeDate = (date: Date): string => {
      const d = new Date(date);
      d.setHours(0, 0, 0, 0);
      return d.toISOString().split('T')[0];
    };
    
    const targetDates = new Set(targetSchedule.map(normalizeDate));
    const existingDates = new Map(
      existingCards.map(card => [
        normalizeDate(new Date(card.scheduledDate)),
        card
      ])
    );
    
    // Identificar datas ausentes (precisam criar cards)
    const datesToCreate = Array.from(targetDates).filter(
      date => !existingDates.has(date)
    );
    
    // Identificar cards excedentes (precisam remover)
    const cardsToRemove = existingCards.filter(
      card => !targetDates.has(normalizeDate(new Date(card.scheduledDate)))
    );
    
    console.log(`📊 [RECURRENCE-CHANGE] Análise:`);
    console.log(`   Datas para criar: ${datesToCreate.length}`);
    console.log(`   Cards para remover: ${cardsToRemove.length}`);
    
    let cardsCreated = 0;
    let cardsRemoved = 0;
    
    // 6. Criar cards ausentes
    for (const dateStr of datesToCreate) {
      try {
        const visitDate = new Date(dateStr);
        // scheduledDate já inclui hora, vamos usar 8:00 como padrão
        visitDate.setHours(8, 0, 0, 0);
        
        await db.insert(salesCards).values({
          customerId: currentCard.customerId,
          sellerId: currentCard.sellerId,
          scheduledDate: visitDate,
          routeDay: getRouteDay(visitDate),
          recurrenceType: newRecurrence,
          status: 'pending',
          source: 'recurrence_change_propagation',
          operationType: currentCard.operationType,
          paymentMethod: currentCard.paymentMethod,
          deliveryWeekdays: currentCard.deliveryWeekdays,
          deliveryTimeSlots: currentCard.deliveryTimeSlots,
          deliverySaturdayTimeSlots: currentCard.deliverySaturdayTimeSlots,
          boletoDays: currentCard.boletoDays,
          exclusiveVehicle: currentCard.exclusiveVehicle,
          vehicleTypes: currentCard.vehicleTypes,
          customerLatitude: currentCard.customerLatitude,
          customerLongitude: currentCard.customerLongitude,
          notes: `Card criado automaticamente devido a mudança de recorrência de ${oldRecurrence} para ${newRecurrence} por ${userName} em ${agora().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`
        });
        
        cardsCreated++;
        console.log(`   ✅ Card criado para ${dateStr}`);
      } catch (createError: any) {
        console.error(`   ❌ Erro ao criar card para ${dateStr}:`, createError.message);
      }
    }
    
    // 7. Remover cards excedentes (marcar como cancelled)
    for (const card of cardsToRemove) {
      try {
        await db.update(salesCards)
          .set({
            status: 'cancelled' as any,
            notes: (card.notes || '') + `\n\nCard cancelado automaticamente devido a mudança de recorrência de ${oldRecurrence} para ${newRecurrence} por ${userName} em ${agora().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`,
            updatedAt: agora()
          })
          .where(eq(salesCards.id, card.id));
        
        cardsRemoved++;
        console.log(`   🗑️ Card cancelado: ${card.id} (${normalizeDate(new Date(card.scheduledDate))})`);
      } catch (removeError: any) {
        console.error(`   ❌ Erro ao cancelar card ${card.id}:`, removeError.message);
      }
    }
    
    console.log(`✅ [RECURRENCE-CHANGE] Propagação concluída: ${cardsCreated} criados, ${cardsRemoved} removidos`);
    
    return {
      cardsCreated,
      cardsRemoved,
      cardsUpdated: 0
    };
    
  } catch (error: any) {
    console.error(`❌ [RECURRENCE-CHANGE] Erro ao propagar mudança de recorrência:`, error);
    throw error;
  }
}

/**
 * REPESCAGEM → PULAR CICLO.
 * Quando um cliente é atendido FORA do dia de rota COM pedido (venda), o pedido "cobre" a próxima
 * visita do ciclo. Então pulamos 1 ocorrência da periodicidade e reescrevemos a agenda pendente
 * do cliente a partir da data de retomada (semanal/quinzenal/mensal).
 *
 * anchorRouteDate = data da visita de rota PROGRAMADA daquele ciclo (o "vermelho" da repescagem),
 * NÃO a data do pedido. Ex.: rota Ter 07/07, pedido fora 09/07 → semanal pula 14/07, retoma 21/07.
 *
 * Conservador e idempotente: reescreve apenas visitas/cards PENDENTES FUTUROS; se a agenda já
 * começa em/depois da retomada, não faz nada.
 */
export async function recalcularAgendaPulandoCiclo(
  customerId: string,
  anchorRouteDate: Date
): Promise<{ ok: boolean; resume?: string; skipped?: string; reason?: string }> {
  try {
    const { salesCards } = await import('../shared/schema');
    const { calculateNextVisitDate } = await import('../shared/visitSchedule');

    const [customer] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
    if (!customer) return { ok: false, reason: 'cliente não encontrado' };

    let weekdays: string[] = [];
    try {
      weekdays = typeof customer.weekdays === 'string' ? JSON.parse(customer.weekdays) : ((customer.weekdays as any) || []);
    } catch { weekdays = []; }
    if (!Array.isArray(weekdays) || weekdays.length === 0 || !customer.visitPeriodicity) {
      return { ok: false, reason: 'sem weekdays/periodicidade' };
    }

    const periodicity = customer.visitPeriodicity as any;
    const anchor = new Date(anchorRouteDate); anchor.setHours(0, 0, 0, 0);

    const today = dataCalendario(hojeBR()); today.setHours(0, 0, 0, 0);

    // Pular 1 ciclo: a 1ª próxima visita (pulada, "coberta" pelo pedido) e a retomada (a seguinte).
    let skipped = calculateNextVisitDate({ weekdays, periodicity, lastCompletedDate: anchor }).nextDate;
    let resume = calculateNextVisitDate({ weekdays, periodicity, lastCompletedDate: skipped }).nextDate;

    // Próximas 3 visitas a partir da retomada.
    let dates: Date[] = [resume];
    for (let i = 0; i < 2; i++) {
      dates.push(calculateNextVisitDate({ weekdays, periodicity, lastCompletedDate: dates[dates.length - 1] }).nextDate);
    }

    // 📅 SEMANA DE ATENDIMENTO FIXA (ex.: quinzenal "2ª e 4ª"): as datas vêm do CALENDÁRIO da
    // regra (datasPelaRegra), não do encadeamento de 14/28 dias — senão o cliente cai em semana
    // errada (bug out/2026: Family Church 2ª/4ª caiu na 3ª semana). Pula a 1ª ocorrência da regra
    // após a âncora e retoma nas seguintes (só datas >= hoje).
    try {
      const { datasPelaRegra, normalizarSemana } = await import('../shared/visitSchedule');
      const semanaRegra = normalizarSemana((customer as any).semanaAtendimento);
      if (semanaRegra !== 'toda') {
        const DIA_NUM: Record<string, number> = { Dom: 0, Seg: 1, Ter: 2, Qua: 3, Qui: 4, Sex: 5, Sab: 6 };
        const alvos = weekdays.map((d) => DIA_NUM[String(d)]).filter((n) => n !== undefined && n >= 1 && n <= 5);
        if (alvos.length) {
          const ini = new Date(anchor); ini.setDate(ini.getDate() + 1);
          const fim = new Date(anchor); fim.setMonth(fim.getMonth() + 7);
          const regra = datasPelaRegra(ini, fim, alvos, semanaRegra);
          if (regra.length >= 2) {
            skipped = regra[0];
            const futuras = regra.slice(1).filter((d) => d >= today);
            if (futuras.length) { resume = futuras[0]; dates = futuras.slice(0, 3); }
          }
        }
      }
    } catch (_e) { /* mantém o encadeamento padrão */ }

    // IDEMPOTÊNCIA: se a próxima visita pendente já é >= retomada, a agenda já foi pulada. Nada a fazer.
    const nextPending = await db.select().from(visitAgenda)
      .where(and(
        eq(visitAgenda.customerId, customerId),
        eq(visitAgenda.visitStatus, 'pending'),
        gte(visitAgenda.scheduledDate, today)
      ))
      .orderBy(sql`${visitAgenda.scheduledDate} ASC`)
      .limit(1);
    if (nextPending.length > 0 && new Date(nextPending[0].scheduledDate) >= resume) {
      return { ok: true, resume: resume.toISOString().slice(0, 10), skipped: skipped.toISOString().slice(0, 10), reason: 'já alinhada (idempotente)' };
    }

    // Reescrever visit_agenda pendente futura: apagar e inserir as 3 novas datas.
    await ensureAgendaForcadaColumn();
    await db.delete(visitAgenda).where(and(
      eq(visitAgenda.customerId, customerId),
      eq(visitAgenda.visitStatus, 'pending'),
      gte(visitAgenda.scheduledDate, today),
      __naoForcada,
    ));
    for (const d of dates) {
      const dd = new Date(d); dd.setHours(8, 0, 0, 0);
      await db.insert(visitAgenda).values({
        customerId: customer.id,
        sellerId: customer.sellerId,
        scheduledDate: dd,
        routeDay: getRouteDay(dd),
        recurrenceType: periodicity,
        isVirtual: customer.virtualService || false,
        visitStatus: 'pending',
        customerName: customer.name,
        customerLatitude: customer.latitude || null,
        customerLongitude: customer.longitude || null,
        customerAddress: customer.address || null,
      }).onConflictDoNothing();
    }

    // Alinhar sales_cards SEM quebrar cadeias: atualizar nextVisitDate do permanent card e
    // REALINHAR (update de scheduled_date, não delete) os cards pendentes futuros nas novas datas.
    const [perm] = await db.select().from(salesCards)
      .where(and(eq(salesCards.customerId, customerId), eq(salesCards.isPermanent, true)))
      .limit(1);
    if (perm) {
      await db.update(salesCards).set({ nextVisitDate: resume, updatedAt: agora() }).where(eq(salesCards.id, perm.id));
    }
    const futurePendingCards = await db.select().from(salesCards)
      .where(and(
        eq(salesCards.customerId, customerId),
        eq(salesCards.status, 'pending'),
        eq(salesCards.isPermanent, false),
        gte(salesCards.scheduledDate, today)
      ))
      .orderBy(sql`${salesCards.scheduledDate} ASC`);
    for (let i = 0; i < futurePendingCards.length && i < dates.length; i++) {
      const dd = new Date(dates[i]); dd.setHours(8, 0, 0, 0);
      await db.update(salesCards).set({
        scheduledDate: dd,
        routeDay: getRouteDay(dd),
        updatedAt: agora(),
      }).where(eq(salesCards.id, futurePendingCards[i].id));
    }

    console.log(`⏭️ [PULAR-CICLO] ${customer.name} (${periodicity}): âncora ${anchor.toISOString().slice(0, 10)} → pulou ${skipped.toISOString().slice(0, 10)} → retoma ${resume.toISOString().slice(0, 10)} | agenda: ${dates.map(d => d.toISOString().slice(0, 10)).join(', ')}`);
    return { ok: true, resume: resume.toISOString().slice(0, 10), skipped: skipped.toISOString().slice(0, 10) };
  } catch (e: any) {
    console.error('[PULAR-CICLO] erro:', e?.message);
    return { ok: false, reason: e?.message };
  }
}
