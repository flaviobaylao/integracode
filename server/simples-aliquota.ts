// ---------------------------------------------------------------------------
// ALÍQUOTA DE CRÉDITO DE ICMS DO SIMPLES NACIONAL (CSOSN 101) — 27/nov/2026
// ---------------------------------------------------------------------------
// Pedido do Flavio: o rodapé (infCpl) das NF-e de venda deve trazer a alíquota
// e o valor do ICMS. Para a PURO INDÚSTRIA (IND/GYN, optante do Simples) isso é
// a legenda do art. 60 da Resolução CGSN 140/2018 (LC 123/2006, art. 23):
//
//   "PERMITE O APROVEITAMENTO DO CRÉDITO DE ICMS NO VALOR DE R$ ...;
//    CORRESPONDENTE À ALÍQUOTA DE ...%, NOS TERMOS DO ART. 23 DA LC 123, DE 2006"
//
// e os mesmos números vão nos campos pCredSN / vCredICMSSN do XML (§ 5º).
//
// A alíquota NÃO é fixa: é o percentual efetivo de ICMS da faixa de receita a que
// a empresa esteve sujeita NO MÊS ANTERIOR ao da operação (art. 60, § 1º):
//
//   {[(RBT12 × alíquota nominal) − parcela a deduzir] / RBT12} × % de ICMS
//
// Anexo II (indústria — venda de produção própria, art. 18 § 4º II da LC 123).
// Até nov/2026 o Integra usava 3,77% fixo (SN_CREDIT_ALIQ_DEFAULT), sem tela para
// mudar. Agora cada mês de emissão tem sua linha em `simples_aliquota_mensal`,
// lançada a partir do RBT12 do PGDAS-D (contador) — o Integra mostra uma
// estimativa pelas próprias NF-e só como conferência.
//
// Exemplo: NF emitida em DEZ/2026 → alíquota da apuração de NOV/2026 → RBT12 =
// receita de NOV/2025 a OUT/2026 (12 meses anteriores à competência de nov).
// ---------------------------------------------------------------------------
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser, requireRole } from "./authMiddleware";
import { nfVendaFrom, nfVendaWhere, nfData } from "./faturamento-oficial";

/** Anexo II — Indústria (LC 155/2016, vigente até 31/12/2026). ICMS = 32% nas faixas 1–5;
 *  na 6ª faixa o ICMS sai do Simples (é apurado fora, pelo regime normal). */
export const ANEXO_II = [
  { faixa: 1, ate: 180_000, nominal: 4.5, pd: 0, percIcms: 32 },
  { faixa: 2, ate: 360_000, nominal: 7.8, pd: 5_940, percIcms: 32 },
  { faixa: 3, ate: 720_000, nominal: 10.0, pd: 13_860, percIcms: 32 },
  { faixa: 4, ate: 1_800_000, nominal: 11.2, pd: 22_500, percIcms: 32 },
  { faixa: 5, ate: 3_600_000, nominal: 14.7, pd: 85_500, percIcms: 32 },
  { faixa: 6, ate: 4_800_000, nominal: 30.0, pd: 720_000, percIcms: 0 },
] as const;

/** Sublimite estadual: acima dele o ICMS deixa de ser recolhido no Simples. */
export const SUBLIMITE_ICMS = 3_600_000;
/** Raiz do CNPJ da PURO INDÚSTRIA (matriz + filiais: o Simples é por empresa). */
export const RAIZ_CNPJ_SIMPLES = "28295493";

export type CalculoAliquota = {
  rbt12: number;
  faixa: number;
  aliqNominal: number;
  parcelaDeduzir: number;
  aliqEfetiva: number;     // % total do DAS
  percIcms: number;        // % de repartição do ICMS na faixa
  aliqCreditoIcms: number; // % que vai na NF (pCredSN), 2 casas
  foraDoSimplesIcms: boolean;
};

/** Calcula a alíquota de crédito de ICMS (art. 60 § 1º da Res. CGSN 140) a partir do RBT12. */
export function calcularAliquotaCredito(rbt12: number): CalculoAliquota {
  const r = Math.max(0, Number(rbt12) || 0);
  const f = ANEXO_II.find(x => r <= x.ate) || ANEXO_II[ANEXO_II.length - 1];
  // Faixa 1 (ou empresa sem receita): a efetiva é a própria nominal.
  const efetiva = r > 0 ? ((r * f.nominal / 100) - f.pd) / r * 100 : f.nominal;
  const credito = efetiva * f.percIcms / 100;
  return {
    rbt12: r,
    faixa: f.faixa,
    aliqNominal: f.nominal,
    parcelaDeduzir: f.pd,
    aliqEfetiva: Math.round(efetiva * 10000) / 10000,
    percIcms: f.percIcms,
    // Arredonda para BAIXO na 2ª casa: o destinatário nunca recebe crédito maior que o devido.
    aliqCreditoIcms: Math.floor(credito * 100 + 1e-9) / 100,
    foraDoSimplesIcms: r > SUBLIMITE_ICMS,
  };
}

/** 'YYYY-MM' de uma data no fuso de Brasília. */
export function mesBR(d: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" })
    .formatToParts(d);
  return `${p.find(x => x.type === "year")!.value}-${p.find(x => x.type === "month")!.value}`;
}

function addMes(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Janela do RBT12 que define a alíquota das NF emitidas em `mesEmissao`:
 *  competência = mês anterior; RBT12 = 12 meses anteriores à competência. */
export function janelaRbt12(mesEmissao: string) {
  const competencia = addMes(mesEmissao, -1);
  return { competencia, inicio: addMes(competencia, -12), fimExclusivo: competencia };
}

let _tabelaOk = false;
export async function ensureSimplesAliquotaTable() {
  if (_tabelaOk) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS simples_aliquota_mensal (
      mes_emissao      varchar(7) PRIMARY KEY,         -- 'YYYY-MM' das NF que usam a alíquota
      competencia      varchar(7) NOT NULL,            -- mês do PGDAS-D que define a faixa
      rbt12            numeric(14,2) NOT NULL,
      faixa            integer NOT NULL,
      aliq_efetiva     numeric(8,4) NOT NULL,
      aliq_credito     numeric(6,2) NOT NULL,          -- pCredSN
      origem           varchar(20) NOT NULL DEFAULT 'pgdas', -- 'pgdas' | 'estimativa'
      observacao       text,
      updated_by       varchar,
      updated_at       timestamp NOT NULL DEFAULT now()
    )`);
  _tabelaOk = true;
}

export type AliquotaEmissao = {
  aliq: number;
  mesEmissao: string;
  mesUsado: string | null; // linha usada (pode ser de mês anterior, se o atual não foi lançado)
  desatualizada: boolean;
  foraDoSimplesIcms: boolean;
  fonte: "tabela" | "setting" | "padrao";
};

/** Alíquota a usar numa NF emitida em `dataEmissao`. Nunca lança erro: na falta da linha
 *  do mês usa a mais recente anterior (e marca `desatualizada`), depois o valor antigo
 *  de system_settings, depois o padrão. */
export async function aliquotaCreditoParaEmissao(
  dataEmissao: Date | string | null | undefined,
  fallback: { settingValue?: number | null; padrao: number },
): Promise<AliquotaEmissao> {
  const d = dataEmissao ? new Date(dataEmissao) : new Date();
  const mesEmissao = mesBR(isNaN(d.getTime()) ? new Date() : d);
  try {
    await ensureSimplesAliquotaTable();
    const rs: any = await db.execute(sql`
      SELECT mes_emissao, aliq_credito, faixa FROM simples_aliquota_mensal
      WHERE mes_emissao <= ${mesEmissao}
      ORDER BY mes_emissao DESC LIMIT 1`);
    const row = (rs.rows || rs)[0];
    if (row) {
      const aliq = parseFloat(row.aliq_credito);
      return {
        aliq: isNaN(aliq) ? 0 : aliq,
        mesEmissao,
        mesUsado: row.mes_emissao,
        desatualizada: row.mes_emissao !== mesEmissao,
        foraDoSimplesIcms: Number(row.faixa) >= 6,
        fonte: "tabela",
      };
    }
  } catch (e: any) {
    console.warn("[SIMPLES-ALIQ] tabela indisponível, usando fallback:", e?.message);
  }
  const s = fallback.settingValue;
  if (s != null && !isNaN(s) && s >= 0) {
    return { aliq: s, mesEmissao, mesUsado: null, desatualizada: true, foraDoSimplesIcms: false, fonte: "setting" };
  }
  return { aliq: fallback.padrao, mesEmissao, mesUsado: null, desatualizada: true, foraDoSimplesIcms: false, fonte: "padrao" };
}

/** Estimativa do RBT12 pelas NF-e de venda do próprio Integra (todas as instâncias da raiz
 *  28295493), menos devoluções de venda recebidas. Só conferência: o valor oficial é o do
 *  PGDAS-D, que inclui NFC-e/receitas que podem não estar todas aqui. */
export async function estimarRbt12(mesEmissao: string) {
  const { competencia, inicio, fimExclusivo } = janelaRbt12(mesEmissao);
  const ini = `${inicio}-01`, fim = `${fimExclusivo}-01`;
  const vendas: any = await db.execute(sql.raw(`
    SELECT to_char(date_trunc('month', ${nfData("fi")}),'YYYY-MM') AS m,
           COALESCE(SUM(fi.total_invoice),0)::float AS v
    FROM ${nfVendaFrom("fi")}
    WHERE ${nfVendaWhere("fi")}
      AND regexp_replace(COALESCE(fi.issuer_cnpj,''),'[^0-9]','','g') LIKE '${RAIZ_CNPJ_SIMPLES}%'
      AND ${nfData("fi")}::date >= '${ini}' AND ${nfData("fi")}::date < '${fim}'
    GROUP BY 1 ORDER BY 1`));
  // Devoluções de venda (NF de entrada própria ou finalidade 4, CFOP 1201/1202/2201/2202/1411/2411).
  const devol: any = await db.execute(sql.raw(`
    SELECT COALESCE(SUM(t.total_invoice),0)::float AS v FROM (
      SELECT DISTINCT ON (COALESCE(issuer_cnpj,''), COALESCE(series,''), COALESCE(invoice_number::text,'id:'||id::text))
             total_invoice, ${nfData("fiscal_invoices")} AS dt
      FROM fiscal_invoices
      WHERE status = 'authorized' AND environment = 'producao'
        AND regexp_replace(COALESCE(issuer_cnpj,''),'[^0-9]','','g') LIKE '${RAIZ_CNPJ_SIMPLES}%'
        AND cfop IN ('1201','1202','2201','2202','1410','1411','2410','2411')
      ORDER BY COALESCE(issuer_cnpj,''), COALESCE(series,''), COALESCE(invoice_number::text,'id:'||id::text), created_at DESC
    ) t WHERE t.dt::date >= '${ini}' AND t.dt::date < '${fim}'`));
  const meses = ((vendas.rows || vendas) as any[]).map(r => ({ mes: r.m, valor: Number(r.v) || 0 }));
  const bruto = meses.reduce((s, x) => s + x.valor, 0);
  const devolucoes = Number(((devol.rows || devol) as any[])[0]?.v) || 0;
  const rbt12 = Math.max(0, bruto - devolucoes);
  return {
    mesEmissao, competencia, janela: { inicio, fim: addMes(fimExclusivo, -1) },
    mesesComDados: meses.length, meses, bruto, devolucoes, rbt12,
    calculo: calcularAliquotaCredito(rbt12),
  };
}

export function registerSimplesAliquotaRoutes(app: Express) {
  const podeVer = requireRole(["admin", "industria", "administrative"]);

  // Lista as alíquotas lançadas + estimativa do mês atual e do próximo.
  app.get("/api/fiscal/simples-aliquota", authenticateUser, podeVer, async (_req, res) => {
    try {
      await ensureSimplesAliquotaTable();
      const rs: any = await db.execute(sql`SELECT * FROM simples_aliquota_mensal ORDER BY mes_emissao DESC LIMIT 36`);
      const atual = mesBR();
      const [estAtual, estProx] = await Promise.all([estimarRbt12(atual), estimarRbt12(addMes(atual, 1))]);
      const vigente = await aliquotaCreditoParaEmissao(new Date(), { padrao: 0 });
      res.json({
        mesAtual: atual,
        vigente,
        linhas: rs.rows || rs,
        estimativas: [estAtual, estProx],
        anexo: ANEXO_II,
        sublimite: SUBLIMITE_ICMS,
      });
    } catch (e: any) {
      console.error("[SIMPLES-ALIQ] GET", e);
      res.status(500).json({ message: e?.message || "erro" });
    }
  });

  // Simula sem gravar.
  app.get("/api/fiscal/simples-aliquota/simular", authenticateUser, podeVer, (req, res) => {
    const rbt12 = parseFloat(String(req.query.rbt12 || "0").replace(/\./g, "").replace(",", "."));
    res.json(calcularAliquotaCredito(rbt12));
  });

  // Grava/atualiza a alíquota de um mês de emissão a partir do RBT12 (PGDAS-D).
  app.put("/api/fiscal/simples-aliquota/:mes", authenticateUser, requireRole(["admin"]), async (req: any, res) => {
    try {
      const mes = String(req.params.mes || "");
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ message: "Mês inválido (use AAAA-MM)" });
      const rbt12 = Number(req.body?.rbt12);
      if (!(rbt12 >= 0)) return res.status(400).json({ message: "Informe o RBT12 (receita bruta dos 12 meses)" });
      const origem = req.body?.origem === "estimativa" ? "estimativa" : "pgdas";
      const obs = req.body?.observacao ? String(req.body.observacao).slice(0, 500) : null;
      const c = calcularAliquotaCredito(rbt12);
      const { competencia } = janelaRbt12(mes);
      const user = req.currentUser?.email || req.currentUser?.id || null;
      await ensureSimplesAliquotaTable();
      await db.execute(sql`
        INSERT INTO simples_aliquota_mensal
          (mes_emissao, competencia, rbt12, faixa, aliq_efetiva, aliq_credito, origem, observacao, updated_by, updated_at)
        VALUES (${mes}, ${competencia}, ${rbt12}, ${c.faixa}, ${c.aliqEfetiva}, ${c.aliqCreditoIcms}, ${origem}, ${obs}, ${user}, now())
        ON CONFLICT (mes_emissao) DO UPDATE SET
          competencia = EXCLUDED.competencia, rbt12 = EXCLUDED.rbt12, faixa = EXCLUDED.faixa,
          aliq_efetiva = EXCLUDED.aliq_efetiva, aliq_credito = EXCLUDED.aliq_credito,
          origem = EXCLUDED.origem, observacao = EXCLUDED.observacao,
          updated_by = EXCLUDED.updated_by, updated_at = now()`);
      res.json({ ok: true, mes, competencia, ...c });
    } catch (e: any) {
      console.error("[SIMPLES-ALIQ] PUT", e);
      res.status(500).json({ message: e?.message || "erro" });
    }
  });
}
