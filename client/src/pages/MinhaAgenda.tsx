import type React from "react";
// client/src/pages/MinhaAgenda.tsx
// -----------------------------------------------------------------------------
// MINHA AGENDA — estilo Google Agenda (26/10/2026)
// Visoes Dia/Semana/Mes/Lista, criar por clique/arraste, mover e redimensionar,
// resumo do evento com Editar/Duplicar/Concluir/Excluir, cores livres, busca.
// Cada usuario ve so a propria agenda (escopo no servidor, /api/agenda/*).
// Sem recorrencia, sem compartilhamento, sem lembretes — por decisao (26/10).
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import ptBr from "@fullcalendar/core/locales/pt-br";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, apiRequestMultipart } from "@/lib/queryClient";
import BackToDashboardButton from "@/components/BackToDashboardButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { ChevronLeft, ChevronRight, Plus, Search, MapPin, Check, Copy, Pencil, Trash2, X, Mic, Square, Loader2, Paperclip, Download, Lock } from "lucide-react";
import { useVendedoresStatus } from "@/lib/vendedoresAtivos";

type Ev = {
  id: string; title: string; description: string; start: string; end: string | null;
  allDay: boolean; location: string; color: string; status: "pending" | "done"; priority: string;
  fixedTime?: boolean;
};
type Draft = Partial<Omit<Ev, "start" | "end">> & { start: Date; end?: Date | null };
type Anexo = { id: string; filename: string; mimetype: string; size: number; url: string };

async function enviarAnexos(itemId: string, files: File[]): Promise<Anexo[]> {
  if (!files.length) return [];
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f, f.name));
  return apiRequestMultipart("POST", `/api/agenda/items/${itemId}/files`, fd);
}
const fmtTamanho = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const ehImagem = (m: string) => /^image\//.test(m || "");

const COR_PADRAO = "#2a78d6";
const COR_HORA_MARCADA = "#db2777"; // evento com hora marcada fica rosa; ao desmarcar volta ao azul padrão
// Cores por vendedor no modo Clientes (fixas por posicao na lista).
const CORES_VEND = ["#2a78d6", "#16a34a", "#d03b3b", "#7c3aed", "#eda100", "#0891b2", "#db2777", "#475569", "#65a30d", "#c2410c"];
type CliRota = { dia: string; id: string; nome: string; cidade: string; bairro: string; periodicidade: string; semana: string | null; virtual: boolean; sellerId: string; sellerNome: string };
const PERIODICIDADES: Array<[string, string]> = [["semanal", "Semanal"], ["quinzenal", "Quinzenal"], ["mensal", "Mensal"]];
const SEMANAS_MES: Array<[string, string]> = [["toda", "Toda semana"], ["impar", "Semanas ímpares"], ["par", "Semanas pares"], ["1", "1ª semana"], ["2", "2ª semana"], ["3", "3ª semana"], ["4", "4ª semana"], ["ultima", "Última semana"]];
const semanaDe = (c: { semana: string | null }) => String(c.semana || "toda").toLowerCase();
const CORES_SUGERIDAS = ["#2a78d6", "#d03b3b", "#7c3aed", "#eda100", "#16a34a", "#0891b2", "#db2777", "#6b7280"];
const VIEWS: Array<[string, string]> = [["timeGridDay", "Dia"], ["timeGridWeek", "Semana"], ["dayGridMonth", "Mês"], ["listWeek", "Lista"]];

const pad = (n: number) => String(n).padStart(2, "0");
const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const UMA_HORA = 60 * 60 * 1000;
const toLocalInput = (d: Date | null | undefined, allDay: boolean) =>
  !d ? "" : allDay ? isoDate(d) : `${isoDate(d)}T${hm(d)}`;
const fmtDia = (d: Date) => d.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const cap = (s: string) => s.replace(/^\w/, (c) => c.toUpperCase());

export default function MinhaAgenda() {
  const { inativo: vendInativo } = useVendedoresStatus(); // dez/2026: vendedor inativo fora dos picklists
  const calRef = useRef<FullCalendar>(null);
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [view, setView] = useState(() => (window.innerWidth < 760 ? "timeGridDay" : "timeGridWeek"));
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [busca, setBusca] = useState("");
  const [ocultas, setOcultas] = useState<Set<string>>(new Set());
  const [miniMes, setMiniMes] = useState(() => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; });
  const [dataCal, setDataCal] = useState(new Date());
  const [quick, setQuick] = useState<{ start: Date; end: Date; allDay: boolean; x: number; y: number } | null>(null);
  const [quickTitle, setQuickTitle] = useState("");
  const [sel, setSel] = useState<{ ev: Ev; x: number; y: number } | null>(null);
  const [modal, setModal] = useState<{ draft: Draft; mode: "new" | "edit" | "dup" } | null>(null);
  // Arrastar/esticar evento com "hora marcada": segura a mudança e pergunta antes
  const [confirmaMover, setConfirmaMover] = useState<{
    ev: Ev; novoInicio: Date; novoFim: Date | null; allDay: boolean; revert: () => void;
  } | null>(null);
  // Modo do calendario: "agenda" (eventos pessoais) ou "clientes" (clientes da Rota do Dia).
  // Um esconde o outro.
  const [modo, setModo] = useState<"agenda" | "clientes">(() => { try { return localStorage.getItem("agenda-modo") === "clientes" ? "clientes" : "agenda"; } catch { return "agenda"; } });
  useEffect(() => { try { localStorage.setItem("agenda-modo", modo); } catch {} }, [modo]);

  // Altura da faixa "dia inteiro": quantas linhas de evento aparecem antes do "+N mais".
  // Regulada arrastando a barra divisória (fc-timegrid-divider). Lembrada por navegador.
  const ALLDAY_PADRAO = 3, ALLDAY_MIN = 1, ALLDAY_MAX = 40, LINHA_PX = 24;
  const [allDayRows, setAllDayRows] = useState<number>(() => {
    try { const n = parseInt(localStorage.getItem("agenda-allday-rows") || "", 10); return n >= ALLDAY_MIN && n <= ALLDAY_MAX ? n : ALLDAY_PADRAO; } catch { return ALLDAY_PADRAO; }
  });
  useEffect(() => { try { localStorage.setItem("agenda-allday-rows", String(allDayRows)); } catch {} }, [allDayRows]);
  const secRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ y0: number; rows0: number } | null>(null);
  useEffect(() => {
    const sec = secRef.current; if (!sec) return;
    const ehAlca = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.(".fc-timegrid-divider");
    const down = (e: PointerEvent) => {
      if (!ehAlca(e.target)) return;
      e.preventDefault();
      dragRef.current = { y0: e.clientY, rows0: allDayRows };
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";
    };
    const move = (e: PointerEvent) => {
      const d = dragRef.current; if (!d) return;
      const n = Math.max(ALLDAY_MIN, Math.min(ALLDAY_MAX, d.rows0 + Math.round((e.clientY - d.y0) / LINHA_PX)));
      setAllDayRows((cur) => (cur === n ? cur : n));
    };
    const up = () => { if (!dragRef.current) return; dragRef.current = null; document.body.style.cursor = ""; document.body.style.userSelect = ""; };
    const dbl = (e: MouseEvent) => { if (ehAlca(e.target)) setAllDayRows(ALLDAY_PADRAO); };
    sec.addEventListener("pointerdown", down);
    sec.addEventListener("dblclick", dbl);
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    return () => {
      sec.removeEventListener("pointerdown", down); sec.removeEventListener("dblclick", dbl);
      document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); document.removeEventListener("pointercancel", up);
    };
  }, [allDayRows]);
  // vendSel: [] = todos; [NENHUM] = nenhum marcado; senao a lista de ids marcados
  const NENHUM = "__nenhum__";
  const [vendSel, setVendSel] = useState<string[]>([]);
  // filtros do modo Clientes: valores DESMARCADOS (vazio = mostra tudo)
  const [perOcultas, setPerOcultas] = useState<Set<string>>(new Set());
  const [semOcultas, setSemOcultas] = useState<Set<string>>(new Set());
  const [cliSel, setCliSel] = useState<{ c: CliRota; x: number; y: number } | null>(null);

  const { data: eventos = [], isLoading } = useQuery<Ev[]>({
    queryKey: ["/api/agenda/items", range?.start, range?.end],
    queryFn: () => apiRequest("GET", `/api/agenda/items?start=${encodeURIComponent(range!.start)}&end=${encodeURIComponent(range!.end)}`),
    enabled: !!range,
  });
  const { data: cliResp, isLoading: cliLoading } = useQuery<{ admin: boolean; clientes: CliRota[] }>({
    queryKey: ["/api/agenda/clientes-rota", range?.start, range?.end, vendSel.join(",")],
    queryFn: () => apiRequest("GET", `/api/agenda/clientes-rota?start=${encodeURIComponent(range!.start)}&end=${encodeURIComponent(range!.end)}${vendSel.length ? `&sellers=${encodeURIComponent(vendSel.join(","))}` : ""}`),
    enabled: !!range && modo === "clientes",
    staleTime: 60_000,
  });
  const { data: vendedores = [] } = useQuery<{ id: string; nome: string }[]>({
    queryKey: ["/api/agenda/vendedores"],
    queryFn: () => apiRequest("GET", "/api/agenda/vendedores"),
    enabled: modo === "clientes",
    staleTime: 300_000,
  });
  const ehAdmin = !!cliResp?.admin;
  const clientes = cliResp?.clientes || [];
  const corVend = useMemo(() => {
    const ids = Array.from(new Set([...vendedores.map((v) => v.id), ...clientes.map((c) => c.sellerId)]));
    const m: Record<string, string> = {};
    ids.forEach((id, i) => { m[id] = CORES_VEND[i % CORES_VEND.length]; });
    return m;
  }, [vendedores, clientes]);
  const cliEvents = useMemo(() => {
    const q = busca.trim().toLowerCase();
    return clientes
      .filter((c) => !perOcultas.has(c.periodicidade) && !semOcultas.has(semanaDe(c)))
      .filter((c) => !q || `${c.nome} ${c.cidade} ${c.bairro} ${c.sellerNome}`.toLowerCase().includes(q))
      .map((c) => ({
        id: `cli:${c.id}:${c.dia}`, title: `${c.virtual ? "☎ " : ""}${c.nome}${ehAdmin ? ` · ${c.sellerNome}` : ""}`, start: c.dia, allDay: true,
        backgroundColor: corVend[c.sellerId] || COR_PADRAO, borderColor: corVend[c.sellerId] || COR_PADRAO, editable: false,
        extendedProps: { cli: c },
      }));
  }, [clientes, busca, corVend, ehAdmin, perOcultas, semOcultas]);
  const { data: cores = [] } = useQuery<{ color: string; n: number; name: string | null }[]>({
    queryKey: ["/api/agenda/colors"],
    queryFn: () => apiRequest("GET", "/api/agenda/colors"),
  });
  const nomeCor = useMemo(() => { const m: Record<string, string> = {}; cores.forEach((c) => { if (c.name) m[c.color] = c.name; }); return m; }, [cores]);
  const [renomeando, setRenomeando] = useState<string | null>(null);
  const [novoNome, setNovoNome] = useState("");
  const renomear = useMutation({
    mutationFn: ({ color, name }: { color: string; name: string }) => apiRequest("PUT", `/api/agenda/colors/${color.replace("#", "")}`, { name }),
    onSuccess: () => { setRenomeando(null); queryClient.invalidateQueries({ queryKey: ["/api/agenda/colors"] }); },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Não foi possível renomear", variant: "destructive" }),
  });

  const invalidar = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/agenda/items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/agenda/colors"] });
  };
  const erro = (e: any) => toast({ title: "Erro", description: e?.message || "Não foi possível salvar", variant: "destructive" });

  const criar = useMutation({ mutationFn: (d: any) => apiRequest("POST", "/api/agenda/items", d), onSuccess: invalidar, onError: erro });
  const alterar = useMutation({ mutationFn: ({ id, ...d }: any) => apiRequest("PATCH", `/api/agenda/items/${id}`, d), onSuccess: invalidar, onError: erro });
  const excluir = useMutation({ mutationFn: (id: string) => apiRequest("DELETE", `/api/agenda/items/${id}`), onSuccess: invalidar, onError: erro });

  const fcEvents = useMemo(() => {
    const q = busca.trim().toLowerCase();
    return eventos
      .filter((e) => !ocultas.has(e.color) && (!q || `${nomeCor[e.color] || ""} ${e.title} ${e.location} ${e.description}`.toLowerCase().includes(q)))
      .map((e) => ({
        id: e.id, title: `${e.fixedTime ? "🔒 " : ""}${e.title}`, start: e.start, end: e.end || undefined, allDay: e.allDay,
        extendedProps: { corNome: nomeCor[e.color] || "" },
        backgroundColor: e.color, borderColor: e.color,
        classNames: [e.status === "done" ? "agenda-done" : "", e.fixedTime ? "agenda-fixa" : ""].filter(Boolean),
      }));
  }, [eventos, busca, ocultas, nomeCor]);

  const api = () => calRef.current?.getApi();
  const fechar = useCallback(() => { setQuick(null); setSel(null); api()?.unselect(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") fechar(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [fechar]);

  const posicionar = (x: number, y: number, w = 340, h = 230): React.CSSProperties => {
    // Celular: painel fixo embaixo, largura cheia, com rolagem própria (não fica cortado nem por cima do dedo)
    if (window.innerWidth < 640) {
      return { left: 8, right: 8, bottom: "calc(8px + env(safe-area-inset-bottom, 0px))", top: "auto", width: "auto", maxWidth: "none", maxHeight: "70vh", overflowY: "auto" };
    }
    let px = x + 12, py = y - 20;
    if (px + w > window.innerWidth - 12) px = x - w - 12;
    if (px < 12) px = 12;
    if (py + h > window.innerHeight - 12) py = window.innerHeight - h - 12;
    if (py < 12) py = 12;
    return { left: px, top: py, maxHeight: "calc(100vh - 24px)", overflowY: "auto" };
  };

  // Depois de renderizar, mede a altura real do popup e sobe se estiver passando do rodapé da tela
  const encaixar = useCallback((el: HTMLDivElement | null) => {
    if (!el || window.innerWidth < 640) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const max = window.innerHeight - 12;
      if (r.bottom > max) el.style.top = `${Math.max(12, max - r.height)}px`;
    };
    fit();
    (el as any)._ro?.disconnect();
    const ro = new ResizeObserver(fit); ro.observe(el); (el as any)._ro = ro;
  }, []);

  // Mover um compromisso (usado pelo arrastar na Lista); respeita Hora marcada
  const moverEvento = (ev: Ev, novoInicio: Date, novoFim: Date | null, allDay: boolean) => {
    if (ev.fixedTime) { setConfirmaMover({ ev, novoInicio, novoFim, allDay, revert: () => {} }); return; }
    alterar.mutate({ id: ev.id, start: novoInicio, end: novoFim, allDay });
  };
  const limparAlvoLista = () => secRef.current?.querySelectorAll(".agenda-alvo-dia,.agenda-alvo-ev").forEach((n) => n.classList.remove("agenda-alvo-dia", "agenda-alvo-ev"));
  const alvoLista = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    const dia = el?.closest?.("tr.fc-list-day") as HTMLElement | null;
    if (dia?.dataset.date) return { tipo: "dia" as const, el: dia, date: dia.dataset.date };
    const row = el?.closest?.("tr.fc-list-event") as HTMLElement | null;
    if (row?.dataset.evId) return { tipo: "ev" as const, el: row, id: row.dataset.evId };
    return null;
  };
  const listaDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("text/agenda-id")) return;
    const a = alvoLista(e.target); limparAlvoLista();
    if (!a) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    a.el.classList.add(a.tipo === "dia" ? "agenda-alvo-dia" : "agenda-alvo-ev");
  };
  const listaDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData("text/agenda-id"); limparAlvoLista();
    const a = alvoLista(e.target); if (!id || !a) return;
    e.preventDefault();
    const ev = eventos.find((x) => x.id === id); if (!ev) return;
    const ini = new Date(ev.start); const fim = ev.end ? new Date(ev.end) : null;
    const dur = fim ? fim.getTime() - ini.getTime() : (ev.allDay ? 0 : UMA_HORA);
    if (a.tipo === "dia") {
      // solta no cabeçalho do dia: vai para aquele dia mantendo a hora
      const [y, m, d] = a.date.split("-").map(Number);
      const ns = new Date(ini); ns.setFullYear(y, m - 1, d);
      if (ns.getTime() === ini.getTime()) return;
      moverEvento(ev, ns, ev.allDay ? (fim ? new Date(ns.getTime() + dur) : null) : new Date(ns.getTime() + dur), ev.allDay);
      return;
    }
    if (a.id === ev.id) return;
    const alvo = eventos.find((x) => x.id === a.id); if (!alvo) return;
    const aIni = new Date(alvo.start);
    if (alvo.allDay) {
      // alvo de dia inteiro: vai para o dia dele mantendo a hora
      const ns = new Date(ini); ns.setFullYear(aIni.getFullYear(), aIni.getMonth(), aIni.getDate());
      moverEvento(ev, ns, ev.allDay ? (fim ? new Date(ns.getTime() + dur) : null) : new Date(ns.getTime() + dur), ev.allDay);
      return;
    }
    // solta sobre um compromisso com hora: fica logo depois dele, mantendo a duração
    const ns = alvo.end ? new Date(alvo.end) : new Date(aIni.getTime() + UMA_HORA);
    moverEvento(ev, ns, new Date(ns.getTime() + (ev.allDay || dur <= 0 ? UMA_HORA : dur)), false);
  };

  const abrirNovo = () => {
    const s = new Date(); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1);
    const e = new Date(s); e.setHours(e.getHours() + 1);
    setModal({ draft: { start: s, end: e, allDay: false, color: cores[0]?.color || COR_PADRAO }, mode: "new" });
  };

  const salvarQuick = () => {
    if (!quick) return;
    const t = quickTitle.trim(); if (!t) return;
    criar.mutate({ title: t, start: quick.start, end: quick.allDay ? null : quick.end, allDay: quick.allDay, color: cores[0]?.color || COR_PADRAO });
    setQuickTitle(""); fechar();
  };

  const duplicar = (ev: Ev) => {
    const s = new Date(ev.start); s.setDate(s.getDate() + 7);
    const e = ev.end ? new Date(ev.end) : null; if (e) e.setDate(e.getDate() + 7);
    setSel(null);
    setModal({ draft: { ...ev, id: undefined, status: "pending", start: s, end: e }, mode: "dup" });
  };

  // ---------- mini calendário ----------
  const mini = useMemo(() => {
    const y = miniMes.getFullYear(), m = miniMes.getMonth();
    const first = new Date(y, m, 1);
    const start = new Date(first); start.setDate(1 - first.getDay());
    const hoje = isoDate(new Date()), cur = isoDate(dataCal);
    const semanas: Date[][] = [];
    for (let r = 0; r < 6; r++) semanas.push(Array.from({ length: 7 }, (_, c) => { const d = new Date(start); d.setDate(start.getDate() + r * 7 + c); return d; }));
    return { y, m, semanas, hoje, cur, label: cap(first.toLocaleDateString("pt-BR", { month: "long", year: "numeric" })) };
  }, [miniMes, dataCal]);

  return (
    <div className="p-4 md:p-6 flex flex-col">
      <style>{`
        .agenda .fc{--fc-border-color:var(--border);--fc-page-bg-color:var(--background);--fc-neutral-bg-color:var(--muted);--fc-today-bg-color:transparent;--fc-now-indicator-color:#d03b3b;--fc-list-event-hover-bg-color:var(--muted);--fc-highlight-color:rgba(42,120,214,.18);font-size:12.5px}
        .agenda .fc a{color:inherit;text-decoration:none}
        .agenda .fc .fc-col-header-cell-cushion{padding:8px 4px;text-transform:uppercase;font-size:11px;letter-spacing:.04em;color:var(--muted-foreground)}
        .agenda .fc .fc-timegrid-slot-label-cushion,.agenda .fc .fc-timegrid-axis-cushion{color:var(--muted-foreground);font-size:11px}
        .agenda .fc .fc-day-today .fc-col-header-cell-cushion{color:#2a78d6;font-weight:700}
        .agenda .fc .fc-day-today .fc-daygrid-day-number{background:#2a78d6;color:#fff;border-radius:50%;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;margin:3px}
        .agenda .fc-event{border:0;border-radius:4px;padding:1px 4px;font-size:12px;cursor:pointer;color:#fff}
        .agenda .fc-event.agenda-done{opacity:.55;text-decoration:line-through}
        .agenda .fc-event.agenda-fixa{box-shadow:inset 3px 0 0 rgba(0,0,0,.45)}
        .agenda tr.agenda-lista-arrastavel{cursor:grab}
        .agenda tr.agenda-alvo-dia > *{background:rgba(42,120,214,.18)!important;box-shadow:inset 0 -2px 0 #2a78d6}
        .agenda tr.agenda-alvo-ev > *{box-shadow:inset 0 -3px 0 #2a78d6}
        .agenda .fc .fc-timegrid-slot{height:2.6em}
        .agenda .fc .fc-list-event-title a{color:inherit}
        /* Lista: fc-list-event tambem tem a classe fc-event (texto branco) e sumia no fundo claro */
        .agenda .fc .fc-list-event{color:var(--foreground);padding:0;border-radius:0;font-size:13px}
        .agenda .fc .fc-list-event td{color:var(--foreground)}
        .agenda .fc .fc-list-event-time{color:var(--muted-foreground)}
        .agenda .fc .fc-list-day-cushion{background:var(--muted)}
        .agenda .fc .fc-scrollgrid{border-radius:8px;overflow:hidden}
        /* Barra entre "dia inteiro" e as horas = alça: arrasta p/ ampliar/reduzir a faixa; duplo clique volta ao padrão */
        .agenda .fc .fc-timegrid-divider{cursor:row-resize;height:10px;padding:0;background:var(--muted);position:relative;touch-action:none;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
        .agenda .fc .fc-timegrid-divider:hover{background:color-mix(in srgb, #2a78d6 25%, var(--muted))}
        .agenda .fc .fc-timegrid-divider::after{content:"";position:absolute;left:50%;top:3px;width:44px;height:3px;margin-left:-22px;border-radius:2px;background:var(--muted-foreground);opacity:.55}
        /* Linhas verticais suaves separando os dias (Semana e Mes) e horas mais leves */
        .agenda .fc .fc-timegrid-col,.agenda .fc .fc-col-header-cell,.agenda .fc .fc-daygrid-day{border-left:1px solid var(--border) !important;border-right:1px solid var(--border) !important}
        .agenda .fc .fc-daygrid-day{border-top:1px solid var(--border) !important;border-bottom:1px solid var(--border) !important}
        .agenda .fc .fc-timegrid-slot{border-top:1px solid color-mix(in srgb, var(--border) 60%, transparent) !important}
        .agenda .fc .fc-timegrid-slot-minor{border-top:1px dotted color-mix(in srgb, var(--border) 40%, transparent) !important}
      `}</style>

      <div className="flex items-center gap-2 flex-wrap mb-3">
        <BackToDashboardButton />
        <h1 className="text-xl font-semibold mr-2">Minha Agenda</h1>
        <Button variant="outline" size="sm" onClick={() => api()?.today()} data-testid="agenda-hoje">Hoje</Button>
        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Anterior" onClick={() => api()?.prev()}><ChevronLeft className="h-4 w-4" /></Button>
        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Próximo" onClick={() => api()?.next()}><ChevronRight className="h-4 w-4" /></Button>
        <div className="text-lg font-medium min-w-[150px]" data-testid="agenda-titulo">{cap(title)}</div>
        <div className="flex-1" />
        <div className="relative">
          <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
          <Input id="agenda-busca" value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setBusca(""); }} placeholder="Pesquisar" className="pl-8 pr-8 w-[150px] md:w-[220px] h-9" />
          {busca && (
            <button type="button" className="absolute right-1.5 top-1.5 h-6 w-6 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Limpar pesquisa" title="Limpar" onClick={() => { setBusca(""); document.getElementById("agenda-busca")?.focus(); }} data-testid="agenda-busca-limpar">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="flex rounded-md border overflow-hidden" role="group" aria-label="Mostrar">
          {([["agenda", "Agenda"], ["clientes", "Clientes"]] as const).map(([m, l]) => (
            <button key={m} className={`px-3 py-1.5 text-sm ${modo === m ? "bg-emerald-600 text-white" : "hover:bg-muted"}`}
              onClick={() => { setModo(m); fechar(); setCliSel(null); }} data-testid={`agenda-modo-${m}`}>{l}</button>
          ))}
        </div>
        <div className="flex rounded-md border overflow-hidden">
          {VIEWS.map(([v, l]) => (
            <button key={v} className={`px-3 py-1.5 text-sm ${view === v ? "bg-blue-600 text-white" : "hover:bg-muted"}`}
              onClick={() => { setView(v); api()?.changeView(v); }} data-testid={`agenda-view-${v}`}>{l}</button>
          ))}
        </div>
      </div>

      <div className="flex gap-4 agenda" style={{ height: "calc(100vh - 150px)", minHeight: 520 }}>
        <aside className="hidden md:flex w-[240px] flex-none flex-col gap-4 overflow-auto pr-1">
          {modo === "agenda" && <Button onClick={abrirNovo} className="rounded-full self-start shadow bg-white text-foreground border hover:bg-muted h-11 px-5 dark:bg-background" data-testid="agenda-criar">
            <Plus className="h-5 w-5 text-blue-600 mr-2" /> Criar
          </Button>}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-sm font-semibold">{mini.label}</span>
              <span className="flex">
                <button className="h-6 w-6 rounded-full hover:bg-muted" aria-label="Mês anterior" onClick={() => setMiniMes(new Date(mini.y, mini.m - 1, 1))}>‹</button>
                <button className="h-6 w-6 rounded-full hover:bg-muted" aria-label="Mês seguinte" onClick={() => setMiniMes(new Date(mini.y, mini.m + 1, 1))}>›</button>
              </span>
            </div>
            <table className="w-full text-center text-[11.5px] tabular-nums">
              <thead><tr>{["D", "S", "T", "Q", "Q", "S", "S"].map((d, i) => <th key={i} className="font-medium text-muted-foreground py-1">{d}</th>)}</tr></thead>
              <tbody>{mini.semanas.map((sem, r) => (
                <tr key={r}>{sem.map((d) => {
                  const k = isoDate(d), fora = d.getMonth() !== mini.m, hoje = k === mini.hoje, selDia = k === mini.cur;
                  return (
                    <td key={k} className="p-0">
                      <button onClick={() => api()?.gotoDate(k)}
                        className={`h-[26px] w-[26px] rounded-full mx-auto my-[1px] block hover:bg-muted ${fora ? "text-muted-foreground/60" : ""} ${hoje ? "bg-blue-600 text-white font-semibold hover:bg-blue-600" : ""} ${selDia && !hoje ? "ring-2 ring-blue-500" : ""}`}>
                        {d.getDate()}
                      </button>
                    </td>
                  );
                })}</tr>
              ))}</tbody>
            </table>
          </div>
          {modo === "clientes" ? (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">{ehAdmin ? "Vendedores" : "Meus clientes"}</div>
              {ehAdmin ? (
                <>
                  <div className="flex gap-3 text-xs mb-1">
                    <button className="text-blue-600 hover:underline" onClick={() => setVendSel([])} data-testid="agenda-vend-todos">Marcar todos</button>
                    <button className="text-blue-600 hover:underline" onClick={() => setVendSel([NENHUM])} data-testid="agenda-vend-nenhum">Desmarcar todos</button>
                  </div>
                  {vendedores.filter((v) => !vendInativo(v.id) && !vendInativo(v.nome)).map((v) => {
                    const on = vendSel.length === 0 || vendSel.includes(v.id);
                    const n = clientes.filter((c) => c.sellerId === v.id).length;
                    return (
                      <label key={v.id} className="flex items-center gap-2 py-1 text-sm cursor-pointer">
                        <Checkbox checked={on} onCheckedChange={(ck) => setVendSel((s0) => {
                          const base = s0.length === 0 ? vendedores.map((x) => x.id) : s0.filter((x) => x !== NENHUM);
                          const n2 = ck ? Array.from(new Set([...base, v.id])) : base.filter((x) => x !== v.id);
                          if (n2.length === 0) return [NENHUM];
                          return n2.length === vendedores.length ? [] : n2;
                        })} />
                        <span className="h-3 w-3 rounded-sm flex-none" style={{ background: corVend[v.id] }} />
                        <span className="flex-1 truncate">{v.nome}</span>
                        {vendSel.length === 0 || vendSel.includes(v.id) ? <span className="text-xs text-muted-foreground">{n}</span> : null}
                      </label>
                    );
                  })}
                </>
              ) : (
                <div className="text-xs text-muted-foreground">{clientes.length} visita(s) no período.</div>
              )}
              {([
                ["Periodicidade", PERIODICIDADES, perOcultas, setPerOcultas, (c: CliRota) => c.periodicidade, "per"],
                ["Semana do mês", SEMANAS_MES, semOcultas, setSemOcultas, semanaDe, "sem"],
              ] as const).map(([titulo, opcoes, ocultas, setOcultas, valor, tid]) => {
                const conta = (v: string) => clientes.filter((c) => valor(c) === v).length;
                const visiveis = opcoes.filter(([v]) => conta(v) > 0 || ocultas.has(v));
                return (
                  <div key={tid} className="mt-4" data-testid={`agenda-filtro-${tid}`}>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</span>
                      {ocultas.size > 0 && <button className="text-xs text-blue-600 hover:underline" onClick={() => setOcultas(new Set())}>Marcar todos</button>}
                    </div>
                    {visiveis.length === 0 && <div className="text-xs text-muted-foreground">Nenhum cliente no período.</div>}
                    {visiveis.map(([v, l]) => (
                      <label key={v} className="flex items-center gap-2 py-1 text-sm cursor-pointer">
                        <Checkbox checked={!ocultas.has(v)} onCheckedChange={(ck) => setOcultas((s0) => { const n = new Set(s0); if (ck) n.delete(v); else n.add(v); return n; })} />
                        <span className="flex-1 truncate">{l}</span>
                        <span className="text-xs text-muted-foreground">{conta(v)}</span>
                      </label>
                    ))}
                  </div>
                );
              })}
            </div>
          ) : (
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">Cores</div>
            {cores.length === 0 && <div className="text-xs text-muted-foreground">Crie o primeiro evento para ver as cores aqui.</div>}
            {cores.map((c) => (
              <div key={c.color} className="flex items-center gap-2 py-1 text-sm group">
                <Checkbox checked={!ocultas.has(c.color)} onCheckedChange={(v) => setOcultas((s) => { const n = new Set(s); v ? n.delete(c.color) : n.add(c.color); return n; })} />
                <span className="h-3 w-3 rounded-sm flex-none" style={{ background: c.color }} />
                {renomeando === c.color ? (
                  <input autoFocus value={novoNome} onChange={(e) => setNovoNome(e.target.value)} placeholder={c.color}
                    onKeyDown={(e) => { if (e.key === "Enter") renomear.mutate({ color: c.color, name: novoNome }); if (e.key === "Escape") setRenomeando(null); }}
                    onBlur={() => renomear.mutate({ color: c.color, name: novoNome })}
                    className="flex-1 min-w-0 h-7 rounded border bg-background px-1.5 text-sm" data-testid="agenda-cor-nome" />
                ) : (
                  <>
                    <span className="flex-1 truncate cursor-text" title={c.name ? c.color : "Clique para dar um nome"} onClick={() => { setRenomeando(c.color); setNovoNome(c.name || ""); }}>{c.name || c.color}</span>
                    <button type="button" className="h-6 w-6 rounded hover:bg-muted items-center justify-center hidden group-hover:flex" title="Renomear cor" onClick={() => { setRenomeando(c.color); setNovoNome(c.name || ""); }}><Pencil className="h-3 w-3" /></button>
                  </>
                )}
                <span className="text-xs text-muted-foreground">{c.n}</span>
              </div>
            ))}
          </div>
          )}
          <div className="text-[11.5px] text-muted-foreground leading-relaxed border-t pt-2">
            {modo === "clientes"
              ? "Clientes da Rota do Dia pela periodicidade, dia da semana e semana do mês do cadastro. Muda sozinho quando o cadastro muda. ☎ = atendimento virtual."
              : view.startsWith("list")
                ? "Lista: arraste um compromisso para o cabeçalho de um dia (mantém a hora) ou para cima de outro compromisso (fica logo depois dele). Para escolher qualquer horário, use Dia ou Semana."
                : "Clique num horário vazio para criar, arraste para mover, estique a borda para mudar a duração. No celular, segure o card meio segundo antes de arrastar. Só você vê esta agenda."}
            <div className="mt-1">Arraste a barra entre "dia inteiro" e as horas para ampliar ou reduzir a faixa ({allDayRows} {allDayRows === 1 ? "linha" : "linhas"}); duplo clique volta ao padrão.</div>
          </div>
        </aside>

        <section ref={secRef} className="flex-1 min-w-0 relative" onDragOver={listaDragOver} onDrop={listaDrop} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) limparAlvoLista(); }}>
          {(modo === "agenda" ? isLoading : cliLoading) && <div className="absolute right-2 top-2 text-xs text-muted-foreground z-10">Carregando…</div>}
          <FullCalendar
            ref={calRef}
            plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
            initialView={view}
            locale={ptBr}
            headerToolbar={false}
            height="100%"
            firstDay={0}
            nowIndicator
            slotMinTime="06:00:00"
            slotMaxTime="22:00:00"
            scrollTime="08:00:00"
            allDaySlot
            allDayText="dia inteiro"
            dayMaxEvents={allDayRows}
            moreLinkText={(n) => `+${n} mais`}
            slotLabelFormat={{ hour: "numeric", minute: "2-digit", hour12: false }}
            eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
            defaultTimedEventDuration="01:00"
            forceEventDuration
            eventContent={(arg) => {
              const corNome: string = arg.event.extendedProps?.corNome || "";
              if (!corNome) return true;
              const tipo = arg.view.type;
              if (tipo.startsWith("timeGrid") && !arg.event.allDay) {
                return (
                  <div className="fc-event-main-frame">
                    <div className="text-[10px] font-bold uppercase tracking-wide opacity-90 truncate">{corNome}</div>
                    {arg.timeText && <div className="fc-event-time">{arg.timeText}</div>}
                    <div className="fc-event-title-container"><div className="fc-event-title fc-sticky">{arg.event.title}</div></div>
                  </div>
                );
              }
              const dot = tipo === "dayGridMonth" && !arg.event.allDay;
              return (
                <div className="flex items-center gap-1 overflow-hidden px-0.5 min-w-0">
                  {dot && <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: arg.event.backgroundColor }} />}
                  {arg.timeText && tipo !== "listWeek" && tipo !== "listMonth" && <span className="shrink-0">{arg.timeText}</span>}
                  <span className="truncate"><b className="uppercase text-[10px] tracking-wide">{corNome}</b> · {arg.event.title}</span>
                </div>
              );
            }}
            selectable={modo === "agenda"}
            editable={modo === "agenda"}
            eventResizableFromStart
            eventLongPressDelay={500}
            selectLongPressDelay={500}
            eventDidMount={(arg) => {
              // Lista: FullCalendar não arrasta nesta visão, então liga o arrastar nativo na linha
              if (!arg.view.type.startsWith("list") || modo !== "agenda" || (arg.event.extendedProps as any)?.cli) return;
              const el = arg.el as HTMLElement;
              el.dataset.evId = arg.event.id;
              el.draggable = true;
              // o plugin de interação do FullCalendar cancela o arrastar nativo; isola o mousedown/toque da linha
              ["pointerdown", "mousedown", "touchstart"].forEach((t) => el.addEventListener(t, (e) => e.stopPropagation()));
              el.classList.add("agenda-lista-arrastavel");
              el.addEventListener("dragstart", (e) => { e.dataTransfer?.setData("text/agenda-id", arg.event.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; el.classList.add("opacity-40"); });
              el.addEventListener("dragend", () => { el.classList.remove("opacity-40"); limparAlvoLista(); });
            }}
            selectMirror
            events={modo === "agenda" ? fcEvents : cliEvents}
            datesSet={(a) => {
              setTitle(a.view.title);
              setDataCal(a.view.calendar.getDate());
              setRange({ start: a.start.toISOString(), end: a.end.toISOString() });
            }}
            select={(info) => {
              setSel(null); setQuickTitle("");
              const pt = info.jsEvent ? { x: info.jsEvent.clientX, y: info.jsEvent.clientY } : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
              // padrão: 1h entre início e fim (clique simples numa faixa de 30 min)
              const fimPadrao = !info.allDay && info.end.getTime() - info.start.getTime() < UMA_HORA ? new Date(info.start.getTime() + UMA_HORA) : info.end;
              setQuick({ start: info.start, end: fimPadrao, allDay: info.allDay, ...pt });
            }}
            eventClick={(info) => {
              info.jsEvent.preventDefault();
              const cli = (info.event.extendedProps as any)?.cli as CliRota | undefined;
              if (cli) { setQuick(null); setSel(null); setCliSel({ c: cli, x: info.jsEvent.clientX, y: info.jsEvent.clientY }); return; }
              const ev = eventos.find((e) => e.id === info.event.id);
              if (ev) { setQuick(null); setSel({ ev, x: info.jsEvent.clientX, y: info.jsEvent.clientY }); }
            }}
            eventDrop={(info) => {
              const ev = eventos.find((e) => e.id === info.event.id);
              if (ev?.fixedTime) {
                setConfirmaMover({ ev, novoInicio: info.event.start!, novoFim: info.event.end, allDay: info.event.allDay, revert: info.revert });
                return;
              }
              alterar.mutate({ id: info.event.id, start: info.event.start, end: info.event.end, allDay: info.event.allDay }, { onError: () => info.revert() });
            }}
            eventResize={(info) => {
              const ev = eventos.find((e) => e.id === info.event.id);
              if (ev?.fixedTime) {
                setConfirmaMover({ ev, novoInicio: info.event.start!, novoFim: info.event.end, allDay: info.event.allDay, revert: info.revert });
                return;
              }
              alterar.mutate({ id: info.event.id, start: info.event.start, end: info.event.end }, { onError: () => info.revert() });
            }}
          />
        </section>
      </div>

      {/* popup rápido de criação */}
      {quick && (
        <div className="fixed z-50 w-[340px] max-w-[calc(100vw-32px)] rounded-xl border bg-background shadow-xl p-4" style={posicionar(quick.x, quick.y)} key={`${quick.x},${quick.y}`} ref={encaixar} data-testid="agenda-quick">
          <button className="absolute right-2 top-2 h-7 w-7 rounded-full hover:bg-muted flex items-center justify-center" onClick={fechar} aria-label="Fechar"><X className="h-4 w-4" /></button>
          <input id="agenda-quick-titulo" autoFocus value={quickTitle} onChange={(e) => setQuickTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") salvarQuick(); }} placeholder="Adicionar título"
            className="w-full bg-transparent text-base border-0 border-b-2 border-blue-600 px-0.5 py-1.5 outline-none mt-1" />
          <p className="text-sm text-muted-foreground mt-2">{fmtDia(quick.start)}{quick.allDay ? " · dia inteiro" : ` · ${hm(quick.start)} – ${hm(quick.end)}`}</p>
          <div className="flex gap-2 mt-3">
            <Button variant="outline" size="sm" onClick={() => { const t = quickTitle; fechar(); setModal({ draft: { title: t, start: quick.start, end: quick.end, allDay: quick.allDay, color: cores[0]?.color || COR_PADRAO }, mode: "new" }); }}>Mais opções</Button>
            <div className="flex-1" />
            <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white" onClick={salvarQuick} data-testid="agenda-quick-salvar">Salvar</Button>
          </div>
        </div>
      )}

      {/* resumo do cliente da rota */}
      {cliSel && (
        <div className="fixed z-50 w-[320px] max-w-[calc(100vw-32px)] rounded-xl border bg-background shadow-xl p-4" style={posicionar(cliSel.x, cliSel.y, 320, 200)} key={`${cliSel.x},${cliSel.y}`} ref={encaixar} data-testid="agenda-cliente">
          <button className="absolute right-2 top-2 h-7 w-7 rounded-full hover:bg-muted flex items-center justify-center" onClick={() => setCliSel(null)} aria-label="Fechar"><X className="h-4 w-4" /></button>
          <h3 className="text-base font-semibold pr-7 mt-1">{cliSel.c.nome}</h3>
          <p className="text-sm text-muted-foreground mt-1">{fmtDia(new Date(cliSel.c.dia + "T12:00:00"))}</p>
          <div className="text-sm mt-2 grid gap-1">
            {(cliSel.c.bairro || cliSel.c.cidade) && <div className="flex gap-2"><MapPin className="h-4 w-4 mt-0.5 text-muted-foreground" />{[cliSel.c.bairro, cliSel.c.cidade].filter(Boolean).join(" · ")}</div>}
            <div>Periodicidade: <b>{cliSel.c.periodicidade}</b>{cliSel.c.semana && cliSel.c.semana !== "toda" ? ` · semana ${cliSel.c.semana}` : ""}{cliSel.c.virtual ? " · virtual" : ""}</div>
            <div>Vendedor: <b>{cliSel.c.sellerNome}</b></div>
          </div>
        </div>
      )}

      {/* resumo do evento */}
      {sel && (
        <div className="fixed z-50 w-[340px] max-w-[calc(100vw-32px)] rounded-xl border bg-background shadow-xl p-4" style={posicionar(sel.x, sel.y)} key={`${sel.x},${sel.y}`} ref={encaixar} data-testid="agenda-resumo">
          <button className="absolute right-2 top-2 h-7 w-7 rounded-full hover:bg-muted flex items-center justify-center" onClick={fechar} aria-label="Fechar"><X className="h-4 w-4" /></button>
          <h3 className="text-base font-semibold flex items-center gap-2 pr-7 mt-1">
            <span className="h-3.5 w-3.5 rounded flex-none" style={{ background: sel.ev.color }} />{sel.ev.title}
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            {fmtDia(new Date(sel.ev.start))}{sel.ev.allDay ? " · dia inteiro" : ` · ${hm(new Date(sel.ev.start))}${sel.ev.end ? " – " + hm(new Date(sel.ev.end)) : ""}`}
          </p>
          {sel.ev.location && <p className="text-sm text-muted-foreground mt-1 flex items-start gap-1 break-all"><MapPin className="h-3.5 w-3.5 mt-0.5 flex-none" /><span><ComLinks texto={sel.ev.location} /></span></p>}
          {sel.ev.description && <p className="text-sm mt-2 whitespace-pre-wrap break-words"><ComLinks texto={sel.ev.description} /></p>}
          {sel.ev.fixedTime && <p className="text-xs mt-2 flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400"><Lock className="h-3.5 w-3.5" />Hora marcada</p>}
          <p className="text-xs text-muted-foreground mt-2">{sel.ev.status === "done" ? "✓ Concluído" : "Pendente"}</p>
          <AnexosResumo itemId={sel.ev.id} />
          <div className="flex gap-1.5 mt-3 flex-wrap sticky -bottom-4 -mx-4 -mb-4 px-4 pt-2 pb-4 bg-background border-t">
            <Button variant="outline" size="sm" onClick={() => { const ev = sel.ev; setSel(null); setModal({ draft: { ...ev, start: new Date(ev.start), end: ev.end ? new Date(ev.end) : null }, mode: "edit" }); }}><Pencil className="h-3.5 w-3.5 mr-1" />Editar</Button>
            <Button variant="outline" size="sm" onClick={() => duplicar(sel.ev)} data-testid="agenda-duplicar"><Copy className="h-3.5 w-3.5 mr-1" />Duplicar</Button>
            <Button variant="outline" size="sm" onClick={() => { alterar.mutate({ id: sel.ev.id, status: sel.ev.status === "done" ? "pending" : "done" }); setSel(null); }}><Check className="h-3.5 w-3.5 mr-1" />{sel.ev.status === "done" ? "Reabrir" : "Concluir"}</Button>
            <Button variant="outline" size="sm" className="text-red-600 border-red-300" onClick={() => { excluir.mutate(sel.ev.id); setSel(null); }}><Trash2 className="h-3.5 w-3.5 mr-1" />Excluir</Button>
          </div>
        </div>
      )}

      {confirmaMover && (() => {
        const c = confirmaMover;
        const de = new Date(c.ev.start);
        const deTxt = `${fmtDia(de)}${c.ev.allDay ? "" : ` às ${hm(de)}`}`;
        const paraTxt = `${fmtDia(c.novoInicio)}${c.allDay ? " (dia inteiro)" : ` às ${hm(c.novoInicio)}${c.novoFim ? "–" + hm(c.novoFim) : ""}`}`;
        const aplicar = (manter: boolean) => {
          alterar.mutate(
            { id: c.ev.id, start: c.novoInicio, end: c.novoFim, allDay: c.allDay, fixedTime: manter && !c.allDay, color: manter && !c.allDay ? COR_HORA_MARCADA : COR_PADRAO },
            { onError: () => c.revert() },
          );
          setConfirmaMover(null);
        };
        return (
          <Dialog open onOpenChange={(o) => { if (!o) { c.revert(); setConfirmaMover(null); } }}>
            <DialogContent className="w-[calc(100vw-24px)] max-w-md overflow-x-hidden p-5 gap-3 rounded-xl" data-testid="agenda-confirma-hora-marcada">
              <DialogHeader className="text-left space-y-1 pr-6">
                <DialogTitle className="flex items-center gap-2 text-base"><Lock className="h-4 w-4 text-amber-600 flex-none" />Evento com hora marcada</DialogTitle>
                <DialogDescription className="break-words"><b className="text-foreground">{c.ev.title}</b> tem data e hora combinadas.</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm">
                <div className="rounded-lg border bg-muted/50 px-3 py-2 min-w-0">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Combinado</div>
                  <div className="font-medium break-words">{cap(deTxt)}</div>
                </div>
                <div className="text-center text-muted-foreground rotate-90 sm:rotate-0 leading-none">→</div>
                <div className="rounded-lg border border-blue-300 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 min-w-0">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Novo horário</div>
                  <div className="font-medium break-words">{cap(paraTxt)}</div>
                </div>
              </div>
              <p className="text-sm">Manter a marcação de <b>hora marcada</b> no novo horário?</p>
              <div className="grid grid-cols-1 gap-2">
                {!c.allDay && <Button className="w-full h-auto min-h-10 whitespace-normal bg-blue-600 hover:bg-blue-700 text-white" onClick={() => aplicar(true)} data-testid="agenda-hm-manter"><Lock className="h-4 w-4" />Mover e manter hora marcada</Button>}
                <Button variant="outline" className="w-full h-auto min-h-10 whitespace-normal" onClick={() => aplicar(false)} data-testid="agenda-hm-desmarcar">Mover e desmarcar</Button>
                <Button variant="ghost" className="w-full h-auto min-h-9 whitespace-normal text-muted-foreground" onClick={() => { c.revert(); setConfirmaMover(null); }} data-testid="agenda-hm-cancelar">Cancelar (não mover)</Button>
              </div>
            </DialogContent>
          </Dialog>
        );
      })()}

      {modal && (
        <EventoModal
          draft={modal.draft} mode={modal.mode} cores={cores.map((c) => c.color)} nomeCor={nomeCor}
          onClose={() => setModal(null)}
          onDelete={modal.mode === "edit" && modal.draft.id ? () => { excluir.mutate(modal.draft.id!); setModal(null); } : undefined}
          onSave={(d, pendentes) => {
            if (modal.mode === "edit" && modal.draft.id) alterar.mutate({ id: modal.draft.id, ...d });
            else criar.mutate(d, {
              onSuccess: async (created: any) => {
                if (created?.id && pendentes?.length) {
                  try { await enviarAnexos(created.id, pendentes); toast({ title: `${pendentes.length} anexo(s) enviado(s)` }); }
                  catch (e: any) { erro(e); }
                }
              },
            });
            setModal(null);
            // permanece na visão/período atual; só avisa se o compromisso foi para fora da tela
            const v = api()?.view; const ini = new Date(d.start);
            if (v && (ini < v.activeStart || ini >= v.activeEnd)) {
              toast({ title: modal.mode === "edit" ? "Compromisso reagendado" : "Compromisso criado", description: `Ficou em ${ini.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" })}${d.allDay ? "" : ` às ${hm(ini)}`}.` });
            }
          }}
        />
      )}
    </div>
  );
}

function EventoModal({ draft, mode, cores, nomeCor, onClose, onSave, onDelete }: {
  draft: Draft; mode: "new" | "edit" | "dup"; cores: string[]; nomeCor: Record<string, string>;
  onClose: () => void; onSave: (d: any, pendentes: File[]) => void; onDelete?: () => void;
}) {
  const [titulo, setTitulo] = useState(draft.title || "");
  const [allDay, setAllDay] = useState(!!draft.allDay);
  const [inicio, setInicio] = useState(toLocalInput(draft.start, !!draft.allDay));
  const [fim, setFim] = useState(toLocalInput(draft.allDay ? (draft.end || draft.start) : (draft.end && draft.end > draft.start ? draft.end : new Date(draft.start.getTime() + UMA_HORA)), !!draft.allDay));
  // ao mudar o início, o fim acompanha mantendo a duração (padrão 1h)
  const mudarInicio = (v: string) => {
    if (!allDay) {
      const ns = new Date(v); const os = new Date(inicio); const of = new Date(fim);
      if (!isNaN(ns.getTime())) {
        let dur = of.getTime() - os.getTime();
        if (isNaN(dur) || dur <= 0) dur = UMA_HORA;
        setFim(toLocalInput(new Date(ns.getTime() + dur), false));
      }
    }
    setInicio(v);
  };
  const [local, setLocal] = useState(draft.location || "");
  const [desc, setDesc] = useState(draft.description || "");
  const [cor, setCor] = useState(draft.color || COR_PADRAO);
  const [status, setStatus] = useState<"pending" | "done">(draft.status || "pending");
  const [horaMarcada, setHoraMarcada] = useState(!!draft.fixedTime);
  const [erro, setErro] = useState("");

  // Anexos: evento existente -> sobe na hora; evento novo -> fica pendente e sobe apos criar
  const itemId = mode === "edit" ? draft.id : undefined;
  const [pendentes, setPendentes] = useState<File[]>([]);
  const [enviando, setEnviando] = useState(false);
  const { data: anexos = [], refetch: recarregarAnexos } = useQuery<Anexo[]>({
    queryKey: ["/api/agenda/items", itemId, "files"],
    queryFn: () => apiRequest("GET", `/api/agenda/items/${itemId}/files`),
    enabled: !!itemId,
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const escolherArquivos = async (lista: FileList | null) => {
    const arr = Array.from(lista || []); if (!arr.length) return;
    const grandes = arr.filter((f) => f.size > 10 * 1024 * 1024);
    if (grandes.length) { setErro(`Arquivo acima de 10 MB: ${grandes.map((f) => f.name).join(", ")}`); return; }
    setErro("");
    if (itemId) {
      setEnviando(true);
      try { await enviarAnexos(itemId, arr); await recarregarAnexos(); }
      catch (e: any) { setErro(e?.message || "Falha ao anexar"); }
      finally { setEnviando(false); }
    } else {
      setPendentes((p) => [...p, ...arr]);
    }
    if (fileRef.current) fileRef.current.value = "";
  };
  const removerAnexo = async (id: string) => {
    try { await apiRequest("DELETE", `/api/agenda/files/${id}`); await recarregarAnexos(); }
    catch (e: any) { setErro(e?.message || "Falha ao excluir anexo"); }
  };

  // Gravar audio -> transcrever (Whisper) -> texto entra na Descricao
  const [gravando, setGravando] = useState(false);
  const [transcrevendo, setTranscrevendo] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const podeGravar = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof (window as any).MediaRecorder !== "undefined";
  const pararGravacao = () => { try { recRef.current?.stop(); } catch {} };
  const iniciarGravacao = async () => {
    setErro("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => (window as any).MediaRecorder.isTypeSupported?.(m)) || "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunksRef.current.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
        setGravando(false);
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || mime || "audio/webm" });
        if (blob.size < 1000) { setErro("Áudio muito curto"); return; }
        setTranscrevendo(true);
        try {
          const fd = new FormData();
          const ext = /mp4/.test(blob.type) ? "m4a" : /ogg/.test(blob.type) ? "ogg" : "webm";
          fd.append("audio", blob, `gravacao.${ext}`);
          const r = await apiRequestMultipart("POST", "/api/agenda/transcribe", fd);
          const t = String(r?.text || "").trim();
          if (t) setDesc((d) => (d.trim() ? `${d.trimEnd()}\n${t}` : t));
          else setErro("Não foi possível transcrever o áudio");
        } catch (e: any) {
          setErro(e?.message || "Falha na transcrição");
        } finally {
          setTranscrevendo(false);
        }
      };
      recRef.current = rec;
      rec.start();
      setGravando(true); setSegundos(0);
      timerRef.current = window.setInterval(() => setSegundos((n) => {
        if (n + 1 >= 120) pararGravacao(); // teto de 2 min
        return n + 1;
      }), 1000);
    } catch (e: any) {
      setErro(e?.name === "NotAllowedError" ? "Permita o uso do microfone no navegador para gravar" : (e?.message || "Não foi possível acessar o microfone"));
    }
  };
  useEffect(() => () => { try { recRef.current?.stream?.getTracks().forEach((t) => t.stop()); } catch {} if (timerRef.current) window.clearInterval(timerRef.current); }, []);
  const paleta = Array.from(new Set([...cores, ...CORES_SUGERIDAS]));

  const toggleAllDay = (v: boolean) => {
    setAllDay(v);
    const s = inicio ? new Date(inicio) : draft.start; let e = fim ? new Date(fim) : draft.end || draft.start;
    if (!v && (isNaN(e.getTime()) || e <= s)) e = new Date(s.getTime() + UMA_HORA);
    setInicio(toLocalInput(s, v)); setFim(toLocalInput(e, v));
  };
  const salvar = () => {
    const t = titulo.trim(); if (!t) return setErro("Informe o título");
    const s = new Date(inicio); if (isNaN(s.getTime())) return setErro("Informe o início");
    let e: Date | null = fim ? new Date(fim) : null; if (e && isNaN(e.getTime())) e = null;
    onSave({ title: t, allDay, start: s, end: allDay ? null : e, location: local.trim(), description: desc.trim(), color: cor, status, fixedTime: !allDay && horaMarcada }, pendentes);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{mode === "dup" ? "Duplicar evento" : mode === "new" ? "Novo evento" : "Editar evento"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="sm:col-span-2 text-xs text-muted-foreground flex flex-col gap-1">Título
            <Input id="agenda-f-titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Adicionar título" autoFocus /></label>
          <div className="sm:col-span-2 flex items-center gap-5 flex-wrap text-sm">
            <label className="flex items-center gap-2"><Checkbox checked={allDay} onCheckedChange={(v) => { toggleAllDay(!!v); if (v && horaMarcada) { setHoraMarcada(false); setCor(COR_PADRAO); } }} /> Dia inteiro</label>
            <label className={`flex items-center gap-2 ${allDay ? "opacity-50" : ""}`} title="Data e hora combinadas com o cliente/pessoa: ao arrastar o evento, o sistema pede confirmação">
              <Checkbox id="agenda-f-hora-marcada" checked={horaMarcada && !allDay} disabled={allDay} onCheckedChange={(v) => { setHoraMarcada(!!v); setCor(v ? COR_HORA_MARCADA : COR_PADRAO); }} data-testid="agenda-f-hora-marcada" />
              <Lock className="h-3.5 w-3.5 text-amber-600" /> Hora marcada
            </label>
          </div>
          <label className="text-xs text-muted-foreground flex flex-col gap-1">Início
            <Input id="agenda-f-inicio" type={allDay ? "date" : "datetime-local"} value={inicio} onChange={(e) => mudarInicio(e.target.value)} /></label>
          <label className="text-xs text-muted-foreground flex flex-col gap-1">Fim
            <Input id="agenda-f-fim" type={allDay ? "date" : "datetime-local"} value={fim} onChange={(e) => setFim(e.target.value)} disabled={allDay} /></label>
          <label className="sm:col-span-2 text-xs text-muted-foreground flex flex-col gap-1">Local
            <Input id="agenda-f-local" value={local} onChange={(e) => setLocal(e.target.value)} placeholder="Cliente, endereço, link..." /></label>
          <label className="sm:col-span-2 text-xs text-muted-foreground flex flex-col gap-1">Descrição
            <Textarea id="agenda-f-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
            {podeGravar && (
              <div className="flex items-center gap-2 mt-1">
                {!gravando ? (
                  <Button type="button" variant="outline" size="sm" onClick={iniciarGravacao} disabled={transcrevendo} data-testid="agenda-gravar">
                    {transcrevendo ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Mic className="h-3.5 w-3.5 mr-1" />}
                    {transcrevendo ? "Transcrevendo…" : "Gravar áudio"}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" size="sm" className="text-red-600 border-red-300" onClick={pararGravacao} data-testid="agenda-parar">
                    <Square className="h-3.5 w-3.5 mr-1 fill-current" /> Parar ({Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, "0")})
                  </Button>
                )}
                <span className="text-[11px]">{gravando ? "Gravando… fale e clique em Parar." : "O texto transcrito entra na descrição."}</span>
              </div>
            )}</label>
          <div className="sm:col-span-2 text-xs text-muted-foreground flex flex-col gap-1">Cor
            <div className="flex items-center gap-1.5 flex-wrap">
              {paleta.map((c) => (
                <button key={c} type="button" title={nomeCor[c] || c} onClick={() => setCor(c)} className="h-6 w-6 rounded-full border-2" style={{ background: c, borderColor: cor === c ? "hsl(var(--foreground))" : "transparent" }} />
              ))}
              <input id="agenda-f-cor" type="color" value={cor} onChange={(e) => setCor(e.target.value)} className="h-7 w-9 p-0.5 border rounded cursor-pointer bg-transparent" title="Cor personalizada" />
              <span className="text-xs text-foreground ml-1">{nomeCor[cor] || cor}</span>
            </div>
          </div>
          <div className="sm:col-span-2 text-xs text-muted-foreground flex flex-col gap-1">Anexos
            <div className="flex flex-col gap-1.5">
              {anexos.map((a) => (
                <div key={a.id} className="flex items-center gap-2 text-sm text-foreground">
                  {ehImagem(a.mimetype)
                    ? <a href={a.url} target="_blank" rel="noreferrer"><img src={a.url} alt={a.filename} className="h-10 w-10 rounded object-cover border" /></a>
                    : <Paperclip className="h-4 w-4 text-muted-foreground flex-none" />}
                  <a href={a.url} target="_blank" rel="noreferrer" className="flex-1 truncate hover:underline">{a.filename}</a>
                  <span className="text-xs text-muted-foreground">{fmtTamanho(a.size)}</span>
                  <a href={`${a.url}?download=1`} className="h-7 w-7 rounded hover:bg-muted flex items-center justify-center" title="Baixar"><Download className="h-3.5 w-3.5" /></a>
                  <button type="button" className="h-7 w-7 rounded hover:bg-muted flex items-center justify-center text-red-600" title="Excluir anexo" onClick={() => removerAnexo(a.id)}><X className="h-3.5 w-3.5" /></button>
                </div>
              ))}
              {pendentes.map((f, i) => (
                <div key={i} className="flex items-center gap-2 text-sm text-foreground">
                  {ehImagem(f.type) ? <img src={URL.createObjectURL(f)} alt={f.name} className="h-10 w-10 rounded object-cover border" /> : <Paperclip className="h-4 w-4 text-muted-foreground flex-none" />}
                  <span className="flex-1 truncate">{f.name}</span>
                  <span className="text-xs text-muted-foreground">{fmtTamanho(f.size)} · sobe ao salvar</span>
                  <button type="button" className="h-7 w-7 rounded hover:bg-muted flex items-center justify-center text-red-600" title="Remover" onClick={() => setPendentes((p) => p.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <input ref={fileRef} id="agenda-f-arquivos" type="file" multiple className="hidden" onChange={(e) => escolherArquivos(e.target.files)} />
                <Button type="button" variant="outline" size="sm" disabled={enviando} onClick={() => fileRef.current?.click()} data-testid="agenda-anexar">
                  {enviando ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Paperclip className="h-3.5 w-3.5 mr-1" />}
                  {enviando ? "Enviando…" : "Anexar arquivo ou imagem"}
                </Button>
                <span className="text-[11px]">Até 10 MB por arquivo.</span>
              </div>
            </div>
          </div>
          <label className="text-xs text-muted-foreground flex flex-col gap-1">Status
            <select id="agenda-f-status" value={status} onChange={(e) => setStatus(e.target.value as any)} className="h-9 rounded-md border bg-background px-2 text-sm text-foreground">
              <option value="pending">Pendente</option><option value="done">Concluído</option>
            </select></label>
        </div>
        {erro && <p className="text-sm text-red-600">{erro}</p>}
        <div className="flex justify-between gap-2 mt-2 flex-wrap">
          <span>{onDelete && <Button variant="outline" className="text-red-600 border-red-300" onClick={onDelete}>Excluir</Button>}</span>
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancelar</Button>
            <Button className="bg-blue-600 hover:bg-blue-700 text-white" onClick={salvar} data-testid="agenda-f-salvar">Salvar</Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AnexosResumo({ itemId }: { itemId: string }) {
  const { data: anexos = [] } = useQuery<Anexo[]>({
    queryKey: ["/api/agenda/items", itemId, "files"],
    queryFn: () => apiRequest("GET", `/api/agenda/items/${itemId}/files`),
  });
  if (!anexos.length) return null;
  return (
    <div className="mt-2 flex flex-col gap-1">
      {anexos.map((a) => (
        <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm hover:underline">
          {ehImagem(a.mimetype) ? <img src={a.url} alt="" className="h-8 w-8 rounded object-cover border" /> : <Paperclip className="h-3.5 w-3.5 text-muted-foreground" />}
          <span className="truncate">{a.filename}</span>
        </a>
      ))}
    </div>
  );
}

// Transforma endereços web (https://..., http://..., www....) em links que abrem em aba nova.
const RE_URL = /((?:https?:\/\/|www\.)[^\s<>"']+)/gi;
function ComLinks({ texto }: { texto: string }) {
  const partes = texto.split(RE_URL);
  return (
    <>
      {partes.map((p, i) => {
        if (i % 2 === 0) return <span key={i}>{p}</span>;
        // pontuação final (.,;:!?)) não faz parte do link
        const m = p.match(/^(.*?)([.,;:!?)\]]*)$/);
        const url = m ? m[1] : p, resto = m ? m[2] : "";
        const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
        return (
          <span key={i}>
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 underline underline-offset-2 hover:text-blue-700 break-all" onClick={(e) => e.stopPropagation()}>{url}</a>{resto}
          </span>
        );
      })}
    </>
  );
}
