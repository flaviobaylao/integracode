// client/src/components/ClientesAtivos.tsx
// Aba "Variação de Vendas" (Flavio 10/12/2026): clientes ativos com o consumo (NF-e de venda)
// dos 3 meses anteriores, a média ponderada deles (pesos 1-2-3, o mês mais recente pesa mais),
// o PERÍODO comparado e o mesmo período do ano anterior, com a diferença (R$ e %) do período
// contra a média ponderada e contra o ano anterior. Período = filtro de datas; sem filtro,
// o mês vigente (1º até hoje). Mais periodicidade e minigráfico Jan/26 -> hoje.
// Filtros: Vendedor, Periodicidade, Município (multi-seleção) e data (de/para).
// Redes agrupadas (recolher/expandir), cabeçalho fixo, ordenação A-Z por coluna,
// seleção múltipla de linhas. Consome GET /api/dashboard2/clientes-ativos.
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MultiSelect, multiMatch, DateRangeFilter, useTableSort, SortableTh } from "@/lib/tableTools";

type Row = {
  id: string; nome: string; municipio: string; vendedor: string; periodicidade: string;
  redeId: string; redeNome: string; ultimo: number; ultimoData: string;
  penultimo: number; penultimoData: string; variacao: number | null; serie: number[];
  // [mês-3, mês-2, mês-1, mês atual, mesmo mês do ano anterior]
  meses?: number[];
};
// Linha com os campos derivados (para ordenar por coluna).
type RowX = Row & { m0: number; m1: number; m2: number; m3: number; ano: number; media: number;
  dMedRs: number; dMedPct: number | null; dAnoRs: number; dAnoPct: number | null };
type Periodo = { inicio: string; fim: string; anoInicio: string; anoFim: string; filtrado: boolean };
type Resp = { asOf: string; months: string[]; colMeses?: string[]; periodo?: Periodo; rows: Row[] };

const MES = ["", "Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const rotMes = (ym: string) => (ym ? MES[Number(ym.slice(5, 7))] + "/" + ym.slice(2, 4) : "");
const pctDe = (atual: number, base: number) => (base > 0 ? Math.round(((atual - base) / base) * 1000) / 10 : null);
// Média ponderada dos 3 meses anteriores: pesos 1, 2 e 3 (o mês mais recente pesa mais).
const mediaPond = (m0: number, m1: number, m2: number) => Math.round(((m0 * 1 + m1 * 2 + m2 * 3) / 6) * 100) / 100;
function comparar(m0: number, m1: number, m2: number, m3: number, ano: number) {
  const media = mediaPond(m0, m1, m2);
  return { media, dMedRs: Math.round((m3 - media) * 100) / 100, dMedPct: pctDe(m3, media),
    dAnoRs: Math.round((m3 - ano) * 100) / 100, dAnoPct: pctDe(m3, ano) };
}
function derivar(r: Row): RowX {
  const m = r.meses || [0, 0, 0, 0, 0];
  const [m0, m1, m2, m3, ano] = m.map((v) => Number(v) || 0);
  return { ...r, m0, m1, m2, m3, ano, ...comparar(m0, m1, m2, m3, ano) };
}
const ddmm = (iso: string) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "");
const ddmmaa = (iso: string) => (iso ? ddmm(iso) + "/" + iso.slice(2, 4) : "");
const corDe = (v: number | null) => (v == null || v === 0 ? "text-gray-400" : v > 0 ? "text-emerald-600" : "text-red-600");
const fmtRs = (v: number) => (v ? (v > 0 ? "+" : "") + brl(v) : "-");
const fmtPct = (v: number | null) => (v == null ? "-" : (v > 0 ? "+" : "") + v.toLocaleString("pt-BR") + "%");

function brl(n: number): string {
  return (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

const INFO_SPARK = "MINIGRÁFICO — faturamento mensal (NF-e de venda) do cliente de Jan/26 até o mês atual. Cada ponto é um mês; a altura é relativa ao maior mês do próprio cliente. Não muda com o filtro de período.\n\nCOR — compara o último ponto (mês atual) com o mês anterior:\n• Verde: mês atual igual ou maior que o mês anterior.\n• Vermelho: mês atual menor que o mês anterior.\n\nAtenção: o mês atual conta só até hoje (ainda em andamento), então no começo do mês a maioria tende a aparecer em vermelho.";
const Info = ({ t }: { t: string }) => (
  <span title={t} className="ml-1 inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-gray-200 text-gray-500 text-[9px] font-bold cursor-help align-[1px]">i</span>
);

function Spark({ serie }: { serie: number[] }) {
  const w = 120, h = 28, pad = 3;
  const n = serie.length;
  if (n <= 1) return <svg width={w} height={h} />;
  const mx = Math.max(1, ...serie);
  const pts = serie.map((v, i) => {
    const x = pad + (i * (w - 2 * pad)) / (n - 1);
    const y = h - pad - (v / mx) * (h - 2 * pad);
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  const last = serie[n - 1], prev = serie[n - 2] || 0;
  const col = last >= prev ? "#16a34a" : "#dc2626";
  return (
    <svg width={w} height={h} className="mx-auto block">
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export default function ClientesAtivos() {
  const [de, setDe] = useState("");
  const [para, setPara] = useState("");
  const qs = de || para ? "?de=" + encodeURIComponent(de) + "&para=" + encodeURIComponent(para) : "";
  const { data, isLoading } = useQuery<Resp>({ queryKey: ["/api/dashboard2/clientes-ativos" + qs] });
  const rows: RowX[] = useMemo(() => ((data && data.rows) || []).map(derivar), [data]);
  const colMeses: string[] = (data && data.colMeses) || [];
  const per = data && data.periodo;
  const [lM0, lM1, lM2] = [0, 1, 2].map((i) => rotMes(colMeses[i] || ""));
  const lM3 = !per ? "" : per.filtrado ? ddmm(per.inicio) + " a " + ddmm(per.fim) : rotMes(per.inicio.slice(0, 7)) + " (atual)";
  const lAno = !per ? "" : per.filtrado ? ddmmaa(per.anoInicio) + " a " + ddmmaa(per.anoFim) : rotMes(per.anoInicio.slice(0, 7));

  const [fVend, setFVend] = useState<string[]>([]);
  const [fPer, setFPer] = useState<string[]>([]);
  const [fMun, setFMun] = useState<string[]>([]);
  const [qCli, setQCli] = useState("");
  const [qRede, setQRede] = useState("");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [openRedes, setOpenRedes] = useState<Record<string, boolean>>({});

  const optVend = useMemo(() => [...new Set(rows.map((r) => r.vendedor).filter(Boolean))].sort(), [rows]);
  const optPer = useMemo(() => [...new Set(rows.map((r) => r.periodicidade).filter(Boolean))].sort(), [rows]);
  const optMun = useMemo(() => [...new Set(rows.map((r) => r.municipio).filter(Boolean))].sort(), [rows]);

  const filtered = useMemo(
    () => rows.filter((r) =>
      multiMatch(fVend, r.vendedor) && multiMatch(fPer, r.periodicidade) && multiMatch(fMun, r.municipio)
      && (!qCli.trim() || (r.nome || "").toLowerCase().includes(qCli.trim().toLowerCase()))
      && (!qRede.trim() || (r.redeNome || "").toLowerCase().includes(qRede.trim().toLowerCase()))
    ),
    [rows, fVend, fPer, fMun, qCli, qRede]
  );

  const { sortKey, sortDir, toggleSort, sortRows } = useTableSort("nome", "asc");

  const grouped = useMemo(() => {
    const redes: Record<string, { nome: string; rows: RowX[] }> = {};
    const avulsos: RowX[] = [];
    for (const r of filtered) {
      if (r.redeId) (redes[r.redeId] = redes[r.redeId] || { nome: r.redeNome || "Rede", rows: [] }).rows.push(r);
      else avulsos.push(r);
    }
    return { redes, avulsos };
  }, [filtered]);

  const allVisibleIds = filtered.map((r) => r.id);
  const allSel = allVisibleIds.length > 0 && allVisibleIds.every((id) => sel[id]);
  const selCount = allVisibleIds.filter((id) => sel[id]).length;
  function toggleAll() {
    const next: Record<string, boolean> = { ...sel };
    const target = !allSel;
    for (const id of allVisibleIds) next[id] = target;
    setSel(next);
  }
  function toggleOne(id: string) { setSel((s) => ({ ...s, [id]: !s[id] })); }

  function expandAll() {
    const n: Record<string, boolean> = { __sem_rede__: true };
    for (const rk of Object.keys(grouped.redes)) n[rk] = true;
    setOpenRedes(n);
  }
  function collapseAll() {
    const n: Record<string, boolean> = { __sem_rede__: false };
    for (const rk of Object.keys(grouped.redes)) n[rk] = false;
    setOpenRedes(n);
  }

  const colCount = 14;

  // Somatorio do grupo (rede ou "sem rede"). Meses e Jan->hoje sao somas simples; as
  // variacoes % NAO se somam -- sao recalculadas a partir dos totais e ficam "-" sem base.
  function totaisDoGrupo(lista: RowX[]) {
    const m = [0, 0, 0, 0, 0]; let periodo = 0;
    for (const r of lista) {
      m[0] += r.m0; m[1] += r.m1; m[2] += r.m2; m[3] += r.m3; m[4] += r.ano;
      for (const v of r.serie || []) periodo += Number(v) || 0;
    }
    const [m0, m1, m2, m3, ano] = m.map((v) => Math.round(v * 100) / 100);
    return { m0, m1, m2, m3, ano, periodo: Math.round(periodo * 100) / 100, ...comparar(m0, m1, m2, m3, ano) };
  }
  const val = (v: number) => (v > 0 ? brl(v) : "-");

  function GroupRow({ chave, titulo, lista, tom }: { chave: string; titulo: string; lista: RowX[]; tom: "rede" | "avulso" }) {
    const open = openRedes[chave] !== false;
    const t = totaisDoGrupo(lista);
    const fundo = tom === "rede" ? "bg-indigo-50 border-b border-indigo-100" : "bg-gray-100 border-b border-gray-200";
    const texto = tom === "rede" ? "text-indigo-800" : "text-gray-700";
    const c = "px-2 py-1 text-center font-medium whitespace-nowrap ";
    return (
      <tr className={fundo + " cursor-pointer"} onClick={() => setOpenRedes((o) => ({ ...o, [chave]: !open }))} data-testid={"grupo-" + chave}>
        <td className="px-2 py-1"></td>
        <td className={"px-2 py-1 font-semibold " + texto}>
          {open ? "▾" : "▸"} {titulo} ({lista.length})
        </td>
        <td className="px-2 py-1 text-center text-gray-400">-</td>
        <td className={c + texto}>{val(t.m0)}</td>
        <td className={c + texto}>{val(t.m1)}</td>
        <td className={c + texto}>{val(t.m2)}</td>
        <td className={c + texto + " italic"}>{val(t.media)}</td>
        <td className={c + texto + " bg-white/50"} data-testid={"grupo-atual-" + chave}>{val(t.m3)}</td>
        <td className={c + corDe(t.dMedRs)}>{fmtRs(t.dMedRs)}</td>
        <td className={c + corDe(t.dMedPct)}>{fmtPct(t.dMedPct)}</td>
        <td className={c + texto}>{val(t.ano)}</td>
        <td className={c + corDe(t.dAnoRs)}>{fmtRs(t.dAnoRs)}</td>
        <td className={c + corDe(t.dAnoPct)}>{fmtPct(t.dAnoPct)}</td>
        <td className={"px-2 py-1 text-right font-medium whitespace-nowrap " + texto} data-testid={"grupo-periodo-" + chave}>
          {brl(t.periodo)}
        </td>
      </tr>
    );
  }

  function Rowline({ r, indent }: { r: RowX; indent?: boolean }) {
    const c = "px-2 py-1 text-center whitespace-nowrap ";
    return (
      <tr className="border-b border-gray-100 hover:bg-gray-50">
        <td className="px-2 py-1 align-top"><input type="checkbox" checked={!!sel[r.id]} onChange={() => toggleOne(r.id)} /></td>
        <td className={"px-2 py-1 text-gray-900 " + (indent ? "pl-8" : "")}>
          {r.nome}
          <div className="text-[10px] text-gray-500">{r.municipio}{r.vendedor ? " - " + r.vendedor : ""}</div>
        </td>
        <td className={c + "text-gray-700"}>{r.periodicidade || "-"}</td>
        <td className={c}>{val(r.m0)}</td>
        <td className={c}>{val(r.m1)}</td>
        <td className={c}>{val(r.m2)}</td>
        <td className={c + "italic text-gray-600 bg-gray-50"}>{val(r.media)}</td>
        <td className={c + "font-semibold bg-sky-50/60"}>{val(r.m3)}</td>
        <td className={c + corDe(r.dMedRs)}>{fmtRs(r.dMedRs)}</td>
        <td className={c + corDe(r.dMedPct)}>{fmtPct(r.dMedPct)}</td>
        <td className={c + "text-gray-600"}>{val(r.ano)}</td>
        <td className={c + corDe(r.dAnoRs)}>{fmtRs(r.dAnoRs)}</td>
        <td className={c + corDe(r.dAnoPct)}>{fmtPct(r.dAnoPct)}</td>
        <td className="px-2 py-1 text-center"><Spark serie={r.serie} /></td>
      </tr>
    );
  }

  const redeKeys = Object.keys(grouped.redes);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-semibold">Variação de Vendas</CardTitle>
        <div className="text-xs text-gray-500 mt-1">
          Consumo (NF-e de venda) do período contra a média ponderada dos 3 meses anteriores (pesos 1-2-3, o mais recente pesa mais) e contra o mesmo período do ano anterior. Período = filtro de datas; sem filtro, o mês vigente até hoje. Minigráfico Jan/26 → hoje.
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-3">
          <MultiSelect label="Vendedor" options={optVend} selected={fVend} onChange={setFVend} />
          <MultiSelect label="Periodicidade" options={optPer} selected={fPer} onChange={setFPer} />
          <MultiSelect label="Município" options={optMun} selected={fMun} onChange={setFMun} />
          <span className="relative inline-flex items-center">
            <input type="text" value={qCli} onChange={(e) => setQCli(e.target.value)} placeholder="Buscar cliente..." className="text-sm border border-gray-300 rounded-md px-2 py-1.5 w-40 pr-6" />
            {qCli && <button type="button" onClick={() => setQCli("")} className="absolute right-1 text-gray-400 hover:text-red-500 text-base leading-none" title="Limpar" aria-label="Limpar busca de cliente">×</button>}
          </span>
          <span className="relative inline-flex items-center">
            <input type="text" value={qRede} onChange={(e) => setQRede(e.target.value)} placeholder="Buscar rede..." className="text-sm border border-gray-300 rounded-md px-2 py-1.5 w-36 pr-6" />
            {qRede && <button type="button" onClick={() => setQRede("")} className="absolute right-1 text-gray-400 hover:text-red-500 text-base leading-none" title="Limpar" aria-label="Limpar busca de rede">×</button>}
          </span>
          <DateRangeFilter start={de} end={para} onChange={(s, e) => { setDe(s); setPara(e); }} label="Período" />
          <span className="text-xs text-gray-500">{filtered.length} clientes{selCount > 0 ? " - " + selCount + " selecionados" : ""}</span>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={expandAll} className="text-xs text-gray-500 hover:text-indigo-600">Expandir tudo</button>
            <span className="text-gray-300">·</span>
            <button type="button" onClick={collapseAll} className="text-xs text-gray-500 hover:text-indigo-600">Recolher tudo</button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="overflow-auto max-h-[70vh] border border-gray-200 rounded-lg">
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 bg-gray-50 z-10">
              <tr className="border-b border-gray-200 text-left">
                <th className="px-2 py-2"><input type="checkbox" checked={allSel} onChange={toggleAll} /></th>
                <SortableTh label="Nome Fantasia" colKey="nome" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="px-2 py-2" />
                <SortableTh label="Periodicidade" colKey="periodicidade" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM0 + " R$"} colKey="m0" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM1 + " R$"} colKey="m1" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM2 + " R$"} colKey="m2" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label="Média pond. 3m R$" colKey="media" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center bg-gray-100" />
                <SortableTh label={lM3 + " R$"} colKey="m3" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center bg-sky-50" />
                <SortableTh label="Dif. R$ x média" colKey="dMedRs" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label="Dif. % x média" colKey="dMedPct" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lAno + " R$"} colKey="ano" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label="Dif. R$ x ano ant." colKey="dAnoRs" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label="Dif. % x ano ant." colKey="dAnoPct" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <th className="px-2 py-2 text-center text-gray-500 font-medium whitespace-nowrap">Jan/26 → hoje<Info t={INFO_SPARK} /></th>
              </tr>
            </thead>
            <tbody>
              {isLoading && <tr><td colSpan={colCount} className="text-center text-gray-500 py-8">Carregando...</td></tr>}
              {!isLoading && filtered.length === 0 && <tr><td colSpan={colCount} className="text-center text-gray-500 py-8">Nenhum cliente.</td></tr>}
              {redeKeys.map((rk) => {
                const g = grouped.redes[rk];
                const open = openRedes[rk] !== false;
                return (
                  <Fragment key={"rede-" + rk}>
                    <GroupRow chave={rk} titulo={"Rede: " + g.nome} lista={g.rows} tom="rede" />
                    {open && sortRows(g.rows, (row, key) => (row as any)[key]).map((r: RowX) => <Rowline key={r.id} r={r} indent />)}
                  </Fragment>
                );
              })}
              {grouped.avulsos.length > 0 && (() => {
                const openAv = openRedes["__sem_rede__"] !== false;
                return (
                  <Fragment key="rede-__sem_rede__">
                    <GroupRow chave="__sem_rede__" titulo="Sem rede" lista={grouped.avulsos} tom="avulso" />
                    {openAv && sortRows(grouped.avulsos, (row, key) => (row as any)[key]).map((r: RowX) => <Rowline key={r.id} r={r} indent />)}
                  </Fragment>
                );
              })()}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
