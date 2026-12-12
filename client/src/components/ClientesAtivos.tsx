// client/src/components/ClientesAtivos.tsx
// Aba "Variação de Vendas" (Flavio 10/12/2026): clientes ativos com o consumo (NF-e de venda)
// dos 3 meses anteriores, a média ponderada deles (pesos 1-2-3, o mês mais recente pesa mais),
// o PERÍODO comparado e o mesmo período do ano anterior, com a diferença (R$ e %) do período
// contra a média ponderada e contra o ano anterior. Período = filtro de datas; sem filtro,
// o mês vigente (1º até hoje). Mais periodicidade e minigráfico Jan/26 -> hoje.
// Filtros: Vendedor, Periodicidade, Município (multi-seleção) e data (de/para).
// Redes agrupadas (recolher/expandir), cabeçalho fixo, ordenação A-Z por coluna,
// seleção múltipla de linhas. Consome GET /api/dashboard2/clientes-ativos.
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, apiRequest, queryClient } from "@/lib/queryClient";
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
type RowX = Row & { m0: number; m1: number; m2: number; m3: number; ano: number; media: number; proj: number;
  dMedRs: number; dMedPct: number | null; dAnoRs: number; dAnoPct: number | null };
type Periodo = { inicio: string; fim: string; anoInicio: string; anoFim: string; filtrado: boolean };
type Resp = { asOf: string; months: string[]; colMeses?: string[]; periodo?: Periodo; rows: Row[] };

const MES = ["", "Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const rotMes = (ym: string) => (ym ? MES[Number(ym.slice(5, 7))] + "/" + ym.slice(2, 4) : "");
const pctDe = (atual: number, base: number) => (base > 0 ? Math.round(((atual - base) / base) * 1000) / 10 : null);
// Média ponderada dos 3 meses anteriores: pesos 1, 2 e 3 (o mês mais recente pesa mais).
const mediaPond = (m0: number, m1: number, m2: number) => Math.round(((m0 * 1 + m1 * 2 + m2 * 3) / 6) * 100) / 100;
// 12/12/2026 (Flavio) — O ANO ANTERIOR COMPARA COM A PROJEÇÃO. Dez/26 até hoje
// contra Dez/25 inteiro é mês pela metade contra mês fechado: no dia 11 todo
// mundo aparece com -60%, -100%, e a coluna não diz nada além de "o mês ainda
// não acabou". Agora o lado de cá é o que o mês DEVE FECHAR no ritmo de até
// hoje, e a conta passa a responder "vamos fechar acima ou abaixo do ano
// passado?". `fator` = dias do mês ÷ dias corridos; vale 1 (sem projeção)
// quando há filtro de data — ali os dois lados já são o mesmo recorte.
//
// A comparação com a MÉDIA PONDERADA fica no valor real de até hoje, de
// propósito: ela é o acompanhamento do mês em curso, e projetar os dois lados
// esconderia justamente o atraso que ela existe para mostrar.
function comparar(m0: number, m1: number, m2: number, m3: number, ano: number, fator = 1) {
  const media = mediaPond(m0, m1, m2);
  const proj = Math.round(m3 * fator * 100) / 100;
  return { media, proj,
    dMedRs: Math.round((m3 - media) * 100) / 100, dMedPct: pctDe(m3, media),
    dAnoRs: Math.round((proj - ano) * 100) / 100, dAnoPct: pctDe(proj, ano) };
}
function derivar(r: Row, fator = 1): RowX {
  const m = r.meses || [0, 0, 0, 0, 0];
  const [m0, m1, m2, m3, ano] = m.map((v) => Number(v) || 0);
  return { ...r, m0, m1, m2, m3, ano, ...comparar(m0, m1, m2, m3, ano, fator) };
}

/** Dias do mês ÷ dias corridos do período. 1 = não projeta. */
function fatorProjecao(per?: Periodo | null): number {
  if (!per || per.filtrado) return 1;
  const ini = String(per.inicio || ""), fim = String(per.fim || "");
  if (ini.length < 10 || fim.length < 10 || ini.slice(0, 7) !== fim.slice(0, 7)) return 1;
  const diasMes = new Date(Number(fim.slice(0, 4)), Number(fim.slice(5, 7)), 0).getDate();
  const corridos = Number(fim.slice(8, 10)) - Number(ini.slice(8, 10)) + 1;
  if (corridos <= 0 || corridos >= diasMes) return 1;   // mês fechado não se projeta
  return diasMes / corridos;
}
const ddmm = (iso: string) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "");
const ddmmaa = (iso: string) => (iso ? ddmm(iso) + "/" + iso.slice(2, 4) : "");
const corDe = (v: number | null) => (v == null || v === 0 ? "text-gray-400" : v > 0 ? "text-emerald-600" : "text-red-600");
const fmtRs = (v: number) => (v ? (v > 0 ? "+" : "") + brl(v) : "-");
const fmtPct = (v: number | null) => (v == null ? "-" : (v > 0 ? "+" : "") + v.toLocaleString("pt-BR") + "%");

function brl(n: number): string {
  return (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// 12/12/2026 (Flavio) — DOIS BLOCOS, DUAS PALETAS. A tabela tem 15 colunas e
// duas perguntas diferentes dentro dela: "como o mês está indo contra a média
// dos 3 anteriores" e "como vamos fechar contra o mesmo mês do ano passado".
// Sem separação visual as seis colunas de diferença viram uma faixa só de
// números vermelhos e verdes, e o olho não sabe qual compara com o quê.
// AZUL = bloco do mês em curso (média ponderada, mês atual e as duas
// diferenças contra a média). ÂMBAR = bloco do ano anterior (o mês de um ano
// atrás e as duas diferenças contra ele). A régua vertical marca onde um
// começa e o outro acaba — é o mesmo corte que o Flavio desenhou na tela.
const SEP_AZUL = " border-l-2 border-sky-300";
const SEP_AMBAR = " border-l-2 border-amber-300";
const SEP_CINZA = " border-l-2 border-gray-300";
const CAB_AZUL = " bg-sky-100" + SEP_AZUL;
const CAB_AZUL_MEIO = " bg-sky-100";
const CAB_AMBAR = " bg-amber-100" + SEP_AMBAR;
const CAB_AMBAR_MEIO = " bg-amber-100";
const CEL_AZUL = " bg-sky-50/70";
const CEL_AMBAR = " bg-amber-50/70";

const INFO_PROJ = "PROJEÇÃO — o mês em curso vai só até hoje; o mesmo mês do ano passado está fechado. Comparar os dois direto diz apenas que o mês ainda não acabou.\n\nPor isso esta coluna compara a PROJEÇÃO do mês: o faturamento de até hoje dividido pelos dias já corridos e multiplicado pelos dias do mês inteiro. É o que o cliente deve fechar se mantiver o ritmo.\n\nA conta é por dia corrido, não por dia útil — no começo do mês, e em meses com muito feriado, ela erra mais.\n\nCom filtro de data a projeção não entra: ali os dois lados já são o mesmo recorte, e a comparação é direta.";

const INFO_SPARK = "MINIGRÁFICO — faturamento mensal (NF-e de venda) do cliente de Jan/26 até o mês atual. Cada ponto é um mês; a altura é relativa ao maior mês do próprio cliente. Não muda com o filtro de período.\n\nCOR — compara o último ponto (mês atual) com o mês anterior:\n• Verde: mês atual igual ou maior que o mês anterior.\n• Vermelho: mês atual menor que o mês anterior.\n\nAtenção: o mês atual conta só até hoje (ainda em andamento), então no começo do mês a maioria tende a aparecer em vermelho.";
const INFO_OBS = "OBSERVAÇÕES — motivo de redução ou aumento registrado pela equipe, com período de referência, autor e data, e a próxima ação combinada com o cliente (com data).\n\nO calendário ao lado do balão mostra a data da próxima ação da última observação (vermelho = vencida).\n\nClique no balão para ver o histórico e incluir. Na linha da rede, o número soma as observações da rede e as das lojas dela.\n\nSó quem escreveu (ou um administrador) pode editar ou apagar.";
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

// ── Observacoes (motivo da variacao) por cliente e por rede ──────────────────
type TipoObs = "reducao" | "aumento" | "neutra";
type Obs = { id: number; alvo_tipo: "cliente" | "rede"; alvo_id: string; tipo: TipoObs; motivo: string;
  periodo_ini: string | null; periodo_fim: string | null; texto: string | null; autor_nome: string;
  acao?: string | null; acao_data?: string | null; origem?: string | null;
  created_at: string; updated_at: string | null; loja?: string | null; meu?: boolean };
type ObsResumo = { alvo_tipo: string; alvo_id: string; tipo: TipoObs; motivo: string; texto: string | null;
  acao?: string | null; acao_data?: string | null; autor_nome: string; created_at: string; n: number };
const MOT_RED = ["Venda fraca no cliente", "Mercado em queda (eleição, consumo menor)", "Chuva / feriados / férias / fim de ano",
  "Produto pouco conhecido / giro lento", "Débito / estoque alto no cliente", "Compra eventual / consumo próprio",
  "Cliente novo na carteira / ainda não atendido", "Problema pontual (freezer, CNPJ, comprador ausente)",
  "Mudança no cliente (fechou, vendeu, mudou, regra interna)", "Perda para concorrente", "Troca de comprador",
  "Problema de entrega", "Problema de qualidade", "Preço"];
const MOT_AUM = ["Promoção", "Novo ponto de venda", "Ampliação de mix"];
const MOTIVOS: Record<TipoObs, string[]> = { reducao: [...MOT_RED, "Outro"], aumento: [...MOT_AUM, "Outro"], neutra: [...MOT_RED, ...MOT_AUM, "Outro"] };
const TIPO_ROT: Record<TipoObs, string> = { reducao: "Redução", aumento: "Aumento", neutra: "Neutra" };
const TIPO_COR: Record<TipoObs, string> = {
  reducao: "bg-red-50 text-red-700 border-red-200",
  aumento: "bg-emerald-50 text-emerald-700 border-emerald-200",
  neutra: "bg-gray-100 text-gray-600 border-gray-200",
};
const OBS_KEY = "/api/dashboard2/variacao-obs";
const invalidarObs = () => queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0] || "").startsWith(OBS_KEY) });
const ultimoDia = (ym: string) => { const [y, m] = ym.split("-").map(Number); return ym + "-" + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0"); };
function rotPeriodo(ini: string | null, fim: string | null) {
  if (ini && fim && ini.slice(8) === "01" && ini.slice(0, 7) === fim.slice(0, 7) && fim === ultimoDia(fim.slice(0, 7))) return rotMes(ini.slice(0, 7));
  if (ini && fim) return ddmmaa(ini) + " a " + ddmmaa(fim);
  return ddmmaa(ini || fim || "");
}
// Postgres devolve "2026-12-10 15:56:15.68+00"; o Safari (iPhone) nao entende sem o "T" e o ":00".
const dataHora = (s: string) => new Date(String(s).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
function erroMsg(e: any) {
  const m = String((e && e.message) || e); const i = m.indexOf("{");
  if (i >= 0) { try { const j = JSON.parse(m.slice(i)); return j.error || j.message || m; } catch { /* texto puro */ } }
  return m;
}
const tituloObs = (o?: ObsResumo) => !o ? "Incluir observação"
  : o.n + (o.n > 1 ? " observações" : " observação") + ". Última: " + TIPO_ROT[o.tipo] + " · " + o.motivo
    + (o.texto ? " — " + o.texto.slice(0, 140) : "")
    + (o.acao || o.acao_data ? "\nPróxima ação" + (o.acao_data ? " (" + ddmmaa(o.acao_data) + ")" : "") + ": " + (o.acao || "-") : "")
    + "\n(" + o.autor_nome + ", " + dataHora(o.created_at) + ")";
const hojeBrt = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

function ObsBtn({ n, title, onClick, acaoData }: { n: number; title: string; onClick: () => void; acaoData?: string | null }) {
  const vencida = !!acaoData && acaoData < hojeBrt();
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
    <button type="button" title={title} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={n ? "inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 hover:bg-amber-200"
        : "inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full text-gray-300 hover:text-indigo-600 hover:bg-indigo-50"}>
      <i className={(n ? "fas" : "far") + " fa-comment"} />{n ? <span className="tabular-nums">{n}</span> : <span className="leading-none">+</span>}
    </button>
    {acaoData && <span title={(vencida ? "Ação vencida em " : "Próxima ação em ") + ddmmaa(acaoData)}
      className={"text-[10px] tabular-nums " + (vencida ? "text-red-600 font-semibold" : "text-indigo-600")}><i className="far fa-calendar" /> {ddmm(acaoData)}</span>}
    </span>
  );
}

type Alvo = { tipo: "cliente" | "rede"; id: string; nome: string };
function ObsPanel({ alvo, perIni, perFim, onClose }: { alvo: Alvo; perIni: string; perFim: string; onClose: () => void }) {
  const key = OBS_KEY + "?tipo=" + alvo.tipo + "&id=" + encodeURIComponent(alvo.id);
  const { data, isLoading } = useQuery<{ itens: Obs[] }>({ queryKey: [key] });
  const vazio = { tipo: "reducao" as TipoObs, motivo: "", ini: perIni, fim: perFim, texto: "", acao: "", acaoData: "" };
  const [f, setF] = useState(vazio);
  const [editId, setEditId] = useState<number | null>(null);
  const [apagarId, setApagarId] = useState<number | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  function limpar() { setF(vazio); setEditId(null); setErro(""); }
  async function salvar() {
    if (!f.motivo) { setErro("Escolha o motivo."); return; }
    setSalvando(true); setErro("");
    try {
      const body = { alvoTipo: alvo.tipo, alvoId: alvo.id, tipo: f.tipo, motivo: f.motivo, periodoIni: f.ini, periodoFim: f.fim, texto: f.texto, acao: f.acao, acaoData: f.acaoData };
      if (editId) await apiRequest("PUT", OBS_KEY + "/" + editId, body);
      else await apiRequest("POST", OBS_KEY, body);
      limpar();
      await invalidarObs();
    } catch (e) { setErro(erroMsg(e)); } finally { setSalvando(false); }
  }
  async function apagar(id: number) {
    try {
      await apiRequest("DELETE", OBS_KEY + "/" + id);
      setApagarId(null);
      if (editId === id) limpar();
      await invalidarObs();
    } catch (e) { setErro(erroMsg(e)); }
  }
  function editar(o: Obs) {
    setEditId(o.id); setApagarId(null); setErro("");
    setF({ tipo: o.tipo, motivo: o.motivo, ini: o.periodo_ini || "", fim: o.periodo_fim || "", texto: o.texto || "", acao: o.acao || "", acaoData: o.acao_data || "" });
  }
  const itens = (data && data.itens) || [];
  const opMotivos = MOTIVOS[f.tipo].includes(f.motivo) || !f.motivo ? MOTIVOS[f.tipo] : [f.motivo, ...MOTIVOS[f.tipo]];
  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/20" />
      <aside className="relative h-full w-full max-w-md bg-white shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()} data-testid="painel-obs">
        <header className="px-4 py-3 border-b border-gray-200 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] uppercase tracking-wide text-gray-500">Observações · {alvo.tipo === "rede" ? "Rede" : "Cliente"}</div>
            <div className="font-semibold text-gray-900 truncate" title={alvo.nome}>{alvo.nome}</div>
            {alvo.tipo === "rede" && <div className="text-[11px] text-gray-500">Mostra as observações da rede e as de cada loja dela.</div>}
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-700 text-2xl leading-none" aria-label="Fechar">×</button>
        </header>
        <div className="p-4 border-b border-gray-200 bg-gray-50 space-y-2.5">
          {editId && <div className="text-xs text-indigo-700">Editando observação · <button type="button" className="underline" onClick={limpar}>cancelar</button></div>}
          <div className="flex gap-1.5">
            {(["reducao", "aumento", "neutra"] as TipoObs[]).map((t) => (
              <button key={t} type="button" onClick={() => setF((s) => ({ ...s, tipo: t, motivo: MOTIVOS[t].includes(s.motivo) ? s.motivo : "" }))}
                className={"flex-1 text-xs py-1.5 rounded-md border " + (f.tipo === t ? TIPO_COR[t] + " font-semibold" : "bg-white text-gray-500 border-gray-200 hover:bg-gray-100")}>
                {TIPO_ROT[t]}
              </button>
            ))}
          </div>
          <select value={f.motivo} onChange={(e) => setF((s) => ({ ...s, motivo: e.target.value }))} className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5 bg-white">
            <option value="">Motivo...</option>
            {opMotivos.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
            <span>Período de referência</span>
            <input type="date" value={f.ini} onChange={(e) => setF((s) => ({ ...s, ini: e.target.value }))} className="border border-gray-300 rounded-md px-1.5 py-1 text-xs bg-white" />
            <span>a</span>
            <input type="date" value={f.fim} onChange={(e) => setF((s) => ({ ...s, fim: e.target.value }))} className="border border-gray-300 rounded-md px-1.5 py-1 text-xs bg-white" />
          </div>
          <textarea value={f.texto} onChange={(e) => setF((s) => ({ ...s, texto: e.target.value }))} rows={3} maxLength={2000}
            placeholder="Motivo em detalhe (opcional): o que o cliente informou..."
            className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5 bg-white" />
          <div className="rounded-md border border-indigo-100 bg-white p-2 space-y-1.5">
            <div className="text-[11px] font-semibold text-indigo-700">Próxima ação no cliente</div>
            <input type="text" value={f.acao} onChange={(e) => setF((s) => ({ ...s, acao: e.target.value }))} maxLength={500}
              placeholder="Ex.: degustação na loja, retornar com nova proprietária..." className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5" />
            <div className="flex items-center gap-2 text-xs text-gray-600">
              <span>Data da ação</span>
              <input type="date" value={f.acaoData} onChange={(e) => setF((s) => ({ ...s, acaoData: e.target.value }))} className="border border-gray-300 rounded-md px-1.5 py-1 text-xs bg-white" />
              {f.acaoData && <button type="button" className="text-gray-400 hover:text-red-500" onClick={() => setF((s) => ({ ...s, acaoData: "" }))} aria-label="Limpar data">×</button>}
            </div>
          </div>
          {erro && <div className="text-xs text-red-600">{erro}</div>}
          <div className="flex justify-end">
            <button type="button" disabled={salvando} onClick={salvar} className="text-sm px-3 py-1.5 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {salvando ? "Salvando..." : editId ? "Salvar alteração" : "Incluir observação"}
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          {isLoading && <div className="text-sm text-gray-500">Carregando...</div>}
          {!isLoading && itens.length === 0 && <div className="text-sm text-gray-500">Nenhuma observação ainda.</div>}
          {itens.map((o) => (
            <div key={o.id} className={"border rounded-lg p-3 " + (editId === o.id ? "border-indigo-300 bg-indigo-50/40" : "border-gray-200")}>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className={"px-1.5 py-0.5 rounded border " + TIPO_COR[o.tipo]}>{TIPO_ROT[o.tipo]}</span>
                <span className="font-semibold text-gray-800">{o.motivo}</span>
                {(o.periodo_ini || o.periodo_fim) && <span className="text-gray-500">· {rotPeriodo(o.periodo_ini, o.periodo_fim)}</span>}
              </div>
              {alvo.tipo === "rede" && <div className="text-[11px] mt-1 text-indigo-700">{o.alvo_tipo === "rede" ? "Rede (geral)" : "Loja: " + (o.loja || o.alvo_id)}</div>}
              {o.texto && <div className="text-sm text-gray-700 mt-1.5 whitespace-pre-wrap break-words">{o.texto}</div>}
              {(o.acao || o.acao_data) && (
                <div className={"text-xs mt-1.5 px-2 py-1 rounded border " + (o.acao_data && o.acao_data < hojeBrt() ? "border-red-200 bg-red-50 text-red-800" : "border-indigo-100 bg-indigo-50 text-indigo-800")}>
                  <i className="fas fa-arrow-right mr-1" /><span className="font-semibold">Ação{o.acao_data ? " até " + ddmmaa(o.acao_data) : ""}:</span> {o.acao || "-"}
                </div>
              )}
              <div className="flex items-center gap-2 mt-2 text-[11px] text-gray-400">
                <span>{o.autor_nome} · {dataHora(o.created_at)}{o.updated_at ? " (editada)" : ""}{o.origem ? <span className="ml-1 px-1 rounded bg-gray-100 text-gray-500" title={o.origem}>importada</span> : null}</span>
                {o.meu && (
                  <span className="ml-auto flex gap-2">
                    {apagarId === o.id
                      ? <><span className="text-red-600">Apagar?</span><button type="button" className="text-red-600 font-semibold" onClick={() => apagar(o.id)}>Sim</button><button type="button" onClick={() => setApagarId(null)}>Não</button></>
                      : <><button type="button" className="hover:text-indigo-600" onClick={() => editar(o)}>Editar</button><button type="button" className="hover:text-red-600" onClick={() => setApagarId(o.id)}>Apagar</button></>}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

export default function ClientesAtivos() {
  const [de, setDe] = useState("");
  const [para, setPara] = useState("");
  const qs = de || para ? "?de=" + encodeURIComponent(de) + "&para=" + encodeURIComponent(para) : "";
  const { data, isLoading } = useQuery<Resp>({ queryKey: ["/api/dashboard2/clientes-ativos" + qs] });
  const colMeses: string[] = (data && data.colMeses) || [];
  const per = data && data.periodo;
  const fator = useMemo(() => fatorProjecao(per), [per]);
  const projetando = fator > 1;
  const rows: RowX[] = useMemo(() => ((data && data.rows) || []).map((r) => derivar(r, fator)), [data, fator]);
  /** Quantos dias já correram e quantos tem o mês — para a tela explicar a projeção. */
  const diasProj = useMemo(() => {
    if (!projetando || !per) return null;
    const fim = String(per.fim);
    return { corridos: Number(fim.slice(8, 10)) - Number(String(per.inicio).slice(8, 10)) + 1,
             doMes: new Date(Number(fim.slice(0, 4)), Number(fim.slice(5, 7)), 0).getDate() };
  }, [projetando, per]);
  const [lM0, lM1, lM2] = [0, 1, 2].map((i) => rotMes(colMeses[i] || ""));
  const lM3 = !per ? "" : per.filtrado ? ddmm(per.inicio) + " a " + ddmm(per.fim) : rotMes(per.inicio.slice(0, 7)) + " (atual)";
  const lAno = !per ? "" : per.filtrado ? ddmmaa(per.anoInicio) + " a " + ddmmaa(per.anoFim) : rotMes(per.anoInicio.slice(0, 7));

  const [fVend, setFVend] = useState<string[]>([]);
  const [fPer, setFPer] = useState<string[]>([]);
  const [fMun, setFMun] = useState<string[]>([]);
  const [qCli, setQCli] = useState("");
  const [qRede, setQRede] = useState("");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const { data: obsResumo } = useQuery<{ itens: ObsResumo[] }>({ queryKey: [OBS_KEY + "/resumo"] });
  const obsMap = useMemo(() => {
    const m: Record<string, ObsResumo> = {};
    for (const i of (obsResumo && obsResumo.itens) || []) m[i.alvo_tipo + ":" + i.alvo_id] = i;
    return m;
  }, [obsResumo]);
  const [obsAlvo, setObsAlvo] = useState<Alvo | null>(null);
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

  const colCount = 15;

  /** O miolo clicável do SortableTh, para um <th> que também leva o "i". */
  function SortBtn({ label, colKey }: { label: string; colKey: string }) {
    const ativo = sortKey === colKey;
    return (
      <button type="button" onClick={() => toggleSort(colKey)} title="Ordenar A-Z"
        className="inline-flex items-center justify-center gap-1 cursor-pointer select-none align-middle">
        <span>{label}</span>
        <span className={ativo ? "" : "opacity-40"}>{ativo ? (sortDir === "asc" ? "▲" : "▼") : "⇅"}</span>
      </button>
    );
  }

  // Somatorio do grupo (rede ou "sem rede"). Meses e Jan->hoje sao somas simples; as
  // variacoes % NAO se somam -- sao recalculadas a partir dos totais e ficam "-" sem base.
  function totaisDoGrupo(lista: RowX[]) {
    const m = [0, 0, 0, 0, 0]; let periodo = 0;
    for (const r of lista) {
      m[0] += r.m0; m[1] += r.m1; m[2] += r.m2; m[3] += r.m3; m[4] += r.ano;
      for (const v of r.serie || []) periodo += Number(v) || 0;
    }
    const [m0, m1, m2, m3, ano] = m.map((v) => Math.round(v * 100) / 100);
    return { m0, m1, m2, m3, ano, periodo: Math.round(periodo * 100) / 100, ...comparar(m0, m1, m2, m3, ano, fator) };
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
        <td className="px-1 py-1 text-center">{tom === "rede" && (() => {
          const own = obsMap["rede:" + chave];
          const lojas = lista.reduce((s, r) => s + ((obsMap["cliente:" + r.id] && obsMap["cliente:" + r.id].n) || 0), 0);
          const tit = (own ? tituloObs(own) : "Incluir observação da rede") + (lojas ? "\n+ " + lojas + (lojas > 1 ? " observações" : " observação") + " das lojas" : "");
          return <ObsBtn n={((own && own.n) || 0) + lojas} title={tit} acaoData={own && own.acao_data} onClick={() => setObsAlvo({ tipo: "rede", id: chave, nome: titulo.replace(/^Rede: /, "") })} />;
        })()}</td>
        <td className="px-2 py-1 text-center text-gray-400">-</td>
        <td className={c + texto}>{val(t.m0)}</td>
        <td className={c + texto}>{val(t.m1)}</td>
        <td className={c + texto}>{val(t.m2)}</td>
        <td className={c + texto + " italic" + CEL_AZUL + SEP_AZUL}>{val(t.media)}</td>
        <td className={c + texto + " bg-sky-100/80"} data-testid={"grupo-atual-" + chave}>
          {val(t.m3)}
          {projetando && t.proj > 0 && <div className="text-[10px] font-normal text-sky-700">proj. {val(t.proj)}</div>}
        </td>
        <td className={c + corDe(t.dMedRs) + CEL_AZUL}>{fmtRs(t.dMedRs)}</td>
        <td className={c + corDe(t.dMedPct) + CEL_AZUL}>{fmtPct(t.dMedPct)}</td>
        <td className={c + texto + CEL_AMBAR + SEP_AMBAR}>{val(t.ano)}</td>
        <td className={c + corDe(t.dAnoRs) + CEL_AMBAR}>{fmtRs(t.dAnoRs)}</td>
        <td className={c + corDe(t.dAnoPct) + CEL_AMBAR}>{fmtPct(t.dAnoPct)}</td>
        <td className={"px-2 py-1 text-right font-medium whitespace-nowrap " + texto + SEP_CINZA} data-testid={"grupo-periodo-" + chave}>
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
        <td className="px-1 py-1 text-center">
          <ObsBtn n={(obsMap["cliente:" + r.id] && obsMap["cliente:" + r.id].n) || 0} title={tituloObs(obsMap["cliente:" + r.id])} acaoData={obsMap["cliente:" + r.id] && obsMap["cliente:" + r.id].acao_data}
            onClick={() => setObsAlvo({ tipo: "cliente", id: r.id, nome: r.nome })} />
        </td>
        <td className={c + "text-gray-700"}>{r.periodicidade || "-"}</td>
        <td className={c}>{val(r.m0)}</td>
        <td className={c}>{val(r.m1)}</td>
        <td className={c}>{val(r.m2)}</td>
        <td className={c + "italic text-gray-600" + CEL_AZUL + SEP_AZUL}>{val(r.media)}</td>
        <td className={c + "font-semibold" + CEL_AZUL}>
          {val(r.m3)}
          {/* O número projetado fica à vista: é com ele que a coluna âmbar
              compara, e comparação contra número que não aparece em lugar
              nenhum é pedir para não confiarem nela. */}
          {projetando && r.proj > 0 && <div className="text-[10px] font-normal text-sky-700">proj. {val(r.proj)}</div>}
        </td>
        <td className={c + corDe(r.dMedRs) + CEL_AZUL}>{fmtRs(r.dMedRs)}</td>
        <td className={c + corDe(r.dMedPct) + CEL_AZUL}>{fmtPct(r.dMedPct)}</td>
        <td className={c + "text-gray-600" + CEL_AMBAR + SEP_AMBAR}>{val(r.ano)}</td>
        <td className={c + corDe(r.dAnoRs) + CEL_AMBAR}>{fmtRs(r.dAnoRs)}</td>
        <td className={c + corDe(r.dAnoPct) + CEL_AMBAR}>{fmtPct(r.dAnoPct)}</td>
        <td className={"px-2 py-1 text-center" + SEP_CINZA}><Spark serie={r.serie} /></td>
      </tr>
    );
  }

  const redeKeys = Object.keys(grouped.redes);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-semibold">Variação de Vendas</CardTitle>
        <div className="text-xs text-gray-500 mt-1">
          Consumo (NF-e de venda) do período contra a média ponderada dos 3 meses anteriores (pesos 1-2-3, o mais recente pesa mais) e contra o mesmo período do ano anterior. Período = filtro de datas; sem filtro, o mês vigente até hoje. Minigráfico Jan/26 → hoje. Clique no balão (coluna Obs.) para registrar o motivo da variação, por cliente ou por rede.
          {projetando && diasProj && (
            <>
              {" "}<b className="text-amber-700">
                As colunas âmbar comparam a PROJEÇÃO do mês ({diasProj.corridos} de {diasProj.doMes} dias corridos,
                ritmo aplicado ao mês inteiro) com o ano anterior
              </b>, porque mês pela metade contra mês fechado só diria que o mês ainda não acabou.
              As colunas azuis seguem no valor real até hoje.
            </>
          )}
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
                <th className="px-1 py-2 text-center text-gray-500 font-medium whitespace-nowrap">Obs.<Info t={INFO_OBS} /></th>
                <SortableTh label="Periodicidade" colKey="periodicidade" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM0 + " R$"} colKey="m0" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM1 + " R$"} colKey="m1" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label={lM2 + " R$"} colKey="m2" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className="px-2 py-2 text-center" />
                <SortableTh label="Média pond. 3m R$" colKey="media" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className={"px-2 py-2 text-center" + CAB_AZUL} />
                <SortableTh label={lM3 + " R$"} colKey="m3" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className={"px-2 py-2 text-center" + CAB_AZUL_MEIO} />
                <SortableTh label="Dif. R$ x média" colKey="dMedRs" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className={"px-2 py-2 text-center" + CAB_AZUL_MEIO} />
                <SortableTh label="Dif. % x média" colKey="dMedPct" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className={"px-2 py-2 text-center" + CAB_AZUL_MEIO} />
                <SortableTh label={lAno + " R$"} colKey="ano" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="center" className={"px-2 py-2 text-center" + CAB_AMBAR} />
                <th className={"px-2 py-2 text-center font-medium whitespace-nowrap" + CAB_AMBAR_MEIO}>
                  <SortBtn label={"Dif. R$ x ano ant." + (projetando ? " (proj.)" : "")} colKey="dAnoRs" />
                  {projetando && <Info t={INFO_PROJ} />}
                </th>
                <th className={"px-2 py-2 text-center font-medium whitespace-nowrap" + CAB_AMBAR_MEIO}>
                  <SortBtn label={"Dif. % x ano ant." + (projetando ? " (proj.)" : "")} colKey="dAnoPct" />
                  {projetando && <Info t={INFO_PROJ} />}
                </th>
                <th className={"px-2 py-2 text-center text-gray-500 font-medium whitespace-nowrap" + SEP_CINZA}>Jan/26 → hoje<Info t={INFO_SPARK} /></th>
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
      {obsAlvo && <ObsPanel key={obsAlvo.tipo + ":" + obsAlvo.id} alvo={obsAlvo} perIni={(per && per.inicio) || ""} perFim={(per && per.fim) || ""} onClose={() => setObsAlvo(null)} />}
    </Card>
  );
}
