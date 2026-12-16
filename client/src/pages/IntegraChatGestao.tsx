// client/src/pages/IntegraChatGestao.tsx
// -----------------------------------------------------------------------------
// INTEGRA CHAT — GESTAO DO ATENDIMENTO (dez/2026)
// Resumos graficos por periodo, dia, hora, canal, atendente e cliente, e o detalhe
// de tudo que aconteceu num dia. Fonte: server/integra-chat-gestao.ts (as reguas de
// "quem escreveu", "turno" e "pedido do chat" estao documentadas la).
// -----------------------------------------------------------------------------
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  ResponsiveContainer, ComposedChart, Bar, Line, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import { Loader2, RefreshCw, ArrowLeft, MessageSquare, Clock, ShoppingCart, Users, Eye, AlertTriangle } from "lucide-react";
import { useTableSort, SortableTh, exportSheetsToExcel, ExportExcelButton } from "@/lib/tableTools";

const AZUL = "#3b5bdb";
// Paleta categorica validada (dataviz): IA = azul, humano = laranja, 3o = aqua. Sem resposta = cinza neutro.
const COR = { ia: "#257de0", humano: "#f47230", terceiro: "#00b894", sem: "#9ca3af", grade: "#eef0f4", eixo: "#6b7280" };
const DIAS_SEMANA = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const CANAIS = [{ v: "", r: "Todos os números" }, { v: "1841", r: "1841 (oficial)" }, { v: "7169", r: "7169" }, { v: "2630", r: "2630" }, { v: "6422", r: "6422 (Letícia)" }, { v: "8875", r: "8875 (Gilmar)" }, { v: "9505", r: "9505 (Carlos T)" }];

const hojeBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const addDias = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const brl = (v: number) => (v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const int = (v: number) => (v || 0).toLocaleString("pt-BR");
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) + "%" : "—");
const diaCurto = (d: string) => d.slice(8, 10) + "/" + d.slice(5, 7);
function tempo(seg: number | null | undefined) {
  if (seg == null) return "—";
  if (seg < 60) return `${seg}s`;
  if (seg < 3600) return `${Math.round(seg / 60)} min`;
  const h = Math.floor(seg / 3600), m = Math.round((seg % 3600) / 60);
  return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
}
const hora = (ts: string | null) => (ts ? String(ts).slice(11, 16) : "—");

function Tile({ icone: I, titulo, valor, sub, alerta }: { icone: any; titulo: string; valor: string; sub?: string; alerta?: boolean }) {
  return (
    <div className="bg-white rounded-xl border p-3 min-w-0">
      <div className="flex items-center gap-1.5 text-[12px] text-gray-500"><I className="h-3.5 w-3.5" />{titulo}</div>
      <div className={`text-2xl font-semibold mt-1 ${alerta ? "text-red-600" : "text-gray-900"}`}>{valor}</div>
      {sub && <div className="text-[12px] text-gray-500 mt-0.5 leading-snug">{sub}</div>}
    </div>
  );
}

function Cartao({ titulo, sub, children, direita }: { titulo: string; sub?: string; children: any; direita?: any }) {
  return (
    <section className="bg-white rounded-xl border p-4 min-w-0">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div><h2 className="font-semibold text-[14px] text-gray-900">{titulo}</h2>{sub && <p className="text-[12px] text-gray-500">{sub}</p>}</div>
        {direita}
      </div>
      {children}
    </section>
  );
}

const DicaTooltip = ({ active, payload, label, formato }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white border rounded-lg shadow px-3 py-2 text-[12px]">
      <div className="font-medium mb-1">{label}</div>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
          <span className="text-gray-600">{p.name}:</span>
          <span className="font-medium text-gray-900">{formato ? formato(p.value) : int(p.value)}</span>
        </div>
      ))}
    </div>
  );
};

// ── Graficos mutaveis ────────────────────────────────────────────────────────
// Cada grafico troca de forma (empilhado, lado a lado, linhas, area) e esconde/mostra
// series clicando na legenda. Cores seguem a SERIE (nunca a posicao): esconder uma
// nao repinta as outras.
type TipoGrafico = "empilhado" | "lado" | "linha" | "area";
type Serie = { key: string; nome: string; cor: string };
const TIPOS: { v: TipoGrafico; r: string }[] = [
  { v: "empilhado", r: "Empilhado" }, { v: "lado", r: "Lado a lado" }, { v: "linha", r: "Linhas" }, { v: "area", r: "Área" },
];

function SeletorTipo({ valor, onChange, permitidos }: { valor: TipoGrafico; onChange: (t: TipoGrafico) => void; permitidos?: TipoGrafico[] }) {
  return (
    <div className="inline-flex rounded-lg border bg-white overflow-hidden text-[11px]">
      {TIPOS.filter(t => !permitidos || permitidos.includes(t.v)).map(t => (
        <button key={t.v} onClick={() => onChange(t.v)} className={`px-2 h-7 ${valor === t.v ? "text-white" : "text-gray-600 hover:bg-gray-50"}`}
          style={valor === t.v ? { background: AZUL } : undefined}>{t.r}</button>
      ))}
    </div>
  );
}

function GraficoMutavel({ dados, xKey, series, tipoInicial = "empilhado", formato, eixoY, altura = 256, onClicarX, permitidos, horizontal, ocultasIniciais }: {
  dados: any[]; xKey: string; series: Serie[]; tipoInicial?: TipoGrafico; formato?: (v: number) => string; eixoY?: (v: number) => string;
  altura?: number; onClicarX?: (linha: any) => void; permitidos?: TipoGrafico[]; horizontal?: boolean; ocultasIniciais?: string[];
}) {
  const [tipo, setTipo] = useState<TipoGrafico>(tipoInicial);
  const [ocultas, setOcultas] = useState<Set<string>>(new Set(ocultasIniciais || []));
  const alternar = (k: string) => setOcultas(o => { const n = new Set(o); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const visiveis = series.filter(sr => !ocultas.has(sr.key));
  const ultima = visiveis[visiveis.length - 1]?.key;
  const eixoCat = { dataKey: xKey, tick: { fontSize: 11, fill: COR.eixo }, tickLine: false, axisLine: false, interval: "preserveStartEnd" as const };
  const eixoVal = { tick: { fontSize: 11, fill: COR.eixo }, tickLine: false, axisLine: false, width: 52, tickFormatter: eixoY || ((v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v))) };
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex flex-wrap gap-1.5">
          {series.map(sr => (
            <button key={sr.key} onClick={() => alternar(sr.key)} title={ocultas.has(sr.key) ? "Mostrar" : "Esconder"}
              className={`flex items-center gap-1.5 h-6 px-2 rounded-full border text-[11px] ${ocultas.has(sr.key) ? "text-gray-400 bg-white line-through" : "text-gray-700 bg-gray-50"}`}>
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: ocultas.has(sr.key) ? "#d1d5db" : sr.cor }} />{sr.nome}
            </button>
          ))}
        </div>
        <SeletorTipo valor={tipo} onChange={setTipo} permitidos={permitidos} />
      </div>
      <div style={{ height: horizontal ? Math.max(altura, dados.length * 26 + 40) : altura }}>
        <ResponsiveContainer>
          <ComposedChart data={dados} layout={horizontal ? "vertical" : "horizontal"} barCategoryGap="22%"
            onClick={(e: any) => onClicarX && e?.activePayload?.[0]?.payload && onClicarX(e.activePayload[0].payload)}>
            <CartesianGrid stroke={COR.grade} vertical={!!horizontal} horizontal={!horizontal} />
            {horizontal ? <><XAxis type="number" {...eixoVal} /><YAxis type="category" {...eixoCat} width={140} interval={0} /></>
              : <><XAxis {...eixoCat} /><YAxis {...eixoVal} /></>}
            <Tooltip content={<DicaTooltip formato={formato} />} cursor={{ fill: "rgba(59,91,219,0.06)" }} />
            {visiveis.map(sr => {
              if (tipo === "linha") return <Line key={sr.key} dataKey={sr.key} name={sr.nome} stroke={sr.cor} strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />;
              if (tipo === "area") return <Area key={sr.key} dataKey={sr.key} name={sr.nome} stroke={sr.cor} fill={sr.cor} fillOpacity={0.18} strokeWidth={2} stackId="a" connectNulls isAnimationActive={false} />;
              const topo = tipo === "lado" || sr.key === ultima;
              return <Bar key={sr.key} dataKey={sr.key} name={sr.nome} fill={sr.cor} stroke="#fff" strokeWidth={1}
                stackId={tipo === "empilhado" ? "b" : undefined} isAnimationActive={false} maxBarSize={horizontal ? 22 : 40}
                radius={topo ? (horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]) : 0} />;
            })}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// Catalogo do "Monte seu grafico": medidas disponiveis em cada corte.
type Corte = "tempo" | "canal" | "atendente" | "cliente" | "hora" | "semana";
const CORTES: { v: Corte; r: string }[] = [
  { v: "tempo", r: "Período (dia/semana/mês)" }, { v: "canal", r: "Número" }, { v: "atendente", r: "Atendente" },
  { v: "cliente", r: "Cliente (top 15)" }, { v: "hora", r: "Hora do dia" }, { v: "semana", r: "Dia da semana" },
];
type Medida = { k: string; r: string; cortes: Corte[]; fmt?: "brl" | "tempo" | "pct" };
const MEDIDAS: Medida[] = [
  { k: "recebidas", r: "Mensagens de clientes", cortes: ["tempo", "canal", "cliente", "hora", "semana"] },
  { k: "ia", r: "Enviadas pela IA", cortes: ["tempo", "canal", "cliente"] },
  { k: "humano", r: "Enviadas por atendentes", cortes: ["tempo", "canal", "cliente"] },
  { k: "avisos", r: "Avisos e disparos", cortes: ["tempo", "canal"] },
  { k: "conversas", r: "Conversas", cortes: ["tempo", "canal", "atendente"] },
  { k: "novas", r: "Conversas novas", cortes: ["tempo"] },
  { k: "turnos", r: "Turnos de atendimento", cortes: ["tempo", "canal", "cliente"] },
  { k: "respIa", r: "Respondidos pela IA", cortes: ["tempo", "canal"] },
  { k: "respHumano", r: "Respondidos por atendente", cortes: ["tempo", "canal"] },
  { k: "semResposta", r: "Sem resposta", cortes: ["tempo", "canal", "cliente"] },
  { k: "pctSem", r: "% sem resposta", cortes: ["tempo", "canal"], fmt: "pct" },
  { k: "medHumanoMin", r: "1ª resposta atendente (min)", cortes: ["tempo"] },
  { k: "medIaMin", r: "1ª resposta IA (min)", cortes: ["tempo"] },
  { k: "medMin", r: "1ª resposta mediana (min)", cortes: ["atendente"] },
  { k: "mensagens", r: "Mensagens do atendente", cortes: ["atendente"] },
  { k: "turnosRespondidos", r: "Turnos respondidos", cortes: ["atendente"] },
  { k: "pedidosChat", r: "Pedidos de clientes do chat", cortes: ["tempo"] },
  { k: "pedidosIa", r: "Pedidos da IA", cortes: ["tempo"] },
  { k: "pedidos", r: "Pedidos", cortes: ["atendente"] },
  { k: "valorChat", r: "R$ clientes do chat", cortes: ["tempo"], fmt: "brl" },
  { k: "valorIa", r: "R$ pedidos da IA", cortes: ["tempo"], fmt: "brl" },
  { k: "valor", r: "R$ pedidos", cortes: ["atendente"], fmt: "brl" },
  { k: "capturas", r: "Capturas da IA", cortes: ["tempo"] },
  { k: "devolvidasIa", r: "Devolvidas à IA", cortes: ["tempo"] },
  { k: "finalizada_manual", r: "Finalizadas pelo atendente", cortes: ["tempo"] },
  { k: "finalizada_auto", r: "Finalizadas por inatividade", cortes: ["tempo"] },
  { k: "pctLidas", r: "% lidas pelo cliente", cortes: ["tempo"], fmt: "pct" },
];
// Ordem fixa de cores por posicao NA LISTA DE MEDIDAS ESCOLHIDAS (no maximo 4).
const CORES_SERIES = [COR.ia, COR.humano, COR.terceiro, "#7c3aed"];

function MonteSeuGrafico({ dias, rotulo, data }: { dias: any[]; rotulo: (d: string) => string; data: any }) {
  const [corte, setCorte] = useState<Corte>("tempo");
  const [medidas, setMedidas] = useState<string[]>(["recebidas", "turnos"]);
  const disponiveis = MEDIDAS.filter(m => m.cortes.includes(corte));
  const escolhidas = medidas.filter(k => disponiveis.some(m => m.k === k)).slice(0, 4);
  const trocarCorte = (c: Corte) => {
    setCorte(c);
    const d = MEDIDAS.filter(m => m.cortes.includes(c)).map(m => m.k);
    const ficam = medidas.filter(k => d.includes(k));
    setMedidas(ficam.length ? ficam : [d[0]]);
  };
  const alternar = (k: string) => setMedidas(ms => ms.includes(k) ? ms.filter(x => x !== k) : [...ms.filter(x => disponiveis.some(m => m.k === x)), k].slice(-4));

  const linhas: any[] = useMemo(() => {
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
    if (corte === "tempo") return dias.map(d => ({ ...d, x: rotulo(d.dia), pctSem: pct(d.semResposta || 0, d.turnos || 0), pctLidas: pct(d.lidas || 0, d.rastreadas || 0) }));
    if (corte === "canal") return (data?.canais || []).map((c: any) => ({ ...c, x: c.canal, pctSem: pct(c.semResposta, c.turnos) }));
    if (corte === "atendente") return (data?.atendentes || []).map((a: any) => ({ ...a, x: a.nome, medMin: a.medSeg == null ? null : Math.round(a.medSeg / 6) / 10 })).slice(0, 15);
    if (corte === "cliente") return (data?.clientes || []).slice(0, 15).map((c: any) => ({ ...c, x: c.contato ? `${c.nome} · ${c.contato}` : c.nome }));
    const g: Record<number, number> = {};
    for (const h of data?.heatmap || []) { const k = corte === "hora" ? h.hora : h.dow; g[k] = (g[k] || 0) + h.n; }
    if (corte === "hora") return Array.from({ length: 24 }, (_, h) => ({ x: `${h}h`, recebidas: g[h] || 0 }));
    return DIAS_SEMANA.map((d, i) => ({ x: d, recebidas: g[i + 1] || 0 }));
  }, [corte, dias, data, rotulo]);

  const fmtDe = (k: string) => { const f = MEDIDAS.find(m => m.k === k)?.fmt; return f === "brl" ? brl : f === "pct" ? (v: number) => (v == null ? "—" : `${v}%`) : int; };
  const series: Serie[] = escolhidas.map((k, i) => ({ key: k, nome: MEDIDAS.find(m => m.k === k)?.r || k, cor: CORES_SERIES[i] }));
  const horizontal = corte === "atendente" || corte === "cliente";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="text-[12px] text-gray-500">Ver por</span>
        <select value={corte} onChange={e => trocarCorte(e.target.value as Corte)} className="h-8 border rounded-lg px-2 bg-white text-[12px]">
          {CORTES.map(c => <option key={c.v} value={c.v}>{c.r}</option>)}
        </select>
        <span className="text-[12px] text-gray-500 ml-2">Medidas (até 4)</span>
        <div className="flex flex-wrap gap-1">
          {disponiveis.map(m => (
            <button key={m.k} onClick={() => alternar(m.k)}
              className={`h-7 px-2 rounded-lg border text-[11px] ${escolhidas.includes(m.k) ? "text-white border-transparent" : "bg-white text-gray-600"}`}
              style={escolhidas.includes(m.k) ? { background: AZUL } : undefined}>{m.r}</button>
          ))}
        </div>
      </div>
      {series.length > 1 && new Set(escolhidas.map(k => MEDIDAS.find(m => m.k === k)?.fmt || "n")).size > 1 &&
        <p className="text-[11px] text-amber-700 mb-2">As medidas escolhidas têm unidades diferentes (quantidade, R$, %, minutos) e dividem o mesmo eixo — para comparar, prefira uma de cada vez.</p>}
      <GraficoMutavel key={corte + escolhidas.join(",")} dados={linhas} xKey="x" series={series} tipoInicial={corte === "tempo" ? "linha" : "lado"}
        formato={series.length === 1 ? fmtDe(series[0].key) : undefined} horizontal={horizontal} altura={300} />
    </div>
  );
}

export default function IntegraChatGestao() {
  const [, navegar] = useLocation();
  const hoje = hojeBR();
  const [de, setDe] = useState(addDias(hoje, 29 * -1));
  const [ate, setAte] = useState(hoje);
  const [canal, setCanal] = useState("");
  const [diaAberto, setDiaAberto] = useState<string>(hoje);
  const [agrupar, setAgrupar] = useState<"dia" | "semana" | "mes">("dia");

  const chave = `/api/integra-chat/gestao?de=${de}&ate=${ate}&canal=${canal}&agrupar=${agrupar}`;
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const rotulo = useMemo(() => (d: string) => agrupar === "mes" ? `${MESES[Number(d.slice(5, 7)) - 1]}/${d.slice(2, 4)}` : agrupar === "semana" ? `sem ${diaCurto(d)}` : diaCurto(d), [agrupar]);
  const porQuando = agrupar === "mes" ? "por mês" : agrupar === "semana" ? "por semana" : "por dia";
  const { data, isLoading, isFetching, error, refetch } = useQuery<any>({ queryKey: [chave], staleTime: 60_000 });
  const chaveDia = `/api/integra-chat/gestao/dia?dia=${diaAberto}&canal=${canal}`;
  const { data: dataDia, isFetching: carregandoDia } = useQuery<any>({ queryKey: [chaveDia], staleTime: 60_000 });

  const atalhos = [
    { r: "Hoje", de: hoje, ate: hoje }, { r: "Ontem", de: addDias(hoje, -1), ate: addDias(hoje, -1) },
    { r: "7 dias", de: addDias(hoje, -6), ate: hoje }, { r: "30 dias", de: addDias(hoje, -29), ate: hoje },
    { r: "Este mês", de: hoje.slice(0, 8) + "01", ate: hoje },
  ];

  const r = data?.resumo || {};
  const dias: any[] = useMemo(() => (data?.dias || []).map((d: any) => ({
    ...d, rotulo: rotulo(d.dia),
    medIaMin: d.medIaSeg == null ? null : Math.round(d.medIaSeg / 6) / 10,
    medHumanoMin: d.medHumanoSeg == null ? null : Math.round(d.medHumanoSeg / 6) / 10,
  })), [data, rotulo]);

  // Heatmap dia da semana x hora (mensagens de clientes).
  const heat = useMemo(() => {
    const g: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
    let max = 0;
    for (const h of data?.heatmap || []) { g[h.dow - 1][h.hora] += h.n; max = Math.max(max, g[h.dow - 1][h.hora]); }
    return { g, max };
  }, [data]);
  const corHeat = (n: number) => {
    if (!n || !heat.max) return "#f3f4f6";
    // Sequencial de um so matiz (azul), claro -> escuro.
    const t = Math.sqrt(n / heat.max);
    const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
    return `rgb(${mix(219, 23)}, ${mix(234, 78)}, ${mix(254, 170)})`;
  };

  const sortAt = useTableSort("mensagens", "desc");
  const atendentes = sortAt.sortRows(data?.atendentes || [], (x: any, k) => x[k]);
  const sortCli = useTableSort("recebidas", "desc");
  const clientes = sortCli.sortRows(data?.clientes || [], (x: any, k) => x[k]);
  const sortDia = useTableSort("ultima", "desc");
  const conversasDia = sortDia.sortRows(dataDia?.conversas || [], (x: any, k) => x[k]);

  const ev = data?.eventos || {};
  const portas: Record<string, number> = Object.fromEntries((data?.portasIa || []).map((p: any) => [p.porta, p.n]));
  const robos = (portas["detector_robo"] || 0) + (portas["agente:robo_detectado"] || 0);

  function exportar() {
    exportSheetsToExcel([
      { nome: "Por dia", linhas: (data?.dias || []).map((d: any) => ({
        Dia: d.dia, Conversas: d.conversas || 0, "Conversas novas": d.novas || 0, "Msgs de clientes": d.recebidas || 0,
        "Enviadas IA": d.ia || 0, "Enviadas atendentes": d.humano || 0, "Avisos/disparos": d.avisos || 0,
        Turnos: d.turnos || 0, "Respondidos IA": d.respIa || 0, "Respondidos atendente": d.respHumano || 0, "Sem resposta": d.semResposta || 0,
        "1ª resposta IA (mediana, s)": d.medIaSeg ?? "", "1ª resposta atendente (mediana, s)": d.medHumanoSeg ?? "",
        "Pedidos do chat": d.pedidosChat || 0, "Valor pedidos do chat": d.valorChat || 0, "Pedidos da IA": d.pedidosIa || 0, "Valor pedidos IA": d.valorIa || 0,
        Capturas: d.capturas || 0, "Devolvidas à IA": d.devolvidasIa || 0, "Finalizadas (manual)": d.finalizada_manual || 0, "Finalizadas (automática)": d.finalizada_auto || 0,
      })) },
      { nome: "Atendentes", linhas: (data?.atendentes || []).map((a: any) => ({ Atendente: a.nome, Mensagens: a.mensagens, Conversas: a.conversas, "Dias ativos": a.dias, "Turnos respondidos (1ª resposta)": a.turnosRespondidos, "1ª resposta mediana (s)": a.medSeg ?? "", Pedidos: a.pedidos, Valor: a.valor })) },
      { nome: "Clientes", linhas: (data?.clientes || []).map((c: any) => ({ Cliente: c.nome, Contato: c.contato || "", Telefone: c.telefone, Canal: c.canal, "Msgs do cliente": c.recebidas, "Respostas IA": c.ia, "Respostas atendente": c.humano, "Dias com conversa": c.dias, Turnos: c.turnos, "Sem resposta": c.semResposta, Responsável: c.responsavel || "", "Última msg": c.ultima })) },
      { nome: "Canais", linhas: (data?.canais || []).map((c: any) => ({ Canal: c.canal, Conversas: c.conversas, "Msgs de clientes": c.recebidas, "Enviadas IA": c.ia, "Enviadas atendentes": c.humano, Avisos: c.avisos, Turnos: c.turnos, "Sem resposta": c.semResposta })) },
      { nome: "Pedidos", linhas: (data?.pedidos || []).map((p: any) => ({ Dia: p.dia, Cliente: p.cliente, Vendedor: p.vendedor, Valor: p.valor, "Feito pela IA": p.daIa ? "sim" : "não", Canal: p.canal || "" })) },
      { nome: `Dia ${diaAberto}`, linhas: (dataDia?.conversas || []).map((c: any) => ({ Cliente: c.nome, Contato: c.contato || "", Telefone: c.telefone, Canal: c.canal, "1ª msg": hora(c.primeira), "Última msg": hora(c.ultima), "Msgs cliente": c.recebidas, IA: c.ia, Atendente: c.humano, "1ª resposta": c.primeiraResposta || "sem resposta", "Tempo 1ª resposta (s)": c.primeiraRespostaSeg ?? "", "Maior espera (s)": c.maiorEsperaSeg ?? "", "Sem resposta": c.semResposta, Atendentes: c.atendentes || "", Finalizada: c.finalizada || "", Eventos: c.eventos || "", Pedidos: c.pedidos, "Valor pedidos": c.valorPedidos })) },
    ], `integra-chat-gestao_${de}_${ate}${canal ? "_" + canal : ""}.xlsx`);
  }

  const semAcesso = (error as any)?.message?.includes("403");

  return (
    <div className="min-h-screen bg-[#f5f6fa] text-[13px] text-gray-800">
      <div className="max-w-[1400px] mx-auto p-3 md:p-5 space-y-4">
        {/* Cabecalho + filtros numa linha */}
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => navegar("/chat")} className="h-9 w-9 rounded-lg border bg-white flex items-center justify-center" title="Voltar ao Integra Chat"><ArrowLeft className="h-4 w-4" /></button>
          <h1 className="text-lg font-semibold mr-auto">Integra Chat — Gestão do atendimento</h1>
          <div className="flex flex-wrap items-center gap-1.5">
            {atalhos.map(a => (
              <button key={a.r} onClick={() => { setDe(a.de); setAte(a.ate); if (a.de === a.ate) setDiaAberto(a.de); }}
                className={`h-8 px-3 rounded-lg border text-xs ${de === a.de && ate === a.ate ? "text-white border-transparent" : "bg-white"}`}
                style={de === a.de && ate === a.ate ? { background: AZUL } : undefined}>{a.r}</button>
            ))}
            <input type="date" value={de} max={ate} onChange={e => e.target.value && setDe(e.target.value)} className="h-8 border rounded-lg px-2 bg-white" />
            <span className="text-gray-400">até</span>
            <input type="date" value={ate} min={de} max={hoje} onChange={e => e.target.value && setAte(e.target.value)} className="h-8 border rounded-lg px-2 bg-white" />
            <select value={canal} onChange={e => setCanal(e.target.value)} className="h-8 border rounded-lg px-2 bg-white">
              {CANAIS.map(c => <option key={c.v} value={c.v}>{c.r}</option>)}
            </select>
            <select value={agrupar} onChange={e => setAgrupar(e.target.value as any)} className="h-8 border rounded-lg px-2 bg-white" title="Agrupar os gráficos de tempo">
              <option value="dia">Por dia</option><option value="semana">Por semana</option><option value="mes">Por mês</option>
            </select>
            <button onClick={() => refetch()} className="h-8 w-8 rounded-lg border bg-white flex items-center justify-center" title="Atualizar">
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            </button>
            {data && <ExportExcelButton onClick={exportar} />}
          </div>
        </div>

        {isLoading && <div className="flex items-center gap-2 text-gray-500 p-8 justify-center"><Loader2 className="h-5 w-5 animate-spin" /> Calculando o período…</div>}
        {semAcesso && <div className="bg-white border rounded-xl p-6 text-center text-gray-600">Esta tela é da gestão (administradores e administrativo).</div>}
        {error && !semAcesso && <div className="bg-white border border-red-200 rounded-xl p-4 text-red-700">Não foi possível carregar: {String((error as any)?.message || error)}</div>}

        {data && <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <Tile icone={Users} titulo="Clientes que escreveram" valor={int(r.clientesQueEscreveram)} sub={`${int(r.conversasNovas)} conversas novas`} />
            <Tile icone={MessageSquare} titulo="Mensagens de clientes" valor={int(r.recebidas)} sub={`Enviadas: ${int(r.enviadasIa)} IA · ${int(r.enviadasHumano)} atendentes · ${int(r.avisos)} avisos`} />
            <Tile icone={MessageSquare} titulo="Turnos de atendimento" valor={int(r.turnos)} sub={`IA ${pct(r.respIa, r.turnos)} · atendente ${pct(r.respHumano, r.turnos)} · sem resposta ${pct(r.semResposta, r.turnos)}`} />
            <Tile icone={AlertTriangle} titulo="Ficaram sem resposta" valor={int(r.semResposta)} alerta={r.semResposta > 0} sub={r.aguardando ? `+ ${int(r.aguardando)} aguardando agora (< 30 min)` : "em até 24 h"} />
            <Tile icone={Clock} titulo="1ª resposta (mediana)" valor={tempo(r.medHumanoSeg)} sub={`atendentes · 90% em até ${tempo(r.p90HumanoSeg)} · IA ${tempo(r.medIaSeg)}`} />
            <Tile icone={ShoppingCart} titulo="Pedidos ligados ao chat" valor={brl((r.valorChat || 0) + (r.valorIa || 0))} sub={`${int(r.pedidosChat)} de clientes do chat (${brl(r.valorChat)}) · ${int(r.pedidosIa)} feitos pela IA (${brl(r.valorIa)})`} />
          </div>

          {/* Graficos de tempo — cada um troca de forma e esconde series pela legenda */}
          <div className="grid xl:grid-cols-2 gap-4">
            <Cartao titulo={`Turnos ${porQuando} — quem respondeu`} sub={agrupar === "dia" ? "Cada vez que o cliente escreve depois de uma resposta nossa. Clique num dia para ver o detalhe." : "Cada vez que o cliente escreve depois de uma resposta nossa."}>
              <GraficoMutavel dados={dias} xKey="rotulo" tipoInicial="empilhado"
                series={[{ key: "respIa", nome: "IA", cor: COR.ia }, { key: "respHumano", nome: "Atendente", cor: COR.humano }, { key: "semResposta", nome: "Sem resposta", cor: COR.sem }]}
                onClicarX={agrupar === "dia" ? (l: any) => setDiaAberto(l.dia) : undefined} />
            </Cartao>
            <Cartao titulo={`Tempo da 1ª resposta ${porQuando} (mediana, minutos)`} sub="Do cliente escrever até a primeira resposta nossa.">
              <GraficoMutavel dados={dias} xKey="rotulo" tipoInicial="linha" permitidos={["linha", "lado", "area"]}
                formato={(v: number) => (v == null ? "—" : `${v} min`)}
                series={[{ key: "medHumanoMin", nome: "Atendente", cor: COR.humano }, { key: "medIaMin", nome: "IA", cor: COR.ia }]} />
            </Cartao>
            <Cartao titulo={`Mensagens ${porQuando}`} sub="Recebidas de clientes e enviadas por nós. Avisos/disparos começam escondidos — clique na legenda para mostrar.">
              <GraficoMutavel dados={dias} xKey="rotulo" tipoInicial="linha" ocultasIniciais={["avisos"]}
                series={[{ key: "recebidas", nome: "Dos clientes", cor: COR.terceiro }, { key: "ia", nome: "IA", cor: COR.ia }, { key: "humano", nome: "Atendentes", cor: COR.humano }, { key: "avisos", nome: "Avisos/disparos", cor: COR.sem }]} />
            </Cartao>
            <Cartao titulo={`Pedidos ligados ao chat ${porQuando} (R$)`} sub="Feitos pela IA, e pedidos de clientes que escreveram no chat nas 24 h anteriores.">
              <GraficoMutavel dados={dias} xKey="rotulo" tipoInicial="empilhado" formato={brl}
                series={[{ key: "valorIa", nome: "Feitos pela IA", cor: COR.ia }, { key: "valorChat", nome: "Clientes do chat", cor: COR.humano }]} />
            </Cartao>
          </div>

          <Cartao titulo="Monte seu gráfico" sub="Escolha o corte e as medidas. Respeita o período, o número e o agrupamento escolhidos lá em cima.">
            <MonteSeuGrafico dias={dias} rotulo={rotulo} data={data} />
          </Cartao>

          <div className="grid xl:grid-cols-3 gap-4">
            {/* Heatmap */}
            <Cartao titulo="Quando os clientes escrevem" sub="Mensagens de clientes por dia da semana e hora (Brasília).">
              <div className="overflow-x-auto">
                <table className="border-separate" style={{ borderSpacing: 2 }}>
                  <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h} className="text-[10px] font-normal text-gray-400 w-[18px]">{h % 3 === 0 ? h : ""}</th>)}</tr></thead>
                  <tbody>
                    {heat.g.map((linha, d) => (
                      <tr key={d}>
                        <td className="text-[11px] text-gray-500 pr-1">{DIAS_SEMANA[d]}</td>
                        {linha.map((n, h) => <td key={h} title={`${DIAS_SEMANA[d]} ${h}h: ${n} mensagens`} className="h-[18px] w-[18px] rounded-[3px]" style={{ background: corHeat(n) }} />)}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex items-center gap-1 mt-2 text-[11px] text-gray-500">menos
                  {[0.05, 0.25, 0.5, 0.75, 1].map(t => <span key={t} className="inline-block h-3 w-5 rounded-sm" style={{ background: corHeat(Math.max(1, t * heat.max)) }} />)} mais
                </div>
              </div>
            </Cartao>
            {/* Canais */}
            <Cartao titulo="Por número (canal)">
              <table className="w-full">
                <thead><tr className="text-gray-500 text-[12px] text-left"><th className="py-1">Número</th><th className="text-right">Conversas</th><th className="text-right">Msgs clientes</th><th className="text-right">IA</th><th className="text-right">Atend.</th><th className="text-right">Sem resp.</th></tr></thead>
                <tbody>
                  {(data.canais || []).map((c: any) => (
                    <tr key={c.canal} className="border-t">
                      <td className="py-1.5 font-medium">{c.canal}</td>
                      <td className="text-right">{int(c.conversas)}</td><td className="text-right">{int(c.recebidas)}</td>
                      <td className="text-right">{int(c.ia)}</td><td className="text-right">{int(c.humano)}</td>
                      <td className={`text-right ${c.semResposta ? "text-red-600 font-medium" : ""}`}>{int(c.semResposta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-3 text-[12px] text-gray-500">Tipos de mensagem recebidos: {(data.tiposRecebidos || []).map((t: any) => `${({ text: "texto", audio: "áudio", image: "imagem", document: "documento", video: "vídeo", file: "arquivo", location: "localização" } as any)[t.tipo] || t.tipo} ${int(t.n)}`).join(" · ") || "—"}</div>
            </Cartao>
            {/* Eventos */}
            <Cartao titulo="Movimentos do atendimento">
              <ul className="space-y-1.5 text-[13px]">
                <li className="flex justify-between"><span>Conversas capturadas da IA</span><b>{int(r.capturas)}</b></li>
                <li className="flex justify-between"><span>Devolvidas à IA (atendente parado &gt; 1 h)</span><b>{int(r.devolvidasIa)}</b></li>
                <li className="flex justify-between"><span>Finalizadas pelo atendente</span><b>{int(r.finalizadasManual)}</b></li>
                <li className="flex justify-between"><span>Finalizadas por inatividade</span><b>{int(r.finalizadasAuto)}</b></li>
                <li className="flex justify-between"><span>Mensagens lidas pelo cliente</span><b>{r.taxaLeitura == null ? "—" : Math.round(r.taxaLeitura * 100) + "%"}</b></li>
                <li className="flex justify-between"><span>Robôs detectados pela IA</span><b>{int(robos)}</b></li>
                <li className="flex justify-between"><span>IA ficou de fora (atendente atuando)</span><b>{int(portas["atendente_atuando"] || 0)}</b></li>
                {Object.entries(ev).filter(([k]) => k.startsWith("hist:") && !/captura|devolvida_ia/.test(k)).map(([k, n]) => (
                  <li key={k} className="flex justify-between text-gray-500"><span>{k.slice(5).replace(/_/g, " ")}</span><span>{int(n as number)}</span></li>
                ))}
              </ul>
              <p className="text-[11px] text-gray-400 mt-2">Finalizações contam a última de cada conversa no período.</p>
            </Cartao>
          </div>

          {/* Atendentes */}
          <Cartao titulo="Atendentes" sub="Mensagens enviadas pelo Integra Chat, Umbler e celular; pedidos de clientes do chat lançados por cada um.">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr className="text-gray-500 text-[12px]">
                  <SortableTh colKey="nome" label="Atendente" {...sortAt} onSort={sortAt.toggleSort} />
                  <SortableTh colKey="mensagens" label="Mensagens" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="conversas" label="Conversas" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="turnosRespondidos" label="Turnos (1ª resposta)" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="medSeg" label="1ª resposta (mediana)" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="dias" label="Dias ativos" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="pedidos" label="Pedidos" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                  <SortableTh colKey="valor" label="Valor" {...sortAt} onSort={sortAt.toggleSort} align="right" />
                </tr></thead>
                <tbody>
                  <tr className="border-t bg-[#f8faff]">
                    <td className="py-1.5 font-medium"><span className="inline-block h-2.5 w-2.5 rounded-sm mr-1.5" style={{ background: COR.ia }} />IA de atendimento</td>
                    <td className="text-right">{int(r.enviadasIa)}</td><td className="text-right">—</td><td className="text-right">{int(r.respIa)}</td>
                    <td className="text-right">{tempo(r.medIaSeg)}</td><td className="text-right">—</td><td className="text-right">{int(r.pedidosIa)}</td><td className="text-right">{brl(r.valorIa)}</td>
                  </tr>
                  {atendentes.map((a: any) => (
                    <tr key={a.nome} className="border-t">
                      <td className="py-1.5">{a.nome}</td><td className="text-right">{int(a.mensagens)}</td><td className="text-right">{int(a.conversas)}</td>
                      <td className="text-right">{int(a.turnosRespondidos)}</td><td className="text-right">{tempo(a.medSeg)}</td><td className="text-right">{int(a.dias)}</td>
                      <td className="text-right">{int(a.pedidos)}</td><td className="text-right">{brl(a.valor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Cartao>

          {/* Clientes */}
          <Cartao titulo="Clientes que mais conversaram" sub="Até 100 clientes, por mensagens enviadas no período. Clique para abrir a conversa.">
            <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
              <table className="w-full">
                <thead className="sticky top-0 bg-white"><tr className="text-gray-500 text-[12px]">
                  <SortableTh colKey="nome" label="Cliente" {...sortCli} onSort={sortCli.toggleSort} />
                  <SortableTh colKey="canal" label="Número" {...sortCli} onSort={sortCli.toggleSort} />
                  <SortableTh colKey="recebidas" label="Msgs do cliente" {...sortCli} onSort={sortCli.toggleSort} align="right" />
                  <SortableTh colKey="ia" label="IA" {...sortCli} onSort={sortCli.toggleSort} align="right" />
                  <SortableTh colKey="humano" label="Atendente" {...sortCli} onSort={sortCli.toggleSort} align="right" />
                  <SortableTh colKey="dias" label="Dias" {...sortCli} onSort={sortCli.toggleSort} align="right" />
                  <SortableTh colKey="semResposta" label="Sem resposta" {...sortCli} onSort={sortCli.toggleSort} align="right" />
                  <SortableTh colKey="responsavel" label="Responsável" {...sortCli} onSort={sortCli.toggleSort} />
                  <SortableTh colKey="ultima" label="Última msg" {...sortCli} onSort={sortCli.toggleSort} />
                </tr></thead>
                <tbody>
                  {clientes.map((c: any) => (
                    <tr key={c.cid} className="border-t hover:bg-[#f8faff] cursor-pointer" onClick={() => navegar(`/chat?c=${c.cid}`)}>
                      <td className="py-1.5"><span className="font-medium">{c.nome}</span>{c.contato && <span className="text-gray-500"> · {c.contato}</span>}</td>
                      <td>{c.canal}</td><td className="text-right">{int(c.recebidas)}</td><td className="text-right">{int(c.ia)}</td><td className="text-right">{int(c.humano)}</td>
                      <td className="text-right">{int(c.dias)}</td><td className={`text-right ${c.semResposta ? "text-red-600 font-medium" : ""}`}>{int(c.semResposta)}</td>
                      <td>{c.responsavel || <span className="text-gray-400">—</span>}</td><td className="text-gray-500">{String(c.ultima || "").slice(0, 16).replace("T", " ").split(" ").map((x: string, i: number) => i === 0 ? diaCurto(x) : x).join(" ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Cartao>
        </>}

        {/* Dia detalhado */}
        <Cartao titulo={`O que aconteceu em ${diaCurto(diaAberto)}`} sub="Uma linha por conversa com movimento no dia. Clique para abrir a conversa."
          direita={<div className="flex items-center gap-2">
            {carregandoDia && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
            <input type="date" value={diaAberto} max={hoje} onChange={e => e.target.value && setDiaAberto(e.target.value)} className="h-8 border rounded-lg px-2 bg-white" />
          </div>}>
          {dataDia && (() => {
            const cs = dataDia.conversas || [];
            const sem = cs.filter((c: any) => c.semResposta > 0).length;
            const ped = cs.reduce((s: number, c: any) => s + c.valorPedidos, 0);
            return <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-gray-600 mb-2">
              <span><b>{int(cs.length)}</b> conversas</span>
              <span><b>{int(cs.reduce((s: number, c: any) => s + c.recebidas, 0))}</b> msgs de clientes</span>
              <span><b>{int(cs.filter((c: any) => c.primeiraResposta === "ia").length)}</b> começaram com a IA</span>
              <span><b>{int(cs.filter((c: any) => c.primeiraResposta === "humano").length)}</b> com atendente</span>
              <span className={sem ? "text-red-600" : ""}><b>{int(sem)}</b> com mensagem sem resposta</span>
              <span><b>{brl(ped)}</b> em pedidos</span>
            </div>;
          })()}
          <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
            <table className="w-full">
              <thead className="sticky top-0 bg-white"><tr className="text-gray-500 text-[12px]">
                <SortableTh colKey="ultima" label="Horário" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="nome" label="Cliente" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="canal" label="Número" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="recebidas" label="Cliente" {...sortDia} onSort={sortDia.toggleSort} align="right" />
                <SortableTh colKey="ia" label="IA" {...sortDia} onSort={sortDia.toggleSort} align="right" />
                <SortableTh colKey="humano" label="Atend." {...sortDia} onSort={sortDia.toggleSort} align="right" />
                <SortableTh colKey="primeiraRespostaSeg" label="1ª resposta" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="maiorEsperaSeg" label="Maior espera" {...sortDia} onSort={sortDia.toggleSort} align="right" />
                <SortableTh colKey="atendentes" label="Atendentes" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="finalizada" label="Finalizada" {...sortDia} onSort={sortDia.toggleSort} />
                <SortableTh colKey="valorPedidos" label="Pedidos" {...sortDia} onSort={sortDia.toggleSort} align="right" />
              </tr></thead>
              <tbody>
                {conversasDia.map((c: any) => (
                  <tr key={c.cid} className="border-t hover:bg-[#f8faff] cursor-pointer align-top" onClick={() => navegar(`/chat?c=${c.cid}`)}>
                    <td className="py-1.5 whitespace-nowrap text-gray-500">{hora(c.primeira)}–{hora(c.ultima)}</td>
                    <td><span className="font-medium">{c.nome}</span>{c.contato && <span className="text-gray-500"> · {c.contato}</span>}
                      {c.eventos && <div className="text-[11px] text-gray-400">{String(c.eventos).replace(/_/g, " ")}</div>}</td>
                    <td>{c.canal}</td>
                    <td className="text-right">{int(c.recebidas)}</td><td className="text-right">{int(c.ia)}</td><td className="text-right">{int(c.humano)}</td>
                    <td className="whitespace-nowrap">
                      {c.primeiraResposta === "ia" && <span><span className="inline-block h-2 w-2 rounded-sm mr-1" style={{ background: COR.ia }} />IA · {tempo(c.primeiraRespostaSeg)}</span>}
                      {c.primeiraResposta === "humano" && <span><span className="inline-block h-2 w-2 rounded-sm mr-1" style={{ background: COR.humano }} />Atendente · {tempo(c.primeiraRespostaSeg)}</span>}
                      {!c.primeiraResposta && c.turnos > 0 && <span className="text-red-600">sem resposta</span>}
                      {!c.primeiraResposta && !c.turnos && <span className="text-gray-400">só envio nosso</span>}
                      {c.semResposta > 0 && c.primeiraResposta && <div className="text-[11px] text-red-600">{c.semResposta} sem resposta</div>}
                    </td>
                    <td className="text-right">{tempo(c.maiorEsperaSeg)}</td>
                    <td>{c.atendentes || <span className="text-gray-400">—</span>}</td>
                    <td>{c.finalizada || <span className="text-gray-400">aberta</span>}</td>
                    <td className="text-right whitespace-nowrap">{c.pedidos ? <>{brl(c.valorPedidos)}{c.pedidoIa && <span className="text-[11px] text-[#257de0]"> IA</span>}</> : <span className="text-gray-400">—</span>}</td>
                  </tr>
                ))}
                {dataDia && !conversasDia.length && <tr><td colSpan={11} className="text-center text-gray-400 py-6">Nenhuma conversa neste dia.</td></tr>}
              </tbody>
            </table>
          </div>
        </Cartao>

        <p className="text-[11px] text-gray-400 pb-4 flex items-center gap-1"><Eye className="h-3 w-3" />
          Turno = cliente escreve depois de uma resposta nossa; resposta = 1ª mensagem da IA ou de atendente em até 24 h. Grupos ficam fora. Horários de Brasília.
        </p>
      </div>
    </div>
  );
}
