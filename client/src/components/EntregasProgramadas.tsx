// ============================================================================
// ENTREGAS PROGRAMADAS (Dashboard, 11/12/2026 — pedido do Flavio)
// ----------------------------------------------------------------------------
// 1) Calendario de entregas por cidade: rotas montadas pela Logistica de hoje
//    em diante + resumo "Fora de rota". Todos os perfis veem tudo.
// 2) Pedidos por cliente: cliente, vendedor, NF (abre os produtos), valor,
//    entrega, cidade e status do pipeline. Gestor ve todos; vendedor ve so os seus
//    (o filtro e aplicado no servidor).
// Fonte: GET /api/dashboard/entregas-programadas
// ============================================================================

import { useMemo, useState } from "react";
import { useQuery } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CalendarDays, Search, X, ChevronDown, ChevronUp, ArrowUp, ArrowDown, ArrowUpDown, Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface Produto { nome: string; qtd: number; unit: number; total: number }
interface Pedido {
  id: string; cliente: string; vendedorId: string | null; vendedor: string;
  nf: string | null; pedido: string | null; valor: number; stage: string; cidade: string;
  grupo: "hoje" | "programado" | "fora"; rotaData: string | null; motorista: string | null;
  parada: number | null; paradaStatus: string | null; produtos: Produto[];
  implantadoEm: string | null; entregaDia: string | null;
}
interface Dia { data: string; hoje: boolean; motoristas: string[]; criadaEm: string | null; cidades: { cidade: string; clientes: number }[] }
interface Resposta {
  hoje: string; gestor: boolean; calendario: Dia[];
  fora: { pedidos: number; valor: number; cidades: { cidade: string; pedidos: number }[] };
  pedidos: Pedido[];
}

const brl = (n: any) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(n) || 0);
const num = (n: number) => (Number(n) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SEM = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
// Data pura (YYYY-MM-DD): meio-dia evita o fuso puxar para o dia anterior.
const diaCurto = (d: string) => {
  const x = new Date(`${d.slice(0, 10)}T12:00:00`);
  return `${SEM[x.getDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
};
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const horaCriada = (iso: string | null) => {
  if (!iso) return "";
  const x = new Date(iso);
  if (isNaN(x.getTime())) return "";
  return x.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).replace(",", "");
};
// Dias entre a implantacao no faturamento e a entrega (ou ate hoje, se ainda sem entrega/rota).
const diffDias = (a: string, b: string) =>
  Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86400000);
const norm = (s: string) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const STATUS: Record<string, { label: string; cls: string }> = {
  pedido: { label: "Pedido", cls: "bg-gray-100 text-gray-700" },
  a_faturar: { label: "A faturar", cls: "bg-amber-100 text-amber-800" },
  faturado: { label: "Faturado", cls: "bg-violet-100 text-violet-800" },
  impresso: { label: "Impresso", cls: "bg-violet-100 text-violet-800" },
  bsb: { label: "BSB", cls: "bg-violet-100 text-violet-800" },
  aguardando_rota: { label: "Aguardando rota", cls: "bg-orange-100 text-orange-800" },
  aguardando_rota_bsb: { label: "Aguardando rota BSB", cls: "bg-orange-100 text-orange-800" },
  anapolis: { label: "Anápolis", cls: "bg-orange-100 text-orange-800" },
  outras_cidades: { label: "Outras cidades", cls: "bg-orange-100 text-orange-800" },
  em_rota: { label: "Em rota", cls: "bg-blue-100 text-blue-800" },
  em_rota_bsb: { label: "Em rota BSB", cls: "bg-blue-100 text-blue-800" },
  entregue: { label: "Entregue", cls: "bg-green-100 text-green-800" },
  devolvido: { label: "Devolvido", cls: "bg-red-100 text-red-800" },
  devolvida: { label: "Devolvido", cls: "bg-red-100 text-red-800" },
};
const ORDEM_GRUPO: Record<string, number> = { hoje: 0, programado: 1, fora: 2 };
// Status exibido: "Em rota" so quando a rota e de HOJE. Rota de dia futuro = "Programado".
// Rota de dia passado sem entrega = "Nao entregue" (o job da meia-noite devolve o card para Aguardando rota).
function statusDe(p: { stage: string; grupo: string }) {
  const emRota = p.stage === "em_rota" || p.stage === "em_rota_bsb";
  if (emRota && p.grupo === "programado") return { label: "Programado", cls: "bg-sky-100 text-sky-800" };
  if (emRota && p.grupo === "fora") return { label: "Não entregue", cls: "bg-red-100 text-red-800" };
  return STATUS[p.stage] || { label: p.stage, cls: "bg-gray-100 text-gray-700" };
}
// Legenda do "i" da coluna Status, na ordem do fluxo.
const LEGENDA: { label: string; cls: string; txt: string }[] = [
  { label: "Pedido", cls: STATUS.pedido.cls, txt: "Pedido lançado pelo vendedor, ainda não liberado para faturar." },
  { label: "A faturar", cls: STATUS.a_faturar.cls, txt: "Liberado, aguardando a emissão da nota fiscal." },
  { label: "Faturado", cls: STATUS.faturado.cls, txt: "Nota fiscal emitida." },
  { label: "Impresso", cls: STATUS.impresso.cls, txt: "Nota impressa, pedido em separação." },
  { label: "Aguardando rota", cls: STATUS.aguardando_rota.cls, txt: "Pronto, esperando a Logística colocar numa rota. Inclui o que não foi entregue no dia da rota." },
  { label: "Outras cidades", cls: STATUS.outras_cidades.cls, txt: "Entrega fora das rotas de Goiânia (outra cidade/transportadora)." },
  { label: "Programado", cls: "bg-sky-100 text-sky-800", txt: "Já está numa rota de um dia futuro." },
  { label: "Em rota", cls: STATUS.em_rota.cls, txt: "Na rota de hoje, com o motorista." },
  { label: "Entregue", cls: STATUS.entregue.cls, txt: "Entrega confirmada pelo motorista." },
  { label: "Não entregue", cls: "bg-red-100 text-red-800", txt: "A rota já passou e não houve entrega. À meia-noite volta para Aguardando rota." },
];
type SortKey = "cliente" | "vendedor" | "nf" | "valor" | "faturamento" | "entrega" | "cidade" | "status" | "dias";

type Filtro = "todos" | "hoje" | "programado" | "fora";

export default function EntregasProgramadas() {
  const { data, isLoading, error } = useQuery<Resposta>({
    queryKey: ["entregas-programadas"],
    queryFn: async () => {
      const r = await fetch(`/api/dashboard/entregas-programadas`, { credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.message || `Erro ${r.status}`);
      return r.json();
    },
    refetchInterval: 5 * 60 * 1000,
  });

  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [dia, setDia] = useState<string | null>(null);
  const [cidade, setCidade] = useState("");
  const [vendedor, setVendedor] = useState("");
  const [busca, setBusca] = useState("");
  const [limite, setLimite] = useState(50);
  const [aberto, setAberto] = useState<Pedido | null>(null);
  // Recolhido por padrao: mostra so o cabecalho e um resumo de uma linha.
  const [expandido, setExpandido] = useState(false);
  // Ordenacao por coluna (clique no cabecalho: A→Z, Z→A, volta ao padrao).
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const ordenarPor = (k: SortKey) => {
    if (sortKey !== k) { setSortKey(k); setSortDir("asc"); }
    else if (sortDir === "asc") setSortDir("desc");
    else { setSortKey(null); setSortDir("asc"); }
  };

  const pedidos = data?.pedidos || [];
  const gestor = !!data?.gestor;

  const vendedores = useMemo(() => Array.from(new Set(pedidos.map((p) => p.vendedor).filter(Boolean))).sort(), [pedidos]);
  const cidades = useMemo(() => Array.from(new Set(pedidos.map((p) => p.cidade).filter(Boolean))).sort(), [pedidos]);

  // Filtros que valem para os contadores (vendedor, cidade, busca), sem o filtro de grupo/dia.
  const base = useMemo(() => {
    const q = norm(busca.trim());
    const qDig = busca.replace(/\D/g, "");
    return pedidos.filter((p) => {
      if (vendedor && p.vendedor !== vendedor) return false;
      if (cidade && p.cidade !== cidade) return false;
      if (q) {
        const okNome = norm(p.cliente).includes(q);
        const okNf = norm(`${p.nf || ""} ${p.pedido || ""}`).includes(q) || (qDig.length >= 3 && String(p.nf || "").replace(/\D/g, "").includes(qDig));
        if (!okNome && !okNf) return false;
      }
      return true;
    });
  }, [pedidos, vendedor, cidade, busca]);

  const contagem = useMemo(() => ({
    todos: base.length,
    hoje: base.filter((p) => p.grupo === "hoje").length,
    programado: base.filter((p) => p.grupo === "programado").length,
    fora: base.filter((p) => p.grupo === "fora").length,
  }), [base]);

  const lista = useMemo(() => {
    let l = base;
    if (dia) l = l.filter((p) => p.grupo !== "fora" && p.rotaData === dia);
    else if (filtro !== "todos") l = l.filter((p) => p.grupo === filtro);
    const padrao = (a: Pedido, b: Pedido) =>
      (ORDEM_GRUPO[a.grupo] - ORDEM_GRUPO[b.grupo]) ||
      String(a.rotaData || "").localeCompare(String(b.rotaData || "")) ||
      a.cidade.localeCompare(b.cidade) ||
      a.cliente.localeCompare(b.cliente);
    if (!sortKey) return [...l].sort(padrao);
    const hojeStr = data?.hoje || "";
    const val = (p: Pedido): string | number | null => {
      switch (sortKey) {
        case "cliente": return p.cliente;
        case "vendedor": return p.vendedor || null;
        case "nf": return p.nf || p.pedido || null;
        case "valor": return p.valor;
        case "faturamento": return p.implantadoEm;
        case "entrega": return p.rotaData ? `${p.rotaData}|${String(p.parada ?? 999).padStart(3, "0")}` : null;
        case "cidade": return p.cidade;
        case "status": return statusDe(p).label;
        case "dias": return p.implantadoEm ? diffDias(p.implantadoEm, p.entregaDia || hojeStr || p.implantadoEm) : null;
      }
    };
    const dir = sortDir === "asc" ? 1 : -1;
    return [...l].sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return padrao(a, b);
      if (va == null) return 1; // vazios sempre no fim
      if (vb == null) return -1;
      const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "pt-BR", { numeric: true, sensitivity: "base" });
      return c * dir || padrao(a, b);
    });
  }, [base, filtro, dia, sortKey, sortDir, data?.hoje]);
  const subtotal = useMemo(() => lista.reduce((s, p) => s + p.valor, 0), [lista]);

  const Th = ({ k, children, center = true, className = "" }: { k: SortKey; children: any; center?: boolean; className?: string }) => {
    const ativo = sortKey === k;
    const Icone = !ativo ? ArrowUpDown : sortDir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th className={`px-2 py-2 bg-gray-50 align-bottom ${center ? "text-center" : "text-left"} ${className}`} aria-sort={ativo ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => ordenarPor(k)} className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-gray-900 ${ativo ? "text-gray-900" : ""} ${center ? "justify-center" : ""}`} title="Ordenar">
          <span className="leading-tight">{children}</span>
          <Icone className={`h-3 w-3 shrink-0 ${ativo ? "" : "opacity-40"}`} />
        </button>
      </th>
    );
  };

  const escolherCidadeDia = (d: string | null, c: string) => {
    setCidade(c);
    if (d) { setDia(d); setFiltro("todos"); } else { setDia(null); setFiltro("fora"); }
    setLimite(50);
  };
  const limparFiltros = () => { setDia(null); setCidade(""); setVendedor(""); setBusca(""); setFiltro("todos"); setLimite(50); };

  const entregaTexto = (p: Pedido) => {
    if (p.grupo === "hoje") return <span><strong>Hoje</strong>{p.motorista ? ` · ${p.motorista}` : ""}{p.parada ? ` · parada ${p.parada}` : ""}</span>;
    if (p.grupo === "programado" && p.rotaData) return <span>{diaCurto(p.rotaData)}{p.motorista ? ` · ${p.motorista}` : ""}</span>;
    if (p.rotaData) return <span className="text-amber-700 font-medium">Rota de {ddmm(p.rotaData)}{p.motorista ? ` · ${p.motorista}` : ""}</span>;
    return <span className="text-red-700 font-semibold">Sem rota</span>;
  };

  const tabCls = (ativo: boolean) =>
    `h-9 px-3 text-sm border-l first:border-l-0 border-gray-300 ${ativo ? "bg-gray-900 text-white font-semibold" : "bg-white text-gray-700 hover:bg-gray-50"}`;
  const temFiltro = !!(dia || cidade || vendedor || busca || filtro !== "todos");

  return (
    <Card className="border-blue-300" data-testid="card-entregas-programadas">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2"><CalendarDays className="h-4 w-4 text-blue-600" />Entregas programadas</CardTitle>
            <div className="text-xs text-gray-500">Onde a Logística programou entregar, por dia e cidade, e a situação de cada pedido.</div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {expandido && gestor && (
              <label className="flex flex-col text-[11px] text-gray-500">Vendedor
                <select value={vendedor} onChange={(e) => { setVendedor(e.target.value); setLimite(50); }} className="h-9 border rounded-md px-2 text-sm text-gray-900 bg-white min-w-[140px]" data-testid="ep-vendedor">
                  <option value="">Todos</option>
                  {vendedores.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
            )}
            {expandido && <label className="flex flex-col text-[11px] text-gray-500">Cidade
              <select value={cidade} onChange={(e) => { setCidade(e.target.value); setLimite(50); }} className="h-9 border rounded-md px-2 text-sm text-gray-900 bg-white min-w-[160px]" data-testid="ep-cidade">
                <option value="">Todas</option>
                {cidades.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>}
            {expandido && <label className="flex flex-col text-[11px] text-gray-500">Buscar
              <span className="relative">
                <Search className="h-3.5 w-3.5 text-gray-400 absolute left-2 top-1/2 -translate-y-1/2" />
                <input value={busca} onChange={(e) => { setBusca(e.target.value); setLimite(50); }} placeholder="Cliente ou NF" className="h-9 border rounded-md pl-7 pr-7 text-sm w-44" data-testid="ep-busca" />
                {busca && (
                  <button type="button" onClick={(e) => { e.preventDefault(); setBusca(""); setLimite(50); }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-gray-400 hover:text-red-500 hover:bg-gray-100"
                    title="Limpar busca" aria-label="Limpar busca" data-testid="ep-busca-limpar">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            </label>}
            <button type="button" onClick={() => setExpandido((v) => !v)} className="h-9 px-3 border rounded-md text-sm bg-white hover:bg-gray-50 flex items-center gap-1" aria-expanded={expandido} data-testid="ep-toggle">
              {expandido ? <><ChevronUp className="h-4 w-4" />Recolher</> : <><ChevronDown className="h-4 w-4" />Expandir</>}
            </button>
          </div>
        </div>
      </CardHeader>
      {!expandido && (
        <CardContent className="pt-0">
          <button type="button" onClick={() => setExpandido(true)} className="w-full text-left text-sm text-gray-600 hover:text-gray-900">
            {isLoading ? "Carregando entregas…" : error ? "Erro ao carregar entregas." : (() => {
              const h = (data?.calendario || []).find((d) => d.hoje);
              const prox = (data?.calendario || []).find((d) => !d.hoje);
              const partes: string[] = [];
              partes.push(h ? `Hoje: ${h.cidades.map((c) => c.cidade).join(", ")}` : "Hoje: sem rota");
              if (prox) partes.push(`${diaCurto(prox.data)}: ${prox.cidades.map((c) => c.cidade).join(", ")}`);
              partes.push(`${data?.fora.pedidos || 0} fora de rota`);
              partes.push(gestor ? `${contagem.todos} pedidos` : `${contagem.todos} pedidos seus`);
              return partes.join(" · ");
            })()}
          </button>
        </CardContent>
      )}
      {expandido && <CardContent className="space-y-5">
        {isLoading ? (
          <div className="text-sm text-gray-500">Carregando entregas…</div>
        ) : error ? (
          <div className="text-sm text-red-600">Erro ao carregar: {(error as any)?.message}</div>
        ) : (
          <>
            {/* Calendario por cidade (todos veem tudo) */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-sm font-semibold text-gray-700">Calendário de entregas por cidade</span>
                <span className="text-[11px] font-semibold text-green-800 bg-green-100 rounded-full px-2 py-0.5">Todos veem tudo</span>
              </div>
              <div className="flex gap-3 overflow-x-auto pb-1">
                {(data?.calendario || []).map((d) => (
                  <div key={d.data} className={`min-w-[220px] flex-1 rounded-lg p-3 flex flex-col gap-2 ${d.hoje ? "border-2 border-gray-900" : "border border-gray-200"} ${dia === d.data ? "ring-2 ring-blue-500" : ""}`}>
                    <div className="flex items-center justify-between">
                      <button type="button" className="font-bold text-[15px] hover:underline" onClick={() => { setDia(dia === d.data ? null : d.data); setCidade(""); setFiltro("todos"); }}>{diaCurto(d.data)}</button>
                      {d.hoje && <span className="text-[10px] font-bold text-white bg-gray-900 rounded-full px-2 py-0.5">HOJE</span>}
                    </div>
                    <div className="flex flex-col gap-1 text-sm">
                      {d.cidades.map((c, i) => (
                        <button key={c.cidade} type="button" onClick={() => escolherCidadeDia(d.data, c.cidade)}
                          className={`flex justify-between gap-2 text-left rounded px-1 -mx-1 hover:bg-blue-50 ${dia === d.data && cidade === c.cidade ? "bg-blue-50" : ""}`}>
                          <span className="font-semibold">{c.cidade}</span>
                          <span className="text-gray-500">{c.clientes}{i === 0 ? (c.clientes === 1 ? " cliente" : " clientes") : ""}</span>
                        </button>
                      ))}
                    </div>
                    <div className="text-[11px] text-gray-500 border-t pt-1.5 mt-auto">
                      {d.motoristas.join(" · ") || "Sem motorista"}{d.criadaEm ? ` · programado ${horaCriada(d.criadaEm)}` : ""}
                    </div>
                  </div>
                ))}
                {(data?.calendario || []).length === 0 && (
                  <div className="min-w-[220px] flex-1 rounded-lg border border-gray-200 p-3 text-sm text-gray-500">Nenhuma rota programada de hoje em diante.</div>
                )}
                <div className="min-w-[220px] flex-1 rounded-lg border border-red-300 bg-red-50 p-3 flex flex-col gap-2">
                  <button type="button" className="font-bold text-[15px] text-red-800 text-left hover:underline" onClick={() => { setDia(null); setCidade(""); setFiltro("fora"); }}>Fora de rota</button>
                  <div className="flex flex-col gap-1 text-sm text-red-900">
                    {(data?.fora.cidades || []).slice(0, 6).map((c) => (
                      <button key={c.cidade} type="button" onClick={() => escolherCidadeDia(null, c.cidade)} className="flex justify-between gap-2 text-left rounded px-1 -mx-1 hover:bg-red-100">
                        <span className="font-semibold">{c.cidade}</span><span>{c.pedidos}</span>
                      </button>
                    ))}
                  </div>
                  <div className="text-[11px] text-red-800 border-t border-red-200 pt-1.5 mt-auto">{data?.fora.pedidos || 0} pedidos sem rota · {brl(data?.fora.valor)}</div>
                </div>
              </div>
            </div>

            {/* Pedidos por cliente (vendedor ve so os seus) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-gray-700">Pedidos por cliente</span>
                  <span className="text-[11px] font-semibold text-amber-800 bg-amber-100 rounded-full px-2 py-0.5">{gestor ? "Todos os vendedores" : "Somente os seus clientes"}</span>
                  {dia && <span className="text-[11px] font-semibold text-blue-800 bg-blue-100 rounded-full px-2 py-0.5">{diaCurto(dia)}{cidade ? ` · ${cidade}` : ""}</span>}
                  {temFiltro && <button type="button" onClick={limparFiltros} className="text-xs text-blue-700 hover:underline flex items-center gap-0.5"><X className="h-3 w-3" />limpar filtros</button>}
                </div>
                <div role="group" aria-label="Filtro de entrega" className="flex flex-wrap border border-gray-300 rounded-md overflow-hidden">
                  {([["todos", "Todos"], ["hoje", "Hoje"], ["programado", "Programados"], ["fora", "Fora de rota"]] as [Filtro, string][]).map(([k, l]) => (
                    <button key={k} type="button" className={tabCls(!dia && filtro === k)} onClick={() => { setDia(null); setFiltro(k); setLimite(50); }} data-testid={`ep-tab-${k}`}>
                      {l} · {contagem[k]}
                    </button>
                  ))}
                </div>
              </div>
              {/* Lista rola dentro da caixa; o cabecalho da tabela fica congelado no topo. */}
              <div className="border rounded-lg overflow-auto max-h-[65vh]" data-testid="ep-lista">
                <table className="w-full text-sm min-w-[1040px]">
                  <thead className="bg-gray-50 text-[11px] uppercase tracking-wide text-gray-600 sticky top-0 z-10 shadow-[0_1px_0_0_#e5e7eb]">
                    <tr>
                      <Th k="cliente" center={false} className="px-3">Cliente</Th>
                      {gestor && <Th k="vendedor" center={false} className="whitespace-nowrap">Vendedor</Th>}
                      <Th k="nf" className="whitespace-nowrap">NF</Th>
                      <th className="px-2 py-2 bg-gray-50 align-bottom text-center whitespace-nowrap" aria-sort={sortKey === "valor" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <button type="button" onClick={() => ordenarPor("valor")} className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-gray-900 ${sortKey === "valor" ? "text-gray-900" : ""}`} title="Ordenar">
                          Valor {sortKey !== "valor" ? <ArrowUpDown className="h-3 w-3 opacity-40" /> : sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
                        </button>
                        <div className="normal-case tracking-normal text-[10px] font-normal text-gray-500 tabular-nums" title="Subtotal dos pedidos do filtro atual" data-testid="ep-subtotal">Σ {brl(subtotal)}</div>
                      </th>
                      <Th k="faturamento">Data de<br />faturamento</Th>
                      <Th k="entrega" className="whitespace-nowrap">Entrega</Th>
                      <Th k="dias">Dias corridos<br />desde o faturamento</Th>
                      <Th k="cidade" className="whitespace-nowrap">Cidade</Th>
                      <th className="px-2 py-2 bg-gray-50 align-bottom text-center whitespace-nowrap" aria-sort={sortKey === "status" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <span className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => ordenarPor("status")} className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-gray-900 ${sortKey === "status" ? "text-gray-900" : ""}`} title="Ordenar">
                            Status {sortKey !== "status" ? <ArrowUpDown className="h-3 w-3 opacity-40" /> : sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
                          </button>
                          <Popover>
                            <PopoverTrigger asChild>
                              <button type="button" aria-label="O que significa cada status" className="text-gray-500 hover:text-blue-700" data-testid="ep-status-info"><Info className="h-3.5 w-3.5" /></button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-80 p-3 normal-case tracking-normal text-left">
                              <div className="text-sm font-semibold text-gray-900 mb-2">O que significa cada status</div>
                              <div className="flex flex-col gap-1.5">
                                {LEGENDA.map((l) => (
                                  <div key={l.label} className="flex items-start gap-2 text-xs text-gray-700">
                                    <span className={`rounded px-1.5 py-0.5 font-bold whitespace-nowrap ${l.cls}`}>{l.label}</span>
                                    <span className="pt-0.5">{l.txt}</span>
                                  </div>
                                ))}
                              </div>
                            </PopoverContent>
                          </Popover>
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lista.slice(0, limite).map((p) => {
                      const st = statusDe(p);
                      const doc = p.nf || p.pedido || "—";
                      return (
                        <tr key={p.id} className="border-t hover:bg-gray-50">
                          <td className="px-3 py-2 font-semibold">{p.cliente}</td>
                          {gestor && <td className="px-2 py-2 whitespace-nowrap">{p.vendedor || "—"}</td>}
                          <td className="px-2 py-2 text-center whitespace-nowrap">
                            <button type="button" onClick={() => setAberto(p)} className="font-semibold text-blue-700 hover:underline" title="Ver produtos desta entrega" data-testid={`ep-nf-${p.id}`}>{doc}</button>
                          </td>
                          <td className="px-2 py-2 text-center whitespace-nowrap tabular-nums">{brl(p.valor)}</td>
                          <td className="px-2 py-2 text-center whitespace-nowrap tabular-nums">{p.implantadoEm ? ddmm(p.implantadoEm) : "—"}</td>
                          <td className="px-2 py-2 text-center whitespace-nowrap">{entregaTexto(p)}</td>
                          <td className="px-2 py-2 text-center whitespace-nowrap tabular-nums">{(() => {
                            if (!p.implantadoEm) return "—";
                            const ate = p.entregaDia || data?.hoje || "";
                            if (!ate) return "—";
                            const n = Math.max(0, diffDias(p.implantadoEm, ate));
                            const cor = n >= 5 ? "text-red-700 font-semibold" : n >= 3 ? "text-amber-700 font-semibold" : "text-gray-800";
                            return <span className={cor} title={p.entregaDia ? "Implantação → entrega" : "Ainda sem entrega: dias até hoje"}>{n}{p.entregaDia ? "" : "+"}</span>;
                          })()}</td>
                          <td className="px-2 py-2 text-center whitespace-nowrap">{p.cidade}</td>
                          <td className="px-2 py-2 text-center whitespace-nowrap"><span className={`rounded px-2 py-0.5 text-xs font-bold whitespace-nowrap ${st.cls}`}>{st.label}</span></td>
                        </tr>
                      );
                    })}
                    {lista.length === 0 && (
                      <tr><td colSpan={gestor ? 9 : 8} className="px-3 py-6 text-center text-gray-500">Nenhum pedido neste filtro.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap justify-between gap-2 mt-2 text-xs text-gray-500">
                <span>{Math.min(limite, lista.length)} de {lista.length} pedidos · {brl(subtotal)} · {sortKey ? "ordenado pela coluna escolhida (clique de novo para inverter)" : "ordem: hoje → próximos dias → fora de rota"}. Sem NF, aparece o nº do pedido.</span>
                {lista.length > limite && <button type="button" onClick={() => setLimite(lista.length)} className="font-semibold text-blue-700 hover:underline">Ver todos</button>}
              </div>
            </div>
          </>
        )}
      </CardContent>}

      <Dialog open={!!aberto} onOpenChange={(o) => { if (!o) setAberto(null); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-auto">
          {aberto && (() => {
            const q350 = aberto.produtos.filter((p) => /350/.test(p.nome)).reduce((s, p) => s + p.qtd, 0);
            const q900 = aberto.produtos.filter((p) => /900/.test(p.nome)).reduce((s, p) => s + p.qtd, 0);
            const qtd = aberto.produtos.reduce((s, p) => s + p.qtd, 0);
            return (
              <>
                <DialogHeader>
                  <DialogTitle>{aberto.nf || aberto.pedido || "Pedido"} · {aberto.cliente}</DialogTitle>
                  <div className="text-sm text-gray-500">
                    {aberto.vendedor || "—"} · {aberto.cidade} · {aberto.grupo === "hoje" ? "Hoje" : aberto.rotaData ? diaCurto(aberto.rotaData) : "Sem rota"}
                    {aberto.motorista ? ` com ${aberto.motorista}` : ""}{aberto.parada ? ` (parada ${aberto.parada})` : ""}
                  </div>
                </DialogHeader>
                {aberto.produtos.length === 0 ? (
                  <div className="text-sm text-gray-500">Este pedido não tem produtos registrados.</div>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-[11px] uppercase text-gray-600">
                      <tr><th className="text-left px-2 py-1.5">Produto</th><th className="text-right px-2 py-1.5">Qtd</th><th className="text-right px-2 py-1.5">Unit.</th><th className="text-right px-2 py-1.5">Total</th></tr>
                    </thead>
                    <tbody>
                      {aberto.produtos.map((p, i) => (
                        <tr key={i} className="border-t">
                          <td className="px-2 py-1.5">{p.nome.replace(/^SUCO MISTO DE FRUTA\s*-\s*/i, "")}</td>
                          <td className="px-2 py-1.5 text-right">{p.qtd}</td>
                          <td className="px-2 py-1.5 text-right">{num(p.unit)}</td>
                          <td className="px-2 py-1.5 text-right">{num(p.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-gray-50 border-t-2">
                      <tr>
                        <td className="px-2 py-1.5 text-gray-600">{[q350 ? `${q350} × 350 ml` : "", q900 ? `${q900} × 900 ml` : ""].filter(Boolean).join(" · ") || "Total"}</td>
                        <td className="px-2 py-1.5 text-right font-bold">{qtd}</td>
                        <td />
                        <td className="px-2 py-1.5 text-right font-bold">{brl(aberto.valor)}</td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
