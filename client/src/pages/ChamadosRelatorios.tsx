// client/src/pages/ChamadosRelatorios.tsx
// -----------------------------------------------------------------------------
// RELATÓRIOS DE CHAMADOS (07/dez/2026) — submódulo do grupo Chamados (/chamados-relatorios).
// Tabela de todos os chamados do período com filtros de qualquer natureza (tipo, setor,
// destino, status, prioridade, autor, cobrados, em aberto, busca), agrupamento com resumo
// (quantidade, abertos, solucionados, tempos médios de 1ª resposta e de solução, cobranças)
// e exportação para Excel (CSV). Servidor: GET /api/chamados/relatorio?de=&ate=.
// Admin vê todos os chamados; os demais, os que já enxergam na tela de Chamados.
// -----------------------------------------------------------------------------
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import BackToDashboardButton from "@/components/BackToDashboardButton";

type Linha = {
  id: string; numero: number; codigo: string; tipo: string; assunto: string; autorId: string; autorNome: string;
  destinoKey: string; destinoNome: string; setor: string; prioridade: string; status: string;
  criadoEm: string; recebidoEm: string | null; primeiraRespostaEm: string | null; respondidoEm: string | null;
  solucionadoEm: string | null; canceladoEm: string | null; reabertoEm: string | null; ultimaAtividadeEm: string | null;
  cobrancas: number; mensagens: number; anexos: number; consultas: number;
  // valores do pedido vinculado (Viagem / Reembolso / Degustação) — repetidos em cada etapa do mesmo pedido
  pedidoKey: string | null; pedido: string | null; cliente: string;
  valorSolicitado: number | null; valorAprovado: number | null; valorPago: number | null; custoTotal: number | null;
  pagoEm: string | null; situacaoPedido: string | null;
};
type Resp = { admin: boolean; linhas: Linha[]; destinos: { key: string; nome: string; setor: string }[] };

const STATUS: Record<string, string> = {
  novo: "Novo", em_atendimento: "Em atendimento", respondido: "Respondido", reaberto: "Reaberto", solucionado: "Solucionado", cancelado: "Cancelado",
};
const STATUS_CLS: Record<string, string> = {
  novo: "bg-orange-100 text-orange-800", em_atendimento: "bg-blue-100 text-blue-800", respondido: "bg-green-100 text-green-800",
  reaberto: "bg-amber-100 text-amber-900", solucionado: "bg-gray-200 text-gray-800", cancelado: "bg-red-100 text-red-800",
};
const ABERTOS = ["novo", "em_atendimento", "respondido", "reaberto"];
const TIPOS = ["Chamado", "Viagem", "Reembolso", "Degustação"];
const PRIORIDADES = ["Baixa", "Normal", "Urgente"];
const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const TZ = "America/Sao_Paulo";

const hoje = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const somaDias = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ms = (v: string | null) => (v ? new Date(v).getTime() : NaN);
const dataHora = (v: string | null) => (v ? new Date(v).toLocaleString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const diaBR = (v: string) => new Date(v).toLocaleDateString("en-CA", { timeZone: TZ });
const mesBR = (v: string) => diaBR(v).slice(0, 7);
const diaSemana = (v: string) => DIAS[new Date(diaBR(v) + "T12:00:00Z").getUTCDay()];
// duração em horas -> "45min", "3h 20min", "2d 4h"
function dur(h: number | null | undefined): string {
  if (h == null || !isFinite(h) || h < 0) return "";
  const m = Math.round(h * 60);
  if (m < 60) return `${m}min`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}min` : ""}`;
  const d = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60);
  return `${d}d${hh ? ` ${hh}h` : ""}`;
}
const horasEntre = (a: string | null, b: string | null) => { const x = ms(a), y = ms(b); return isFinite(x) && isFinite(y) ? (y - x) / 3600000 : null; };
const tResposta = (l: Linha) => horasEntre(l.criadoEm, l.primeiraRespostaEm || l.respondidoEm);
const tSolucao = (l: Linha) => (l.status === "solucionado" ? horasEntre(l.criadoEm, l.solucionadoEm) : null);
const idade = (l: Linha) => (ABERTOS.includes(l.status) ? horasEntre(l.criadoEm, new Date().toISOString()) : null);
const BRL = (v: number | null | undefined) => (v == null ? "" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const num2 = (v: number | null | undefined) => (v == null ? "" : v.toFixed(2).replace(".", ","));
// Soma de valores contando cada pedido UMA vez (um pedido tem várias etapas/chamados)
function somaPedidos(ls: Linha[], campo: "valorPago" | "custoTotal" | "valorAprovado" | "valorSolicitado"): number {
  const vistos = new Set<string>(); let t = 0;
  for (const l of ls) { if (!l.pedidoKey || vistos.has(l.pedidoKey)) continue; vistos.add(l.pedidoKey); t += Number(l[campo] || 0); }
  return t;
}
const media = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null && isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

const PERIODOS: [string, string, () => [string, string]][] = [
  ["hoje", "Hoje", () => [hoje(), hoje()]],
  ["7d", "Últimos 7 dias", () => [somaDias(hoje(), -6), hoje()]],
  ["30d", "Últimos 30 dias", () => [somaDias(hoje(), -29), hoje()]],
  ["mes", "Este mês", () => [hoje().slice(0, 8) + "01", hoje()]],
  ["mesant", "Mês passado", () => { const ini = somaDias(hoje().slice(0, 8) + "01", -1).slice(0, 8) + "01"; return [ini, somaDias(hoje().slice(0, 8) + "01", -1)]; }],
  ["90d", "Últimos 90 dias", () => [somaDias(hoje(), -89), hoje()]],
  ["ano", "Este ano", () => [hoje().slice(0, 4) + "-01-01", hoje()]],
  ["tudo", "Tudo", () => ["2000-01-01", hoje()]],
];

type Agrup = "nenhum" | "destino" | "setor" | "status" | "tipo" | "autor" | "cliente" | "pedido" | "prioridade" | "mes" | "dia" | "semana";
const AGRUPS: [Agrup, string][] = [
  ["nenhum", "Sem agrupamento"], ["destino", "Destino (responsável)"], ["setor", "Setor"], ["status", "Status"], ["tipo", "Tipo"],
  ["autor", "Quem abriu"], ["cliente", "Cliente / Favorecido"], ["pedido", "Pedido (VG/RB/DG)"], ["prioridade", "Prioridade"], ["mes", "Mês"], ["dia", "Dia"], ["semana", "Dia da semana"],
];
const chaveGrupo = (l: Linha, g: Agrup) =>
  g === "destino" ? l.destinoNome : g === "setor" ? (l.setor || "—") : g === "status" ? (STATUS[l.status] || l.status) : g === "tipo" ? l.tipo
    : g === "autor" ? l.autorNome : g === "cliente" ? (l.cliente || "— (chamado comum)") : g === "pedido" ? (l.pedido || "— (chamado comum)") : g === "prioridade" ? l.prioridade : g === "mes" ? mesBR(l.criadoEm) : g === "dia" ? diaBR(l.criadoEm) : g === "semana" ? diaSemana(l.criadoEm) : "";

type Col = { k: string; label: string; v: (l: Linha) => string | number; num?: boolean; sort?: (l: Linha) => number | string };
const COLS: Col[] = [
  { k: "codigo", label: "Nº", v: (l) => l.codigo, sort: (l) => l.numero },
  { k: "criado", label: "Aberto em", v: (l) => dataHora(l.criadoEm), sort: (l) => ms(l.criadoEm) },
  { k: "tipo", label: "Tipo", v: (l) => l.tipo },
  { k: "assunto", label: "Assunto", v: (l) => l.assunto },
  { k: "autor", label: "Aberto por", v: (l) => l.autorNome },
  { k: "destino", label: "Destino", v: (l) => l.destinoNome },
  { k: "setor", label: "Setor", v: (l) => l.setor },
  { k: "pedido", label: "Pedido", v: (l) => l.pedido || "" },
  { k: "cliente", label: "Cliente / Favorecido", v: (l) => l.cliente },
  { k: "solicitado", label: "Solicitado", v: (l) => BRL(l.valorSolicitado), num: true, sort: (l) => l.valorSolicitado ?? -1 },
  { k: "aprovado", label: "Aprovado", v: (l) => BRL(l.valorAprovado), num: true, sort: (l) => l.valorAprovado ?? -1 },
  { k: "pago", label: "Pago", v: (l) => BRL(l.valorPago), num: true, sort: (l) => l.valorPago ?? -1 },
  { k: "custo", label: "Custo total", v: (l) => BRL(l.custoTotal), num: true, sort: (l) => l.custoTotal ?? -1 },
  { k: "prioridade", label: "Prioridade", v: (l) => l.prioridade },
  { k: "status", label: "Status", v: (l) => STATUS[l.status] || l.status },
  { k: "resposta", label: "1ª resposta em", v: (l) => dur(tResposta(l)), num: true, sort: (l) => tResposta(l) ?? Infinity },
  { k: "solucao", label: "Solução em", v: (l) => dur(tSolucao(l)), num: true, sort: (l) => tSolucao(l) ?? Infinity },
  { k: "idade", label: "Aberto há", v: (l) => dur(idade(l)), num: true, sort: (l) => idade(l) ?? -1 },
  { k: "cobrancas", label: "Cobranças", v: (l) => l.cobrancas || "", num: true, sort: (l) => l.cobrancas },
  { k: "mensagens", label: "Msgs", v: (l) => l.mensagens, num: true, sort: (l) => l.mensagens },
  { k: "anexos", label: "Anexos", v: (l) => l.anexos || "", num: true, sort: (l) => l.anexos },
  { k: "ultima", label: "Última atividade", v: (l) => dataHora(l.ultimaAtividadeEm), sort: (l) => ms(l.ultimaAtividadeEm) },
];

function baixarCsv(nome: string, cab: string[], linhas: (string | number)[][]) {
  const esc = (x: any) => { const t = String(x ?? ""); return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = "﻿" + [cab, ...linhas].map((r) => r.map(esc).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function Multi({ rotulo, opcoes, sel, setSel }: { rotulo: string; opcoes: [string, string][]; sel: string[]; setSel: (v: string[]) => void }) {
  const [aberto, setAberto] = useState(false);
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setAberto(false); }}>
      <button type="button" onClick={() => setAberto((v) => !v)} aria-expanded={aberto}
        className={`h-9 px-3 border rounded-lg bg-white text-sm whitespace-nowrap ${sel.length ? "border-green-700 text-green-800 font-semibold" : "text-gray-700"}`}>
        {rotulo}: {sel.length === 0 ? "todos" : sel.length === 1 ? (opcoes.find((o) => o[0] === sel[0])?.[1] || sel[0]) : `${sel.length}`} ▾
      </button>
      {aberto && (
        <div className="absolute z-30 mt-1 min-w-[220px] max-h-[320px] overflow-y-auto bg-white border rounded-lg shadow-lg p-2 flex flex-col" tabIndex={-1}>
          {opcoes.map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-50 cursor-pointer text-sm">
              <input type="checkbox" className="w-4 h-4" checked={sel.includes(k)} onChange={(e) => setSel(e.target.checked ? [...sel, k] : sel.filter((x) => x !== k))} />{l}
            </label>
          ))}
          <button type="button" className="text-xs text-gray-600 underline mt-1 self-start px-2" onClick={() => setSel([])}>Limpar</button>
        </div>
      )}
    </div>
  );
}

export default function ChamadosRelatorios() {
  const [periodo, setPeriodo] = useState("mes");
  const [de, setDe] = useState(() => PERIODOS[3][2]()[0]);
  const [ate, setAte] = useState(() => PERIODOS[3][2]()[1]);
  const [tipos, setTipos] = useState<string[]>([]);
  const [setores, setSetores] = useState<string[]>([]);
  const [destinosSel, setDestinosSel] = useState<string[]>([]);
  const [statusSel, setStatusSel] = useState<string[]>([]);
  const [prios, setPrios] = useState<string[]>([]);
  const [autores, setAutores] = useState<string[]>([]);
  const [soAbertos, setSoAbertos] = useState(false);
  const [soCobrados, setSoCobrados] = useState(false);
  const [busca, setBusca] = useState("");
  const [agrup, setAgrup] = useState<Agrup>("destino");
  const [ordem, setOrdem] = useState<{ k: string; asc: boolean }>({ k: "codigo", asc: false });

  const q = useQuery<Resp>({
    queryKey: ["/api/chamados/relatorio", de, ate],
    queryFn: async () => {
      const r = await fetch(`/api/chamados/relatorio?de=${de}&ate=${ate}`, { credentials: "include" });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.message || `Erro ${r.status}`);
      return j;
    },
  });
  const todas = q.data?.linhas || [];

  const aplicarPeriodo = (k: string) => {
    setPeriodo(k);
    const p = PERIODOS.find((x) => x[0] === k);
    if (p) { const [a, b] = p[2](); setDe(a); setAte(b); }
  };

  const opcoesSetor = useMemo(() => Array.from(new Set(todas.map((l) => l.setor || "—"))).sort().map((s) => [s, s] as [string, string]), [todas]);
  const opcoesDestino = useMemo(() => Array.from(new Map(todas.map((l) => [l.destinoKey, l.destinoNome])).entries()).sort((a, b) => a[1].localeCompare(b[1])) as [string, string][], [todas]);
  const opcoesAutor = useMemo(() => Array.from(new Map(todas.map((l) => [l.autorId, l.autorNome])).entries()).sort((a, b) => a[1].localeCompare(b[1])) as [string, string][], [todas]);

  const qb = busca.trim().toLowerCase();
  const linhas = useMemo(() => todas.filter((l) =>
    (!tipos.length || tipos.includes(l.tipo)) &&
    (!setores.length || setores.includes(l.setor || "—")) &&
    (!destinosSel.length || destinosSel.includes(l.destinoKey)) &&
    (!statusSel.length || statusSel.includes(l.status)) &&
    (!prios.length || prios.includes(l.prioridade)) &&
    (!autores.length || autores.includes(l.autorId)) &&
    (!soAbertos || ABERTOS.includes(l.status)) &&
    (!soCobrados || l.cobrancas > 0) &&
    (!qb || `${l.codigo} ${l.assunto} ${l.autorNome} ${l.destinoNome} ${l.setor} ${l.pedido || ""} ${l.cliente}`.toLowerCase().includes(qb))
  ), [todas, tipos, setores, destinosSel, statusSel, prios, autores, soAbertos, soCobrados, qb]);

  const ordenadas = useMemo(() => {
    const c = COLS.find((x) => x.k === ordem.k) || COLS[0];
    const f = c.sort || ((l: Linha) => String(c.v(l)).toLowerCase());
    return [...linhas].sort((a, b) => { const x = f(a), y = f(b); const r = x < y ? -1 : x > y ? 1 : 0; return ordem.asc ? r : -r; });
  }, [linhas, ordem]);

  const kpi = useMemo(() => ({
    total: linhas.length,
    abertos: linhas.filter((l) => ABERTOS.includes(l.status)).length,
    solucionados: linhas.filter((l) => l.status === "solucionado").length,
    cancelados: linhas.filter((l) => l.status === "cancelado").length,
    resposta: media(linhas.map(tResposta)),
    solucao: media(linhas.map(tSolucao)),
    cobrados: linhas.filter((l) => l.cobrancas > 0).length,
    semResposta: linhas.filter((l) => ABERTOS.includes(l.status) && !l.primeiraRespostaEm && !l.respondidoEm).length,
    pago: somaPedidos(linhas, "valorPago"), custo: somaPedidos(linhas, "custoTotal"), aprovado: somaPedidos(linhas, "valorAprovado"),
    pedidos: new Set(linhas.map((l) => l.pedidoKey).filter(Boolean)).size,
  }), [linhas]);

  const resumo = useMemo(() => {
    if (agrup === "nenhum") return [];
    const m = new Map<string, Linha[]>();
    for (const l of linhas) { const k = chaveGrupo(l, agrup); m.set(k, [...(m.get(k) || []), l]); }
    const ordemDia = (k: string) => DIAS.indexOf(k);
    return Array.from(m.entries()).map(([k, ls]) => ({
      grupo: k, total: ls.length,
      abertos: ls.filter((l) => ABERTOS.includes(l.status)).length,
      solucionados: ls.filter((l) => l.status === "solucionado").length,
      cancelados: ls.filter((l) => l.status === "cancelado").length,
      resposta: media(ls.map(tResposta)), solucao: media(ls.map(tSolucao)),
      cobrancas: ls.reduce((a, l) => a + l.cobrancas, 0),
      pago: somaPedidos(ls, "valorPago"), custo: somaPedidos(ls, "custoTotal"),
    })).sort((a, b) => agrup === "mes" || agrup === "dia" ? a.grupo.localeCompare(b.grupo) : agrup === "semana" ? ordemDia(a.grupo) - ordemDia(b.grupo) : b.total - a.total);
  }, [linhas, agrup]);

  const filtrosAtivos = tipos.length + setores.length + destinosSel.length + statusSel.length + prios.length + autores.length + (soAbertos ? 1 : 0) + (soCobrados ? 1 : 0) + (qb ? 1 : 0);
  const limpar = () => { setTipos([]); setSetores([]); setDestinosSel([]); setStatusSel([]); setPrios([]); setAutores([]); setSoAbertos(false); setSoCobrados(false); setBusca(""); };
  const sufixo = `${de}_a_${ate}`;
  const exportarTabela = () => baixarCsv(`chamados_${sufixo}.csv`,
    ["Nº", "Aberto em", "Tipo", "Pedido", "Cliente / Favorecido", "Valor solicitado", "Valor aprovado", "Valor pago", "Custo total", "Pago em", "Situação do pedido", "Assunto", "Aberto por", "Destino", "Setor", "Prioridade", "Status", "Recebido em", "1ª resposta em", "Tempo 1ª resposta (h)", "Solucionado em", "Tempo de solução (h)", "Cancelado em", "Cobranças", "Mensagens", "Anexos", "Consultas", "Última atividade"],
    ordenadas.map((l) => [l.codigo, dataHora(l.criadoEm), l.tipo, l.pedido || "", l.cliente, num2(l.valorSolicitado), num2(l.valorAprovado), num2(l.valorPago), num2(l.custoTotal), dataHora(l.pagoEm), l.situacaoPedido || "", l.assunto, l.autorNome, l.destinoNome, l.setor, l.prioridade, STATUS[l.status] || l.status,
      dataHora(l.recebidoEm), dataHora(l.primeiraRespostaEm || l.respondidoEm), tResposta(l)?.toFixed(1).replace(".", ",") ?? "",
      dataHora(l.solucionadoEm), tSolucao(l)?.toFixed(1).replace(".", ",") ?? "", dataHora(l.canceladoEm),
      l.cobrancas, l.mensagens, l.anexos, l.consultas, dataHora(l.ultimaAtividadeEm)]));
  const exportarResumo = () => baixarCsv(`chamados_resumo_${agrup}_${sufixo}.csv`,
    [AGRUPS.find((a) => a[0] === agrup)?.[1] || "Grupo", "Total", "Em aberto", "Solucionados", "Cancelados", "1ª resposta média (h)", "Solução média (h)", "Cobranças", "Valor pago", "Custo total"],
    resumo.map((r) => [r.grupo, r.total, r.abertos, r.solucionados, r.cancelados, r.resposta?.toFixed(1).replace(".", ",") ?? "", r.solucao?.toFixed(1).replace(".", ",") ?? "", r.cobrancas, num2(r.pago), num2(r.custo)]));

  const Kpi = ({ t, v, s, cls = "" }: { t: string; v: string | number; s?: string; cls?: string }) => (
    <div className={`bg-white border rounded-xl px-4 py-3 ${cls}`}>
      <div className="text-[11px] uppercase tracking-wide text-gray-500">{t}</div>
      <div className="text-2xl font-bold tabular-nums text-gray-900">{v}</div>
      {s && <div className="text-xs text-gray-500">{s}</div>}
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-[1600px] mx-auto p-3 sm:p-6 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <a href="/chamados" className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border bg-white text-sm font-semibold">← Voltar para Chamados</a>
            <BackToDashboardButton />
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Relatórios de Chamados</h1>
              <p className="text-sm text-gray-500">{q.data?.admin ? "Todos os chamados" : "Os chamados que você acompanha"} · filtre, agrupe e exporte para Excel</p>
            </div>
          </div>
          <div className="flex gap-2">
            {agrup !== "nenhum" && <button type="button" onClick={exportarResumo} disabled={!resumo.length} className="h-10 px-4 rounded-lg border bg-white text-sm font-semibold disabled:opacity-50" data-testid="exportar-resumo">Exportar resumo</button>}
            <button type="button" onClick={exportarTabela} disabled={!ordenadas.length} className="h-10 px-4 rounded-lg bg-green-700 hover:bg-green-800 text-white text-sm font-semibold disabled:opacity-50" data-testid="exportar-tabela">Exportar tabela (Excel)</button>
          </div>
        </div>

        {/* Filtros */}
        <div className="bg-white border rounded-xl p-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <select value={periodo} onChange={(e) => aplicarPeriodo(e.target.value)} className="h-9 px-2 border rounded-lg bg-white" data-testid="rel-periodo">
              {PERIODOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              <option value="custom">Personalizado</option>
            </select>
            <label className="flex items-center gap-1 text-gray-600">De<input type="date" value={de} max={ate} onChange={(e) => { setDe(e.target.value); setPeriodo("custom"); }} className="h-9 px-2 border rounded-lg bg-white" /></label>
            <label className="flex items-center gap-1 text-gray-600">até<input type="date" value={ate} min={de} onChange={(e) => { setAte(e.target.value); setPeriodo("custom"); }} className="h-9 px-2 border rounded-lg bg-white" /></label>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nº, assunto, pessoa…" className="h-9 px-3 border rounded-lg min-w-[220px] flex-1" data-testid="rel-busca" />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Multi rotulo="Tipo" opcoes={TIPOS.map((t) => [t, t])} sel={tipos} setSel={setTipos} />
            <Multi rotulo="Setor" opcoes={opcoesSetor} sel={setores} setSel={setSetores} />
            <Multi rotulo="Destino" opcoes={opcoesDestino} sel={destinosSel} setSel={setDestinosSel} />
            <Multi rotulo="Status" opcoes={Object.entries(STATUS)} sel={statusSel} setSel={setStatusSel} />
            <Multi rotulo="Prioridade" opcoes={PRIORIDADES.map((p) => [p, p])} sel={prios} setSel={setPrios} />
            <Multi rotulo="Aberto por" opcoes={opcoesAutor} sel={autores} setSel={setAutores} />
            <label className={`h-9 px-2.5 border rounded-lg flex items-center gap-1.5 cursor-pointer ${soAbertos ? "border-green-700 text-green-800 font-semibold" : "bg-white text-gray-700"}`}>
              <input type="checkbox" className="w-4 h-4" checked={soAbertos} onChange={(e) => setSoAbertos(e.target.checked)} />Só em aberto
            </label>
            <label className={`h-9 px-2.5 border rounded-lg flex items-center gap-1.5 cursor-pointer ${soCobrados ? "border-green-700 text-green-800 font-semibold" : "bg-white text-gray-700"}`}>
              <input type="checkbox" className="w-4 h-4" checked={soCobrados} onChange={(e) => setSoCobrados(e.target.checked)} />Só cobrados
            </label>
            <button type="button" onClick={limpar} disabled={!filtrosAtivos}
              className={`h-9 px-2.5 rounded-lg border text-sm ${filtrosAtivos ? "border-red-300 text-red-700 bg-red-50 font-semibold" : "text-gray-400 bg-white"}`}>✕ Limpar filtros</button>
          </div>
        </div>

        {q.isLoading && <div className="p-6 text-center text-gray-500">Carregando…</div>}
        {q.error && <div className="p-4 rounded-lg bg-red-50 text-red-800 text-sm">Não foi possível carregar: {(q.error as Error).message}</div>}

        {q.data && (<>
          {/* Indicadores */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            <Kpi t="Chamados" v={kpi.total} />
            <Kpi t="Em aberto" v={kpi.abertos} s={kpi.semResposta ? `${kpi.semResposta} sem resposta` : undefined} cls={kpi.abertos ? "border-orange-300" : ""} />
            <Kpi t="Solucionados" v={kpi.solucionados} s={kpi.total ? `${Math.round((kpi.solucionados / kpi.total) * 100)}%` : undefined} />
            <Kpi t="Cancelados" v={kpi.cancelados} />
            <Kpi t="1ª resposta (média)" v={dur(kpi.resposta) || "—"} />
            <Kpi t="Solução (média)" v={dur(kpi.solucao) || "—"} />
            <Kpi t="Cobrados" v={kpi.cobrados} cls={kpi.cobrados ? "border-red-300" : ""} />
            <Kpi t="Período" v={`${de.split("-").reverse().slice(0, 2).join("/")}–${ate.split("-").reverse().slice(0, 2).join("/")}`} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Kpi t="Valor pago" v={BRL(kpi.pago)} s={`${kpi.pedidos} pedido${kpi.pedidos === 1 ? "" : "s"} (viagens, reembolsos, degustações) · cada pedido contado uma vez`} cls="border-green-300" />
            <Kpi t="Custo total" v={BRL(kpi.custo)} s="viagens pelo custo real após a prestação de contas · degustações pelas amostras" />
            <Kpi t="Aprovado" v={BRL(kpi.aprovado)} s="aprovado em viagens e reembolsos (pago ou não)" />
          </div>

          {/* Resumo agrupado */}
          <div className="bg-white border rounded-xl">
            <div className="px-4 py-2 border-b flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">Resumo por</span>
              <select value={agrup} onChange={(e) => setAgrup(e.target.value as Agrup)} className="h-9 px-2 border rounded-lg bg-white" data-testid="rel-agrupar">
                {AGRUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            {agrup !== "nenhum" && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500 border-b bg-gray-50">
                    <th className="text-left p-2.5">{AGRUPS.find((a) => a[0] === agrup)?.[1]}</th><th className="text-right p-2.5">Total</th><th className="text-right p-2.5">Em aberto</th>
                    <th className="text-right p-2.5">Solucionados</th><th className="text-right p-2.5">Cancelados</th><th className="text-right p-2.5">1ª resposta média</th>
                    <th className="text-right p-2.5">Solução média</th><th className="text-right p-2.5">Cobranças</th><th className="text-right p-2.5">Valor pago</th><th className="text-right p-2.5">Custo total</th>
                  </tr></thead>
                  <tbody>
                    {resumo.map((r) => (
                      <tr key={r.grupo} className="border-b last:border-0 hover:bg-gray-50">
                        <td className="p-2.5 font-medium">{r.grupo}</td><td className="p-2.5 text-right tabular-nums font-semibold">{r.total}</td>
                        <td className={`p-2.5 text-right tabular-nums ${r.abertos ? "text-orange-700 font-semibold" : ""}`}>{r.abertos}</td>
                        <td className="p-2.5 text-right tabular-nums">{r.solucionados}</td><td className="p-2.5 text-right tabular-nums">{r.cancelados}</td>
                        <td className="p-2.5 text-right tabular-nums">{dur(r.resposta) || "—"}</td><td className="p-2.5 text-right tabular-nums">{dur(r.solucao) || "—"}</td>
                        <td className={`p-2.5 text-right tabular-nums ${r.cobrancas ? "text-red-700 font-semibold" : ""}`}>{r.cobrancas || ""}</td>
                        <td className="p-2.5 text-right tabular-nums font-semibold">{r.pago ? BRL(r.pago) : ""}</td>
                        <td className="p-2.5 text-right tabular-nums">{r.custo ? BRL(r.custo) : ""}</td>
                      </tr>
                    ))}
                    {!resumo.length && <tr><td colSpan={10} className="p-4 text-center text-gray-500">Nenhum chamado com esses filtros.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Tabela detalhada */}
          <div className="bg-white border rounded-xl">
            <div className="px-4 py-2 border-b text-xs text-gray-500 flex justify-between">
              <span>{ordenadas.length} chamado{ordenadas.length === 1 ? "" : "s"}{ordenadas.length !== todas.length ? ` de ${todas.length} no período` : ""}</span>
              <span>Clique no título da coluna para ordenar · clique na linha para abrir o chamado</span>
            </div>
            <div className="overflow-auto max-h-[70vh]">
              <table className="w-full text-sm" data-testid="rel-tabela">
                <thead className="sticky top-0 bg-gray-50 z-10"><tr className="text-[11px] uppercase tracking-wide text-gray-500 border-b">
                  {COLS.map((c) => (
                    <th key={c.k} onClick={() => setOrdem((o) => ({ k: c.k, asc: o.k === c.k ? !o.asc : !!c.num }))}
                      className={`p-2.5 cursor-pointer select-none whitespace-nowrap ${c.num ? "text-right" : "text-left"} hover:text-gray-900`}>
                      {c.label}{ordem.k === c.k ? (ordem.asc ? " ▲" : " ▼") : ""}
                    </th>
                  ))}
                </tr></thead>
                <tbody>
                  {ordenadas.map((l) => (
                    <tr key={l.id} className="border-b last:border-0 hover:bg-green-50 cursor-pointer" onClick={() => window.open(`/chamados?id=${l.id}`, "_blank")}>
                      {COLS.map((c) => (
                        <td key={c.k} className={`p-2.5 ${c.num ? "text-right tabular-nums" : ""} ${c.k === "assunto" ? "min-w-[260px] max-w-[420px]" : "whitespace-nowrap"}`}>
                          {c.k === "status" ? <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_CLS[l.status] || ""}`}>{c.v(l)}</span>
                            : c.k === "codigo" ? <b>{c.v(l)}</b>
                            : c.k === "cobrancas" && l.cobrancas ? <span className="text-red-700 font-semibold">{c.v(l)}</span>
                            : c.v(l)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!ordenadas.length && <tr><td colSpan={COLS.length} className="p-6 text-center text-gray-500">Nenhum chamado com esses filtros.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </>)}
      </div>
    </div>
  );
}
