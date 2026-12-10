import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import cron from "node-cron";
import { nfVendaWhere, nfVendaFrom, nfData, VENDEDOR_JOIN, VIGENCIA_REGRA_OFICIAL } from "./faturamento-oficial";
import { registerCampanhaRoutes } from "./campanha-outubro";
import { registerComissaoNovos } from "./comissao-novos-routes";
import { authenticateUser } from "./authMiddleware";

// ============================================================================
// HISTORICO DO DASHBOARD (Faturamento Efetivo) -- reconcilia com a regra OFICIAL.
// Fonte unica: server/faturamento-oficial.ts. Split de vigencia:
//   dia >= VIGENCIA_REGRA_OFICIAL  -> regra nova (dedup por NF + CFOP + SEM AT TIME ZONE)
//   dia <  VIGENCIA_REGRA_OFICIAL  -> calculo legado (nao reprocessamos o passado)
// Grava 1 snapshot/dia: faturamento do dia + faturamento por vendedor do dia.
// O backfill LIMPA o intervalo antes de repovoar (senao dias orfaos de um bucket
// antigo -- ex.: AT TIME ZONE -- sobrevivem e inflam os totais mensais).
// ============================================================================

// Filtro legado -- IDENTICO ao usado na serie mensal para o periodo anterior a vigencia.
const LEGADO_WHERE = "fi.status='authorized' AND COALESCE(fi.operation_type,'saida') <> 'entrada' AND COALESCE(fi.fin_nfe,'1') <> '4' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%DEVOL%' AND UPPER(COALESCE(fi.nature_of_operation,'')) LIKE '%VENDA%' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%TROCA%' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%TRANSFER%' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%REMESSA%' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%BONIFICA%' AND UPPER(COALESCE(fi.nature_of_operation,'')) NOT LIKE '%AMOSTRA%' AND (fi.import_origin IS NULL OR TRIM(fi.import_origin) = '')";
const LEGADO_DATA = "COALESCE(fi.emission_date, fi.authorization_date, fi.created_at)";

const rawq = async (text: string) => (await db.execute(sql.raw(text))).rows as any[];

function todayBrt(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

// Query (dia, vendedor, total) para o intervalo [iniSql, fimSql) sob a regra correta.
// iniSql/fimSql sao expressoes SQL de data (ex.: "'2026-08-03'::date").
function sqlDiaVendedor(iniSql: string, fimSql: string, oficial: boolean): string {
  const dataExpr = oficial ? nfData("fi") : LEGADO_DATA;
  const whereExpr = oficial ? nfVendaWhere("fi") : LEGADO_WHERE;
  const fromExpr = oficial ? nfVendaFrom("fi") : "fiscal_invoices fi";
  return "SELECT " + dataExpr + "::date::text AS d, COALESCE(v.nome,'Sem vendedor') AS seller, COALESCE(SUM(fi.total_invoice),0) AS total"
    + " FROM " + fromExpr + " " + VENDEDOR_JOIN
    + " WHERE " + whereExpr + " AND " + dataExpr + "::date >= " + iniSql + " AND " + dataExpr + "::date < " + fimSql
    + " GROUP BY 1,2 HAVING COALESCE(SUM(fi.total_invoice),0) <> 0";
}

let _ensured = false;
export async function ensureDashboardHistoryTable(): Promise<void> {
  if (_ensured) return;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS dashboard_snapshots (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
    snapshot_date date NOT NULL UNIQUE,
    captured_at timestamptz DEFAULT now(),
    day_sales numeric NOT NULL DEFAULT 0,
    sellers jsonb NOT NULL DEFAULT '[]'::jsonb
  )`);
  _ensured = true;
}

async function upsertSnapshot(dateStr: string, daySales: number, sellers: any[]): Promise<void> {
  await db.execute(sql`INSERT INTO dashboard_snapshots (snapshot_date, day_sales, sellers, captured_at)
    VALUES (${dateStr}::date, ${daySales}, ${JSON.stringify(sellers)}::jsonb, now())
    ON CONFLICT (snapshot_date) DO UPDATE SET day_sales = EXCLUDED.day_sales, sellers = EXCLUDED.sellers, captured_at = now()`);
}

// Captura (ou atualiza) o snapshot de UM dia. Default: hoje (BRT).
export async function captureDashboardSnapshot(dateStr?: string): Promise<{ date: string; daySales: number; sellers: number }> {
  await ensureDashboardHistoryTable();
  const d = dateStr || todayBrt();
  const oficial = d >= VIGENCIA_REGRA_OFICIAL;
  const iniSql = "'" + d + "'::date";
  const fimSql = "('" + d + "'::date + INTERVAL '1 day')";
  const rows = await rawq(sqlDiaVendedor(iniSql, fimSql, oficial));
  const sellers = rows.map((r) => ({ seller: r.seller, total: Number(r.total) || 0 }))
    .sort((a, b) => b.total - a.total);
  const daySales = sellers.reduce((a, s) => a + s.total, 0);
  await upsertSnapshot(d, daySales, sellers);
  return { date: d, daySales, sellers: sellers.length };
}

/**
 * RECAPTURA OS ULTIMOS `dias` DIAS (janela movel). Roda todo dia junto com o cron.
 *
 * POR QUE EXISTE (07/10/2026). O snapshot diario congelava o numero as 23h30 e
 * nunca mais voltava nele. Nota que estava AUTORIZADA naquela hora e depois foi
 * CANCELADA ou DEVOLVIDA continuava pesando no "Fechamento mensal" para sempre:
 * set/26 ficou em R$ 310.184,01 contra R$ 285.673,31 de verdade — 58 notas,
 * R$ 24.669,70 a mais, e o erro crescia mes a mes (jul R$ 3.076, ago R$ 8.465).
 * O backfill conserta tudo, mas so' roda no boot quando a tabela esta vazia, ou
 * seja, na pratica nunca. Esta janela e' o conserto permanente: devolucao
 * registrada depois sai sozinha do historico.
 *
 * 30 dias cobre com folga o prazo em que uma devolucao costuma ser lancada.
 * Fora da janela, so' o backfill manual mexe.
 *
 * APAGA o dia que ficou SEM nota valida, em vez de grava-lo zerado: a coluna
 * "Dias com nota" conta linhas, entao um dia zerado inflaria a contagem.
 */
export async function recapturarUltimosDias(dias = 30): Promise<{ janela: string; diasGravados: number; diasApagados: number }> {
  await ensureDashboardHistoryTable();
  const fim = todayBrt();
  const ini = (() => {
    const d = new Date(fim + "T12:00:00");
    d.setDate(d.getDate() - (dias - 1));
    return d.toISOString().slice(0, 10);
  })();

  // A janela pode atravessar a vigencia da regra oficial — cada metade com a sua.
  // O pedaco legado para na VESPERA da vigencia: `sqlDiaVendedor` e' fechado nas
  // duas pontas (>= de AND < ate+1dia), entao terminar NA vigencia contaria o dia
  // da virada duas vezes, uma por regra.
  const vespera = (d: string) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); };
  const pedacos: { de: string; ate: string; oficial: boolean }[] = [];
  if (ini < VIGENCIA_REGRA_OFICIAL && fim >= VIGENCIA_REGRA_OFICIAL) {
    pedacos.push({ de: ini, ate: vespera(VIGENCIA_REGRA_OFICIAL), oficial: false });
    pedacos.push({ de: VIGENCIA_REGRA_OFICIAL, ate: fim, oficial: true });
  } else {
    pedacos.push({ de: ini, ate: fim, oficial: fim >= VIGENCIA_REGRA_OFICIAL });
  }

  // Consulta ANTES de apagar: se a query falhar, o historico fica intacto.
  const porDia: Record<string, { seller: string; total: number }[]> = {};
  for (const p of pedacos) {
    const linhas = await rawq(sqlDiaVendedor("'" + p.de + "'::date", "('" + p.ate + "'::date + INTERVAL '1 day')", p.oficial));
    for (const r of linhas) {
      const d = String(r.d).slice(0, 10);
      if (d < ini || d > fim) continue;
      (porDia[d] = porDia[d] || []).push({ seller: r.seller, total: Number(r.total) || 0 });
    }
  }

  const antes = await rawq("SELECT COUNT(*)::int AS n FROM dashboard_snapshots WHERE snapshot_date BETWEEN '" + ini + "'::date AND '" + fim + "'::date");
  await db.execute(sql`DELETE FROM dashboard_snapshots WHERE snapshot_date BETWEEN ${ini}::date AND ${fim}::date`);

  let gravados = 0;
  for (const d of Object.keys(porDia)) {
    const sellers = porDia[d].sort((a, b) => b.total - a.total);
    await upsertSnapshot(d, sellers.reduce((a, s) => a + s.total, 0), sellers);
    gravados++;
  }
  const apagados = Math.max(0, (Number(antes[0]?.n) || 0) - gravados);
  console.log(`[DASH-HIST] recaptura ${ini}..${fim}: ${gravados} dia(s) regravado(s), ${apagados} dia(s) sem nota removido(s)`);
  return { janela: ini + ".." + fim, diasGravados: gravados, diasApagados: apagados };
}

// Reconstroi todos os dias com NF-e desde 2026-01-01, mes a mes, respeitando a vigencia.
export async function backfillDashboardHistory(): Promise<number> {
  await ensureDashboardHistoryTable();
  // Limpa o intervalo reconstruido: garante que dias sem NF-e valida (ou orfaos de um
  // bucket antigo) desaparecam em vez de sobreviver com valor obsoleto.
  await db.execute(sql`DELETE FROM dashboard_snapshots WHERE snapshot_date >= '2026-01-01'::date`);
  // Meses do periodo LEGADO (< vigencia).
  const mesesLegado = await rawq("SELECT DISTINCT to_char(date_trunc('month', " + LEGADO_DATA + "),'YYYY-MM-DD') AS m FROM fiscal_invoices fi WHERE " + LEGADO_WHERE + " AND " + LEGADO_DATA + "::date < '" + VIGENCIA_REGRA_OFICIAL + "'::date AND " + LEGADO_DATA + "::date >= '2026-01-01'::date ORDER BY 1");
  // Meses do periodo OFICIAL (>= vigencia).
  const mesesOficial = await rawq("SELECT DISTINCT to_char(date_trunc('month', " + nfData("fi") + "),'YYYY-MM-DD') AS m FROM " + nfVendaFrom("fi") + " WHERE " + nfVendaWhere("fi") + " AND " + nfData("fi") + "::date >= '" + VIGENCIA_REGRA_OFICIAL + "'::date ORDER BY 1");

  const jobs: { m: string; oficial: boolean }[] = [];
  for (const r of mesesLegado) jobs.push({ m: String(r.m).slice(0, 10), oficial: false });
  for (const r of mesesOficial) jobs.push({ m: String(r.m).slice(0, 10), oficial: true });

  let n = 0;
  for (const job of jobs) {
    const iniSql = "'" + job.m + "'::date";
    const fimSql = "('" + job.m + "'::date + INTERVAL '1 month')";
    const rows = await rawq(sqlDiaVendedor(iniSql, fimSql, job.oficial));
    const byDay: Record<string, { seller: string; total: number }[]> = {};
    for (const r of rows) {
      const d = String(r.d).slice(0, 10);
      (byDay[d] = byDay[d] || []).push({ seller: r.seller, total: Number(r.total) || 0 });
    }
    for (const d of Object.keys(byDay)) {
      const sellers = byDay[d].sort((a, b) => b.total - a.total);
      const daySales = sellers.reduce((a, s) => a + s.total, 0);
      await upsertSnapshot(d, daySales, sellers);
      n++;
    }
  }
  return n;
}

// ============================================================================
// PREVISAO DE FATURAMENTO POR CLIENTE DA CARTEIRA (periodicidade + dia da semana)
// Para cada cliente com >=2 compras nos ultimos ~100 dias: calcula periodicidade
// (media dos intervalos, ponderada por recencia), dia da semana dominante e ticket
// medio (ponderado por recencia). Projeta as proximas compras dentro do mes vigente,
// creditando ao dono da carteira (customers.seller_id). Retorna 1 valor por (vendedor, dia).
// ============================================================================

function ymdToDate(iso: string): Date { const p = iso.split("-").map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
function dateToYmd(dt: Date): string { return dt.toISOString().slice(0, 10); }
function addDays(iso: string, n: number): string { const dt = ymdToDate(iso); dt.setUTCDate(dt.getUTCDate() + n); return dateToYmd(dt); }
function weekdayOf(iso: string): number { return ymdToDate(iso).getUTCDay(); } // 0=dom ... 6=sab
function diffDays(a: string, b: string): number { return Math.round((ymdToDate(b).getTime() - ymdToDate(a).getTime()) / 86400000); }

const CARTEIRA_SELLER = "(SELECT DISTINCT ON (doc) doc, seller FROM (SELECT regexp_replace(COALESCE(c.cnpj,c.cpf,''),'[^0-9]','','g') AS doc, NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),'') AS seller FROM customers c JOIN users u ON (u.omie_vendor_code=c.seller_id OR u.omie_vendor_code=replace(COALESCE(c.seller_id,''),'omie-vendor-','') OR u.id=c.seller_id) WHERE regexp_replace(COALESCE(c.cnpj,c.cpf,''),'[^0-9]','','g') <> '') s ORDER BY doc) cs";

export async function computeForecast(only?: string): Promise<{ asOf: string; monthEnd: string; forecast: { seller: string; date: string; value: number }[]; total: number; clients: number }> {
  const today = todayBrt();
  const [Y, M] = today.split("-").map(Number);
  const monthEnd = dateToYmd(new Date(Date.UTC(Y, M, 0)));
  const lookbackStart = addDays(today, -100);

  const dcol = nfData("fi");
  const purchases = await rawq(
    "SELECT regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') AS doc, " + dcol + "::date::text AS d, COALESCE(SUM(fi.total_invoice),0) AS v" +
    " FROM " + nfVendaFrom("fi") + " WHERE " + nfVendaWhere("fi") +
    " AND " + dcol + "::date >= '" + lookbackStart + "'::date AND " + dcol + "::date <= '" + today + "'::date" +
    " AND regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') <> '' GROUP BY 1, 2"
  );
  const carteira = await rawq("SELECT doc, seller FROM " + CARTEIRA_SELLER);
  const docSeller: Record<string, string> = {};
  for (const r of carteira) { const d = String(r.doc); if (d && !(d in docSeller)) docSeller[d] = r.seller || "Sem vendedor"; }

  const byDoc: Record<string, { d: string; v: number }[]> = {};
  for (const r of purchases) { const doc = String(r.doc); (byDoc[doc] = byDoc[doc] || []).push({ d: String(r.d).slice(0, 10), v: Number(r.v) || 0 }); }

  const fmap: Record<string, number> = {};
  let clients = 0;
  for (const doc of Object.keys(byDoc)) {
    const rows = byDoc[doc].filter((x) => x.v > 0).sort((a, b) => a.d.localeCompare(b.d));
    if (rows.length < 2) continue;
    // periodicidade = media dos intervalos ponderada por recencia
    let gs = 0, gw = 0;
    for (let i = 1; i < rows.length; i++) { const g = diffDays(rows[i - 1].d, rows[i].d); if (g > 0) { const w = i; gs += g * w; gw += w; } }
    if (gw === 0) continue;
    let P = Math.round(gs / gw); if (P < 3) P = 3; if (P > 45) P = 45;
    // dia da semana dominante (seg-sab)
    const wc: Record<number, number> = {};
    for (const r of rows) { const wd = weekdayOf(r.d); if (wd >= 1 && wd <= 6) wc[wd] = (wc[wd] || 0) + 1; }
    let W = 1, best = -1; for (const k of Object.keys(wc)) { const wd = Number(k); if (wc[wd] > best) { best = wc[wd]; W = wd; } }
    // ticket medio ponderado por recencia
    let ts = 0, tw = 0; rows.forEach((r, i) => { const w = i + 1; ts += r.v * w; tw += w; });
    const T = tw > 0 ? ts / tw : 0;
    if (T <= 0) continue;
    const seller = docSeller[doc] || "Sem vendedor";
    if (only && seller !== only) continue;
    const L = rows[rows.length - 1].d;
    clients++;
    let cand = addDays(L, P); let guard = 0;
    while (cand <= monthEnd && guard < 25) {
      guard++;
      // "encaixa" no dia da semana dominante (janela +-3 dias)
      let snapped = cand, bestDiff = 99;
      for (let off = -3; off <= 3; off++) { const cd = addDays(cand, off); if (weekdayOf(cd) === W && Math.abs(off) < bestDiff) { bestDiff = Math.abs(off); snapped = cd; } }
      const wd = weekdayOf(snapped);
      if (snapped > today && snapped <= monthEnd && wd >= 1 && wd <= 6) {
        const key = seller + "|" + snapped;
        fmap[key] = (fmap[key] || 0) + T;
      }
      cand = addDays(cand, P);
    }
  }
  const forecast = Object.keys(fmap).map((k) => { const idx = k.indexOf("|"); return { seller: k.slice(0, idx), date: k.slice(idx + 1), value: Math.round(fmap[k] * 100) / 100 }; });
  const total = Math.round(forecast.reduce((a, x) => a + x.value, 0) * 100) / 100;
  return { asOf: today, monthEnd, forecast, total, clients };
}

// ============================================================================
// TERMOMETRO DE ALCANCE DO DIA (por vendedor) --- mesma logica da projecao/comparativo:
// clientes da carteira com padrao de compra no DIA DA SEMANA de hoje, dentro da
// periodicidade, geram um "potencial" (ticket medio ponderado por recencia).
// Compara com o realizado de hoje (NF-e de venda) da carteira. 1 registro por vendedor.
// ============================================================================
export async function computeDailyThermometer(only?: string, perFilter?: string[]): Promise<{ asOf: string; weekday: number; periodicidades: string[]; sellers: { seller: string; potencial: number; realizado: number; pct: number | null; expected: number; bought: number }[] }> {
  const today = todayBrt();
  const todayW = weekdayOf(today);
  const dow0 = todayW === 0 ? 7 : todayW;
  const weekStart = addDays(today, -(dow0 - 1));
  const weekEnd = addDays(weekStart, 6);
  const dcol = nfData("fi");
  const lookbackStart = addDays(today, -100);
  const purchases = await rawq(
    "SELECT regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') AS doc, " + dcol + "::date::text AS d, COALESCE(SUM(fi.total_invoice),0) AS v" +
    " FROM " + nfVendaFrom("fi") + " WHERE " + nfVendaWhere("fi") +
    " AND " + dcol + "::date >= '" + lookbackStart + "'::date AND " + dcol + "::date <= '" + today + "'::date" +
    " AND regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') <> '' GROUP BY 1, 2"
  );
  const carteira = await rawq("SELECT doc, seller FROM " + CARTEIRA_SELLER);
  const docSeller: Record<string, string> = {};
  for (const r of carteira) { const d = String(r.doc); if (d && !(d in docSeller)) docSeller[d] = r.seller || "Sem vendedor"; }
  const byDoc: Record<string, { d: string; v: number }[]> = {};
  for (const r of purchases) { const doc = String(r.doc); (byDoc[doc] = byDoc[doc] || []).push({ d: String(r.d).slice(0, 10), v: Number(r.v) || 0 }); }
  const docNames = await rawq("SELECT regexp_replace(COALESCE(cnpj,cpf,''),'[^0-9]','','g') AS doc, name FROM customers WHERE regexp_replace(COALESCE(cnpj,cpf,''),'[^0-9]','','g') <> ''");
  const docName: Record<string, string> = {};
  for (const r of docNames) { const d = String(r.doc); if (d && !(d in docName)) docName[d] = String(r.name || ''); }
  const perRows = await rawq("SELECT regexp_replace(COALESCE(cnpj,cpf,''),'[^0-9]','','g') AS doc, COALESCE(visit_periodicity::text,'') AS per FROM customers WHERE regexp_replace(COALESCE(cnpj,cpf,''),'[^0-9]','','g') <> ''");
  const docPer: Record<string, string> = {};
  const perSet = new Set<string>();
  for (const r of perRows) { const d = String(r.doc); const p = String(r.per || ''); if (d) { if (!(d in docPer)) docPer[d] = p; if (p) perSet.add(p); } }
  const periodicidades = [...perSet].sort();
  const perF = (perFilter || []).filter(Boolean);
  const agg: Record<string, { potencial: number; realizado: number; expected: number; bought: number; clientes: { nome: string; potencial: number; comprou: boolean; hoje: number; ultValor: number; ultData: string }[] }> = {};
  const ensure = (s: string) => (agg[s] = agg[s] || { potencial: 0, realizado: 0, expected: 0, bought: 0, clientes: [] });
  for (const doc of Object.keys(byDoc)) {
    const rows = byDoc[doc].filter((x) => x.v > 0).sort((a, b) => a.d.localeCompare(b.d));
    if (rows.length < 2) continue;
    let gs = 0, gw = 0; for (let i = 1; i < rows.length; i++) { const g = diffDays(rows[i - 1].d, rows[i].d); if (g > 0) { const w = i; gs += g * w; gw += w; } }
    if (gw === 0) continue;
    let P = Math.round(gs / gw); if (P < 3) P = 3; if (P > 45) P = 45;
    const wc: Record<number, number> = {}; for (const r of rows) { const wd = weekdayOf(r.d); if (wd >= 1 && wd <= 6) wc[wd] = (wc[wd] || 0) + 1; }
    let W = 1, best = -1; for (const k of Object.keys(wc)) { const wd = Number(k); if (wc[wd] > best) { best = wc[wd]; W = wd; } }
    let ts = 0, tw = 0; rows.forEach((r, i) => { const w = i + 1; ts += r.v * w; tw += w; }); const T = tw > 0 ? ts / tw : 0;
    if (T <= 0) continue;
    const seller = docSeller[doc] || "Sem vendedor";
    if (only && seller !== only) continue;
    if (perF.length && !perF.includes(docPer[doc] || "")) continue;
    if (W !== todayW) continue;
    const L = rows[rows.length - 1].d;
    const daysSince = diffDays(L, today);
    let expectedThisWeek = false;
    if (daysSince > 0) {
      const kbase = Math.max(1, Math.round(daysSince / P));
      for (const kk of [kbase, kbase - 1, kbase + 1]) {
        if (kk < 1) continue;
        let cand = addDays(L, kk * P), snapped = cand, bd = 99;
        for (let off = -3; off <= 3; off++) { const cd = addDays(cand, off); if (weekdayOf(cd) === W && Math.abs(off) < bd) { bd = Math.abs(off); snapped = cd; } }
        if (snapped >= weekStart && snapped <= weekEnd) { expectedThisWeek = true; break; }
      }
    }
    if (expectedThisWeek) {
      const a = ensure(seller); a.potencial += T; a.expected += 1;
      const hojeV = rows.filter((x) => x.d === today).reduce((s, x) => s + (Number(x.v) || 0), 0);
      const comprou = hojeV > 0;
      if (comprou) a.bought += 1;
      a.realizado += hojeV;
      const _prev = rows.filter((x) => x.d < today); const _ult = _prev.length ? _prev[_prev.length - 1] : null;
      a.clientes.push({ nome: docName[doc] || doc, potencial: Math.round(T * 100) / 100, comprou, hoje: Math.round(hojeV * 100) / 100, ultValor: _ult ? Math.round(_ult.v * 100) / 100 : 0, ultData: _ult ? _ult.d : "" });
    }
  }
  // Realizado = soma do que os clientes previstos para hoje ja compraram (acumulado
  // no laco acima), para manter coerencia com o potencial e com "x/y clientes".
  const adminRows = await rawq("SELECT NULLIF(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')),'') AS nome FROM users WHERE role = 'admin'");
  const adminSet = new Set(adminRows.map((r: any) => String(r.nome || '')));
  const sellers = Object.keys(agg).map((s) => { const a = agg[s]; const pct = a.potencial > 0 ? Math.round((a.realizado / a.potencial) * 1000) / 10 : null; return { seller: s, potencial: Math.round(a.potencial * 100) / 100, realizado: Math.round(a.realizado * 100) / 100, pct, expected: a.expected, bought: a.bought, clientes: (a.clientes || []).slice().sort((x, y) => y.potencial - x.potencial) }; }).filter((x) => (x.potencial > 0 || x.realizado > 0) && !adminSet.has(x.seller)).sort((a, b) => b.potencial - a.potencial);
  return { asOf: today, weekday: todayW, periodicidades, sellers };
}

// ============================================================================
// CLIENTES ATIVOS (aba do dashboard) - lista com penultimo/ultimo pedido (NF-e de
// venda), periodicidade, variacao % e serie mensal Jan/26 -> hoje (minigrafico).
// Rede via cliente_rede_membros + cliente_redes (Gestao de Carteiras). Filtro de
// data (de/para) restringe pedidos considerados E a lista de clientes.
// ============================================================================
export async function computeClientesAtivos(de?: string, para?: string, only?: string): Promise<{ asOf: string; months: string[]; colMeses: string[]; periodo: any; rows: any[] }> {
  const today = todayBrt();
  const jan = "2026-01-01";
  // PERIODO DE COMPARACAO (Flavio 10/12/2026). Sem filtro: o mes vigente (1o ate hoje).
  // Com o filtro de datas (de/para): exatamente o periodo filtrado. Colunas: os 3 meses
  // anteriores ao mes de inicio do periodo, o periodo, e o mesmo periodo do ano anterior
  // (sem filtro: o mesmo mes inteiro do ano anterior). A media ponderada dos 3 meses e as
  // diferencas sao calculadas na tela.
  const ymOf = (y: number, m: number) => { while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return y + "-" + String(m).padStart(2, "0"); };
  const fimDoMes = (ym: string) => { const [y, m] = ym.split("-").map(Number); return ym + "-" + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0"); };
  const isoOk = (x?: string) => !!x && /^\d{4}-\d{2}-\d{2}$/.test(x);
  const filtrado = isoOk(de) || isoOk(para);
  let pIni = today.slice(0, 8) + "01", pFim = today;
  if (filtrado) {
    pFim = isoOk(para) ? String(para) : today;
    pIni = isoOk(de) ? String(de) : pFim.slice(0, 8) + "01";
    if (pIni > pFim) { const t = pIni; pIni = pFim; pFim = t; }
  }
  const [Yp, Mp] = pIni.split("-").map(Number);
  const colMeses = [ymOf(Yp, Mp - 3), ymOf(Yp, Mp - 2), ymOf(Yp, Mp - 1)];
  const umAnoAntes = (iso: string) => { const r = (Number(iso.slice(0, 4)) - 1) + iso.slice(4); return r.endsWith("-02-29") ? r.slice(0, 8) + "28" : r; };
  const aIni = filtrado ? umAnoAntes(pIni) : ymOf(Yp - 1, Mp) + "-01";
  const aFim = filtrado ? umAnoAntes(pFim) : fimDoMes(ymOf(Yp - 1, Mp));
  const periodo = { inicio: pIni, fim: pFim, anoInicio: aIni, anoFim: aFim, filtrado };
  const inicioNfe = [jan, colMeses[0] + "-01", aIni].sort()[0];
  const months: string[] = [];
  {
    const [Y, M] = today.split("-").map(Number);
    let cy = 2026, cm = 1;
    while (cy < Y || (cy === Y && cm <= M)) { months.push(cy + "-" + String(cm).padStart(2, "0")); cm++; if (cm > 12) { cm = 1; cy++; } }
  }
  const custs = await rawq(
    "SELECT c.id, COALESCE(NULLIF(c.fantasy_name,''), c.name, '(sem nome)') AS nome, COALESCE(c.city,'') AS municipio," +
    " regexp_replace(COALESCE(c.cnpj,c.cpf,''),'[^0-9]','','g') AS doc, COALESCE(c.visit_periodicity::text,'') AS periodicidade," +
    " NULLIF(TRIM(CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,''))),'') AS vendedor, rd.id AS rede_id, rd.nome AS rede_nome" +
    " FROM customers c" +
    " LEFT JOIN users u ON (u.omie_vendor_code = c.seller_id OR u.omie_vendor_code = replace(COALESCE(c.seller_id,''),'omie-vendor-','') OR u.id = c.seller_id)" +
    " LEFT JOIN cliente_rede_membros m ON m.customer_id = c.id" +
    " LEFT JOIN cliente_redes rd ON rd.id = m.rede_id" +
    " WHERE c.is_active IS TRUE AND (c.is_supplier IS NOT TRUE)" +
    " AND EXISTS (SELECT 1 FROM active_customers ac WHERE ac.customer_id = c.id AND ac.is_active IS TRUE)" +
    " AND NOT (UPPER(COALESCE(c.name,'')||' '||COALESCE(c.fantasy_name,'')) LIKE '%PURO%' AND UPPER(COALESCE(c.name,'')||' '||COALESCE(c.fantasy_name,'')) LIKE '%PRODUTOS NATURAIS%')" +
    " AND NOT (UPPER(COALESCE(c.name,'')||' '||COALESCE(c.fantasy_name,'')) LIKE '%PURO%' AND UPPER(COALESCE(c.name,'')||' '||COALESCE(c.fantasy_name,'')) LIKE '%CONSULTORIA EMPRESARIAL%')"
  );
  const dcol = nfData("fi");
  const nfe = await rawq(
    "SELECT regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') AS doc, " + dcol + "::date::text AS d, COALESCE(SUM(fi.total_invoice),0) AS v" +
    " FROM " + nfVendaFrom("fi") + " WHERE " + nfVendaWhere("fi") +
    " AND " + dcol + "::date >= '" + inicioNfe + "' AND regexp_replace(COALESCE(fi.customer_cnpj_cpf,''),'[^0-9]','','g') <> '' GROUP BY 1, 2"
  );
  const byDoc: Record<string, { d: string; v: number }[]> = {};
  for (const r of nfe) { const d = String(r.doc); (byDoc[d] = byDoc[d] || []).push({ d: String(r.d).slice(0, 10), v: Number(r.v) || 0 }); }
  for (const k of Object.keys(byDoc)) byDoc[k].sort((a, b) => a.d.localeCompare(b.d));
  const monthIdx: Record<string, number> = {}; months.forEach((m, i) => (monthIdx[m] = i));
  const useRange = false; // o filtro de datas agora define o periodo de comparacao, nao esconde clientes
  const lo = de || "0000-01-01", hi = para || "9999-12-31";
  const rows: any[] = [];
  for (const c of custs) {
    if (only && String(c.vendedor || "Sem vendedor") !== only) continue;
    const doc = String(c.doc || "");
    const all = doc ? (byDoc[doc] || []) : [];
    const serie = months.map(() => 0);
    const porMes: Record<string, number> = {};
    for (const o of all) { const ym = o.d.slice(0, 7); porMes[ym] = (porMes[ym] || 0) + o.v; const idx = monthIdx[ym]; if (idx != null) serie[idx] += o.v; }
    let atual = 0, anoAnt = 0;
    for (const o of all) { if (o.d >= pIni && o.d <= pFim) atual += o.v; if (o.d >= aIni && o.d <= aFim) anoAnt += o.v; }
    // [mes-3, mes-2, mes-1, periodo, mesmo periodo do ano anterior]
    const meses = [...colMeses.map((m) => porMes[m] || 0), atual, anoAnt].map((x) => Math.round(x * 100) / 100);
    const inRange = useRange ? all.filter((o) => o.d >= lo && o.d <= hi) : all;
    if (useRange && inRange.length === 0) continue;
    const n = inRange.length;
    const ult = n >= 1 ? inRange[n - 1] : null;
    const pen = n >= 2 ? inRange[n - 2] : null;
    const variacao = ult && pen && pen.v > 0 ? Math.round(((ult.v - pen.v) / pen.v) * 1000) / 10 : null;
    rows.push({
      id: String(c.id), nome: c.nome || "(sem nome)", municipio: c.municipio || "", vendedor: c.vendedor || "Sem vendedor",
      periodicidade: c.periodicidade || "", redeId: c.rede_id ? String(c.rede_id) : "", redeNome: c.rede_nome || "",
      ultimo: ult ? Math.round(ult.v * 100) / 100 : 0, ultimoData: ult ? ult.d : "",
      penultimo: pen ? Math.round(pen.v * 100) / 100 : 0, penultimoData: pen ? pen.d : "",
      variacao, serie: serie.map((x) => Math.round(x * 100) / 100), meses,
    });
  }
  return { asOf: today, months, colMeses, periodo, rows };
}

// Resolve o NOME do vendedor logado (para escopo de carteira) — vazio p/ admin e demais papeis.
async function scopeSellerName(req: any): Promise<string> {
  try {
    const s: any = (req && req.session) || {};
    let uid: any = s.userId || (s.user && s.user.claims && s.user.claims.sub) || null;
    let umail: any = s.userEmail || (s.user && s.user.claims && s.user.claims.email) || null;
    let row: any = null;
    const SID = uid ? String(uid).replace(/[^a-zA-Z0-9_-]/g, '') : '';
    if (SID) { const r = await rawq("SELECT COALESCE(role::text,'') AS role, NULLIF(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')),'') AS nome, is_active FROM users WHERE id='" + SID + "' LIMIT 1"); row = r[0]; }
    if ((!row) && umail) { const M = String(umail).replace(/[']/g, ''); const r = await rawq("SELECT COALESCE(role::text,'') AS role, NULLIF(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')),'') AS nome, is_active FROM users WHERE lower(email)=lower('" + M + "') LIMIT 1"); row = r[0]; }
    if (!row || row.is_active === false) return "";
    let role = String(row.role || '');
    const impU = s.impersonateUserId;
    if (impU && role === 'admin') { const SID2 = String(impU).replace(/[^a-zA-Z0-9_-]/g, ''); if (SID2) { const r2 = await rawq("SELECT COALESCE(role::text,'') AS role, NULLIF(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')),'') AS nome, is_active FROM users WHERE id='" + SID2 + "' LIMIT 1"); if (r2[0] && r2[0].is_active !== false) { role = String(r2[0].role || ''); row = r2[0]; } } }
    const imp = s.impersonateRole;
    if (imp && role === 'admin') role = String(imp);
    if (role === 'admin') return "";
    return String(row.nome || '');
  } catch (e) { return ""; }
}

export function registerDashboardHistoryRoutes(app: Express): void {
  // Campanha de Outubro (metricas por papel, inbox de novos, aprovar/rejeitar, rota).
  try { registerCampanhaRoutes(app); } catch (e: any) { console.error("[campanha-outubro]", e?.message || e); }
  try { registerComissaoNovos(app); } catch (e: any) { console.error("[comissao-novos]", e?.message || e); }

  // Garante tabela + backfill inicial (uma vez, em background) sem travar o boot.
  ensureDashboardHistoryTable().then(async () => {
    try {
      const c = await rawq("SELECT COUNT(*)::int AS n FROM dashboard_snapshots");
      if ((c[0]?.n || 0) === 0) {
        backfillDashboardHistory().then((k) => console.log("[DASH-HIST] backfill inicial: " + k + " dias")).catch((e) => console.error("[DASH-HIST] backfill:", e?.message));
      }
    } catch (e) { /* ignora */ }
  }).catch(() => {});

  // Leitura do historico (publico, somente leitura).
  app.get("/api/dashboard2/history", async (req, res) => {
    try {
      await ensureDashboardHistoryTable();
      const scopeName = await scopeSellerName(req);
      const snaps = await rawq("SELECT snapshot_date::text AS snapshot_date, day_sales, sellers, captured_at FROM dashboard_snapshots ORDER BY snapshot_date");
      res.json({ snapshots: snaps.map((s) => {
        let sellers = (s.sellers || []) as any[];
        let daySales = Number(s.day_sales) || 0;
        if (scopeName) { sellers = sellers.filter((x: any) => String(x.seller) === scopeName); daySales = sellers.reduce((a: number, x: any) => a + (Number(x.total) || 0), 0); }
        return { date: s.snapshot_date, daySales, sellers, capturedAt: s.captured_at };
      }) });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  // Previsao de faturamento por cliente da carteira (periodicidade + dia da semana).
  app.get("/api/dashboard2/forecast", async (req, res) => {
    try { const scopeName = await scopeSellerName(req); const r = await computeForecast(scopeName || undefined); res.json(r); }
    catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  app.get("/api/dashboard2/termometro", async (req, res) => {
    try {
      const scopeName = await scopeSellerName(req);
      const perRaw = String((req.query as any).per || "");
      const perFilter = perRaw ? perRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const r = await computeDailyThermometer(scopeName || undefined, perFilter);
      res.json(r);
    }
    catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  // ── Observacoes da Variacao de Vendas (por cliente e por rede) ──────────────
  // Motivo de queda/aumento registrado pelo usuario, com periodo de referencia.
  // Tabela criada sob demanda. So' o autor edita/apaga; apagar e' soft delete
  // (deleted_at) para o historico continuar no banco.
  let obsPronto: Promise<void> | null = null;
  const obsTabela = () => (obsPronto = obsPronto || (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS variacao_vendas_obs (
      id serial PRIMARY KEY,
      alvo_tipo varchar(10) NOT NULL,
      alvo_id varchar NOT NULL,
      tipo varchar(10) NOT NULL,
      motivo varchar(80) NOT NULL,
      periodo_ini date,
      periodo_fim date,
      texto text,
      autor_id varchar,
      autor_nome varchar,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz,
      deleted_at timestamptz
    )`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_vvo_alvo ON variacao_vendas_obs (alvo_tipo, alvo_id)`);
    // Proxima acao combinada com o cliente (separada do motivo) e origem (ex.: planilha importada).
    await db.execute(sql`ALTER TABLE variacao_vendas_obs ADD COLUMN IF NOT EXISTS acao text`);
    await db.execute(sql`ALTER TABLE variacao_vendas_obs ADD COLUMN IF NOT EXISTS acao_data date`);
    await db.execute(sql`ALTER TABLE variacao_vendas_obs ADD COLUMN IF NOT EXISTS origem varchar`);
    await db.execute(sql`ALTER TABLE variacao_vendas_obs ADD COLUMN IF NOT EXISTS origem_chave varchar`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_vvo_origem ON variacao_vendas_obs (origem_chave)`);
  })().catch((e) => { obsPronto = null; throw e; }));
  const obsAutor = (req: any) => {
    const u: any = req.realUser || req.currentUser || {};
    const admin = (req.currentUser && req.currentUser.role === "admin") || (req.realUser && req.realUser.role === "admin");
    return { id: String(u.id || ""), nome: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email || "—", admin: !!admin };
  };
  const isoD = (x: any) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || "")) ? String(x) : null);
  const obsBody = (b: any) => {
    const tipo = String(b.tipo || "");
    const motivo = String(b.motivo || "").trim().slice(0, 80);
    if (!["reducao", "aumento", "neutra"].includes(tipo)) throw new Error("Tipo inválido");
    if (!motivo) throw new Error("Informe o motivo");
    let ini = isoD(b.periodoIni), fim = isoD(b.periodoFim);
    if (ini && fim && ini > fim) { const t = ini; ini = fim; fim = t; }
    return { tipo, motivo, ini, fim, texto: String(b.texto || "").trim().slice(0, 2000) || null,
      acao: String(b.acao || "").trim().slice(0, 500) || null, acaoData: isoD(b.acaoData) };
  };
  const obsCols = sql.raw("o.id, o.alvo_tipo, o.alvo_id, o.tipo, o.motivo, to_char(o.periodo_ini,'YYYY-MM-DD') AS periodo_ini, to_char(o.periodo_fim,'YYYY-MM-DD') AS periodo_fim, o.texto, o.acao, to_char(o.acao_data,'YYYY-MM-DD') AS acao_data, o.origem, o.autor_id, o.autor_nome, o.created_at, o.updated_at");

  // Resumo para os baloes da tabela: quantidade + ultima observacao de cada cliente/rede.
  app.get("/api/dashboard2/variacao-obs/resumo", authenticateUser, async (_req, res) => {
    try {
      await obsTabela();
      const r = (await db.execute(sql`SELECT DISTINCT ON (o.alvo_tipo, o.alvo_id) o.alvo_tipo, o.alvo_id, o.tipo, o.motivo, o.texto, o.acao, to_char(o.acao_data,'YYYY-MM-DD') AS acao_data, o.autor_nome, o.created_at,
          (COUNT(*) OVER (PARTITION BY o.alvo_tipo, o.alvo_id))::int AS n
        FROM variacao_vendas_obs o WHERE o.deleted_at IS NULL
        ORDER BY o.alvo_tipo, o.alvo_id, o.created_at DESC`)).rows;
      res.json({ itens: r });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  // Historico de um cliente, ou de uma rede (as da rede + as de cada loja dela).
  app.get("/api/dashboard2/variacao-obs", authenticateUser, async (req: any, res) => {
    try {
      await obsTabela();
      const tipo = String(req.query.tipo || ""), id = String(req.query.id || "");
      if (!["cliente", "rede"].includes(tipo) || !id) return res.status(400).json({ error: "Parâmetros inválidos" });
      const quem = obsAutor(req), eu = quem.id;
      const rows = (tipo === "cliente"
        ? (await db.execute(sql`SELECT ${obsCols}, NULL::text AS loja FROM variacao_vendas_obs o
            WHERE o.deleted_at IS NULL AND o.alvo_tipo = 'cliente' AND o.alvo_id = ${id} ORDER BY o.created_at DESC`)).rows
        : (await db.execute(sql`SELECT ${obsCols},
              CASE WHEN o.alvo_tipo = 'cliente' THEN COALESCE(NULLIF(c.fantasy_name,''), c.name) END AS loja
            FROM variacao_vendas_obs o
            LEFT JOIN customers c ON o.alvo_tipo = 'cliente' AND c.id = o.alvo_id
            WHERE o.deleted_at IS NULL AND ((o.alvo_tipo = 'rede' AND o.alvo_id = ${id})
              OR (o.alvo_tipo = 'cliente' AND o.alvo_id IN (SELECT m.customer_id FROM cliente_rede_membros m WHERE m.rede_id = ${id})))
            ORDER BY o.created_at DESC`)).rows) as any[];
      res.json({ itens: rows.map((r) => { const { autor_id, ...x } = r; return { ...x, meu: quem.admin || (!!eu && autor_id === eu) }; }) });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  app.post("/api/dashboard2/variacao-obs", authenticateUser, async (req: any, res) => {
    try {
      await obsTabela();
      const b = req.body || {};
      const alvoTipo = String(b.alvoTipo || ""), alvoId = String(b.alvoId || "").slice(0, 80);
      if (!["cliente", "rede"].includes(alvoTipo) || !alvoId) return res.status(400).json({ error: "Cliente/rede inválido" });
      const d = obsBody(b), a = obsAutor(req);
      const r = (await db.execute(sql`INSERT INTO variacao_vendas_obs (alvo_tipo, alvo_id, tipo, motivo, periodo_ini, periodo_fim, texto, acao, acao_data, autor_id, autor_nome)
        VALUES (${alvoTipo}, ${alvoId}, ${d.tipo}, ${d.motivo}, ${d.ini}::date, ${d.fim}::date, ${d.texto}, ${d.acao}, ${d.acaoData}::date, ${a.id || null}, ${a.nome}) RETURNING id`)).rows as any[];
      res.json({ ok: true, id: r[0] && r[0].id });
    } catch (e: any) { res.status(400).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  app.put("/api/dashboard2/variacao-obs/:id", authenticateUser, async (req: any, res) => {
    try {
      await obsTabela();
      const id = Number(req.params.id) || 0, d = obsBody(req.body || {}), a = obsAutor(req);
      const r = (await db.execute(sql`UPDATE variacao_vendas_obs SET tipo = ${d.tipo}, motivo = ${d.motivo}, periodo_ini = ${d.ini}::date,
          periodo_fim = ${d.fim}::date, texto = ${d.texto}, acao = ${d.acao}, acao_data = ${d.acaoData}::date, updated_at = now()
        WHERE id = ${id} AND deleted_at IS NULL AND (autor_id = ${a.id} OR ${a.admin}) RETURNING id`)).rows;
      if (!r.length) return res.status(403).json({ error: "Só quem escreveu a observação pode alterá-la." });
      res.json({ ok: true });
    } catch (e: any) { res.status(400).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  app.delete("/api/dashboard2/variacao-obs/:id", authenticateUser, async (req: any, res) => {
    try {
      await obsTabela();
      const id = Number(req.params.id) || 0, a = obsAutor(req);
      const r = (await db.execute(sql`UPDATE variacao_vendas_obs SET deleted_at = now()
        WHERE id = ${id} AND deleted_at IS NULL AND (autor_id = ${a.id} OR ${a.admin}) RETURNING id`)).rows;
      if (!r.length) return res.status(403).json({ error: "Só quem escreveu a observação pode apagá-la." });
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  // Importacao em lote (so' admin): liga cada item ao cliente pelo CNPJ/CPF (sem zeros a
  // esquerda) e atribui a autoria ao vendedor que deu a informacao. Idempotente pela
  // "chave": rodar de novo nao duplica. simular=true so' mostra o casamento, sem gravar.
  app.post("/api/dashboard2/variacao-obs/importar", authenticateUser, async (req: any, res) => {
    try {
      await obsTabela();
      if (!obsAutor(req).admin) return res.status(403).json({ error: "Só administrador importa observações." });
      const b = req.body || {}, simular = b.simular !== false;
      const itens: any[] = Array.isArray(b.itens) ? b.itens.slice(0, 1000) : [];
      const tr = "ÁÀÉÍÓÚÃÕÂÊÔÇáàéíóúãõâêôç", to = "AAEIOUAOAEOCaaeiouaoaeoc";
      const vendCache: Record<string, { id: string | null; nome: string }> = {};
      const out: any[] = [];
      for (const it of itens) {
        const chave = String(it.chave || "").slice(0, 120);
        const doc = String(it.doc || "").replace(/[^0-9]/g, "").replace(/^0+/, "");
        const res1: any = { chave, cliente: it.nomeCliente || "" };
        try {
          const d = obsBody(it);
          if (!chave || !doc) { out.push({ ...res1, status: "sem_chave_ou_doc" }); continue; }
          const cs = (await db.execute(sql`SELECT c.id, COALESCE(NULLIF(c.fantasy_name,''), c.name) AS nome,
              (c.is_active IS TRUE AND EXISTS (SELECT 1 FROM active_customers ac WHERE ac.customer_id = c.id AND ac.is_active IS TRUE)) AS ativo
            FROM customers c
            WHERE ltrim(regexp_replace(COALESCE(NULLIF(c.cnpj,''), NULLIF(c.cpf,''), ''), '[^0-9]', '', 'g'), '0') = ${doc}
            ORDER BY 3 DESC, c.is_active DESC NULLS LAST LIMIT 1`)).rows as any[];
          if (!cs.length) { out.push({ ...res1, status: "cliente_nao_encontrado" }); continue; }
          const v = String(it.vendedor || "").trim();
          if (v && !vendCache[v]) {
            const us = (await db.execute(sql`SELECT id, NULLIF(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')),'') AS nome FROM users
              WHERE is_active IS NOT FALSE AND lower(translate(COALESCE(first_name,''), ${tr}, ${to})) = lower(translate(${v}, ${tr}, ${to}))`)).rows as any[];
            vendCache[v] = us.length === 1 ? { id: String(us[0].id), nome: us[0].nome || v } : { id: null, nome: v };
          }
          const autor = vendCache[v] || { id: null, nome: v || "—" };
          const ja = (await db.execute(sql`SELECT id FROM variacao_vendas_obs WHERE origem_chave = ${chave} AND deleted_at IS NULL LIMIT 1`)).rows as any[];
          const base = { ...res1, clienteId: cs[0].id, clienteNome: cs[0].nome, ativo: !!cs[0].ativo, autor: autor.nome, autorAchado: !!autor.id };
          if (ja.length) { out.push({ ...base, status: "ja_existia" }); continue; }
          if (simular) { out.push({ ...base, status: "simulado" }); continue; }
          await db.execute(sql`INSERT INTO variacao_vendas_obs (alvo_tipo, alvo_id, tipo, motivo, periodo_ini, periodo_fim, texto, acao, acao_data, autor_id, autor_nome, origem, origem_chave)
            VALUES ('cliente', ${String(cs[0].id)}, ${d.tipo}, ${d.motivo}, ${d.ini}::date, ${d.fim}::date, ${d.texto}, ${d.acao}, ${d.acaoData}::date,
              ${autor.id}, ${autor.nome}, ${String(it.origem || "").slice(0, 200) || null}, ${chave})`);
          out.push({ ...base, status: "inserido" });
        } catch (e: any) { out.push({ ...res1, status: "erro", erro: (e && e.message) || String(e) }); }
      }
      const cont: Record<string, number> = {};
      for (const o of out) cont[o.status] = (cont[o.status] || 0) + 1;
      res.json({ ok: true, simular, contagem: cont, itens: out });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  app.get("/api/dashboard2/clientes-ativos", async (req, res) => {
    try {
      const de = String((req.query as any).de || "").slice(0, 10);
      const para = String((req.query as any).para || "").slice(0, 10);
      const scopeName = await scopeSellerName(req);
      const r = await computeClientesAtivos(de || undefined, para || undefined, scopeName || undefined);
      res.json(r);
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });

  // Snapshot diario as 23:30 (BRT) — e os 30 dias anteriores junto.
  // Capturar so' o dia deixava o historico envelhecer: nota cancelada ou devolvida
  // depois das 23h30 nunca mais saia do "Fechamento mensal" (ver recapturarUltimosDias).
  try {
    cron.schedule("30 23 * * *", () => {
      recapturarUltimosDias(30)
        .then((r) => console.log("[DASH-HIST] cron: " + r.janela + " -> " + r.diasGravados + " dia(s)"))
        .catch((e) => console.error("[DASH-HIST] cron:", e?.message));
    }, { timezone: "America/Sao_Paulo" });
  } catch (e: any) { console.error("[DASH-HIST] cron setup:", e?.message); }

  // Gatilho manual protegido por token (testar/forcar captura ou backfill).
  app.all("/api/dashboard2/history/run", async (req, res) => {
    try {
      const token = (req.query && (req.query as any).token);
      if (token !== "vday-6931") return res.json({ error: "forbidden" });
      const mode = (req.query as any).mode;
      if (mode === "backfill") { const k = await backfillDashboardHistory(); return res.json({ ok: true, backfill: k }); }
      if (mode === "recaptura") {
        const n = Math.min(365, Math.max(1, Number((req.query as any).dias) || 30));
        const r = await recapturarUltimosDias(n);
        return res.json({ ok: true, ...r });
      }
      const r = await captureDashboardSnapshot((req.query as any).date);
      res.json({ ok: true, ...r });
    } catch (e: any) { res.status(500).json({ error: (e && e.message) ? e.message : String(e) }); }
  });
}
