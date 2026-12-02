// ============================================================================
// INTEGRA 2.0 - KILOMETRAGEM VENDEDORES (Ago/2026)
// Modulo de Administracao: historico de KM MENSAL de todos os vendedores que
// tem Rota do Dia. Fonte: soma de daily_routes.total_actual_distance por
// vendedor e por mes (km realizada). Enquanto o rastreamento GPS nao entra em
// producao, a km e a estimativa por check-in + rota por ruas (OSRM).
//
// Pagamento por km: 3 tarifas de referencia (GO, DF e PSN personalizada) no topo.
// Cada vendedor escolhe na coluna qual tarifa se aplica (GO | DF | PSN); o valor
// pago segue a tarifa de referencia da escolha (a celula da linha nao e editavel,
// so reflete). O valor a pagar = km do mes x tarifa escolhida do vendedor. O mes
// so e FECHADO (definitivo) no ultimo dia do mes apos as 20h (SP).
// Endpoints: GET /api/admin/km-vendedores | POST /api/admin/km-vendedores/rate
//            POST /api/admin/km-vendedores/region
// ============================================================================
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@/lib/queryClient";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { usePermissions } from "@/lib/permissions";
import { useToast } from "@/hooks/use-toast";
import BackToDashboardButton from "@/components/BackToDashboardButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Route as RouteIcon, Search, DollarSign, Download, Info } from "lucide-react";
import { exportToExcel } from "@/lib/tableTools";
import { useVendedoresStatus } from "@/lib/vendedoresAtivos";

type Region = "GO" | "DF" | "PSN";
type SellerRow = {
  sellerId: string;
  sellerName: string;
  role: string | null;
  byMonth: Record<string, number>;
  diasByMonth: Record<string, number>;
  total: number;
  totalDias: number;
  sellerRate?: number;
  region?: Region;
};
type Trecho = { sellerId: string; sellerName: string; dia: string; de: string; para: string; saida: string; chegada: string; km: number; min: number; tipo: string };
type TrechosResp = { mes: string; trechos: Trecho[]; geradoEm?: string; fonte?: "historico" | "ao-vivo"; fechado?: boolean; gravadoEm?: string | null };
type Resp = { months: string[]; sellers: SellerRow[]; geradoEm?: string; ratePerKm?: number; ratePerKmGO?: number; ratePerKmDF?: number; ratePerKmPSN?: number; mesAtual?: string; mesFechado?: boolean };

const MES_LABEL: Record<string, string> = { "01": "jan", "02": "fev", "03": "mar", "04": "abr", "05": "mai", "06": "jun", "07": "jul", "08": "ago", "09": "set", "10": "out", "11": "nov", "12": "dez" };
function fmtMes(iso: string): string { const [y, m] = iso.split("-"); return `${MES_LABEL[m] || m}/${(y || "").slice(2)}`; }
function hhmmMin(h: string): number { const [a, b] = String(h || "").split(":").map(Number); return isFinite(a) && isFinite(b) ? a * 60 + b : NaN; }
function fmtHM(m: number): string { const v = Math.max(0, Math.round(m)); return `${Math.floor(v / 60)}h${String(v % 60).padStart(2, "0")}`; }
function fmtHora(m: number): string { const v = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`; }
// Filtro de selecao multipla (lista com caixas de marcar). Vazio = todos.
function MultiFiltro({ label, options, value, onChange, width = "w-56" }: { label: string; options: Array<[string, string]>; value: string[]; onChange: (v: string[]) => void; width?: string }) {
  const [aberto, setAberto] = useState(false);
  const sel = new Set(value);
  const texto = value.length === 0 ? label : value.length === 1 ? (options.find((o) => o[0] === value[0])?.[1] || value[0]) : `${value.length} selecionados`;
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setAberto(false); }}>
      <button type="button" onClick={() => setAberto((v) => !v)} className={`rounded-md border bg-background px-2 py-1.5 text-sm text-left flex items-center justify-between gap-2 min-w-[150px] ${value.length ? "border-indigo-400 font-semibold" : ""}`} title={label}>
        <span className="truncate max-w-[180px]">{texto}</span><span className="text-xs text-muted-foreground">▾</span>
      </button>
      {aberto ? (
        <div tabIndex={-1} className={`absolute z-40 mt-1 ${width} max-h-72 overflow-auto rounded-md border bg-background shadow-lg p-1 text-sm`}>
          <div className="flex justify-between px-2 py-1 text-xs">
            <button type="button" className="text-indigo-600 hover:underline" onClick={() => onChange(options.map((o) => o[0]))}>Marcar todos</button>
            <button type="button" className="text-indigo-600 hover:underline" onClick={() => onChange([])}>Limpar</button>
          </div>
          {options.length === 0 ? <div className="px-2 py-1 text-muted-foreground">Sem opções</div> : options.map(([v, l]) => (
            <label key={v} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-muted cursor-pointer">
              <input type="checkbox" checked={sel.has(v)} onChange={() => onChange(sel.has(v) ? value.filter((x) => x !== v) : [...value, v])} />
              <span className="truncate">{l}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
// Busca de cliente com varios termos separados por virgula (casa com qualquer um).
function casaTermos(texto: string, busca: string): boolean {
  const termos = busca.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!termos.length) return true;
  const t = String(texto || "").toLowerCase();
  return termos.some((q) => t.includes(q));
}
function fmtMinM(m: number): string { const v = Math.max(0, Math.round(Number(m) || 0)); return v >= 60 ? `${Math.floor(v / 60)}h${String(v % 60).padStart(2, "0")}m` : `${v}m`; }
function fmtDiaCurto(iso: string): string { const [, m, d] = (iso || "").split("-"); return d ? `${d}/${m}` : iso; }
function fmtKm(n: number): string { return (n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
function fmtBRL(n: number): string { return (n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
function ultimoDiaDoMes(iso: string): number { if (!iso) return 0; const [y, m] = iso.split("-").map(Number); return new Date(y, m, 0).getDate(); }
function parseRate(s: string | number | undefined | null): number { const n = parseFloat(String(s ?? "").replace(",", ".")); return isFinite(n) && n >= 0 ? n : 0; }
function normRegion(x: any): Region { const u = String(x || "").toUpperCase(); return u === "DF" || u === "PSN" ? (u as Region) : "GO"; }

const TIPO_CHIP = `.chip-tipo{font-size:11px;padding:2px 8px;border-radius:999px;white-space:nowrap;border:1px solid transparent}
.tipo-u{background:#eef2ff;color:#4338ca;border-color:#e0e7ff}
.tipo-i{background:#fff7ed;color:#b45309;border-color:#fed7aa}
.tipo-r{background:#ecfdf5;color:#047857;border-color:#a7f3d0}
.tipo-p{background:#f5f3ff;color:#6d28d9;border-color:#ddd6fe}
.tipo-z{background:#f3f4f6;color:#6b7280;border-color:#e5e7eb}
.tipo-a{background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe}
.tipo-x{background:#fefce8;color:#a16207;border-color:#fde68a}`;

const ROLE_LABEL: Record<string, string> = { vendedor: "Vendedor", telemarketing: "Telemarketing", coordinator: "Coordenacao", administrative: "Administrativo", admin: "Admin", motorista: "Motorista", industria: "Industria" };
const REGION_LABEL: Record<Region, string> = { GO: "GO", DF: "DF", PSN: "PSN" };

export default function KmVendedores() {
  const { inativo: vendInativo } = useVendedoresStatus(); // dez/2026: vendedor inativo fora dos picklists
  const { role } = usePermissions();
  const isAdmin = role === "admin";
  const { toast } = useToast();
  const [busca, setBusca] = useState<string>("");
  const [showInfo, setShowInfo] = useState<boolean>(false);
  // Tarifas de referencia (GO, DF e PSN personalizada) no topo
  const [rateGO, setRateGO] = useState<string>("");
  const [rateDF, setRateDF] = useState<string>("");
  const [ratePSN, setRatePSN] = useState<string>("");
  const [ratesLoaded, setRatesLoaded] = useState<boolean>(false);
  // Escolha de tarifa por vendedor (GO | DF | PSN) editada na coluna
  const [regions, setRegions] = useState<Record<string, Region>>({});
  const [regionsLoaded, setRegionsLoaded] = useState<boolean>(false);

  const { data, isLoading } = useQuery<Resp>({
    queryKey: ["/api/admin/km-vendedores"],
    queryFn: () => apiRequest("GET", "/api/admin/km-vendedores"),
    staleTime: 60_000,
    refetchOnMount: "always",
  });

  // Abas: "mensal" (matriz vendedor x mes, padrao) e "pagamento" (uma linha por
  // vendedor e mes: km rodada, tarifa e valor a pagar).
  const [aba, setAba] = useState<"mensal" | "pagamento" | "trechos" | "pendentes">("mensal");
  // Check-ins pendentes de aprovacao (auditoria: longe do cliente / mesmo ponto do anterior).
  type Pendente = { id: string; dia: string; hora: string; sellerId: string; sellerName: string; cliente: string; motivo: string; lat: number; lon: number };
  const { data: pendResp, isLoading: pendLoading } = useQuery<{ pendentes: Pendente[] }>({
    queryKey: ["/api/admin/km-vendedores/pendentes"],
    queryFn: () => apiRequest("GET", "/api/admin/km-vendedores/pendentes"),
    staleTime: 30_000,
  });
  const pendentes = pendResp?.pendentes || [];
  // Filtros da aba de pendentes: vendedor, data e cliente.
  const [pendSeller, setPendSeller] = useState<string[]>([]);
  const [pendDia, setPendDia] = useState<string[]>([]);
  const [pendCliente, setPendCliente] = useState<string>("");
  const pendSellers = useMemo(() => Array.from(new Map(pendentes.map((p) => [p.sellerId, p.sellerName] as [string, string]))).sort((a, b) => String(a[1]).localeCompare(String(b[1]))), [pendentes]);
  const pendDias = useMemo(() => Array.from(new Set(pendentes.filter((p) => !pendSeller.length || pendSeller.includes(p.sellerId)).map((p) => p.dia))).sort().reverse(), [pendentes, pendSeller]);
  const pendFiltrados = useMemo(() => {
    return pendentes.filter((p) => (!pendSeller.length || pendSeller.includes(p.sellerId)) && (!pendDia.length || pendDia.includes(p.dia)) && casaTermos(p.cliente, pendCliente));
  }, [pendentes, pendSeller, pendDia, pendCliente]);
  // Selecao em massa de pendentes (aprovar/recusar varios de uma vez).
  const [pendSel, setPendSel] = useState<string[]>([]);
  const [lotePend, setLotePend] = useState<{ feitos: number; total: number } | null>(null);
  const decidirLote = async (acao: "aprovar" | "recusar") => {
    const ids = pendSel.slice();
    if (!ids.length) return;
    if (!window.confirm(`${acao === "aprovar" ? "Aprovar" : "Recusar"} ${ids.length} check-in(s) selecionado(s)?`)) return;
    let ok = 0, falha = 0;
    setLotePend({ feitos: 0, total: ids.length });
    for (const id of ids) {
      try { await apiRequest("POST", `/api/admin/km-vendedores/pendentes/${id}`, { acao }); ok++; } catch { falha++; }
      setLotePend({ feitos: ok + falha, total: ids.length });
    }
    setLotePend(null);
    setPendSel([]);
    queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores/pendentes"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores/trechos"] });
    toast({ title: `${ok} check-in(s) ${acao === "aprovar" ? "aprovado(s)" : "recusado(s)"}`, description: falha ? `${falha} falharam — tente de novo.` : "Km das rotas recalculada.", variant: falha ? "destructive" : undefined });
  };
  const decidirMut = useMutation({
    mutationFn: (p: { id: string; acao: "aprovar" | "recusar" }) => apiRequest("POST", `/api/admin/km-vendedores/pendentes/${p.id}`, { acao: p.acao }),
    onSuccess: (r: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores/pendentes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores/trechos"] });
      toast({ title: r?.acao === "aprovar" ? "Check-in aprovado" : "Check-in recusado", description: `Km da rota agora: ${fmtKm(Number(r?.kmRota || 0))} km.` });
    },
    onError: (e: any) => toast({ title: "Não foi possível salvar", description: String(e?.message || ""), variant: "destructive" }),
  });
  // Relatorio do mes inteiro, trecho a trecho (DE, PARA, SAIDA, CHEGADA, KM, MIN, TIPO).
  // Mesma regra da Rota do Dia: desde 01/10/2026 casa -> check-ins -> casa, +10%.
  const [mesTrechos, setMesTrechos] = useState<string>("");
  const [trechoSeller, setTrechoSeller] = useState<string[]>([]);
  // Filtro por data dentro do mes ("" = todos os dias).
  const [trechoDia, setTrechoDia] = useState<string[]>([]);
  // Busca por cliente (texto livre: casa com o DE ou o PARA do trecho).
  const [trechoCliente, setTrechoCliente] = useState<string>("");
  useEffect(() => { setTrechoDia([]); }, [mesTrechos]);
  const { data: trechosResp, isLoading: trechosLoading } = useQuery<TrechosResp>({
    queryKey: ["/api/admin/km-vendedores/trechos", mesTrechos],
    queryFn: () => apiRequest("GET", `/api/admin/km-vendedores/trechos?mes=${mesTrechos}`),
    enabled: aba === "trechos" && !!mesTrechos,
    staleTime: 300_000,
  });

  const months = (data?.months || []).filter((m) => m >= "2026-01");
  const sellers = data?.sellers || [];
  const mesAtualCol = months.length ? months[months.length - 1] : "";
  const mesPagto = data?.mesAtual || mesAtualCol;
  const mesFechado = !!data?.mesFechado;
  useEffect(() => { if (!mesTrechos && mesPagto) setMesTrechos(mesPagto); }, [mesPagto, mesTrechos]);

  const savedGO = Number(data?.ratePerKmGO ?? data?.ratePerKm ?? 0);
  const savedDF = Number(data?.ratePerKmDF ?? data?.ratePerKm ?? 0);
  const savedPSN = Number(data?.ratePerKmPSN ?? 0);

  useEffect(() => {
    if (data && !ratesLoaded) {
      setRateGO(String(data.ratePerKmGO ?? data.ratePerKm ?? 0));
      setRateDF(String(data.ratePerKmDF ?? data.ratePerKm ?? 0));
      setRatePSN(String(data.ratePerKmPSN ?? 0));
      setRatesLoaded(true);
    }
  }, [data, ratesLoaded]);

  useEffect(() => {
    if (data && !regionsLoaded) {
      const init: Record<string, Region> = {};
      for (const s of data.sellers || []) init[s.sellerId] = normRegion(s.region);
      setRegions(init);
      setRegionsLoaded(true);
    }
  }, [data, regionsLoaded]);

  const rateGONum = parseRate(rateGO);
  const rateDFNum = parseRate(rateDF);
  const ratePSNNum = parseRate(ratePSN);
  const ratesDirty = ratesLoaded && (rateGONum !== savedGO || rateDFNum !== savedDF || ratePSNNum !== savedPSN);

  const saveRatesMut = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/km-vendedores/rate", { ratePerKmGO: rateGONum, ratePerKmDF: rateDFNum, ratePerKmPSN: ratePSNNum }),
    onSuccess: () => { toast({ title: "Tarifas de referencia salvas", description: `GO ${fmtBRL(rateGONum)} | DF ${fmtBRL(rateDFNum)} | PSN ${fmtBRL(ratePSNNum)} (por km).` }); },
    onError: () => toast({ title: "Erro ao salvar as tarifas", variant: "destructive" }),
  });

  const regionMut = useMutation({
    mutationFn: (p: { sellerId: string; region: Region }) => apiRequest("POST", "/api/admin/km-vendedores/region", p),
    onError: () => toast({ title: "Erro ao salvar a tarifa do vendedor", variant: "destructive" }),
  });

  // Regiao/tarifa escolhida do vendedor e a tarifa efetiva (valor da referencia escolhida).
  const regionOf = (r: SellerRow): Region => regions[r.sellerId] ?? normRegion(r.region);
  const rateForRegion = (rg: Region) => (rg === "DF" ? rateDFNum : rg === "PSN" ? ratePSNNum : rateGONum);
  const rateOf = (r: SellerRow) => rateForRegion(regionOf(r));
  // Salva a escolha da linha (GO/DF/PSN) no servidor.
  const commitRegion = (r: SellerRow, rg: Region) => {
    if (!isAdmin) return;
    setRegions((m) => ({ ...m, [r.sellerId]: rg }));
    r.region = rg;
    regionMut.mutate({ sellerId: r.sellerId, region: rg });
  };

  const rows = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const list = q ? sellers.filter((s) => (s.sellerName || "").toLowerCase().includes(q)) : sellers;
    return [...list].sort((a, b) => b.total - a.total);
  }, [sellers, busca]);

  const totalPorMes = useMemo(() => {
    const t: Record<string, number> = {};
    for (const mo of months) t[mo] = rows.reduce((s, r) => s + (r.byMonth[mo] || 0), 0);
    return t;
  }, [months, rows]);
  const valorSeller = (r: SellerRow) => (r.byMonth[mesPagto] || 0) * rateOf(r);

  // Aba "Km e pagamento por mes": HISTORICO FIXO, uma linha por vendedor e mes, com a
  // km calculada por check-in do mes, a
  // tarifa da referencia atual do vendedor e o valor pago. Mes mais recente primeiro.
  // Trechos do mes: lista plana ja filtrada por vendedor (o filtro de busca do topo
  // tambem vale aqui, pelo nome do vendedor).
  const trechosFiltrados = useMemo(() => {
    const todos = trechosResp?.trechos || [];
    const q = busca.trim().toLowerCase();
    return todos.filter((t) =>
      (!trechoSeller.length || trechoSeller.includes(t.sellerId)) &&
      (!trechoDia.length || trechoDia.includes(t.dia)) &&
      casaTermos(`${t.de} ${t.para}`, trechoCliente) &&
      (!q || (t.sellerName || "").toLowerCase().includes(q)));
  }, [trechosResp, trechoSeller, trechoDia, trechoCliente, busca]);
  // Dias do mes que tem trecho (respeitando o vendedor escolhido) para o filtro de data.
  const diasTrechos = useMemo(() => {
    const set = new Set<string>();
    for (const t of trechosResp?.trechos || []) if (!trechoSeller.length || trechoSeller.includes(t.sellerId)) set.add(t.dia);
    return Array.from(set).sort();
  }, [trechosResp, trechoSeller]);

  // Regravar o historico de um mes encerrado (admin): recalcula e substitui o repositorio.
  const regravarMut = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/km-vendedores/trechos/gravar", { mes: mesTrechos }),
    onSuccess: (r: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/km-vendedores/trechos", mesTrechos] });
      toast({ title: "Histórico regravado", description: `${fmtMes(mesTrechos)}: ${r?.trechos ?? 0} trechos, ${fmtKm(Number(r?.km || 0))} km.` });
    },
    onError: (e: any) => toast({ title: "Não foi possível regravar", description: String(e?.message || ""), variant: "destructive" }),
  });
  const totalTrechosKm = useMemo(() => Math.round(trechosFiltrados.reduce((a, t) => a + (t.km || 0), 0) * 10) / 10, [trechosFiltrados]);
  const totalTrechosMin = useMemo(() => trechosFiltrados.reduce((a, t) => a + (t.min || 0), 0), [trechosFiltrados]);
  // Tempo de ATENDIMENTO ESTIMADO no cliente de partida (De) do trecho: intervalo entre os
  // dois check-ins menos o deslocamento (OSRM). O check-out esta desligado no app, entao e
  // estimativa (inclui espera/estacionar). Ida, retorno e acrescimo nao tem atendimento.
  const atendMin = (t: Trecho): number | null => {
    if (!t.saida || !t.chegada || t.tipo === "ida" || t.tipo === "retorno" || t.tipo === "acréscimo") return null;
    const iv = hhmmMin(t.chegada) - hhmmMin(t.saida);
    if (!isFinite(iv) || iv < 0) return null;
    return Math.max(0, iv - (t.min || 0));
  };
  // Saida ESTIMADA do ponto De = check-in no De + atendimento estimado (chegada no Para
  // menos o deslocamento). Na ida, saida de casa = chegada no 1o cliente - deslocamento.
  const saidaEst = (t: Trecho): string => {
    if (t.tipo === "ida") return t.chegada ? fmtHora(hhmmMin(t.chegada) - (t.min || 0)) : "—";
    const a = atendMin(t);
    if (a != null && t.saida) return fmtHora(hhmmMin(t.saida) + a);
    return t.saida || "—";
  };
  const totalAtendMin = useMemo(() => trechosFiltrados.reduce((a, t) => a + (atendMin(t) || 0), 0), [trechosFiltrados]);
  // Jornada estimada por vendedor/dia: saida de casa = chegada no 1o cliente − tempo da ida;
  // fim = ultimo check-in + atendimento medio do dia (o ultimo cliente nao tem proximo
  // check-in) + tempo do retorno ate a casa.
  const jornadas = useMemo(() => {
    const g = new Map<string, Trecho[]>();
    for (const t of trechosFiltrados) { const k = `${t.sellerId}|${t.dia}`; if (!g.has(k)) g.set(k, []); g.get(k)!.push(t); }
    const out: Array<{ seller: string; dia: string; ini: number; fim: number }> = [];
    for (const [, ts] of Array.from(g)) {
      const ida = ts.find((t) => t.tipo === "ida");
      const ret = ts.find((t) => t.tipo === "retorno");
      const primeiro = ts.find((t) => t.chegada);
      const atends = ts.map(atendMin).filter((x): x is number => x != null);
      const media = atends.length ? atends.reduce((a, b) => a + b, 0) / atends.length : 0;
      const ini = ida && ida.chegada ? hhmmMin(ida.chegada) - (ida.min || 0) : (primeiro?.saida ? hhmmMin(primeiro.saida) : NaN);
      const ultimoCheckin = ret?.saida ? hhmmMin(ret.saida) : NaN;
      const fim = ultimoCheckin + Math.round(media) + (ret?.min || 0);
      if (isFinite(ini) && isFinite(fim) && fim > ini) out.push({ seller: ts[0].sellerName, dia: ts[0].dia, ini, fim });
    }
    return out;
  }, [trechosFiltrados]);
  const totalJornadaMin = jornadas.reduce((a, j) => a + (j.fim - j.ini), 0);

  function exportarTrechos() {
    const headers = ["Dia", "Vendedor", "De", "Para", "Saida", "Km", "Chegada", "Tempo de desloc. (min)", "Tempo estimado atendimento (min)", "Tipo"];
    const dataRows = trechosFiltrados.map((t) => [fmtDiaCurto(t.dia), t.sellerName, t.de, t.para, saidaEst(t), t.km, t.chegada, t.min, atendMin(t) ?? "", t.tipo]);
    const totalRow: any[] = ["Total", "", "", "", "", Number(totalTrechosKm.toFixed(1)), "", totalTrechosMin, totalAtendMin, ""];
    const linhas = [...dataRows, totalRow].map((linha) =>
      Object.fromEntries(headers.map((h, i) => [h, linha[i]])) as Record<string, any>,
    );
    exportToExcel(linhas, `trechos-km-${trechoDia.length === 1 ? trechoDia[0] : mesTrechos || "mes"}`, { aba: "Trechos", negritoUltimaLinha: true });
  }

  const linhasMes = useMemo(() => {
    const out: Array<{ mes: string; sellerId: string; sellerName: string; km: number; region: Region; rate: number; valor: number }> = [];
    for (const r of rows) {
      for (const mo of months) {
        const km = r.byMonth[mo] || 0;
        if (!km) continue;
        const rg = regionOf(r);
        const rate = rateForRegion(rg);
        out.push({ mes: mo, sellerId: r.sellerId, sellerName: r.sellerName, km, region: rg, rate, valor: km * rate });
      }
    }
    return out.sort((a, b) => (a.mes === b.mes ? b.valor - a.valor : b.mes.localeCompare(a.mes)));
  }, [rows, months, regions, rateGONum, rateDFNum, ratePSNNum]);

  // Filtros da aba "Km e pagamento por mes" ("" = todos).
  const [pagMes, setPagMes] = useState<string[]>([]);
  const [pagSeller, setPagSeller] = useState<string[]>([]);
  const linhasPag = useMemo(
    () => linhasMes.filter((l) => (!pagMes.length || pagMes.includes(l.mes)) && (!pagSeller.length || pagSeller.includes(l.sellerId))),
    [linhasMes, pagMes, pagSeller],
  );
  const mesesPag = useMemo(() => Array.from(new Set(linhasMes.map((l) => l.mes))).sort().reverse(), [linhasMes]);
  const sellersPag = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of linhasMes) if (!pagMes.length || pagMes.includes(l.mes)) m.set(l.sellerId, l.sellerName);
    return Array.from(m).sort((a, b) => a[1].localeCompare(b[1]));
  }, [linhasMes, pagMes]);

  // Tarifa R$/km de um vendedor da aba diaria (mesma referencia escolhida na aba mensal).
  const rateDoVendedor = (sellerId: string): number => {
    const r = sellers.find((x) => x.sellerId === sellerId);
    return r ? rateForRegion(regionOf(r)) : rateGONum;
  };
  const totalPagar = rows.reduce((s, r) => s + valorSeller(r), 0);

  // Exporta TODAS as colunas para .xlsx no padrao unico do INTEGRA
  // (lib/excelExport): km com separador de milhar, coluna Ref (GO/DF/PSN),
  // R$/km e R$ a pagar em moeda contabil, e linha de Total em negrito.
  function exportarExcel() {
    const meses = months;
    const headers = ["Vendedor", "Funcao", ...meses.map(fmtMes), "Ref", "R$/km", `R$ a pagar (${fmtMes(mesPagto)})`];
    const dataRows = rows.map((r) => [
      r.sellerName,
      r.role ? (ROLE_LABEL[r.role] || r.role) : "",
      ...meses.map((mo) => r.byMonth[mo] || 0),
      REGION_LABEL[regionOf(r)],
      Number(rateOf(r).toFixed(2)),
      Number(valorSeller(r).toFixed(2)),
    ]);
    const totalRow: any[] = ["Total", "", ...meses.map(() => null), "", null, Number(totalPagar.toFixed(2))];
    // Padrao unico de planilha do INTEGRA: cabecalho congelado/negrito, larguras
    // ajustadas, R$ contabil, sem faixas nem bordas (fica a grade do Excel).
    const linhas = [...dataRows, totalRow].map((linha) =>
      Object.fromEntries(headers.map((h, i) => [h, linha[i]])) as Record<string, any>,
    );
    exportToExcel(linhas, `km-vendedores-${mesPagto || "geral"}`, {
      aba: "Km Vendedores",
      negritoUltimaLinha: true,
    });
  }

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto">
      <style>{TIPO_CHIP}</style>
      <BackToDashboardButton />

      <div className="flex items-center gap-3 mt-3 mb-4">
        <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
          <RouteIcon className="w-5 h-5" />
        </div>
        <div>
          <h1 className="text-xl font-bold">Kilometragem Vendedores</h1>
          <div className="text-xs text-muted-foreground">Historico de quilometragem mensal (km realizada) e o valor a pagar por km de todos os vendedores com Rota do Dia.</div>
        </div>
      </div>

      {/* Abas: Histórico mensal | Histórico por dia */}
      <div className="flex items-center gap-1 mb-3 border-b">
        {([["mensal", "Histórico mensal"], ["pagamento", "Km e pagamento por mês"], ["trechos", "Relatório de trechos"], ["pendentes", `Check-ins pendentes${pendentes.length ? ` (${pendentes.length})` : ""}`]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setAba(id)}
            className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${aba === id ? "border-indigo-600 text-indigo-700" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {aba === "mensal" && (
      <Card className="relative">
        <button type="button" onClick={() => setShowInfo((v) => !v)} title="Como a km e calculada" aria-label="Como a km e calculada" className="absolute top-3 right-3 z-20 w-7 h-7 rounded-full border bg-background text-indigo-600 hover:bg-indigo-50 flex items-center justify-center">
          <Info className="w-4 h-4" />
        </button>
        {showInfo && (
          <div className="absolute top-11 right-3 z-30 w-[330px] max-w-[calc(100%-1.5rem)] rounded-lg border bg-background p-3 text-xs shadow-xl">
            <div className="font-semibold text-sm mb-1 flex items-center gap-1"><Info className="w-3.5 h-3.5 text-indigo-600" /> Como a quilometragem e calculada</div>
            <p className="text-muted-foreground mb-2">E a distancia executada, reconstruida a partir dos check-ins que o vendedor registra em cada visita.</p>
            <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
              <li>Desde 01/10/2026: casa → check-in 1 → check-in 2 → ... → casa (ida e volta entram) e soma +10% sobre a km do dia. Até 30/09 a ida casa → 1º check-in não contava e não havia acréscimo.</li>
              <li>Cada trecho e medido por rota de ruas (OSRM); se o OSRM falhar, usa linha reta (Haversine) como reserva.</li>
              <li>So entram visitas validadas (check-in cancelado nao conta; "fora da rota" so apos o admin validar).</li>
              <li>O total e recalculado a cada check-in. Sem check-in, a rota fica 0 km.</li>
              <li>Mede a distancia entre os pontos de check-in; desvios ou paradas sem registro nao entram, e casa em (0,0) e ignorada para nao inflar.</li>
            </ul>
            <p className="text-muted-foreground mt-2">O valor a pagar usa a tarifa da referencia escolhida na coluna de cada vendedor (GO, DF ou PSN). As tarifas GO, DF e PSN sao definidas no topo; a celula da linha so reflete o valor da escolha.</p>
            <button type="button" onClick={() => setShowInfo(false)} className="mt-2 text-indigo-600 hover:underline">Fechar</button>
          </div>
        )}
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><RouteIcon className="w-4 h-4" /> Historico mensal por vendedor</CardTitle>
          <div className="text-xs text-muted-foreground mt-1">Soma da km executada em cada mes. Hoje a km e medida pelos check-ins + rota por ruas (OSRM); passara a refletir o trajeto GPS quando o rastreamento continuo entrar no ar.</div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3 mt-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wide text-muted-foreground font-semibold mb-1 flex items-center gap-1"><DollarSign className="w-3 h-3" /> Tarifas de referencia (R$/km)</label>
              <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-1">
                  <span className="text-xs font-semibold text-muted-foreground w-8">GO</span>
                  <span className="text-sm text-muted-foreground">R$</span>
                  <input type="text" inputMode="decimal" value={rateGO} disabled={!isAdmin} onChange={(e) => setRateGO(e.target.value)} placeholder="0,00" className="w-24 rounded-lg border bg-background px-3 py-2 text-sm disabled:opacity-60" />
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-xs font-semibold text-muted-foreground w-8">DF</span>
                  <span className="text-sm text-muted-foreground">R$</span>
                  <input type="text" inputMode="decimal" value={rateDF} disabled={!isAdmin} onChange={(e) => setRateDF(e.target.value)} placeholder="0,00" className="w-24 rounded-lg border bg-background px-3 py-2 text-sm disabled:opacity-60" />
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-xs font-semibold text-muted-foreground w-8" title="Tarifa personalizada">PSN</span>
                  <span className="text-sm text-muted-foreground">R$</span>
                  <input type="text" inputMode="decimal" value={ratePSN} disabled={!isAdmin} onChange={(e) => setRatePSN(e.target.value)} placeholder="0,00" className="w-24 rounded-lg border bg-background px-3 py-2 text-sm disabled:opacity-60" />
                </div>
                {isAdmin ? (
                  <button onClick={() => saveRatesMut.mutate()} disabled={!ratesDirty || saveRatesMut.isPending} className="rounded-lg bg-indigo-600 text-white px-3 py-2 text-sm font-semibold disabled:opacity-50">{saveRatesMut.isPending ? "Salvando..." : "Salvar"}</button>
                ) : null}
              </div>
              <div className="text-[11px] text-muted-foreground mt-1">{isAdmin ? "PSN = tarifa personalizada. Na coluna, escolha GO, DF ou PSN para cada vendedor; o valor pago segue a tarifa escolhida." : "Somente o admin pode alterar as tarifas."}</div>
            </div>

            <div className="flex-1">
              <div className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold ${mesFechado ? "bg-green-50 text-green-700" : "bg-amber-50 text-amber-700"}`}>
                {mesFechado
                  ? `Mes ${fmtMes(mesPagto)} FECHADO - valor a pagar definitivo.`
                  : `Previa de ${fmtMes(mesPagto)} - fecha em ${ultimoDiaDoMes(mesPagto)}/${mesPagto.split("-")[1]} as 20h.`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 mt-3 flex-wrap">
            <button type="button" onClick={exportarExcel} className="inline-flex items-center gap-1 px-3 py-2 border rounded-md text-sm bg-emerald-600 text-white hover:bg-emerald-700"><Download className="w-4 h-4" /> Exportar Excel</button>
          </div>

          <div className="relative mt-3 sm:w-72">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar vendedor..." className="w-full rounded-lg border bg-background pl-9 pr-8 py-2 text-sm" />
            {busca ? <button onClick={() => setBusca("")} title="Limpar" className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">x</button> : null}
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-sm text-muted-foreground py-6">Carregando...</div>
          ) : months.length === 0 ? (
            <div className="text-sm text-muted-foreground py-6">Nenhuma rota com quilometragem registrada ainda.</div>
          ) : (
            <div className="overflow-auto max-h-[70vh] rounded-lg border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10">
                  <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="text-left font-bold py-2 px-3 bg-background border-b sticky left-0 z-20">Vendedor</th>
                    {months.map((mo) => (
                      <th key={mo} className={`text-right font-bold py-2 px-3 bg-background border-b whitespace-nowrap ${mo === mesAtualCol ? "text-indigo-600" : ""}`}>{fmtMes(mo)}</th>
                    ))}
                    <th className="text-center font-bold py-2 px-3 bg-background border-b whitespace-nowrap">Tarifa de Referencia</th>
                    <th className="text-right font-bold py-2 px-3 bg-background border-b whitespace-nowrap text-green-700">R$ a pagar ({fmtMes(mesPagto)})</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr><td colSpan={months.length + 3} className="text-center text-muted-foreground py-6 px-3">Nenhum vendedor encontrado.</td></tr>
                  ) : rows.map((r) => (
                    <tr key={r.sellerId} className="border-t align-top hover:bg-muted/40">
                      <td className="py-2 px-3 bg-background sticky left-0">
                        <div className="font-semibold whitespace-nowrap">{r.sellerName}</div>
                        {r.role ? <div className="text-[11px] text-muted-foreground">{ROLE_LABEL[r.role] || r.role}</div> : null}
                      </td>
                      {months.map((mo) => (
                        <td key={mo} className={`py-2 px-3 text-right tabular-nums whitespace-nowrap ${mo === mesAtualCol ? "font-semibold" : ""}`} title={r.diasByMonth[mo] ? `${r.diasByMonth[mo]} dia(s) com rota` : ""}>
                          {r.byMonth[mo] ? fmtKm(r.byMonth[mo]) : <span className="text-gray-300">-</span>}
                        </td>
                      ))}
                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="flex items-center justify-center gap-2">
                          {isAdmin ? (
                            <select
                              value={regionOf(r)}
                              onChange={(e) => commitRegion(r, normRegion(e.target.value))}
                              className="rounded-md border bg-background px-2 py-1 text-sm font-semibold"
                              title="Escolha a tarifa de referencia deste vendedor"
                            >
                              <option value="GO">GO</option>
                              <option value="DF">DF</option>
                              <option value="PSN">PSN</option>
                            </select>
                          ) : (
                            <span className="text-sm font-semibold">{REGION_LABEL[regionOf(r)]}</span>
                          )}
                          <span className="text-sm tabular-nums text-muted-foreground min-w-[64px] text-right" title="Valor da tarifa escolhida (nao editavel)">{fmtBRL(rateOf(r))}</span>
                        </div>
                      </td>
                      <td className={`py-2 px-3 text-right tabular-nums font-bold whitespace-nowrap ${mesFechado ? "text-green-700" : "text-amber-700"}`} title={`${fmtKm(r.byMonth[mesPagto] || 0)} km x ${fmtBRL(rateOf(r))}/km (${REGION_LABEL[regionOf(r)]})`}>{fmtBRL(valorSeller(r))}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 bg-muted/30 font-bold">
                    <td className="py-2 px-3 bg-muted/30 sticky left-0">Total ({rows.length})</td>
                    {months.map((mo) => (
                      <td key={mo} className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{fmtKm(totalPorMes[mo] || 0)}</td>
                    ))}
                    <td className="py-2 px-3 text-center tabular-nums text-muted-foreground">-</td>
                    <td className={`py-2 px-3 text-right tabular-nums ${mesFechado ? "text-green-700" : "text-amber-700"}`}>{fmtBRL(totalPagar)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <div className="text-[11px] text-muted-foreground mt-2">Valores em quilometros (km), calculados pelos check-ins da rota. "R$ a pagar" = km do mes de {fmtMes(mesPagto)} x a tarifa da referencia escolhida do vendedor (GO, DF ou PSN). O valor so e definitivo no ultimo dia do mes apos as 20h (horario de Brasilia); antes disso e uma previa e pode mudar conforme novas rotas do mes. Passe o mouse na celula para ver o calculo.</div>
        </CardContent>
      </Card>
      )}

      {aba === "pagamento" && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><DollarSign className="w-4 h-4" /> Km e pagamento por mês</CardTitle>
            <div className="text-xs text-muted-foreground mt-1">Histórico fixo: uma linha por vendedor e mês, com a km rodada (calculada pelos check-ins da rota) e o valor a pagar.</div>
            <div className="flex items-center gap-2 flex-wrap mt-2">
              <MultiFiltro label="Todos os meses" options={mesesPag.map((m) => [m, fmtMes(m)] as [string, string])} value={pagMes} onChange={setPagMes} width="w-40" />
              <MultiFiltro label="Todos os vendedores" options={sellersPag as Array<[string, string]>} value={pagSeller} onChange={setPagSeller} />
              {(pagMes.length || pagSeller.length) ? <button type="button" onClick={() => { setPagMes([]); setPagSeller([]); }} className="text-xs text-indigo-600 hover:underline">Limpar filtros</button> : null}
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="text-sm text-muted-foreground py-6">Carregando...</div>
            ) : linhasPag.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6">Nenhuma rota com quilometragem registrada ainda.</div>
            ) : (
              <>
                <div className="overflow-auto max-h-[70vh] rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10">
                      <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        <th className="text-left font-bold py-2 px-3 bg-background border-b">Mês</th>
                        <th className="text-left font-bold py-2 px-3 bg-background border-b">Vendedor</th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b whitespace-nowrap">Km rodada</th>
                        <th className="text-center font-bold py-2 px-3 bg-background border-b whitespace-nowrap">Ref</th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b whitespace-nowrap">R$/km</th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b whitespace-nowrap text-green-700">Valor a Pagar</th>
                      </tr>
                    </thead>
                    <tbody>
                      {linhasPag.map((l) => (
                        <tr key={l.mes + l.sellerId} className="border-t hover:bg-muted/40">
                          <td className="py-2 px-3 whitespace-nowrap font-medium">{fmtMes(l.mes)}</td>
                          <td className="py-2 px-3 whitespace-nowrap">{l.sellerName}</td>
                          <td className="py-2 px-3 text-right tabular-nums font-semibold">{fmtKm(l.km)}</td>
                          <td className="py-2 px-3 text-center font-semibold">{REGION_LABEL[l.region]}</td>
                          <td className="py-2 px-3 text-right tabular-nums text-muted-foreground">{fmtBRL(l.rate)}</td>
                          <td className="py-2 px-3 text-right tabular-nums font-bold text-green-700">{fmtBRL(l.valor)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 bg-muted/30 font-bold">
                        <td className="py-2 px-3" colSpan={2}>Total ({linhasPag.length} linha(s))</td>
                        <td className="py-2 px-3 text-right tabular-nums">{fmtKm(linhasPag.reduce((a, l) => a + l.km, 0))}</td>
                        <td className="py-2 px-3" colSpan={2}></td>
                        <td className="py-2 px-3 text-right tabular-nums text-green-700">{fmtBRL(linhasPag.reduce((a, l) => a + l.valor, 0))}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="text-[11px] text-muted-foreground mt-2">"Km rodada" é a quilometragem calculada pelos check-ins da rota, pelas regras de KM. A tarifa é a referência atual do vendedor (GO, DF ou PSN), então trocar a referência recalcula todos os meses desta tela. A busca por nome do topo também filtra aqui.</div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {aba === "trechos" && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2"><RouteIcon className="w-4 h-4" /> Relatório de trechos do mês</CardTitle>
                <div className="text-xs text-muted-foreground mt-1">Desde 01/10/2026: da casa do vendedor → 1º check-in → … → último check-in → casa, e a linha “Acréscimo” soma +10% sobre a km do dia. Até 30/09 valia a regra antiga (do 1º check-in até a casa, sem acréscimo).</div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select value={mesTrechos} onChange={(e) => setMesTrechos(e.target.value)} className="rounded-md border bg-background px-2 py-1.5 text-sm font-semibold" title="Mês do relatório">
                  {months.slice().reverse().map((mo) => <option key={mo} value={mo}>{fmtMes(mo)}</option>)}
                </select>
                <MultiFiltro label="Todos os vendedores" options={sellers.filter((sl) => !vendInativo(sl.sellerId) && !vendInativo(sl.sellerName)).map((sl) => [sl.sellerId, sl.sellerName] as [string, string])} value={trechoSeller} onChange={(v) => { setTrechoSeller(v); setTrechoDia([]); }} />
                <MultiFiltro label="Todas as datas" options={diasTrechos.map((d) => [d, fmtDiaCurto(d)] as [string, string])} value={trechoDia} onChange={setTrechoDia} width="w-40" />
                <div className="relative">
                  <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input value={trechoCliente} onChange={(e) => setTrechoCliente(e.target.value)} placeholder="Buscar cliente..." title="Filtra os trechos em que o cliente aparece no De ou no Para. Vários clientes: separe por vírgula" className="rounded-md border bg-background pl-7 pr-6 py-1.5 text-sm w-48" />
                  {trechoCliente ? <button type="button" onClick={() => setTrechoCliente("")} title="Limpar" className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">x</button> : null}
                </div>
                <Button variant="outline" size="sm" onClick={exportarTrechos} disabled={trechosFiltrados.length === 0}>
                  <Download className="w-4 h-4 mr-1" /> Excel
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {trechosLoading ? (
              <div className="text-sm text-muted-foreground py-6">Calculando os trechos do mês...</div>
            ) : trechosFiltrados.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6">Nenhum trecho com check-in neste mês.</div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 mb-3">
                  {trechosResp?.fonte === "historico" ? (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" title="Mês encerrado: lido do repositório, não muda mais">
                      Histórico gravado{trechosResp?.gravadoEm ? ` em ${new Date(trechosResp.gravadoEm).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}
                    </span>
                  ) : (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300" title="Mês vigente: calculado agora, muda a cada novo check-in">
                      Mês aberto · calculado agora
                    </span>
                  )}
                  {isAdmin && trechosResp?.fechado ? (
                    <Button variant="outline" size="sm" onClick={() => regravarMut.mutate()} disabled={regravarMut.isPending} title="Recalcula o mês e substitui o histórico gravado">
                      {regravarMut.isPending ? "Regravando..." : "Regravar histórico"}
                    </Button>
                  ) : null}
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm"><b>{trechosFiltrados.length}</b> trechos</div>
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm"><b>{fmtKm(totalTrechosKm)}</b> km</div>
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm"><b>{fmtHM(totalTrechosMin)}</b> de deslocamento</div>
                  <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm" title="Estimado: intervalo entre check-ins menos o deslocamento"><b>{fmtHM(totalAtendMin)}</b> de atendimento (estim.)</div>
                  {jornadas.length === 1 ? (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-200" title="Saída de casa = chegada no 1º cliente − tempo da ida; fim = último check-in + atendimento médio do dia + tempo do retorno">
                      Jornada <b>~{fmtHora(jornadas[0].ini)} → ~{fmtHora(jornadas[0].fim)}</b> · <b>{fmtHM(jornadas[0].fim - jornadas[0].ini)}</b>
                    </div>
                  ) : jornadas.length > 1 ? (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-200" title="Soma das jornadas estimadas (casa a casa) dos dias filtrados. Filtre um dia para ver o horário de início e fim.">
                      <b>{fmtHM(totalJornadaMin)}</b> de jornada em {jornadas.length} dia(s)
                    </div>
                  ) : null}
                </div>
                <div className="overflow-auto max-h-[65vh] rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10">
                      <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        <th className="text-left font-bold py-2 px-3 bg-background border-b whitespace-nowrap">Dia</th>
                        <th className="text-left font-bold py-2 px-3 bg-background border-b">Vendedor</th>
                        <th className="text-left font-bold py-2 px-3 bg-background border-b">De</th>
                        <th className="text-left font-bold py-2 px-3 bg-background border-b">Para</th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b"><span className="inline-flex items-center gap-1" title="Saída estimada do De = check-in + tempo de atendimento. Na ida, saída de casa = chegada no 1º cliente − deslocamento.">Saída<Info className="w-3 h-3 text-indigo-500 cursor-help" /></span></th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b">Km</th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b"><span className="inline-flex items-center gap-1" title="Hora do check-in no destino (Para). No retorno fica “—” (não há check-in em casa).">Chegada<Info className="w-3 h-3 text-indigo-500 cursor-help" /></span></th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b"><span className="inline-flex items-center gap-1" title="Minutos de deslocamento do trecho pela rota de ruas (OSRM), não o tempo entre check-ins.">Tempo de desloc.<Info className="w-3 h-3 text-indigo-500 cursor-help" /></span></th>
                        <th className="text-right font-bold py-2 px-3 bg-background border-b"><span className="inline-flex items-center gap-1" title="Tempo de atendimento ESTIMADO no cliente de partida (De): intervalo entre os dois check-ins menos o deslocamento. Inclui espera e estacionar. Ida, retorno e acréscimo ficam “—”.">Tempo estimado Atendimento<Info className="w-3 h-3 text-indigo-500 cursor-help" /></span></th>
                        <th className="text-center font-bold py-2 px-3 bg-background border-b"><span className="inline-flex items-center gap-1" title="urbano: trecho < 10 km · intermunicipal: ≥ 10 km · ida: casa → 1º check-in · retorno: último check-in → casa · acréscimo: +10% da km do dia · prospecção: visita a lead · mesmo ponto: 0 km.">Tipo<Info className="w-3 h-3 text-indigo-500 cursor-help" /></span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {trechosFiltrados.map((t, i) => (
                        <tr key={`${t.sellerId}-${t.dia}-${i}`} className="border-t hover:bg-muted/40">
                          <td className="py-2 px-3 whitespace-nowrap font-medium">{fmtDiaCurto(t.dia)}</td>
                          <td className="py-2 px-3 whitespace-nowrap">{t.sellerName}</td>
                          <td className="py-2 px-3">{t.de}</td>
                          <td className="py-2 px-3">{t.para}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{saidaEst(t)}</td>
                          <td className="py-2 px-3 text-right tabular-nums font-semibold">{fmtKm(t.km)}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{t.chegada || "—"}</td>
                          <td className="py-2 px-3 text-right tabular-nums text-muted-foreground">{fmtMinM(t.min)}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{atendMin(t) == null ? "—" : fmtMinM(atendMin(t) as number)}</td>
                          <td className="py-2 px-3 text-center"><span className={`chip-tipo tipo-${t.tipo === "intermunicipal" ? "i" : t.tipo === "retorno" ? "r" : t.tipo === "prospecção" ? "p" : t.tipo === "mesmo ponto" ? "z" : t.tipo === "ida" ? "a" : t.tipo === "acréscimo" ? "x" : "u"}`}>{t.tipo}</span></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 bg-muted/30 font-bold">
                        <td className="py-2 px-3" colSpan={5}>Total</td>
                        <td className="py-2 px-3 text-right tabular-nums">{fmtKm(totalTrechosKm)}</td>
                        <td></td>
                        <td className="py-2 px-3 text-right tabular-nums">{fmtHM(totalTrechosMin)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{fmtHM(totalAtendMin)}</td>
                        <td></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="text-[11px] text-muted-foreground mt-2">Km por vias (OSRM), uma consulta por rota. "Lead: nome" = check-in em lead (prospecção); "Cliente sem cadastro" = check-in cujo cliente foi excluído do cadastro. Passe o mouse no ⓘ das colunas para ver o que significam. Atendimento e jornada são estimados (check-out desligado): atendimento = intervalo entre check-ins − deslocamento. Mês encerrado fica gravado no histórico na primeira consulta e não muda mais; o mês vigente é calculado na hora. "Retorno" é o fecho do dia na coordenada de casa; "intermunicipal" marca trechos de 10 km ou mais; "mesmo ponto" são check-ins na mesma coordenada.</div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {aba === "pendentes" && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><Info className="w-4 h-4" /> Check-ins pendentes de aprovação</CardTitle>
            <div className="text-xs text-muted-foreground mt-1">Desde 13/10/2026, check-in feito a mais de 150 m do cliente, ou no mesmo ponto do check-in anterior em outro cliente, fica pendente e <b>não conta km</b> até ser aprovado. Aprovar: volta a contar. Recusar: não conta.</div>
            <div className="flex items-center gap-2 flex-wrap mt-2">
              <MultiFiltro label="Todos os vendedores" options={pendSellers} value={pendSeller} onChange={(v) => { setPendSeller(v); setPendDia([]); }} />
              <MultiFiltro label="Todas as datas" options={pendDias.map((d) => [d, fmtDiaCurto(d)] as [string, string])} value={pendDia} onChange={setPendDia} width="w-40" />
              <div className="relative">
                <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input value={pendCliente} onChange={(e) => setPendCliente(e.target.value)} placeholder="Buscar cliente..." title="Vários clientes: separe por vírgula" className="rounded-md border bg-background pl-7 pr-6 py-1.5 text-sm w-48" />
                {pendCliente ? <button type="button" onClick={() => setPendCliente("")} title="Limpar" className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">x</button> : null}
              </div>
              <div className="rounded-lg border bg-muted/30 px-3 py-1.5 text-sm"><b>{pendFiltrados.length}</b> de {pendentes.length} pendente(s)</div>
              {isAdmin && pendSel.length ? (
                <>
                  <Button size="sm" variant="outline" className="text-green-700" disabled={!!lotePend} onClick={() => decidirLote("aprovar")}>Aprovar selecionados ({pendSel.length})</Button>
                  <Button size="sm" variant="outline" className="text-red-700" disabled={!!lotePend} onClick={() => decidirLote("recusar")}>Recusar selecionados ({pendSel.length})</Button>
                  <button type="button" className="text-xs text-indigo-600 hover:underline" disabled={!!lotePend} onClick={() => setPendSel([])}>Limpar seleção</button>
                </>
              ) : null}
              {lotePend ? <span className="text-xs text-muted-foreground">Processando {lotePend.feitos}/{lotePend.total}...</span> : null}
            </div>
          </CardHeader>
          <CardContent>
            {pendLoading ? (
              <div className="text-sm text-muted-foreground py-6">Carregando...</div>
            ) : pendFiltrados.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6">{pendentes.length ? "Nenhum pendente com esses filtros." : "Nenhum check-in pendente."}</div>
            ) : (
              <div className="overflow-auto max-h-[70vh] rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 z-10">
                    <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                      {isAdmin ? (
                        <th className="py-2 px-3 bg-background border-b w-8">
                          <input type="checkbox" title="Selecionar todos os filtrados" checked={pendFiltrados.length > 0 && pendFiltrados.every((p) => pendSel.includes(p.id))} onChange={(e) => setPendSel(e.target.checked ? Array.from(new Set([...pendSel, ...pendFiltrados.map((p) => p.id)])) : pendSel.filter((id) => !pendFiltrados.some((p) => p.id === id)))} />
                        </th>
                      ) : null}
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Dia</th>
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Hora</th>
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Vendedor</th>
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Cliente</th>
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Motivo</th>
                      <th className="text-left font-bold py-2 px-3 bg-background border-b">Local</th>
                      <th className="text-right font-bold py-2 px-3 bg-background border-b">Decisão</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendFiltrados.map((p) => (
                      <tr key={p.id} className={`border-t hover:bg-muted/40 ${pendSel.includes(p.id) ? "bg-indigo-50/60 dark:bg-indigo-950/40" : ""}`}>
                        {isAdmin ? (
                          <td className="py-2 px-3"><input type="checkbox" checked={pendSel.includes(p.id)} onChange={() => setPendSel(pendSel.includes(p.id) ? pendSel.filter((x) => x !== p.id) : [...pendSel, p.id])} /></td>
                        ) : null}
                        <td className="py-2 px-3 whitespace-nowrap font-medium">{fmtDiaCurto(p.dia)}</td>
                        <td className="py-2 px-3 tabular-nums">{p.hora}</td>
                        <td className="py-2 px-3 whitespace-nowrap">{p.sellerName}</td>
                        <td className="py-2 px-3">{p.cliente}</td>
                        <td className="py-2 px-3 text-amber-700">{p.motivo}</td>
                        <td className="py-2 px-3"><a className="text-indigo-600 hover:underline" href={`https://www.google.com/maps?q=${p.lat},${p.lon}`} target="_blank" rel="noreferrer">ver no mapa</a></td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {isAdmin ? (
                            <>
                              <Button size="sm" variant="outline" className="mr-1 text-green-700" disabled={decidirMut.isPending} onClick={() => decidirMut.mutate({ id: p.id, acao: "aprovar" })}>Aprovar</Button>
                              <Button size="sm" variant="outline" className="text-red-700" disabled={decidirMut.isPending} onClick={() => decidirMut.mutate({ id: p.id, acao: "recusar" })}>Recusar</Button>
                            </>
                          ) : <span className="text-xs text-muted-foreground">só admin</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

    </div>
  );
}
