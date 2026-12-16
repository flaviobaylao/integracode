// Integra Chat — tela de atendimento no mesmo formato do Umbler Talk.
// Etapa 1: menu lateral, lista com Entrada / Esperando / Finalizados, filtros,
// conversa com barra de acoes, dados do contato e campo de envio.
// Usa as mesmas rotas do chat antigo (/telemarketing/atendimento), que continua no ar.
import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { format, isToday, isYesterday, differenceInDays } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  MessageSquare, Users, Plus, Filter, Search, X, ArrowDownWideNarrow, ArrowUpWideNarrow, ChevronLeft,
  ChevronRight, User, ArrowRightLeft, Check, CheckCheck, Clock, RotateCcw, Paperclip, Smile, Send,
  MessageSquareText, MapPin, Tag, Home, Bot, BarChart3, Settings, Headphones, FileText, Loader2,
  Lock, LockOpen, Mail, MailOpen, ListChecks, CheckCircle2, Hourglass, Download, Phone, Copy, Forward, StickyNote, CalendarClock, PenLine, Trash2, Mic, AudioLines, Square, Bell, BellOff,
} from "lucide-react";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

// ---------- cores (mesma paleta do Umbler: azul, lavanda clara, verde da mensagem enviada)
const AZUL = "#3b5bdb";
const FUNDO = "#eef1fb";

type Aba = "entrada" | "esperando" | "finalizados";
// Origem da conversa ativa (quem mandou a 1a mensagem desde a ultima finalizacao).
const CORES_ORIGEM = {
  cliente: { rotulo: "Cliente", titulo: "pelo cliente", borda: "#10b981", fundo: "#ecfdf5" },
  atendente: { rotulo: "Atendente", titulo: "por um atendente", borda: "#f47230", fundo: "#fff4ec" },
  ia: { rotulo: "IA", titulo: "pela IA", borda: "#7c3aed", fundo: "#f5f0ff" },
} as const;
type Periodo = "qualquer" | "hoje" | "7" | "30";
interface Filtros { etiquetas: string[]; semEtiqueta: boolean; atendentes: string[]; semAtendente: boolean; canais: string[]; periodo: Periodo; }
const FILTRO_VAZIO: Filtros = { etiquetas: [], semEtiqueta: false, atendentes: [], semAtendente: false, canais: [], periodo: "qualquer" };
const CHAVE_FILTRO = "integra-chat:filtro-salvo";

function mediaUrl(url?: string | null) {
  if (!url) return "";
  if (url.startsWith("data:") || /^https?:\/\//.test(url)) return url;
  if (!url.startsWith("/")) return "";
  return `${window.location.origin}${url.startsWith("/") ? "" : "/"}${url}`;
}
function iniciais(nome?: string | null) {
  const p = String(nome || "?").replace(/[^A-Za-zÀ-ÿ0-9 ]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "?";
  return ((p[0][0] || "") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}
const PALETA = ["#e8590c", "#2b8a3e", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#5f3dc4", "#e67700"];
function corDe(s: string) { let h = 0; for (const ch of s || "") h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETA[h % PALETA.length]; }
function formatarFone(f?: string | null) {
  const d = String(f || "").replace(/\D/g, "");
  if (d.length === 13) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 8)}-${d.slice(8)}`;
  return f || "";
}
function horaLista(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isToday(d)) return format(d, "HH:mm");
  if (isYesterday(d)) return "ontem";
  const dias = differenceInDays(new Date(), d);
  if (dias < 31) return `há ${dias} dias`;
  const meses = Math.round(dias / 30);
  return meses < 12 ? `há ${meses} ${meses === 1 ? "mês" : "meses"}` : format(d, "dd/MM/yy");
}
function rotuloDia(d: Date) {
  if (isToday(d)) return "Hoje";
  if (isYesterday(d)) return "Ontem";
  if (differenceInDays(new Date(), d) < 7) { const s = format(d, "EEEE", { locale: ptBR }); return s.charAt(0).toUpperCase() + s.slice(1); }
  return format(d, "dd/MM/yyyy");
}
function previaTexto(p: any) {
  if (!p) return "";
  const t = String(p.messageType || "text");
  if (t === "audio") return "🎤 Áudio";
  if (t === "image") return "📷 " + (p.content && !/^\[?imagem/i.test(p.content) ? p.content : "Imagem");
  if (t === "video") return "🎬 Vídeo";
  if (t === "document") return "📄 " + (p.filename || p.content || "Documento");
  if (t === "location") return "📍 Localização";
  return String(p.content || "").replace(/\s+/g, " ");
}
// Midia antiga que nao existe mais no servidor (links do WhatsApp vencem; arquivos do
// armazenamento antigo foram apagados): mostra um aviso em vez de ficar tentando carregar.
function MidiaIndisponivel({ tipo }: { tipo: string }) {
  return <div className="text-xs italic text-gray-500 bg-gray-50 border border-dashed rounded-lg px-3 py-2">{tipo} não está mais disponível</div>;
}
function Imagem({ url }: { url: string }) {
  const [erro, setErro] = useState(false);
  if (erro) return <MidiaIndisponivel tipo="Imagem" />;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="" loading="lazy" onError={() => setErro(true)} className="rounded-lg max-w-[300px] max-h-[320px] object-cover" /></a>;
}
function Midia({ url, tipo }: { url: string; tipo: "audio" | "video" }) {
  const [erro, setErro] = useState(false);
  if (erro) return <MidiaIndisponivel tipo={tipo === "audio" ? "Áudio" : "Vídeo"} />;
  return tipo === "audio"
    ? <audio controls preload="none" src={url} onError={() => setErro(true)} className="w-[260px] max-w-full" />
    : <video controls preload="none" src={url} onError={() => setErro(true)} className="rounded-lg max-w-[300px]" />;
}
function Ticks({ ack, em, className = "" }: { ack?: number; em?: string | Date; className?: string }) {
  if (ack === undefined || ack === null) return null;
  // Sem confirmacao do WhatsApp: relogio so enquanto a mensagem e recente. Mensagem
  // automatica antiga sem status gravado nao ganha icone (nao da para afirmar nada).
  if (ack <= 0) return em && Date.now() - new Date(em).getTime() < 120000 ? <Clock className={`h-3 w-3 text-gray-400 ${className}`} /> : null;
  if (ack === 1) return <Check className={`h-3.5 w-3.5 text-gray-400 ${className}`} />;
  return <CheckCheck className={`h-3.5 w-3.5 ${ack >= 3 ? "text-sky-500" : "text-gray-400"} ${className}`} />;
}
function Avatar({ nome, tamanho = 40, cor }: { nome: string; tamanho?: number; cor?: string }) {
  return (
    <div className="rounded-full flex items-center justify-center text-white font-semibold shrink-0"
      style={{ width: tamanho, height: tamanho, background: cor || corDe(nome), fontSize: tamanho * 0.36 }}>
      {iniciais(nome)}
    </div>
  );
}
function BotaoIcone({ dica, onClick, ativo, children, testid, desabilitado }: any) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={onClick} disabled={desabilitado} data-testid={testid}
          className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${ativo ? "bg-[#e3e8fb] text-[#3b5bdb]" : "text-gray-500 hover:bg-gray-100"} disabled:opacity-40`}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{dica}</TooltipContent>
    </Tooltip>
  );
}

const EMOJIS = "😀 😁 😂 🤣 😊 😍 😘 😉 😎 🤩 🙂 🙃 😅 😇 🤗 🤔 😐 😴 😢 😭 😡 👍 👎 👏 🙏 💪 🤝 👋 ✌️ 👌 ❤️ 💚 💛 🔥 ✨ 🎉 ✅ ❌ ⚠️ 📦 🚚 🧃 🍊 🍍 🍓 🥭 🍋 💰 📍 📞 ⏰".split(" ");

export default function IntegraChat() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navegar] = useLocation();

  const [menuAberto, setMenuAberto] = useState(false);
  const [aba, setAba] = useState<Aba>("entrada");
  const [busca, setBusca] = useState("");
  const [maisAntigas, setMaisAntigas] = useState(false);
  // Acoes em massa (como no Umbler): selecionar varias conversas e aplicar uma acao.
  const [modoSelecao, setModoSelecao] = useState(false);
  const [selecaoMassa, setSelecaoMassa] = useState<Set<string>>(new Set());
  const [acaoMassa, setAcaoMassa] = useState<string>("finalizar");
  const [etiquetaMassa, setEtiquetaMassa] = useState<string>("");
  const [menuAcaoAberto, setMenuAcaoAberto] = useState(false);
  const [mostrarFiltros, setMostrarFiltros] = useState(false);
  const [filtros, setFiltros] = useState<Filtros>(() => {
    try { const s = localStorage.getItem(CHAVE_FILTRO); return s ? { ...FILTRO_VAZIO, ...JSON.parse(s) } : FILTRO_VAZIO; } catch { return FILTRO_VAZIO; }
  });
  const [selecionada, setSelecionada] = useState<string | null>(() => new URLSearchParams(window.location.search).get("c"));
  const [painelContato, setPainelContato] = useState(false);
  // Largura da lista de conversas: arrastável pela borda (desktop), lembrada por navegador.
  const LISTA_MIN = 260, LISTA_MAX = 720;
  const [larguraLista, setLarguraLista] = useState<number>(() => {
    try { const v = Number(localStorage.getItem("integrachat_largura_lista")); return v >= LISTA_MIN && v <= LISTA_MAX ? v : 340; } catch { return 340; }
  });
  const [arrastandoDivisor, setArrastandoDivisor] = useState(false);
  function iniciarArraste(e: React.PointerEvent) {
    e.preventDefault();
    const x0 = e.clientX, w0 = larguraLista;
    let atual = w0;
    setArrastandoDivisor(true);
    const mover = (ev: PointerEvent) => {
      const max = Math.min(LISTA_MAX, window.innerWidth - 420);
      atual = Math.max(LISTA_MIN, Math.min(max, w0 + ev.clientX - x0));
      setLarguraLista(atual);
    };
    const soltar = () => {
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      document.body.style.cursor = ""; document.body.style.userSelect = "";
      setArrastandoDivisor(false);
      try { localStorage.setItem("integrachat_largura_lista", String(Math.round(atual))); } catch { }
    };
    document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
    window.addEventListener("pointermove", mover);
    window.addEventListener("pointerup", soltar);
  }
  // Celular: uma tela por vez (lista OU conversa), como o WhatsApp. O botão "voltar" do
  // aparelho volta da conversa para a lista.
  const [celular, setCelular] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const f = () => setCelular(mq.matches);
    mq.addEventListener?.("change", f);
    return () => mq.removeEventListener?.("change", f);
  }, []);
  useEffect(() => {
    if (!celular) return;
    const voltar = () => { setPainelContato(false); setSelecionada(null); };
    window.addEventListener("popstate", voltar);
    return () => window.removeEventListener("popstate", voltar);
  }, [celular]);
  function abrirConversa(id: string) {
    if (celular && !selecionada) { try { window.history.pushState({ chat: id }, ""); } catch { } }
    setSelecionada(id);
  }
  function fecharConversa() {
    if (celular && window.history.state?.chat) { window.history.back(); return; }
    setPainelContato(false); setSelecionada(null);
  }
  const [buscaConversaAberta, setBuscaConversaAberta] = useState(false);
  const [buscaConversa, setBuscaConversa] = useState("");
  const [texto, setTexto] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [legenda, setLegenda] = useState("");
  const [arrastando, setArrastando] = useState(false);
  const [novaAberta, setNovaAberta] = useState(false);
  const [qtdLista, setQtdLista] = useState(150);
  const [novoFone, setNovoFone] = useState("");
  const [novoNome, setNovoNome] = useState("");
  const [modo, setModo] = useState<"mensagem" | "nota">("mensagem");
  const [assinaturaOn, setAssinaturaOn] = useState(() => { try { return localStorage.getItem("integra-chat:assinatura-on") !== "off"; } catch { return true; } });
  const [assinatura, setAssinatura] = useState(() => { try { return localStorage.getItem("integra-chat:assinatura") || ""; } catch { return ""; } });
  const [gravando, setGravando] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const gravadorRef = useRef<MediaRecorder | null>(null);
  const pedacosRef = useRef<Blob[]>([]);
  const cancelarGravacaoRef = useRef(false);
  // "enviar" = vai como audio para o cliente; "ditar" = vira texto na caixa de mensagem
  const destinoGravacaoRef = useRef<"enviar" | "ditar">("enviar");
  const [gravandoDitado, setGravandoDitado] = useState(false);
  const [agendarAberto, setAgendarAberto] = useState(false);
  const [agendarTexto, setAgendarTexto] = useState("");
  const [agendarQuando, setAgendarQuando] = useState("");
  const [retomadaLabel, setRetomadaLabel] = useState("");
  const [retomadaParams, setRetomadaParams] = useState<string[]>([]);
  const fimRef = useRef<HTMLDivElement>(null);
  const coladoNoFim = useRef(true);
  const arquivoRef = useRef<HTMLInputElement>(null);
  const textoRef = useRef<HTMLTextAreaElement>(null);

  // ---------- presenca do atendente (mesma regra do chat antigo)
  useEffect(() => {
    const ping = () => fetch("/api/chat/agents/heartbeat", { method: "POST", credentials: "include" }).catch(() => {});
    ping();
    const t = setInterval(ping, 30000);
    return () => clearInterval(t);
  }, []);

  // ---------- dados
  const { data: conversasRaw = [], isLoading: carregandoLista } = useQuery<any[]>({ queryKey: ["/api/chat/conversations"], refetchInterval: 6000 });
  const { data: previewsData } = useQuery<{ previews: Record<string, any>; finalizadas: Record<string, string>; esperando: Record<string, boolean>; origem?: Record<string, string> }>({ queryKey: ["/api/integra-chat/previews"], refetchInterval: 6000 });
  const previews = previewsData?.previews || {};
  const finalizadas = previewsData?.finalizadas || {};
  const origemMap = previewsData?.origem || {};
  const esperandoMap = previewsData?.esperando || {};
  const { data: agentes = [] } = useQuery<any[]>({ queryKey: ["/api/chat/agents"] });
  const { data: onlineData } = useQuery<any>({ queryKey: ["/api/chat/agents/online"], refetchInterval: 30000 });
  const online: any[] = onlineData?.agents || [];
  const { data: canaisData } = useQuery<any>({ queryKey: ["/api/chat/umbler-talk/channels"], staleTime: 300000 });
  const canais: any[] = canaisData?.canais || [];
  const { data: etiquetasData } = useQuery<any>({ queryKey: ["/api/chat/labels"] });
  const etiquetas: any[] = etiquetasData?.labels || [];
  const { data: convEtiquetasData } = useQuery<any>({ queryKey: ["/api/chat/conversation-labels"], refetchInterval: 15000 });
  const { data: respostasData } = useQuery<any>({ queryKey: ["/api/chat/quick-templates"] });
  const respostas: any[] = Array.isArray(respostasData) ? respostasData : (respostasData?.templates || []);
  const { data: retomadaTemplates = [] } = useQuery<any[]>({
    queryKey: ["/api/chat/retomada/templates"], staleTime: 300000,
    queryFn: async () => { const r = await fetch("/api/chat/retomada/templates", { credentials: "include" }); if (!r.ok) return []; const d = await r.json(); return d.itens || []; },
  });

  const etiquetasPorConversa = useMemo(() => {
    const m: Record<string, string[]> = {};
    for (const it of (convEtiquetasData?.items || [])) (m[it.conversationId] ||= []).push(it.labelId);
    return m;
  }, [convEtiquetasData]);
  const etiquetaPorId = useMemo(() => Object.fromEntries(etiquetas.map((e: any) => [e.id, e])), [etiquetas]);
  const agentePorId = useMemo(() => Object.fromEntries(agentes.map((a: any) => [a.id, a])), [agentes]);
  const nomeCanal = (fone?: string | null) => {
    if (!fone) return "";
    const c = canais.find((x: any) => String(x.phone).replace(/\D/g, "") === String(fone).replace(/\D/g, ""));
    const fixos: Record<string, string> = { "6422": "LETÍCIA 6422", "8875": "GILMAR 8875", "9505": "CARLOS T 9505", "2946": "HONEST 2946" }; // numeros exclusivos (QR, fora do Umbler)
    return c?.nome || fixos[String(fone).replace(/\D/g, "").slice(-4)] || `…${String(fone).slice(-4)}`;
  };
  // chat_conversations.last_message_time vem 3h deslocado; a previa da ultima mensagem tem a hora certa.
  const horaConversa = (c: any) => previews[c.id]?.createdAt || c.lastMessageTime || c.createdAt;
  // Estabelecimento (nome fantasia > razão social > telefone) e, separado, a pessoa (contato).
  const nomeConversa = (c: any) => c?.fantasyName || c?.customerName || c?.contactName || formatarFone(c?.customerPhone);
  const contatoConversa = (c: any) => { const n = String(c?.contactName || "").trim(); return n && n.toLowerCase() !== String(nomeConversa(c)).toLowerCase() ? n : ""; };

  // Como no Umbler: Finalizados = finalizada por um atendente (qualquer mensagem nova depois
  // disso reabre); Entrada = toda conversa aberta; Esperando = aberta e com a ultima
  // mensagem do cliente, ou seja, esperando resposta nossa.
  const finalizada = (c: any) => {
    const f = finalizadas[c.id]; if (!f) return false;
    const ultima = new Date(horaConversa(c) || 0).getTime();
    return ultima <= new Date(f).getTime() + 1000;
  };
  const esperando = (c: any) => !!esperandoMap[c.id];
  const naAba = (c: any, a: Aba) => a === "finalizados" ? finalizada(c) : !finalizada(c) && (a === "entrada" || esperando(c));

  const filtradasSemAba = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const qd = q.replace(/\D/g, "");
    const agora = Date.now();
    const limite = filtros.periodo === "hoje" ? new Date().setHours(0, 0, 0, 0)
      : filtros.periodo === "7" ? agora - 7 * 864e5 : filtros.periodo === "30" ? agora - 30 * 864e5 : 0;
    return conversasRaw.filter((c: any) => {
      if (q) {
        const nome = String(nomeConversa(c)).toLowerCase();
        const okNome = nome.includes(q) || [c.customerName, c.fantasyName, c.contactName].some((x: any) => String(x || "").toLowerCase().includes(q));
        const okFone = qd.length >= 3 && String(c.customerPhone || "").includes(qd);
        if (!okNome && !okFone) return false;
      }
      const ets = etiquetasPorConversa[c.id] || [];
      if (filtros.etiquetas.length || filtros.semEtiqueta) {
        const ok = (filtros.semEtiqueta && ets.length === 0) || ets.some(e => filtros.etiquetas.includes(e));
        if (!ok) return false;
      }
      if (filtros.atendentes.length || filtros.semAtendente) {
        const ok = (filtros.semAtendente && !c.assignedAgentId) || (c.assignedAgentId && filtros.atendentes.includes(c.assignedAgentId))
          || (!!c.observador?.agentId && filtros.atendentes.includes(c.observador.agentId));
        if (!ok) return false;
      }
      if (filtros.canais.length && !filtros.canais.includes(String(c.channelPhone || "").replace(/\D/g, ""))) return false;
      if (limite && new Date(c.createdAt || 0).getTime() < limite) return false;
      return true;
    });
  }, [conversasRaw, busca, filtros, etiquetasPorConversa]);

  const contagem = useMemo(() => {
    const n = { entrada: 0, esperando: 0, finalizados: 0 };
    for (const c of filtradasSemAba) { if (finalizada(c)) n.finalizados++; else { n.entrada++; if (esperando(c)) n.esperando++; } }
    return n;
  }, [filtradasSemAba, previews, finalizadas, esperandoMap]);

  const lista = useMemo(() => {
    const arr = filtradasSemAba.filter((c: any) => naAba(c, aba));
    const t = (c: any) => new Date(horaConversa(c) || 0).getTime();
    arr.sort((a: any, b: any) => (maisAntigas ? t(a) - t(b) : t(b) - t(a)));
    return arr;
  }, [filtradasSemAba, aba, maisAntigas, previews, finalizadas, esperandoMap]);
  useEffect(() => { setQtdLista(150); }, [aba, busca, filtros, maisAntigas]);

  const conv = conversasRaw.find((c: any) => c.id === selecionada);

  const ACOES_MASSA: { v: string; r: string; d: string; icone: any }[] = [
    { v: "finalizar", r: "Finalizar conversas", d: "encerra o atendimento e tira o responsável", icone: CheckCircle2 },
    { v: "adicionar_etiqueta", r: "Adicionar etiqueta", d: "coloca a etiqueta escolhida", icone: Tag },
    { v: "remover_etiqueta", r: "Remover etiqueta", d: "tira a etiqueta escolhida", icone: Tag },
    { v: "marcar_lida", r: "Marcar como lida", d: "zera as mensagens não lidas", icone: MailOpen },
    { v: "marcar_nao_lida", r: "Marcar como não lida", d: "a última mensagem do cliente volta a contar como não lida", icone: Mail },
    { v: "tornar_privada", r: "Tornar conversa privada", d: "você assume a conversa e a IA sai", icone: Lock },
    { v: "liberar", r: "Liberar conversa", d: "tira o responsável", icone: LockOpen },
    { v: "executar_bot", r: "Executar bot", d: "devolve a conversa para a IA", icone: Bot },
  ];
  const acaoMassaInfo = ACOES_MASSA.find(a => a.v === acaoMassa) || ACOES_MASSA[0];
  const precisaEtiqueta = acaoMassa === "adicionar_etiqueta" || acaoMassa === "remover_etiqueta";
  const idsVisiveis = lista.slice(0, qtdLista).map((c: any) => String(c.id));
  const todasMarcadas = idsVisiveis.length > 0 && idsVisiveis.every((id: string) => selecaoMassa.has(id));
  function alternarSelecao(id: string) {
    setSelecaoMassa(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  function fecharSelecao() { setModoSelecao(false); setSelecaoMassa(new Set()); setMenuAcaoAberto(false); }
  useEffect(() => { setSelecaoMassa(new Set()); }, [aba]);
  const aplicarMassa = useMutation({
    mutationFn: () => postar("/api/integra-chat/acoes-em-massa", { ids: Array.from(selecaoMassa), acao: acaoMassa, labelId: precisaEtiqueta ? etiquetaMassa : undefined }),
    onSuccess: (d: any) => {
      const falhas = (d?.erros || []).length;
      toast({ title: `${acaoMassaInfo.r}: ${d?.ok || 0} de ${d?.total || 0}`, description: falhas ? `${falhas} não foram alteradas: ${d.erros[0].erro}` : undefined, variant: falhas && !d?.ok ? "destructive" : undefined });
      setSelecaoMassa(new Set());
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/previews"] });
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversation-labels"] });
    },
    onError: (e: any) => toast({ title: "Não foi possível aplicar", description: e?.message, variant: "destructive" }),
  });
  const qtdFiltros = filtros.etiquetas.length + filtros.atendentes.length + filtros.canais.length
    + (filtros.semEtiqueta ? 1 : 0) + (filtros.semAtendente ? 1 : 0) + (filtros.periodo !== "qualquer" ? 1 : 0);

  // ---------- mensagens
  // Mensagens: so as ultimas 200 ao abrir e as ultimas 40 a cada 3 s (junta pelo id).
  // "Carregar anteriores" busca mais 200 para tras.
  const [antigas, setAntigas] = useState<any[]>([]);
  const [temMaisAntigas, setTemMaisAntigas] = useState(false);
  const [carregandoAntigas, setCarregandoAntigas] = useState(false);
  const { data: iniData, isLoading: carregandoMsgs } = useQuery<any>({
    queryKey: ["/api/integra-chat/conversations", selecionada, "mensagens-ini"], enabled: !!selecionada, staleTime: Infinity,
    queryFn: async () => { const r = await fetch(`/api/integra-chat/conversations/${selecionada}/mensagens?limite=200`, { credentials: "include" }); if (!r.ok) throw new Error("Falha ao buscar mensagens"); return r.json(); },
  });
  const { data: recentesData } = useQuery<any>({
    queryKey: ["/api/chat/conversations", selecionada, "messages"], enabled: !!selecionada, refetchInterval: 3000,
    queryFn: async () => { const r = await fetch(`/api/integra-chat/conversations/${selecionada}/mensagens?limite=40`, { credentials: "include" }); if (!r.ok) throw new Error("Falha ao buscar mensagens"); return r.json(); },
  });
  useEffect(() => { setAntigas([]); setTemMaisAntigas(false); }, [selecionada]);
  useEffect(() => {
    if (!iniData) return;
    setTemMaisAntigas(!!iniData.temMais);
    // Ao abrir: vai para a última mensagem depois de desenhar (imagens mudam a altura).
    coladoNoFim.current = true;
    const t1 = setTimeout(() => fimRef.current?.scrollIntoView({ block: "end" }), 50);
    const t2 = setTimeout(() => fimRef.current?.scrollIntoView({ block: "end" }), 600);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [iniData]);
  const mensagensRaw = useMemo(() => {
    const m = new Map<string, any>();
    for (const x of antigas) m.set(x.id, x);
    for (const x of (iniData?.mensagens || [])) m.set(x.id, x);
    for (const x of (recentesData?.mensagens || [])) m.set(x.id, x);
    return Array.from(m.values());
  }, [antigas, iniData, recentesData]);
  async function carregarAnteriores() {
    if (!selecionada || carregandoAntigas || !mensagensRaw.length) return;
    setCarregandoAntigas(true);
    try {
      const primeira = mensagensRaw.reduce((a: any, b: any) => (new Date(a.createdAt) < new Date(b.createdAt) ? a : b));
      const r = await fetch(`/api/integra-chat/conversations/${selecionada}/mensagens?limite=200&antes=${encodeURIComponent(primeira.createdAt)}`, { credentials: "include" });
      const d = await r.json();
      setAntigas(prev => [...(d.mensagens || []), ...prev]);
      setTemMaisAntigas(!!d.temMais);
    } catch { } finally { setCarregandoAntigas(false); }
  }
  const mensagens = useMemo(() => {
    const arr = [...mensagensRaw].sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    // O envio pelo Umbler volta como eco "system" igual a mensagem "agent" ja gravada: mostra uma so.
    const out: any[] = [];
    for (const m of arr) {
      const dup = out.find(o => o.senderType !== "customer" && m.senderType !== "customer"
        && String(o.content || "").trim() === String(m.content || "").trim() && String(o.content || "").trim() !== ""
        && Math.abs(new Date(o.createdAt).getTime() - new Date(m.createdAt).getTime()) < 15000);
      if (dup) { if ((m.ack || 0) > (dup.ack || 0)) dup.ack = m.ack; continue; }
      out.push({ ...m });
    }
    return out;
  }, [mensagensRaw]);
  const { data: notasData } = useQuery<any>({
    queryKey: ["/api/integra-chat/conversations", selecionada, "notas"], enabled: !!selecionada, refetchInterval: 5000,
    queryFn: async () => { const r = await fetch(`/api/integra-chat/conversations/${selecionada}/notas`, { credentials: "include" }); return r.ok ? r.json() : { notas: [] }; },
  });
  const linhaTempo = useMemo(() => {
    const notas = (notasData?.notas || []).map((n: any) => ({ id: "nota-" + n.id, _nota: true, content: n.texto, autorNome: n.autorNome, createdAt: n.createdAt }));
    return [...mensagens, ...notas].sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [mensagens, notasData]);
  const termo = buscaConversa.trim().toLowerCase();
  const qtdAchados = termo ? mensagens.filter(m => String(m.content || "").toLowerCase().includes(termo)).length : 0;

  const ultimaQtd = useRef(0);
  const ultimoId = useRef<string>("");
  useEffect(() => {
    const ult = linhaTempo[linhaTempo.length - 1]?.id || "";
    if (ult !== ultimoId.current) { fimRef.current?.scrollIntoView({ block: "end" }); ultimoId.current = ult; }
    ultimaQtd.current = linhaTempo.length;
  }, [linhaTempo, selecionada]);

  // marca como lida ao abrir
  useEffect(() => {
    if (!selecionada) return;
    fetch(`/api/chat/conversations/${selecionada}/mark-read`, { method: "POST", credentials: "include" })
      .then(() => queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] })).catch(() => {});
    const u = new URL(window.location.href); u.searchParams.set("c", selecionada); window.history.replaceState(null, "", u.toString());
    setBuscaConversa(""); setBuscaConversaAberta(false); setTexto(""); setArquivo(null); setLegenda(""); setModo("mensagem");
    ultimaQtd.current = 0; ultimoId.current = "";
  }, [selecionada]);

  // ---------- regras de envio (as mesmas do chat antigo)
  const meuAgenteId = agentes.find((a: any) => a.userId === (user as any)?.id)?.id;
  const gestor = (user as any)?.role === "admin" || (user as any)?.role === "coordinator";
  const donoOnline = !!conv?.assignedAgentId && online.some((a: any) => a.id === conv.assignedAgentId);
  const iaAtendendo = !!conv?.iaAtendendo;
  // Regra 14/12/2026: qualquer atendente pode interromper a IA (quem escreve assume). A tag
  // da cadeia de entrada (dono/rodízio avisado) também não trava ninguém.
  const travada = !conv?.tagCadeia && (!gestor && !!conv?.assignedAgentId && conv.assignedAgentId !== "chatgpt" && conv.assignedAgentId !== meuAgenteId && donoOnline);
  const janelaTrava = !!(conv?.janela24h?.oficial && !conv?.janela24h?.aberta && conv?.janela24h?.bloqueia);
  const donoNome = iaAtendendo ? "IA de Atendimento" : (agentePorId[conv?.assignedAgentId]?.name || "outro atendente");
  const podeEnviar = !!conv && !travada && !janelaTrava;
  // Captura da conversa da IA (regra do Flavio, 14/12): só responde quem capturar.
  const { data: capturaData } = useQuery<any>({
    queryKey: ["/api/integra-chat/conversations", selecionada, "captura"], enabled: !!selecionada, refetchInterval: 8000,
    queryFn: async () => { const r = await fetch(`/api/integra-chat/conversations/${selecionada}/captura`, { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const capturaAtual = capturaData?.captura || null;
  const capturadaPorMim = !!capturaAtual && String(capturaAtual.userId) === String((user as any)?.id);
  const capturar = useMutation({
    mutationFn: () => postar(`/api/integra-chat/conversations/${selecionada}/capturar`, {}),
    onSuccess: () => { toast({ title: "Conversa capturada", description: "A IA saiu. Ao terminar, finalize a conversa. Sem resposta sua por 1 hora, ela volta para a IA." }); invalidar(); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "captura"] }); },
    onError: (e: any) => toast({ title: "Não capturou", description: e.message, variant: "destructive" }),
  });
  // OBSERVAR (regra do Flavio, 15/12/2026): acompanha a conversa sem tirar a IA.
  const observacaoAtual = capturaData?.observacao || null;
  const observadaPorMim = !!observacaoAtual && String(observacaoAtual.userId) === String((user as any)?.id);
  const observar = useMutation({
    mutationFn: () => postar(`/api/integra-chat/conversations/${selecionada}/observar`, {}),
    onSuccess: () => { toast({ title: "Observando a conversa", description: "A IA continua atendendo. A conversa fica com você para acompanhar; capture se precisar assumir." }); invalidar(); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "captura"] }); },
    onError: (e: any) => toast({ title: "Não deu para observar", description: e.message, variant: "destructive" }),
  });
  const pararObservar = useMutation({
    mutationFn: () => postar(`/api/integra-chat/conversations/${selecionada}/parar-observar`, {}),
    onSuccess: () => { toast({ title: "Você parou de observar" }); invalidar(); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "captura"] }); },
    onError: (e: any) => toast({ title: "Não deu", description: e.message, variant: "destructive" }),
  });
  const devolverIA = useMutation({
    mutationFn: () => postar(`/api/integra-chat/conversations/${selecionada}/devolver-ia`, {}),
    onSuccess: () => { toast({ title: "Conversa devolvida para a IA" }); invalidar(); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "captura"] }); },
    onError: (e: any) => toast({ title: "Não devolveu", description: e.message, variant: "destructive" }),
  });
  const convFinalizada = !!conv && finalizada(conv);

  const invalidar = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations", selecionada, "messages"] });
    queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
    queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/previews"] });
  };
  async function postar(url: string, corpo: any, metodo = "POST") {
    const r = await fetch(url, { method: metodo, headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(corpo) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d?.success === false) throw new Error(d?.error || d?.message || `Erro ${r.status}`);
    return d;
  }

  // Editar / apagar a propria mensagem nos primeiros 3 minutos.
  const recarregarMensagens = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations", selecionada, "messages"] });
    queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "mensagens-ini"] });
  };
  const apagarMsg = useMutation({
    mutationFn: (id: string) => postar(`/api/integra-chat/mensagens/${id}/apagar`, {}),
    onSuccess: () => { recarregarMensagens(); toast({ title: "Mensagem apagada", description: "Saiu do WhatsApp do cliente e fica guardada no Integra." }); },
    onError: (e: any) => toast({ title: "Não foi possível apagar", description: e.message, variant: "destructive" }),
  });
  const editarMsg = useMutation({
    mutationFn: ({ id, texto }: { id: string; texto: string }) => postar(`/api/integra-chat/mensagens/${id}/editar`, { texto }),
    onSuccess: () => { recarregarMensagens(); toast({ title: "Mensagem editada" }); },
    onError: (e: any) => toast({ title: "Não foi possível editar", description: e.message, variant: "destructive" }),
  });

  const enviarTexto = useMutation({
    mutationFn: (conteudo: string) => postar(`/api/chat/conversations/${selecionada}/message`, { content: conteudo, senderType: "agent", messageType: "text" }),
    onSuccess: () => { setTexto(""); invalidar(); setTimeout(() => textoRef.current?.focus(), 0); },
    onError: (e: any) => toast({ title: "Mensagem não enviada", description: e.message, variant: "destructive" }),
  });
  const { data: agendadasData } = useQuery<any>({
    queryKey: ["/api/integra-chat/conversations", selecionada, "agendadas"], enabled: !!selecionada, refetchInterval: 15000,
    queryFn: async () => { const r = await fetch(`/api/integra-chat/conversations/${selecionada}/agendadas`, { credentials: "include" }); return r.ok ? r.json() : { agendadas: [] }; },
  });
  const agendadas: any[] = agendadasData?.agendadas || [];
  const pendentes = agendadas.filter((a: any) => a.status === "pendente" || a.status === "enviando" || a.status === "erro");
  const agendar = useMutation({
    mutationFn: () => postar(`/api/integra-chat/conversations/${selecionada}/agendadas`, { texto: assinar(agendarTexto.trim()), enviarEm: new Date(agendarQuando).toISOString() }),
    onSuccess: () => {
      toast({ title: "Mensagem agendada", description: format(new Date(agendarQuando), "dd/MM 'às' HH:mm") });
      setAgendarAberto(false); setAgendarTexto(""); setAgendarQuando("");
      if (agendarTexto.trim() === texto.trim()) setTexto("");
      queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "agendadas"] });
    },
    onError: (e: any) => toast({ title: "Não agendou", description: e.message, variant: "destructive" }),
  });
  const cancelarAgendada = useMutation({
    mutationFn: async (id: string) => { const r = await fetch(`/api/integra-chat/agendadas/${id}`, { method: "DELETE", credentials: "include" }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error || "Erro"); return d; },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "agendadas"] }),
    onError: (e: any) => toast({ title: "Não cancelou", description: e.message, variant: "destructive" }),
  });
  const enviarAudio = useMutation({
    mutationFn: async (blob: Blob) => {
      const fd = new FormData(); fd.append("file", blob, blob.type.includes("ogg") ? "audio.ogg" : "audio.webm");
      const r = await fetch("/api/integra-chat/audio", { method: "POST", body: fd, credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.url) throw new Error(d?.error || "Falha ao enviar o áudio");
      return postar(`/api/chat/conversations/${selecionada}/message`, { content: "", mediaUrl: d.url, messageType: "audio", senderType: "agent", metadata: { mediaFilename: "audio.ogg" } });
    },
    onSuccess: () => invalidar(),
    onError: (e: any) => toast({ title: "Áudio não enviado", description: e.message, variant: "destructive" }),
  });
  // Ditado: o atendente fala e o texto transcrito (Whisper) entra na caixa, para revisar antes de enviar.
  const transcreverDitado = useMutation({
    mutationFn: async (blob: Blob) => {
      const fd = new FormData(); fd.append("audio", blob, blob.type.includes("ogg") ? "ditado.ogg" : "ditado.webm");
      const r = await fetch("/api/agenda/transcribe", { method: "POST", body: fd, credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.text) throw new Error(d?.message || "Não foi possível transcrever");
      return String(d.text).trim();
    },
    onSuccess: (t: string) => {
      setTexto(atual => (atual && !/\s$/.test(atual) ? atual + " " : atual) + t);
      setTimeout(() => { const el = textoRef.current; if (el) { el.focus(); el.selectionStart = el.selectionEnd = el.value.length; } }, 0);
    },
    onError: (e: any) => toast({ title: "Ditado não transcrito", description: e.message, variant: "destructive" }),
  });
  async function iniciarGravacao(destino: "enviar" | "ditar" = "enviar") {
    if (destino === "enviar" ? !podeEnviar : !conv) return;
    destinoGravacaoRef.current = destino;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tipo = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm"].find(t => (window as any).MediaRecorder?.isTypeSupported?.(t)) || "";
      const rec = new MediaRecorder(stream, tipo ? { mimeType: tipo } : undefined);
      pedacosRef.current = []; cancelarGravacaoRef.current = false;
      rec.ondataavailable = (e) => { if (e.data.size) pedacosRef.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        setGravando(false); setGravandoDitado(false);
        if (cancelarGravacaoRef.current) return;
        const blob = new Blob(pedacosRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 1500) { toast({ title: "Áudio muito curto" }); return; }
        if (destinoGravacaoRef.current === "ditar") transcreverDitado.mutate(blob);
        else enviarAudio.mutate(blob);
      };
      rec.start(250);
      gravadorRef.current = rec; setSegundos(0); setGravando(true); setGravandoDitado(destino === "ditar");
    } catch {
      toast({ title: "Microfone bloqueado", description: "Libere o microfone para este site no navegador.", variant: "destructive" });
    }
  }
  function pararGravacao(cancelar: boolean) { cancelarGravacaoRef.current = cancelar; try { gravadorRef.current?.stop(); } catch { setGravando(false); } }
  useEffect(() => {
    if (!gravando) return;
    const t = setInterval(() => setSegundos(x => { if (x + 1 >= 300) pararGravacao(false); return x + 1; }), 1000);
    return () => clearInterval(t);
  }, [gravando]);
  useEffect(() => () => { if (gravadorRef.current?.state === "recording") pararGravacao(true); }, [selecionada]);
  const salvarNota = useMutation({
    mutationFn: (t: string) => postar(`/api/integra-chat/conversations/${selecionada}/notas`, { texto: t }),
    onSuccess: () => { setTexto(""); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", selecionada, "notas"] }); },
    onError: (e: any) => toast({ title: "Nota não salva", description: e.message, variant: "destructive" }),
  });
  const encaminhar = useMutation({
    mutationFn: ({ m, destino }: { m: any; destino: string }) => {
      const corpo: any = { content: m.content || "", senderType: "agent", messageType: m.messageType || "text" };
      if (m.mediaUrl) { corpo.mediaUrl = m.mediaUrl; corpo.metadata = m.metadata; }
      if (m.messageType === "location") { corpo.latitude = m.metadata?.latitude; corpo.longitude = m.metadata?.longitude; }
      return postar(`/api/chat/conversations/${destino}/message`, corpo);
    },
    onSuccess: (_d, v) => { toast({ title: "Mensagem encaminhada", description: nomeConversa(conversasRaw.find((c: any) => c.id === v.destino)) }); queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/previews"] }); },
    onError: (e: any) => toast({ title: "Não encaminhou", description: e.message, variant: "destructive" }),
  });
  const enviarArquivo = useMutation({
    mutationFn: async ({ f, cap }: { f: File; cap: string }) => {
      const fd = new FormData(); fd.append("file", f);
      const up = await fetch("/api/chat/upload", { method: "POST", body: fd, credentials: "include" }).then(r => r.json());
      if (!up?.success || !up?.file?.url) throw new Error(up?.error || "Falha no upload do arquivo");
      const tipo = f.type.startsWith("image/") ? "image" : f.type.startsWith("audio/") ? "audio" : f.type.startsWith("video/") ? "video" : "document";
      return postar(`/api/chat/conversations/${selecionada}/message`, { content: cap || "", mediaUrl: up.file.url, messageType: tipo, senderType: "agent", metadata: { mediaFilename: f.name, mediaSize: f.size } });
    },
    onSuccess: () => { setArquivo(null); setLegenda(""); invalidar(); },
    onError: (e: any) => toast({ title: "Arquivo não enviado", description: e.message, variant: "destructive" }),
  });
  const enviarLocalizacao = useMutation({
    mutationFn: () => new Promise((ok, erro) => navigator.geolocation.getCurrentPosition(
      p => postar(`/api/chat/conversations/${selecionada}/message`, { content: "Localização compartilhada", latitude: p.coords.latitude, longitude: p.coords.longitude, messageType: "location", senderType: "agent" }).then(ok, erro),
      () => erro(new Error("O navegador não liberou a localização")))),
    onSuccess: () => invalidar(),
    onError: (e: any) => toast({ title: "Localização não enviada", description: e.message, variant: "destructive" }),
  });
  const transferir = useMutation({
    mutationFn: (toAgentId: string) => apiRequest("POST", `/api/chat/conversations/${selecionada}/transfer`, { toAgentId }),
    onSuccess: () => { toast({ title: "Conversa transferida" }); invalidar(); },
    onError: (e: any) => toast({ title: "Não transferiu", description: e.message, variant: "destructive" }),
  });
  const mudarStatus = useMutation({
    mutationFn: (status: string) => postar(`/api/integra-chat/conversations/${selecionada}/finalizar`, { finalizar: status === "resolved" }),
    onSuccess: (_d, status) => { toast({ title: status === "resolved" ? "Conversa finalizada" : "Conversa reaberta" }); invalidar(); },
    onError: (e: any) => toast({ title: "Não alterou", description: e.message, variant: "destructive" }),
  });
  const salvarEtiquetas = useMutation({
    mutationFn: (labelIds: string[]) => apiRequest("POST", `/api/chat/conversations/${selecionada}/labels`, { labelIds }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/chat/conversation-labels"] }),
    onError: (e: any) => toast({ title: "Etiquetas não salvas", description: e.message, variant: "destructive" }),
  });
  // Numeros exclusivos (6422/8875) que este usuario pode usar para iniciar conversa.
  const { data: meusNumeros } = useQuery<any>({ queryKey: ["/api/chat/meus-numeros"], staleTime: 300000 });
  const [novoNumero, setNovoNumero] = useState<string>("");
  useEffect(() => {
    const ns = meusNumeros?.numeros || [];
    if (ns.length === 1 && !["admin", "administrative", "coordinator"].includes(String((user as any)?.role || ""))) setNovoNumero(ns[0].telefone);
  }, [meusNumeros]);
  const novaConversa = useMutation({
    mutationFn: () => postar("/api/chat/conversations/start", { customerPhone: novoFone.replace(/\D/g, ""), customerName: novoNome || `Cliente ${novoFone}`, ...(novoNumero ? { channelPhone: novoNumero } : {}) }),
    onSuccess: (d: any) => {
      setNovaAberta(false); setNovoFone(""); setNovoNome("");
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
      const id = d?.conversation?.id || d?.id || d?.conversationId; if (id) { setAba("entrada"); setSelecionada(id); }
    },
    onError: (e: any) => toast({ title: "Não iniciou a conversa", description: e.message, variant: "destructive" }),
  });
  const retomar = useMutation({
    mutationFn: () => postar(`/api/chat/conversations/${selecionada}/retomar`, { label: retomadaLabel, params: retomadaParams }),
    onSuccess: () => { setRetomadaLabel(""); setRetomadaParams([]); invalidar(); toast({ title: "Retomada enviada", description: "A janela reabre quando o cliente responder." }); },
    onError: (e: any) => toast({ title: "Não enviou", description: e.message, variant: "destructive" }),
  });

  const { data: vendedorData } = useQuery<any>({
    queryKey: ["/api/chat/customer-seller", conv?.customerPhone], enabled: painelContato && !!conv?.customerPhone,
    queryFn: async () => { const r = await fetch(`/api/chat/customer-seller/${conv.customerPhone}`, { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const { data: historico = [] } = useQuery<any[]>({
    queryKey: ["/api/chat/conversations", selecionada, "assignment-history"], enabled: painelContato && !!selecionada,
    queryFn: async () => { const r = await fetch(`/api/chat/conversations/${selecionada}/assignment-history`, { credentials: "include" }); return r.ok ? r.json() : []; },
  });

  function enviar() {
    if (!conv) return;
    if (modo === "nota") { const t = texto.trim(); if (t && !salvarNota.isPending) salvarNota.mutate(t); return; }
    if (travada) { toast({ title: iaAtendendo ? "IA atendendo" : "Envio bloqueado", description: iaAtendendo ? "A IA está conduzindo este atendimento. Ela libera a conversa quando o cliente pedir uma pessoa." : `Conversa com ${donoNome}. Peça a transferência.`, variant: "destructive" }); return; }
    if (janelaTrava) { toast({ title: "Fora da janela de 24h", description: "Use a retomada com template aprovado.", variant: "destructive" }); return; }
    if (arquivo) { enviarArquivo.mutate({ f: arquivo, cap: legenda.trim() || texto.trim() }); setTexto(""); return; }
    const t = texto.trim(); if (!t || enviarTexto.isPending) return;
    enviarTexto.mutate(assinar(t));
  }
  const nomeAssinatura = (assinatura.trim() || String((user as any)?.firstName || (user as any)?.name || (user as any)?.username || "").trim());
  function assinar(t: string) { return assinaturaOn && nomeAssinatura ? `*${nomeAssinatura}:*\n${t}` : t; }
  function mudarAssinatura(on: boolean, nome?: string) {
    setAssinaturaOn(on); try { localStorage.setItem("integra-chat:assinatura-on", on ? "on" : "off"); } catch { }
    if (nome !== undefined) { setAssinatura(nome); try { localStorage.setItem("integra-chat:assinatura", nome); } catch { } }
  }
  function copiar(m: any) {
    const t = m.mediaUrl && !m.content ? mediaUrl(m.mediaUrl) : String(m.content || "");
    navigator.clipboard?.writeText(t).then(() => toast({ title: "Copiado" }), () => toast({ title: "Não copiou", variant: "destructive" }));
  }
  function inserirNoTexto(s: string) {
    const el = textoRef.current;
    if (!el) { setTexto(t => t + s); return; }
    const ini = el.selectionStart ?? texto.length, fim = el.selectionEnd ?? texto.length;
    const novo = texto.slice(0, ini) + s + texto.slice(fim);
    setTexto(novo);
    setTimeout(() => { el.focus(); el.selectionStart = el.selectionEnd = ini + s.length; }, 0);
  }
  function salvarFiltro() {
    try { localStorage.setItem(CHAVE_FILTRO, JSON.stringify(filtros)); toast({ title: "Filtro salvo", description: "Ele volta aplicado quando você abrir o Integra Chat." }); } catch { }
  }
  function limparFiltros() { setFiltros(FILTRO_VAZIO); try { localStorage.removeItem(CHAVE_FILTRO); } catch { } }
  const alternar = (lista: string[], v: string) => (lista.includes(v) ? lista.filter(x => x !== v) : [...lista, v]);

  // quem mandou a mensagem enviada (atendente, IA ou automacao)
  function autor(m: any) {
    const sid = String(m.senderId || "");
    if (sid.startsWith("agent:")) return { nome: sid.slice(6) === "whatsapp" || sid.slice(6) === "vendas" ? "IA" : sid.slice(6).replace(/_/g, " "), ia: true };
    const a = agentePorId[sid] || agentes.find((x: any) => x.userId === sid); if (a) return { nome: a.name, ia: false };
    if (m.senderType === "system") return { nome: "Honest", ia: false };
    return { nome: "Honest", ia: false };
  }

  function realcar(t: string) {
    if (!termo) return t;
    const partes = t.split(new RegExp(`(${termo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
    return partes.map((p, i) => p.toLowerCase() === termo ? <mark key={i} className="bg-yellow-200 rounded px-0.5">{p}</mark> : <Fragment key={i}>{p}</Fragment>);
  }
  function linkificar(t: string) {
    const partes = String(t || "").split(/(https?:\/\/[^\s]+)/g);
    return partes.map((p, i) => /^https?:\/\//.test(p)
      ? <a key={i} href={p} target="_blank" rel="noreferrer" className="text-[#3b5bdb] underline break-all">{p}</a>
      : <Fragment key={i}>{realcar(p)}</Fragment>);
  }
  function formatarWhats(t: string) {
    // *negrito* do WhatsApp
    const partes = String(t || "").split(/(\*[^*\n]+\*)/g);
    return partes.map((p, i) => /^\*[^*\n]+\*$/.test(p) ? <b key={i}>{linkificar(p.slice(1, -1))}</b> : <Fragment key={i}>{linkificar(p)}</Fragment>);
  }

  function corpoMensagem(m: any) {
    const url = mediaUrl(m.mediaUrl);
    const tipo = m.messageType;
    const legendaM = m.content && !/^\[(imagem|áudio|audio|vídeo|video|documento|mensagem de mídia|mídia: \w+)\]$/i.test(String(m.content).trim()) ? m.content : "";
    if (tipo === "image" && url) return <div><Imagem url={url} />{legendaM && <div className="mt-1 whitespace-pre-wrap">{formatarWhats(legendaM)}</div>}</div>;
    if (tipo === "audio" && url) return <div><Midia url={url} tipo="audio" />{legendaM && /🎤|transcri/i.test(legendaM) && <div className="mt-1 text-xs text-gray-500 italic whitespace-pre-wrap">{legendaM}</div>}</div>;
    if (tipo === "video" && url) return <div><Midia url={url} tipo="video" />{legendaM && <div className="mt-1 whitespace-pre-wrap">{formatarWhats(legendaM)}</div>}</div>;
    if (tipo === "document" && url) return (
      <div>
        <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-2 bg-white/70 border rounded-lg px-3 py-2 hover:bg-white">
          <FileText className="h-5 w-5 text-[#3b5bdb]" /><span className="text-sm truncate max-w-[220px]">{m.metadata?.mediaFilename || "Documento"}</span><Download className="h-4 w-4 text-gray-400" />
        </a>
        {legendaM && legendaM !== m.metadata?.mediaFilename && <div className="mt-1 whitespace-pre-wrap">{formatarWhats(legendaM)}</div>}
      </div>
    );
    if (tipo === "location") {
      const lat = m.metadata?.latitude, lng = m.metadata?.longitude;
      return lat && lng
        ? <a href={`https://maps.google.com/?q=${lat},${lng}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[#3b5bdb] underline"><MapPin className="h-4 w-4" />{m.content || "Localização"}</a>
        : <span className="flex items-center gap-1"><MapPin className="h-4 w-4" />{m.content || "Localização"}</span>;
    }
    return <div className="whitespace-pre-wrap break-words">{formatarWhats(m.content)}</div>;
  }

  // ---------- menu lateral
  const itensMenu = [
    { icone: MessageSquare, rotulo: "Conversas", rota: "/chat" },
    { icone: BarChart3, rotulo: "Gestão do atendimento", rota: "/chat/gestao" },
    { icone: Headphones, rotulo: "Atendimento (antigo)", rota: "/telemarketing/atendimento" },
    { icone: MessageSquareText, rotulo: "Respostas rápidas", rota: "/telemarketing/templates" },
    { icone: Users, rotulo: "Atendentes", rota: "/telemarketing/agentes" },
    { icone: Bot, rotulo: "Agentes de IA", rota: "/admin/agentes" },
    { icone: BarChart3, rotulo: "Relatórios", rota: "/relatorios" },
    { icone: Phone, rotulo: "Conexões do WhatsApp", rota: "/chat/conexoes" },
    { icone: Settings, rotulo: "Configurações", rota: "/admin/system" },
  ];

  return (
    <TooltipProvider delayDuration={300}>
      <div className={`h-[100dvh] w-screen flex overflow-hidden text-gray-800 ${celular ? "text-[15px]" : "text-[13px]"}`} style={{ background: FUNDO, paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }} data-testid="integra-chat">
        {/* MENU LATERAL */}
        <aside className={`${celular ? "hidden" : "flex"} flex-col shrink-0 text-white transition-all ${menuAberto ? "w-52" : "w-14"}`} style={{ background: AZUL }}>
          <div className="h-14 flex items-center gap-2 px-3">
            <button onClick={() => navegar("/")} className="h-8 w-8 rounded-lg bg-white/20 flex items-center justify-center font-bold" title="Início do Integra">I</button>
            {menuAberto && <span className="font-semibold text-base flex-1">Integra Chat</span>}
            {menuAberto && <button onClick={() => setMenuAberto(false)} className="opacity-80 hover:opacity-100"><ChevronLeft className="h-4 w-4" /></button>}
          </div>
          {!menuAberto && <button onClick={() => setMenuAberto(true)} className="mx-auto mb-2 opacity-80 hover:opacity-100" data-testid="menu-expandir"><ChevronRight className="h-4 w-4" /></button>}
          <nav className="flex-1 flex flex-col gap-1 px-2">
            {itensMenu.map(it => {
              const ativo = it.rota === "/chat";
              const Ico = it.icone;
              const botao = (
                <button key={it.rota} onClick={() => navegar(it.rota)}
                  className={`h-9 rounded-lg flex items-center gap-3 px-2.5 text-left ${ativo ? "bg-white/20" : "hover:bg-white/10"}`}>
                  <Ico className="h-[18px] w-[18px] shrink-0" />{menuAberto && <span className="truncate">{it.rotulo}</span>}
                </button>
              );
              return menuAberto ? botao : <Tooltip key={it.rota}><TooltipTrigger asChild>{botao}</TooltipTrigger><TooltipContent side="right">{it.rotulo}</TooltipContent></Tooltip>;
            })}
          </nav>
          <div className="p-2">
            <button onClick={() => navegar("/")} className="h-9 w-full rounded-lg flex items-center gap-3 px-2.5 hover:bg-white/10"><Home className="h-[18px] w-[18px]" />{menuAberto && <span>Voltar ao Integra</span>}</button>
            <div className="flex items-center gap-2 px-1.5 py-2">
              <Avatar nome={(user as any)?.name || (user as any)?.username || "Eu"} tamanho={30} cor="#ffffff33" />
              {menuAberto && <span className="truncate">{(user as any)?.name || (user as any)?.username}</span>}
            </div>
          </div>
        </aside>

        {/* PAINEL DE FILTROS */}
        {mostrarFiltros && (
          <div className={`${celular ? "fixed inset-0 z-40" : "w-64 shrink-0 border-r"} bg-white flex flex-col`} data-testid="painel-filtros">
            <div className="h-14 flex items-center justify-between px-4 border-b">
              <span className="font-semibold text-[15px]">Filtrar conversas</span>
              <button onClick={() => setMostrarFiltros(false)} className="text-gray-500 hover:text-gray-800"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex items-center justify-between px-4 py-2 text-xs text-gray-500">
              <span>{qtdFiltros ? `${qtdFiltros} filtro${qtdFiltros > 1 ? "s" : ""} ativo${qtdFiltros > 1 ? "s" : ""}` : "Nenhum filtro"}</span>
              {qtdFiltros > 0 && <button onClick={limparFiltros} className="text-[#3b5bdb] font-medium">Limpar</button>}
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-5">
              <section>
                <div className="flex items-center gap-1.5 text-gray-600 mb-2"><Tag className="h-3.5 w-3.5" />Etiquetas</div>
                <div className="flex flex-wrap gap-1.5">
                  <Chip ativo={filtros.semEtiqueta} onClick={() => setFiltros(f => ({ ...f, semEtiqueta: !f.semEtiqueta }))}>Sem etiqueta</Chip>
                  {etiquetas.map((e: any) => <Chip key={e.id} cor={e.color} ativo={filtros.etiquetas.includes(e.id)} onClick={() => setFiltros(f => ({ ...f, etiquetas: alternar(f.etiquetas, e.id) }))}>{e.name}</Chip>)}
                </div>
              </section>
              <section>
                <div className="flex items-center gap-1.5 text-gray-600 mb-2"><User className="h-3.5 w-3.5" />Atendentes</div>
                <div className="flex flex-wrap gap-1.5">
                  <Chip ativo={filtros.semAtendente} onClick={() => setFiltros(f => ({ ...f, semAtendente: !f.semAtendente }))}>Sem atendente</Chip>
                  {agentes.filter((a: any) => a.isActive !== false).map((a: any) => <Chip key={a.id} ativo={filtros.atendentes.includes(a.id)} onClick={() => setFiltros(f => ({ ...f, atendentes: alternar(f.atendentes, a.id) }))}>{a.name}</Chip>)}
                </div>
              </section>
              <section>
                <div className="flex items-center gap-1.5 text-gray-600 mb-2"><Phone className="h-3.5 w-3.5" />Canal</div>
                <div className="flex flex-wrap gap-1.5">
                  {canais.map((c: any) => { const d = String(c.phone).replace(/\D/g, ""); return <Chip key={d} ativo={filtros.canais.includes(d)} onClick={() => setFiltros(f => ({ ...f, canais: alternar(f.canais, d) }))}>{c.nome}</Chip>; })}
                </div>
              </section>
              <section>
                <div className="flex items-center gap-1.5 text-gray-600 mb-2"><Clock className="h-3.5 w-3.5" />Período de criação</div>
                <div className="flex flex-wrap gap-1.5">
                  {([["qualquer", "Qualquer"], ["hoje", "Hoje"], ["7", "7 dias"], ["30", "30 dias"]] as [Periodo, string][]).map(([v, r]) =>
                    <Chip key={v} ativo={filtros.periodo === v} onClick={() => setFiltros(f => ({ ...f, periodo: v }))}>{r}</Chip>)}
                </div>
              </section>
            </div>
            <div className="border-t p-3 flex items-center justify-between">
              <button onClick={salvarFiltro} className="text-[#3b5bdb] text-xs font-medium" data-testid="salvar-filtro">Salvar como filtro</button>
              <button onClick={() => setMostrarFiltros(false)} className="h-8 px-5 rounded-full text-white text-xs font-medium" style={{ background: AZUL }}>Concluir</button>
            </div>
          </div>
        )}

        {/* LISTA DE CONVERSAS */}
        <div className={`${celular ? (conv ? "hidden" : "w-full") : "shrink-0 border-r"} bg-white flex flex-col`} style={celular ? undefined : { width: larguraLista }}>
          <div className={`h-14 flex items-center justify-between px-3 ${celular ? "text-white" : ""}`} style={celular ? { background: AZUL } : undefined}>
            <div className="flex items-center gap-1">
              {celular && <button onClick={() => navegar("/")} className="h-9 w-9 -ml-1 rounded-full flex items-center justify-center" title="Voltar ao Integra" data-testid="voltar-integra"><ChevronLeft className="h-5 w-5" /></button>}
              {celular ? <span className="font-semibold text-lg">Integra Chat</span> : <span className="h-8 px-2.5 rounded-lg bg-[#e3e8fb] text-[#3b5bdb] flex items-center gap-1.5 font-medium"><MessageSquare className="h-4 w-4" />Conversas</span>}
            </div>
            <div className="flex items-center gap-1.5">
            <SinoNotificacoes celular={celular} />
            <Popover open={novaAberta} onOpenChange={setNovaAberta}>
              <PopoverTrigger asChild>
                <button className={`h-9 w-9 rounded-full flex items-center justify-center ${celular ? "bg-white/20 text-white" : "text-white"}`} style={celular ? undefined : { background: AZUL }} data-testid="nova-conversa"><Plus className="h-4 w-4" /></button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 space-y-2">
                <div className="font-semibold">Nova conversa</div>
                <input className="w-full border rounded-lg px-3 py-2" placeholder="Telefone com DDD" value={novoFone} onChange={e => setNovoFone(e.target.value)} data-testid="nova-fone" />
                <input className="w-full border rounded-lg px-3 py-2" placeholder="Nome (opcional)" value={novoNome} onChange={e => setNovoNome(e.target.value)} />
                {(meusNumeros?.numeros || []).length > 0 && (
                  <select className="w-full border rounded-lg px-3 py-2 bg-white" value={novoNumero} onChange={e => setNovoNumero(e.target.value)} data-testid="nova-numero">
                    <option value="">Número padrão da Honest</option>
                    {(meusNumeros.numeros as any[]).map((n: any) => <option key={n.canal} value={n.telefone}>Número {n.canal} ({n.dono})</option>)}
                  </select>
                )}
                <button disabled={novoFone.replace(/\D/g, "").length < 10 || novaConversa.isPending} onClick={() => novaConversa.mutate()}
                  className="w-full h-9 rounded-lg text-white font-medium disabled:opacity-50" style={{ background: AZUL }}>
                  {novaConversa.isPending ? "Abrindo…" : "Iniciar conversa"}
                </button>
              </PopoverContent>
            </Popover>
            </div>
          </div>
          <div className="flex items-center gap-1 px-3 pb-2">
            <div className="relative">
              <BotaoIcone dica="Filtrar conversas" ativo={mostrarFiltros || qtdFiltros > 0} onClick={() => setMostrarFiltros(v => !v)} testid="abrir-filtros"><Filter className="h-4 w-4" /></BotaoIcone>
              {qtdFiltros > 0 && <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full text-[10px] text-white flex items-center justify-center" style={{ background: AZUL }}>{qtdFiltros}</span>}
            </div>
            <div className="flex-1 relative">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar conversa" data-testid="buscar-conversa"
                className="w-full h-8 pl-8 pr-7 rounded-lg bg-transparent outline-none focus:bg-gray-50" />
              {busca && <button onClick={() => setBusca("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400"><X className="h-3.5 w-3.5" /></button>}
            </div>
            <BotaoIcone dica={maisAntigas ? "Mais antigas primeiro" : "Mais recentes primeiro"} onClick={() => setMaisAntigas(v => !v)} testid="ordenar">
              {maisAntigas ? <ArrowUpWideNarrow className="h-4 w-4" /> : <ArrowDownWideNarrow className="h-4 w-4" />}
            </BotaoIcone>
            <BotaoIcone dica="Selecionar conversas (ações em massa)" ativo={modoSelecao} onClick={() => (modoSelecao ? fecharSelecao() : setModoSelecao(true))} testid="modo-selecao">
              <ListChecks className="h-4 w-4" />
            </BotaoIcone>
          </div>
          {etiquetas.length > 0 && (() => {
            const valorEtiqueta = filtros.semEtiqueta && !filtros.etiquetas.length ? "__sem__"
              : filtros.etiquetas.length === 1 && !filtros.semEtiqueta ? filtros.etiquetas[0]
              : (filtros.etiquetas.length || filtros.semEtiqueta) ? "__varias__" : "";
            const corSel = etiquetaPorId[valorEtiqueta]?.color;
            return (
              <div className="flex items-center gap-2 px-3 pb-2" data-testid="filtro-rapido-etiquetas">
                <Tag className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                {corSel && <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: corSel }} />}
                <select value={valorEtiqueta} data-testid="filtro-etiqueta-select" title="Filtrar por etiqueta"
                  onChange={e => {
                    const v = e.target.value;
                    setFiltros(f => v === "" ? { ...f, etiquetas: [], semEtiqueta: false }
                      : v === "__sem__" ? { ...f, etiquetas: [], semEtiqueta: true }
                      : v === "__varias__" ? f
                      : { ...f, etiquetas: [v], semEtiqueta: false });
                  }}
                  className={`flex-1 h-8 px-2 rounded-lg border text-xs bg-white outline-none ${valorEtiqueta ? "border-[#3b5bdb] text-[#3b5bdb] font-medium" : "text-gray-600"}`}>
                  <option value="">Todas as etiquetas</option>
                  {etiquetas.map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  <option value="__sem__">Sem etiqueta</option>
                  {valorEtiqueta === "__varias__" && <option value="__varias__">Várias (pelo filtro)</option>}
                </select>
                {valorEtiqueta && <button onClick={() => setFiltros(f => ({ ...f, etiquetas: [], semEtiqueta: false }))} className="text-gray-400 hover:text-gray-700" title="Limpar etiqueta" data-testid="limpar-etiqueta"><X className="h-3.5 w-3.5" /></button>}
              </div>
            );
          })()}
          {modoSelecao && (
            <div className="mx-3 mb-2 p-2 rounded-lg border bg-white space-y-2" data-testid="barra-acoes-massa">
              <div className="flex items-center gap-2">
                <button onClick={() => setSelecaoMassa(todasMarcadas ? new Set() : new Set(idsVisiveis))} data-testid="selecionar-todas"
                  className={`h-4 w-4 rounded border flex items-center justify-center ${todasMarcadas ? "border-[#3b5bdb] bg-[#3b5bdb]" : "border-gray-400"}`}
                  title={todasMarcadas ? "Desmarcar todas" : "Marcar todas da lista"}>
                  {todasMarcadas && <Check className="h-3 w-3 text-white" />}
                </button>
                <span className="flex-1 font-semibold text-xs">{selecaoMassa.size ? `${selecaoMassa.size} selecionada${selecaoMassa.size > 1 ? "s" : ""}` : "Selecione uma conversa"}</span>
                <button onClick={fecharSelecao} className="text-gray-500" title="Sair da seleção"><X className="h-4 w-4" /></button>
              </div>
              <div className="flex items-center gap-2">
                <Popover open={menuAcaoAberto} onOpenChange={setMenuAcaoAberto}>
                  <PopoverTrigger asChild>
                    <button className="flex-1 h-8 px-2 rounded-lg border flex items-center gap-2 text-xs text-left" data-testid="escolher-acao-massa">
                      <acaoMassaInfo.icone className="h-3.5 w-3.5 text-gray-600" /><span className="flex-1 truncate" title={acaoMassaInfo.d}>{acaoMassaInfo.r}</span><ChevronRight className="h-3.5 w-3.5 rotate-90 text-gray-400" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-72 p-1">
                    {ACOES_MASSA.map(a => (
                      <button key={a.v} onClick={() => { setAcaoMassa(a.v); setMenuAcaoAberto(false); }} data-testid={`acao-massa-${a.v}`}
                        className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-sm text-left ${acaoMassa === a.v ? "bg-[#e3e8fb]" : "hover:bg-gray-50"}`}>
                        {acaoMassa === a.v ? <Check className="h-4 w-4 shrink-0 text-[#3b5bdb]" /> : <a.icone className="h-4 w-4 shrink-0 text-gray-500" />}
                        <span className="flex flex-col leading-tight">{a.r}<span className="text-[11px] text-gray-500">{a.d}</span></span>
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
                <button disabled={!selecaoMassa.size || (precisaEtiqueta && !etiquetaMassa) || aplicarMassa.isPending}
                  onClick={() => {
                    const n = selecaoMassa.size;
                    if ((acaoMassa === "finalizar" || acaoMassa === "liberar" || acaoMassa === "executar_bot") && n > 1 && !window.confirm(`${acaoMassaInfo.r} em ${n} conversas?`)) return;
                    aplicarMassa.mutate();
                  }}
                  className="h-8 px-3 rounded-lg text-white text-xs font-medium disabled:opacity-40" style={{ background: AZUL }} data-testid="aplicar-acao-massa">
                  {aplicarMassa.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Aplicar"}
                </button>
              </div>
              {precisaEtiqueta && (
                <select value={etiquetaMassa} onChange={e => setEtiquetaMassa(e.target.value)} className="w-full h-8 px-2 rounded-lg border text-xs bg-white" data-testid="etiqueta-acao-massa">
                  <option value="">Escolha a etiqueta…</option>
                  {etiquetas.map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              )}
            </div>
          )}
          <div className="mx-3 mb-2 p-1 rounded-full bg-[#eef1fb] grid grid-cols-3 gap-1">
            {([["entrada", "Entrada"], ["esperando", "Esperando"], ["finalizados", "Finalizados"]] as [Aba, string][]).map(([v, r]) => (
              <button key={v} onClick={() => setAba(v)} data-testid={`aba-${v}`}
                className={`h-7 rounded-full text-xs font-medium transition-colors ${aba === v ? "text-white" : "text-gray-600 hover:text-gray-900"}`}
                style={aba === v ? { background: AZUL } : undefined}>
                {r}{v !== "finalizados" && contagem[v] > 0 && <span className="ml-1 opacity-80">{contagem[v] > 99 ? "+99" : contagem[v]}</span>}
              </button>
            ))}
          </div>
          {qtdFiltros > 0 && !mostrarFiltros && (
            <div className="mx-3 mb-2 px-3 py-1.5 rounded-lg bg-[#eef1fb] flex items-center justify-between text-xs">
              <span className="flex items-center gap-1 text-gray-600"><Filter className="h-3 w-3" />{qtdFiltros} filtro{qtdFiltros > 1 ? "s" : ""}</span>
              <span className="flex items-center gap-2"><button className="text-[#3b5bdb]" onClick={() => setMostrarFiltros(true)}>Editar</button><button onClick={limparFiltros} className="text-gray-500"><X className="h-3 w-3" /></button></span>
            </div>
          )}
          {aba !== "finalizados" && (
            <div className="px-3 py-1 flex items-center gap-3 text-[10px] text-gray-500 border-b border-gray-100" data-testid="legenda-origem">
              <span>Iniciada por:</span>
              {(Object.keys(CORES_ORIGEM) as (keyof typeof CORES_ORIGEM)[]).map(k => (
                <span key={k} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: CORES_ORIGEM[k].borda }} />{CORES_ORIGEM[k].rotulo}</span>
              ))}
            </div>
          )}
          <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-2" data-testid="lista-conversas" onScroll={e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 300 && qtdLista < lista.length) setQtdLista(q => q + 150); }}>
            {carregandoLista && <div className="p-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-[#3b5bdb]" /></div>}
            {!carregandoLista && lista.length === 0 && <div className="p-6 text-center text-gray-400 text-xs">
              Nenhuma conversa aqui
              {/* A busca vale para a aba aberta: avisa quando o que foi buscado esta em outra aba. */}
              {busca.trim() && (["entrada", "esperando", "finalizados"] as const).filter(a => a !== aba && contagem[a] > 0).map(a => (
                <button key={a} onClick={() => setAba(a as any)} className="block mx-auto mt-2 text-[#3b5bdb] hover:underline">
                  {contagem[a]} em {a === "entrada" ? "Entrada" : a === "esperando" ? "Esperando" : "Finalizados"} →
                </button>
              ))}
            </div>}
            {lista.slice(0, qtdLista).map((c: any) => {
              const p = previews[c.id];
              const nome = nomeConversa(c);
              const ets = (etiquetasPorConversa[c.id] || []).map(id => etiquetaPorId[id]).filter(Boolean);
              const at = c.assignedAgentId ? agentePorId[c.assignedAgentId] : null;
              const naoLidas = c.unreadCount || 0;
              // Cor pela origem da conversa ativa; finalizada volta ao padrao.
              const cor = finalizada(c) ? null : CORES_ORIGEM[origemMap[c.id] as keyof typeof CORES_ORIGEM] || null;
              const marcada = modoSelecao ? selecaoMassa.has(String(c.id)) : selecionada === c.id;
              return (
                <button key={c.id} onClick={() => (modoSelecao ? alternarSelecao(String(c.id)) : abrirConversa(c.id))} data-testid={`conversa-${c.id}`}
                  data-origem={cor ? origemMap[c.id] : undefined} title={cor ? `Iniciada ${cor.titulo}` : undefined}
                  style={{ borderLeft: `4px solid ${cor ? cor.borda : "transparent"}`, ...(!marcada && cor ? { background: cor.fundo } : {}) }}
                  className={`w-full text-left px-3 py-2.5 rounded-lg border border-gray-200 shadow-sm flex gap-3 ${marcada ? "bg-[#e3e8fb]" : cor ? "hover:brightness-[0.97]" : "hover:bg-gray-50"}`}>
                  {modoSelecao && (
                    <span className={`mt-3 h-4 w-4 shrink-0 rounded border flex items-center justify-center ${selecaoMassa.has(String(c.id)) ? "border-[#3b5bdb] bg-[#3b5bdb]" : "border-gray-400 bg-white"}`} data-testid={`marcar-${c.id}`}>
                      {selecaoMassa.has(String(c.id)) && <Check className="h-3 w-3 text-white" />}
                    </span>
                  )}
                  <div className="relative">
                    <Avatar nome={nome} tamanho={42} />
                    <span className="absolute -bottom-0.5 -left-0.5 h-4 w-4 rounded-full bg-[#7048e8] ring-2 ring-white flex items-center justify-center" title={nomeCanal(c.channelPhone)}>
                      <MessageSquare className="h-2.5 w-2.5 text-white" />
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`truncate flex-1 ${naoLidas ? "font-semibold" : "font-medium"}`}>{nome}{contatoConversa(c) && <span className="font-normal text-gray-500"> · {contatoConversa(c)}</span>}</span>
                      <span className={`text-[11px] shrink-0 ${naoLidas ? "text-[#3b5bdb] font-semibold" : "text-gray-400"}`}>{horaLista(horaConversa(c))}</span>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                      {p && p.senderType !== "customer" && <Ticks ack={p.ack} em={p.createdAt} />}
                      <span className="truncate flex-1 text-gray-500 text-xs">{previaTexto(p) || " "}</span>
                      {naoLidas > 0 && <span className="h-5 min-w-5 px-1.5 rounded-full text-white text-[10px] font-semibold flex items-center justify-center" style={{ background: AZUL }}>{naoLidas}</span>}
                    </div>
                    <div className="flex items-center gap-1 mt-1.5">
                      <div className="flex-1 flex flex-wrap gap-1 min-w-0">
                        {c.iaAtendendo && <span className="px-1.5 py-px rounded border border-violet-300 text-violet-700 text-[10px]">IA atendendo</span>}
                        {c.iaAtendendo && c.observador?.nome && <span className="px-1.5 py-px rounded border border-sky-300 bg-sky-50 text-sky-700 text-[10px] truncate max-w-[110px]" title={`${c.observador.nome} está observando — a IA continua atendendo`} data-testid="observador">👁 {String(c.observador.nome).split(/[\s@.]/)[0]}</span>}
                        {ets.slice(0, 3).map((e: any) => <span key={e.id} className="px-1.5 py-px rounded border text-[10px] truncate max-w-[90px]" style={{ borderColor: e.color || "#94a3b8", color: e.color || "#475569" }}>{e.name}</span>)}
                      </div>
                      {(() => {
                        // Quem responde pela conversa: IA, o atendente atribuído ou ninguém.
                        const nomeResp = at?.name || (c.assignedAgentName && c.assignedAgentName !== "ChatGPT" ? c.assignedAgentName : "");
                        if ((c.iaAtendendo && !(c.tagCadeia && nomeResp)) || c.assignedAgentName === "ChatGPT") return <span className="shrink-0 px-1.5 py-px rounded-full bg-violet-100 text-violet-700 text-[10px] font-medium" title="Atendida pela IA" data-testid="responsavel">🤖 IA</span>;
                        if (nomeResp) {
                          const primeiro = String(nomeResp).split(/[\s@.]/)[0];
                          return <span className="shrink-0 max-w-[110px] truncate px-1.5 py-px rounded-full text-white text-[10px] font-medium" style={{ background: c.assignedAgentColor || corDe(nomeResp) }} title={c.tagCadeia ? `Aguardando ${nomeResp} — a IA está atendendo enquanto isso` : `Responsável: ${nomeResp}`} data-testid="responsavel">{c.tagCadeia ? "⏳" : "👤"} {primeiro.charAt(0).toUpperCase() + primeiro.slice(1)}</span>;
                        }
                        return <span className="shrink-0 px-1.5 py-px rounded-full border border-dashed text-gray-400 text-[10px]" title="Sem atendente responsável" data-testid="responsavel">sem responsável</span>;
                      })()}
                      <span className="text-[10px] text-gray-400 border rounded px-1 py-px">{nomeCanal(c.channelPhone) || "—"}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        {!celular && (
          <div
            onPointerDown={iniciarArraste}
            onDoubleClick={() => { setLarguraLista(340); try { localStorage.removeItem("integrachat_largura_lista"); } catch { } }}
            className={`w-1.5 -ml-1 shrink-0 cursor-col-resize z-10 transition-colors ${arrastandoDivisor ? "bg-[#3b5bdb]/40" : "hover:bg-[#3b5bdb]/25"}`}
            title="Arraste para ajustar a largura (duplo clique volta ao padrão)"
            data-testid="divisor-lista-conversa"
          />
        )}

        {/* CONVERSA */}
        {!conv ? (
          <div className={`flex-1 ${celular ? "hidden" : "flex"} flex-col items-center justify-center text-gray-500 gap-3`}>
            <div className="h-20 w-20 rounded-2xl bg-white shadow-sm flex items-center justify-center"><MessageSquare className="h-9 w-9 text-[#3b5bdb]" /></div>
            <div className="text-base font-semibold text-gray-700">Selecione uma conversa</div>
          </div>
        ) : (
          <div className="flex-1 min-w-0 flex">
            <div className="flex-1 min-w-0 flex flex-col"
              onDragOver={e => { e.preventDefault(); if (podeEnviar && modo === "mensagem") setArrastando(true); }}
              onDragLeave={() => setArrastando(false)}
              onDrop={e => { e.preventDefault(); setArrastando(false); const f = e.dataTransfer.files?.[0]; if (f && podeEnviar && modo === "mensagem") setArquivo(f); }}>
              {/* topo */}
              <div className={`h-14 shrink-0 flex items-center border-b bg-[#eef1fb] ${celular ? "gap-2 px-1.5" : "gap-3 px-4"}`}>
                <button onClick={fecharConversa} className={`text-gray-500 hover:text-gray-700 ${celular ? "h-9 w-9 flex items-center justify-center shrink-0" : ""}`} data-testid="voltar-lista"><ChevronLeft className={celular ? "h-6 w-6" : "h-4 w-4"} /></button>
                <Avatar nome={nomeConversa(conv)} tamanho={34} />
                <div className={`min-w-0 ${celular ? "flex-1" : ""}`} onClick={() => { if (celular) setPainelContato(true); }}>
                  <div className="font-semibold truncate leading-tight">{nomeConversa(conv)}</div>
                  <div className={`flex items-center gap-1.5 text-[11px] text-gray-500 ${celular ? "whitespace-nowrap overflow-hidden" : ""}`}>
                    <span className="truncate">{formatarFone(conv.customerPhone)}</span>
                    {contatoConversa(conv)
                      ? <><span>·</span><span className="truncate font-medium text-gray-700" title="Contato / comprador" data-testid="contato-topo">{contatoConversa(conv)}</span></>
                      : !celular && <><span>·</span><button onClick={() => setPainelContato(true)} className="text-[#3b5bdb] hover:underline whitespace-nowrap" title="Informar o nome do comprador" data-testid="contato-topo-vazio">sem contato</button></>}
                    <span>·</span><span className="truncate">{nomeCanal(conv.channelPhone)}</span>
                    <TrocarNumero convId={conv.id} />
                    {!celular && <>
                    {(etiquetasPorConversa[conv.id] || []).map(id => etiquetaPorId[id]).filter(Boolean).map((e: any) =>
                      <span key={e.id} className="px-1.5 rounded border text-[10px]" style={{ borderColor: e.color, color: e.color }}>{e.name}</span>)}
                    <Popover>
                      <PopoverTrigger asChild><button className="text-gray-400 hover:text-[#3b5bdb]" title="Etiquetas"><Tag className="h-3.5 w-3.5" /></button></PopoverTrigger>
                      <PopoverContent className="w-60 p-2">
                        <div className="text-xs font-semibold mb-2">Etiquetas da conversa</div>
                        <div className="max-h-64 overflow-y-auto space-y-1">
                          {etiquetas.map((e: any) => {
                            const atuais = etiquetasPorConversa[conv.id] || [];
                            const marcada = atuais.includes(e.id);
                            return (
                              <label key={e.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-gray-50 cursor-pointer">
                                <input type="checkbox" checked={marcada} onChange={() => salvarEtiquetas.mutate(alternar(atuais, e.id))} />
                                <span className="h-2.5 w-2.5 rounded-full" style={{ background: e.color }} />{e.name}
                              </label>
                            );
                          })}
                          {etiquetas.length === 0 && <div className="text-xs text-gray-400">Nenhuma etiqueta criada</div>}
                        </div>
                      </PopoverContent>
                    </Popover>
                    </>}
                  </div>
                </div>
                {!celular && <div className="flex-1" />}
                <div className={`flex items-center ${celular ? "gap-0 overflow-x-auto max-w-[45%] shrink-0" : "gap-1"}`}>
                {conv.janela24h?.oficial && !celular && (
                  <span className={`text-[11px] px-2 py-1 rounded-full flex items-center gap-1 ${conv.janela24h.aberta ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}
                    title="Janela de 24h do WhatsApp oficial">
                    <Hourglass className="h-3 w-3" />{conv.janela24h.aberta ? `faltam ${Math.floor(conv.janela24h.restamMin / 60)}h${String(conv.janela24h.restamMin % 60).padStart(2, "0")}` : "janela fechada"}
                  </span>
                )}
                <BotaoIcone dica="Dados do contato" ativo={painelContato} onClick={() => setPainelContato(v => !v)} testid="acao-contato"><User className="h-4 w-4" /></BotaoIcone>
                <Popover>
                  <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
                    <button className="h-8 w-8 rounded-lg flex items-center justify-center text-gray-500 hover:bg-gray-100" data-testid="acao-transferir"><ArrowRightLeft className="h-4 w-4" /></button>
                  </PopoverTrigger></TooltipTrigger><TooltipContent side="bottom">Transferir</TooltipContent></Tooltip>
                  <PopoverContent align="end" className="w-64 p-2">
                    <div className="text-xs font-semibold mb-2">Transferir para</div>
                    <div className="max-h-72 overflow-y-auto">
                      {agentes.filter((a: any) => a.isActive !== false && a.id !== conv.assignedAgentId).map((a: any) => {
                        const on = online.some((o: any) => o.id === a.id);
                        return (
                          <button key={a.id} onClick={() => transferir.mutate(a.id)} disabled={transferir.isPending}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-50 text-left">
                            <Avatar nome={a.name} tamanho={24} /><span className="flex-1 truncate">{a.name}</span>
                            <span className={`h-2 w-2 rounded-full ${on ? "bg-emerald-500" : "bg-gray-300"}`} title={on ? "online" : "offline"} />
                          </button>
                        );
                      })}
                    </div>
                  </PopoverContent>
                </Popover>
                {convFinalizada
                  ? <BotaoIcone dica="Reabrir conversa" onClick={() => mudarStatus.mutate("in-progress")} testid="acao-reabrir"><RotateCcw className="h-4 w-4" /></BotaoIcone>
                  : <BotaoIcone dica="Finalizar conversa" onClick={() => mudarStatus.mutate("resolved")} testid="acao-finalizar"><Check className="h-4 w-4" /></BotaoIcone>}
                <Popover open={agendarAberto} onOpenChange={(v) => { setAgendarAberto(v); if (v) { setAgendarTexto(texto); if (!agendarQuando) { const d = new Date(Date.now() + 3600000); d.setMinutes(0, 0, 0); setAgendarQuando(format(d, "yyyy-MM-dd'T'HH:mm")); } } }}>
                  <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
                    <button className={`h-8 w-8 rounded-lg flex items-center justify-center hover:bg-gray-100 ${pendentes.length ? "text-[#3b5bdb]" : "text-gray-500"}`} data-testid="acao-agendar"><CalendarClock className="h-4 w-4" /></button>
                  </PopoverTrigger></TooltipTrigger><TooltipContent side="bottom">Agendar mensagem</TooltipContent></Tooltip>
                  <PopoverContent align="end" className="w-80 space-y-2">
                    <div className="font-semibold">Agendar mensagem</div>
                    <textarea value={agendarTexto} onChange={e => setAgendarTexto(e.target.value)} rows={4} placeholder="Mensagem" className="w-full border rounded-lg px-2.5 py-1.5 outline-none resize-none" data-testid="agendar-texto" />
                    <input type="datetime-local" value={agendarQuando} onChange={e => setAgendarQuando(e.target.value)} className="w-full border rounded-lg px-2.5 py-1.5" data-testid="agendar-quando" />
                    {assinaturaOn && nomeAssinatura && <div className="text-[11px] text-gray-500">Vai com a assinatura "{nomeAssinatura}".</div>}
                    <button disabled={!agendarTexto.trim() || !agendarQuando || agendar.isPending} onClick={() => agendar.mutate()}
                      className="w-full h-9 rounded-lg text-white font-medium disabled:opacity-50" style={{ background: AZUL }}>{agendar.isPending ? "Agendando…" : "Agendar"}</button>
                    {pendentes.length > 0 && (
                      <div className="pt-2 border-t space-y-1.5">
                        <div className="text-xs font-semibold text-gray-600">Agendadas</div>
                        {pendentes.map((a: any) => (
                          <div key={a.id} className="text-xs flex gap-2 items-start">
                            <div className="flex-1 min-w-0">
                              <div className={a.status === "erro" ? "text-red-600" : "text-gray-500"}>{format(new Date(a.enviarEm), "dd/MM HH:mm")} · {a.status === "erro" ? `não enviou: ${a.erro || ""}` : a.status === "enviando" ? "enviando" : a.autor}</div>
                              <div className="truncate">{a.texto}</div>
                            </div>
                            {a.status !== "enviando" && <button title="Cancelar" onClick={() => cancelarAgendada.mutate(a.id)} className="text-gray-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
                          </div>
                        ))}
                      </div>
                    )}
                  </PopoverContent>
                </Popover>
                <BotaoIcone dica="Buscar na conversa" ativo={buscaConversaAberta} onClick={() => { setBuscaConversaAberta(v => !v); setBuscaConversa(""); }} testid="acao-buscar"><Search className="h-4 w-4" /></BotaoIcone>
                {!celular && <BotaoIcone dica="Fechar" onClick={fecharConversa} testid="acao-fechar"><X className="h-4 w-4" /></BotaoIcone>}
                </div>
              </div>
              {celular && conv.janela24h?.oficial && (
                <div className={`px-3 py-1 text-[11px] flex items-center gap-1 ${conv.janela24h.aberta ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                  <Hourglass className="h-3 w-3" />{conv.janela24h.aberta ? `Janela de 24h: faltam ${Math.floor(conv.janela24h.restamMin / 60)}h${String(conv.janela24h.restamMin % 60).padStart(2, "0")}` : "Janela de 24h fechada"}
                </div>
              )}
              {buscaConversaAberta && (
                <div className="px-4 py-2 border-b bg-white flex items-center gap-2">
                  <Search className="h-4 w-4 text-gray-400" />
                  <input autoFocus value={buscaConversa} onChange={e => setBuscaConversa(e.target.value)} placeholder="Buscar nas mensagens desta conversa" className="flex-1 outline-none" />
                  {termo && <span className="text-xs text-gray-500">{qtdAchados} encontrada{qtdAchados === 1 ? "" : "s"}</span>}
                </div>
              )}

              {/* mensagens */}
              <div className={`flex-1 overflow-y-auto relative ${celular ? "px-2 py-3" : "px-6 py-4"}`} data-testid="mensagens"
                // Colado no fim: imagem/arquivo que termina de carregar depois (ex.: print do pedido)
                // empurrava a conversa e ela abria fora da ultima mensagem (teste 14/12).
                onScroll={e => { const el = e.currentTarget; coladoNoFim.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 120; }}
                onLoadCapture={() => { if (coladoNoFim.current) fimRef.current?.scrollIntoView({ block: "end" }); }}>
                {arrastando && <div className="absolute inset-2 z-10 rounded-xl border-2 border-dashed border-[#3b5bdb] bg-[#3b5bdb]/5 flex items-center justify-center text-[#3b5bdb] font-medium">Solte o arquivo para enviar</div>}
                {carregandoMsgs && <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-[#3b5bdb]" /></div>}
                {temMaisAntigas && !carregandoMsgs && (
                  <div className="flex justify-center mb-3">
                    <button onClick={carregarAnteriores} disabled={carregandoAntigas} className="text-xs px-3 py-1 rounded-full bg-white shadow-sm text-[#3b5bdb] hover:bg-gray-50" data-testid="carregar-anteriores">
                      {carregandoAntigas ? "Carregando…" : "Carregar mensagens anteriores"}
                    </button>
                  </div>
                )}
                {(() => {
                  let diaAnterior = "";
                  return linhaTempo.map((m: any, i: number) => {
                    const d = new Date(m.createdAt);
                    const dia = format(d, "yyyy-MM-dd");
                    const separador = dia !== diaAnterior; diaAnterior = dia;
                    if (m._nota) {
                      if (termo && !String(m.content || "").toLowerCase().includes(termo)) return separador ? <Fragment key={m.id} /> : null;
                      return (
                        <Fragment key={m.id}>
                          {separador && <div className="flex justify-center my-3"><span className="text-[11px] text-gray-500 bg-white/80 rounded-full px-3 py-0.5 shadow-sm">{rotuloDia(d)}</span></div>}
                          <div className="flex justify-center mb-2">
                            <div className={`${celular ? "max-w-[90%]" : "max-w-[70%]"} rounded-xl px-3 py-2 bg-[#fff8db] border border-[#f5e3a3] shadow-sm`} data-testid="nota">
                              <div className="text-[11px] font-semibold text-amber-800 mb-0.5 flex items-center gap-1"><StickyNote className="h-3 w-3" />Nota de {m.autorNome || "atendente"} · só a equipe vê</div>
                              <div className="whitespace-pre-wrap break-words">{linkificar(m.content)}</div>
                              <div className="text-right text-[10px] text-amber-700/70 mt-1">{format(d, "HH:mm")}</div>
                            </div>
                          </div>
                        </Fragment>
                      );
                    }
                    const minha = m.senderType !== "customer";
                    const a = minha ? autor(m) : null;
                    const achada = termo && String(m.content || "").toLowerCase().includes(termo);
                    if (termo && !achada) return separador ? <Fragment key={m.id} /> : null;
                    const nota = String(m.content || "").startsWith("[IA · lembrete]") || m.messageType === "note";
                    // 🔒 Visualizacao INTERNA (15/12, Flavio): registro do sistema que NUNCA saiu pelo WhatsApp
                    // (sender 'system' sem id externo — avisos do Integra Chat, IA, prospeccao). Cor propria,
                    // para nao se confundir com o que o cliente recebeu. Mensagem enviada tem external_id.
                    const interna = !nota && minha && String(m.senderId || "") === "system" && !m.externalId;
                    return (
                      <Fragment key={m.id || i}>
                        {separador && <div className="flex justify-center my-3"><span className="text-[11px] text-gray-500 bg-white/80 rounded-full px-3 py-0.5 shadow-sm">{rotuloDia(d)}</span></div>}
                        <div className={`group flex items-center gap-1 mb-2 ${minha ? "justify-end" : "justify-start"}`}>
                          {minha && <AcoesMensagem m={m} conversas={conversasRaw} nomeConversa={nomeConversa} atual={selecionada} onEncaminhar={(destino: string) => encaminhar.mutate({ m, destino })} onCopiar={() => copiar(m)}
                            meuId={user?.id} onApagar={() => { if (window.confirm("Apagar esta mensagem para o cliente? Ela continua guardada no Integra.")) apagarMsg.mutate(m.id); }}
                            onEditar={(texto: string) => editarMsg.mutate({ id: m.id, texto })} />}
                          <div className={`${celular ? "max-w-[85%]" : "max-w-[68%]"} min-w-0 rounded-xl px-3 py-2 shadow-sm ${nota ? "bg-amber-50 border border-amber-200" : interna ? "bg-slate-100 border border-dashed border-slate-300 text-slate-700" : minha ? "bg-[#e6f4dd] border border-[#d3ebc4]" : "bg-white"}`} data-interna={interna ? "1" : undefined}>
                            {interna ? <div className="text-[11px] font-semibold mb-0.5 text-slate-500">🔒 Interno · só a equipe vê</div>
                              : minha && <div className={`text-[11px] font-semibold mb-0.5 ${a?.ia ? "text-violet-700" : "text-gray-700"}`}>{a?.ia ? "🤖 " : ""}{a?.nome}:</div>}
                            <div className={(m.metadata as any)?.apagadaPeloAtendente ? "line-through opacity-50" : undefined}>{corpoMensagem(m)}</div>
                            {(m.metadata as any)?.apagadaPeloAtendente && (
                              <div className="mt-1 text-[10px] italic text-red-500" data-testid={`apagada-atendente-${m.id}`} title="Apagada para o cliente; continua guardada no Integra Chat">
                                🚫 Apagada por {(m.metadata as any).apagadaPeloAtendente.nome || "atendente"} — o cliente não vê mais
                              </div>
                            )}
                            {(m.metadata as any)?.apagadaNoWhatsapp && (
                              <div className="mt-1 text-[10px] italic text-red-500" data-testid={`apagada-${m.id}`} title="A mensagem foi apagada no WhatsApp, mas fica guardada no Integra Chat">
                                🚫 Apagada no WhatsApp {(m.metadata as any)?.apagadaPor === "celular" ? "pelo celular" : "pelo cliente"} — mantida no Integra
                              </div>
                            )}
                            <div className="flex items-center justify-end gap-1 mt-1 text-[10px] text-gray-400">
                              {(m.metadata as any)?.editada && <span className="italic" title={`Texto anterior: ${String((m.metadata as any).editada.anteriores?.[0]?.texto || "")}`}>editada</span>}
                              <span>{format(d, "HH:mm")}</span>{minha && <Ticks ack={m.ack} em={m.createdAt} />}
                            </div>
                          </div>
                          {!minha && <AcoesMensagem m={m} conversas={conversasRaw} nomeConversa={nomeConversa} atual={selecionada} onEncaminhar={(destino: string) => encaminhar.mutate({ m, destino })} onCopiar={() => copiar(m)} />}
                        </div>
                      </Fragment>
                    );
                  });
                })()}
                <div ref={fimRef} />
              </div>

              {/* campo de envio */}
              <div className={`${celular ? "px-1.5 pb-1.5" : "px-4 pb-3"} shrink-0`}>
                {travada && (
                  <div className="mb-2 px-3 py-2 rounded-lg bg-violet-50 text-violet-800 text-xs flex items-center gap-2"><Lock className="h-3.5 w-3.5 shrink-0" />
                    <span className="flex-1">{iaAtendendo ? "A IA está atendendo esta conversa. Para responder, capture a conversa." : `Conversa em atendimento por ${donoNome}. Peça a transferência.`}</span>
                    {iaAtendendo && (
                      <button onClick={() => capturar.mutate()} disabled={capturar.isPending} data-testid="capturar"
                        className="shrink-0 h-8 px-3 rounded-full text-white text-xs font-semibold disabled:opacity-50" style={{ background: AZUL }}>
                        {capturar.isPending ? "Capturando…" : "Capturar conversa"}
                      </button>
                    )}
                  </div>
                )}
                {!travada && iaAtendendo && !convFinalizada && (
                  <div className="mb-2 px-3 py-1.5 rounded-lg bg-violet-50 text-violet-800 text-xs flex flex-wrap items-center gap-2" data-testid="aviso-ia-atendendo">
                    <span>🤖</span>
                    <span className="flex-1 min-w-[180px]">
                      {observacaoAtual
                        ? (observadaPorMim ? "Você está observando. A IA continua atendendo; se responder ou capturar, você assume e a IA sai." : `A IA está atendendo, com ${observacaoAtual.nome || "outro atendente"} observando. Se você responder, assume a conversa e a IA sai.`)
                        : <>A IA está atendendo{conv?.tagCadeia && conv?.assignedAgentName ? ` (aguardando ${conv.assignedAgentName})` : ""}. Se você responder, assume a conversa e a IA sai.</>}
                    </span>
                    {!observacaoAtual && (
                      <button onClick={() => observar.mutate()} disabled={observar.isPending} data-testid="observar"
                        className="shrink-0 h-7 px-3 rounded-full border border-sky-400 bg-white text-sky-700 text-xs font-semibold disabled:opacity-50"
                        title="Acompanhar a conversa sem tirar a IA">
                        {observar.isPending ? "…" : "👁 Observar"}
                      </button>
                    )}
                    {(observadaPorMim || (observacaoAtual && gestor)) && (
                      <button onClick={() => pararObservar.mutate()} disabled={pararObservar.isPending} data-testid="parar-observar"
                        className="shrink-0 text-sky-700 text-xs font-medium underline">Parar de observar</button>
                    )}
                    {(!observacaoAtual || observadaPorMim || gestor) && (
                      <button onClick={() => capturar.mutate()} disabled={capturar.isPending} data-testid="capturar-ia"
                        className="shrink-0 h-7 px-3 rounded-full text-white text-xs font-semibold disabled:opacity-50" style={{ background: AZUL }}
                        title="Assumir o atendimento: a IA sai da conversa">
                        {capturar.isPending ? "Capturando…" : "Capturar"}
                      </button>
                    )}
                  </div>
                )}
                {capturaAtual && !convFinalizada && (
                  <div className="mb-2 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 text-xs flex items-center gap-2" data-testid="captura-info">
                    <span className="flex-1">{capturadaPorMim ? "Você capturou esta conversa. Ao terminar, finalize. Sem resposta sua por 1 hora, ela volta para a IA." : `Capturada por ${capturaAtual.nome || "outro atendente"}.`}</span>
                    {(capturadaPorMim || gestor) && <button onClick={() => devolverIA.mutate()} disabled={devolverIA.isPending} className="shrink-0 text-emerald-700 font-medium underline" data-testid="devolver-ia">Devolver à IA</button>}
                  </div>
                )}
                {convFinalizada && (
                  <div className="mb-2 px-3 py-2 rounded-lg bg-gray-100 text-gray-600 text-xs flex items-center justify-between">
                    <span>Conversa finalizada. Uma mensagem nova reabre a conversa.</span>
                    <button onClick={() => mudarStatus.mutate("in-progress")} className="text-[#3b5bdb] font-medium">Reabrir</button>
                  </div>
                )}
                {janelaTrava && !travada && (
                  <div className="mb-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs space-y-2">
                    <div className="text-amber-800 font-medium">Fora da janela de 24h: só sai template aprovado. A janela reabre quando o cliente responder.</div>
                    <select className="w-full border rounded px-2 py-1 bg-white" value={retomadaLabel}
                      onChange={e => { const lb = e.target.value; setRetomadaLabel(lb); const t = retomadaTemplates.find((x: any) => x.label === lb); setRetomadaParams(Array.from({ length: t?.variaveis || 0 }, () => "")); }}>
                      <option value="">Escolha o template…</option>
                      {retomadaTemplates.map((t: any) => <option key={t.label} value={t.label}>{t.nome || t.label}{t.categoria === "MARKETING" ? " (cobrado)" : ""}</option>)}
                    </select>
                    {retomadaParams.map((p, i) => <input key={i} className="w-full border rounded px-2 py-1" placeholder={`Campo {{${i + 1}}}`} value={p} onChange={e => setRetomadaParams(prev => prev.map((x, j) => j === i ? e.target.value : x))} />)}
                    {retomadaLabel && <div className="flex justify-end"><button disabled={retomar.isPending || retomadaParams.some(x => !x.trim())} onClick={() => retomar.mutate()} className="h-7 px-4 rounded-full text-white disabled:opacity-50" style={{ background: AZUL }}>{retomar.isPending ? "Enviando…" : "Enviar retomada"}</button></div>}
                  </div>
                )}
                <div className="flex justify-end items-center gap-1 mb-1.5">
                  {pendentes.length > 0 && (
                    <button onClick={() => setAgendarAberto(true)} className="mr-auto text-xs text-[#3b5bdb] flex items-center gap-1" data-testid="agendadas-aviso">
                      <CalendarClock className="h-3.5 w-3.5" />{pendentes.length} mensage{pendentes.length > 1 ? "ns agendadas" : "m agendada"}{pendentes.some((a: any) => a.status === "erro") ? " · uma falhou" : ""}
                    </button>
                  )}
                  <button onClick={() => setModo("mensagem")} data-testid="modo-mensagem"
                    className={`h-7 px-3 rounded-full text-xs flex items-center gap-1.5 ${modo === "mensagem" ? "text-white" : "text-gray-600 hover:bg-white"}`} style={modo === "mensagem" ? { background: AZUL } : undefined}>
                    <MessageSquare className="h-3.5 w-3.5" />Mensagem
                  </button>
                  <button onClick={() => setModo("nota")} data-testid="modo-nota"
                    className={`h-7 px-3 rounded-full text-xs flex items-center gap-1.5 ${modo === "nota" ? "bg-amber-400 text-amber-950" : "text-gray-600 hover:bg-white"}`}>
                    <StickyNote className="h-3.5 w-3.5" />Notas
                  </button>
                </div>
                <div className={`rounded-xl border ${modo === "nota" ? "bg-[#fff8db] border-amber-300" : podeEnviar ? "bg-white border-[#3b5bdb]/60" : "bg-white border-gray-200 opacity-70"}`}>
                  {arquivo && (
                    <div className="m-2 p-2 rounded-lg bg-[#eef1fb] flex items-center gap-2 text-xs">
                      <Paperclip className="h-4 w-4 text-[#3b5bdb]" /><span className="flex-1 truncate">{arquivo.name} · {(arquivo.size / 1024).toFixed(0)} KB</span>
                      <button onClick={() => setArquivo(null)} className="text-gray-500"><X className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                  <textarea ref={textoRef} value={texto} onChange={e => setTexto(e.target.value)} disabled={modo === "nota" ? !conv : !podeEnviar} data-testid="campo-mensagem"
                    onKeyDown={e => { if (!celular && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } }}
                    onPaste={e => { const f = e.clipboardData?.files?.[0]; if (f && podeEnviar && modo === "mensagem") { e.preventDefault(); setArquivo(f); } }}
                    placeholder={modo === "nota" ? (celular ? "Nota interna" : "Escreva uma nota interna — o cliente não vê") : arquivo ? "Legenda (opcional)" : (celular ? "Mensagem" : "Digite sua mensagem ou arraste um arquivo...")}
                    rows={Math.min(6, Math.max(1, texto.split("\n").length))}
                    className="w-full resize-none px-3 pt-2.5 outline-none bg-transparent disabled:cursor-not-allowed" />
                  <div className="flex items-center gap-1 px-2 pb-2">
                    {modo === "mensagem" && (<>
                    {!celular && <Popover>
                      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
                        <button disabled={!podeEnviar} className="h-8 w-8 rounded-lg flex items-center justify-center text-gray-500 hover:bg-gray-100 disabled:opacity-40" data-testid="menu-mais"><Plus className="h-4 w-4" /></button>
                      </PopoverTrigger></TooltipTrigger><TooltipContent>Mais</TooltipContent></Tooltip>
                      <PopoverContent side="top" align="start" className="w-48 p-1">
                        <button onClick={() => enviarLocalizacao.mutate()} className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-50"><MapPin className="h-4 w-4 text-gray-500" />Localização</button>
                        <button onClick={() => arquivoRef.current?.click()} className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-50"><FileText className="h-4 w-4 text-gray-500" />Documento</button>
                      </PopoverContent>
                    </Popover>}
                    <BotaoIcone dica="Enviar arquivo" desabilitado={!podeEnviar} onClick={() => arquivoRef.current?.click()} testid="anexar"><Paperclip className="h-4 w-4" /></BotaoIcone>
                    <input ref={arquivoRef} type="file" className="hidden" accept="image/*,audio/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                      onChange={e => { const f = e.target.files?.[0]; if (f) setArquivo(f); e.target.value = ""; }} />
                    <Popover>
                      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
                        <button disabled={!podeEnviar} className="h-8 w-8 rounded-lg flex items-center justify-center text-gray-500 hover:bg-gray-100 disabled:opacity-40" data-testid="respostas-rapidas"><MessageSquareText className="h-4 w-4" /></button>
                      </PopoverTrigger></TooltipTrigger><TooltipContent>Respostas rápidas</TooltipContent></Tooltip>
                      <PopoverContent side="top" align="start" className="w-80 p-2"><RespostasRapidas itens={respostas} onEscolher={(t: string) => inserirNoTexto(t)} /></PopoverContent>
                    </Popover>
                    </>)}
                    <Popover>
                      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
                        <button disabled={modo === "nota" ? !conv : !podeEnviar} className="h-8 w-8 rounded-lg flex items-center justify-center text-gray-500 hover:bg-gray-100 disabled:opacity-40" data-testid="emoji"><Smile className="h-4 w-4" /></button>
                      </PopoverTrigger></TooltipTrigger><TooltipContent>Emoji</TooltipContent></Tooltip>
                      <PopoverContent side="top" align="start" className="w-72 p-2">
                        <div className="grid grid-cols-9 gap-1">{EMOJIS.map(e => <button key={e} onClick={() => inserirNoTexto(e)} className="h-7 w-7 rounded hover:bg-gray-100 text-lg leading-none">{e}</button>)}</div>
                      </PopoverContent>
                    </Popover>
                    <div className="flex-1" />
                    {modo === "mensagem" && (
                      <div className="flex items-center gap-1.5 mr-1 text-xs text-gray-600">
                        <button type="button" role="switch" aria-checked={assinaturaOn} onClick={() => mudarAssinatura(!assinaturaOn)} data-testid="assinatura"
                          className={`h-4 w-7 rounded-full relative transition-colors ${assinaturaOn ? "" : "bg-gray-300"}`} style={assinaturaOn ? { background: AZUL } : undefined}>
                          <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${assinaturaOn ? "left-3.5" : "left-0.5"}`} />
                        </button>
                        {!celular && <span>Assinatura</span>}
                        <Popover>
                          <PopoverTrigger asChild><button title="Editar assinatura" className="text-gray-400 hover:text-gray-700"><PenLine className="h-3.5 w-3.5" /></button></PopoverTrigger>
                          <PopoverContent side="top" align="end" className="w-64 space-y-2">
                            <div className="text-xs font-semibold">Assinatura</div>
                            <input defaultValue={nomeAssinatura} onBlur={e => mudarAssinatura(assinaturaOn, e.target.value.trim())} placeholder="Seu nome" className="w-full border rounded-lg px-2.5 py-1.5" data-testid="assinatura-nome" />
                            <div className="text-[11px] text-gray-500">Vai no começo da mensagem, em negrito: *{nomeAssinatura || "Nome"}:*</div>
                          </PopoverContent>
                        </Popover>
                      </div>
                    )}
                    {!gravando && !arquivo && (
                      <button onClick={() => iniciarGravacao("ditar")} disabled={!conv || transcreverDitado.isPending}
                        title="Ditar: fale e o texto aparece na caixa para você revisar antes de enviar" data-testid="ditar"
                        className="h-9 w-9 rounded-full text-gray-600 hover:bg-gray-100 flex items-center justify-center disabled:opacity-40">
                        {transcreverDitado.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <AudioLines className="h-4 w-4" />}
                      </button>
                    )}
                    {gravando ? (
                        <div className="flex items-center gap-2" data-testid="gravando">
                          <span className={`h-2.5 w-2.5 rounded-full animate-pulse ${gravandoDitado ? "bg-[#3b5bdb]" : "bg-red-500"}`} />
                          {gravandoDitado && <span className="text-xs text-[#3b5bdb] font-medium">Ditando…</span>}
                          <span className="text-xs tabular-nums text-gray-700">{Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, "0")}</span>
                          <button onClick={() => pararGravacao(true)} title="Descartar" className="h-8 w-8 rounded-full text-gray-500 hover:bg-gray-100 flex items-center justify-center"><Trash2 className="h-4 w-4" /></button>
                          <button onClick={() => pararGravacao(false)} title={gravandoDitado ? "Parar e transcrever" : "Enviar áudio"} data-testid="parar-gravacao" className="h-9 w-9 rounded-full text-white flex items-center justify-center" style={{ background: AZUL }}>{gravandoDitado ? <Square className="h-4 w-4" /> : <Send className="h-4 w-4" />}</button>
                        </div>
                    ) : modo === "mensagem" && !texto.trim() && !arquivo ? (
                        <button onClick={() => iniciarGravacao("enviar")} disabled={!podeEnviar || enviarAudio.isPending} title="Gravar áudio" data-testid="gravar"
                          className="h-9 w-9 rounded-full text-white flex items-center justify-center disabled:opacity-40" style={{ background: AZUL }}>
                          {enviarAudio.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
                        </button>
                    ) : (
                    <button onClick={enviar} data-testid="enviar"
                      disabled={modo === "nota" ? (!texto.trim() || salvarNota.isPending) : (!podeEnviar || (!texto.trim() && !arquivo) || enviarTexto.isPending || enviarArquivo.isPending)}
                      className={`h-9 w-9 rounded-full flex items-center justify-center disabled:opacity-40 ${modo === "nota" ? "bg-amber-400 text-amber-950" : "text-white"}`} style={modo === "nota" ? undefined : { background: AZUL }}>
                      {enviarTexto.isPending || enviarArquivo.isPending || salvarNota.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : modo === "nota" ? <StickyNote className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                    </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* DADOS DO CONTATO */}
            {painelContato && (
              <aside className={`${celular ? "fixed inset-0 z-40" : "w-72 shrink-0 border-l"} bg-white flex flex-col`} data-testid="painel-contato" style={celular ? { paddingTop: "env(safe-area-inset-top)" } : undefined}>
                <div className="h-14 flex items-center justify-between px-4 border-b">
                  <span className="font-semibold">Dados do contato</span>
                  <button onClick={() => setPainelContato(false)} className="text-gray-500"><X className="h-4 w-4" /></button>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  <div className="flex flex-col items-center gap-2 text-center">
                    <Avatar nome={nomeConversa(conv)} tamanho={64} />
                    <NomeCliente convId={conv.id} nomeAtual={nomeConversa(conv)} />
                    <div className="text-gray-500">{formatarFone(conv.customerPhone)}</div>
                  </div>
                  <ContatoCliente convId={conv.id} />
                  <Info rotulo="Cliente no Integra" valor={conv.customerLinked ? (conv.fantasyName || conv.customerName || "Vinculado") : "Não vinculado"} />
                  <Info rotulo="Vendedor da carteira" valor={vendedorData?.sellerName || "—"} />
                  <Info rotulo="Canal" valor={nomeCanal(conv.channelPhone) || "—"} />
                  <Info rotulo="Atendente" valor={conv.iaAtendendo ? "IA de Atendimento" : (agentePorId[conv.assignedAgentId]?.name || conv.assignedAgentName || "Sem atendente")} />
                  <Info rotulo="Criada em" valor={conv.createdAt ? format(new Date(conv.createdAt), "dd/MM/yyyy HH:mm") : "—"} />
                  {conv.customerId && conv.customerLinked && (
                    <button onClick={() => navegar(`/extrato-cliente?customerId=${conv.customerId}`)} className="w-full h-8 rounded-lg border text-[#3b5bdb] font-medium hover:bg-[#eef1fb]">Abrir extrato do cliente</button>
                  )}
                  {historico.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold text-gray-600 mb-2">Histórico de atendimento</div>
                      <div className="space-y-1.5">
                        {historico.slice(0, 15).map((h: any, i: number) => (
                          <div key={h.id || i} className="text-xs text-gray-600 flex gap-2">
                            <span className="text-gray-400 shrink-0">{h.createdAt || h.assignedAt ? format(new Date(h.createdAt || h.assignedAt), "dd/MM HH:mm") : ""}</span>
                            <span className="truncate">{h.toAgentName || h.agentName || agentePorId[h.toAgentId || h.agentId]?.name || h.action || "—"}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

function Chip({ ativo, onClick, children, cor }: any) {
  return (
    <button type="button" onClick={onClick}
      className={`px-2 py-0.5 rounded-full border text-xs transition-colors ${ativo ? "text-white border-transparent" : "bg-white hover:bg-gray-50"}`}
      style={ativo ? { background: cor || AZUL } : { borderColor: cor || "#d0d5e2", color: cor || "#4b5563" }}>
      {children}
    </button>
  );
}
// 🔔 Notificações no celular (Web Push): avisa mensagem nova mesmo com o Integra fechado.
function b64ParaUint8(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function SinoNotificacoes({ celular }: { celular: boolean }) {
  const { toast } = useToast();
  const suporta = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [estado, setEstado] = useState<"carregando" | "ativo" | "inativo" | "bloqueado" | "sem-suporte">(suporta ? "carregando" : "sem-suporte");
  const [modo, setModo] = useState<"minhas" | "todas">("minhas");
  const [aberto, setAberto] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const instalado = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as any).standalone === true;
  const verificar = async () => {
    if (!suporta) return;
    if (Notification.permission === "denied") { setEstado("bloqueado"); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) { setEstado("inativo"); return; }
      const r = await fetch("/api/push/minhas", { credentials: "include" }).then(x => x.json()).catch(() => null);
      const minha = (r?.inscricoes || []).find((x: any) => x.endpoint === sub.endpoint);
      if (minha) { setModo(minha.modo === "todas" ? "todas" : "minhas"); setEstado("ativo"); } else setEstado("inativo");
    } catch { setEstado("inativo"); }
  };
  useEffect(() => { verificar(); }, []);
  const ativar = async (m: "minhas" | "todas") => {
    setOcupado(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setEstado(perm === "denied" ? "bloqueado" : "inativo"); toast({ title: "Permissão de notificação não concedida", variant: "destructive" }); return; }
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await fetch("/api/push/chave", { credentials: "include" }).then(x => x.json());
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ParaUint8(publicKey) });
      await apiRequest("POST", "/api/push/inscrever", { subscription: sub.toJSON(), modo: m });
      setModo(m); setEstado("ativo");
      await apiRequest("POST", "/api/push/teste", {});
      toast({ title: "Notificações ativadas", description: "Enviamos um aviso de teste para este aparelho." });
    } catch (e: any) {
      toast({ title: "Não foi possível ativar", description: String(e?.message || e).slice(0, 120), variant: "destructive" });
    } finally { setOcupado(false); }
  };
  const desativar = async () => {
    setOcupado(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await apiRequest("POST", "/api/push/cancelar", { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
      setEstado("inativo");
    } finally { setOcupado(false); }
  };
  const ativo = estado === "ativo";
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button title="Notificações" data-testid="sino-notificacoes"
          className={`h-9 w-9 rounded-full flex items-center justify-center ${celular ? "bg-white/20 text-white" : ativo ? "text-[#3b5bdb] bg-[#e3e8fb]" : "text-gray-500 hover:bg-gray-100"}`}>
          {ativo ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2 text-[13px]">
        <div className="font-semibold">Notificações neste aparelho</div>
        {estado === "sem-suporte" && (ios && !instalado
          ? <div className="text-gray-600">No iPhone, primeiro adicione o Integra à Tela de Início (Safari → Compartilhar → "Adicionar à Tela de Início") e abra por lá. Depois ative aqui.</div>
          : <div className="text-gray-600">Este navegador não aceita notificações. Use o Chrome (Android) ou o Integra instalado na Tela de Início (iPhone).</div>)}
        {estado === "bloqueado" && <div className="text-gray-600">As notificações do Integra estão bloqueadas neste navegador. Libere nas configurações do site (cadeado ao lado do endereço → Notificações → Permitir) e volte aqui.</div>}
        {(estado === "inativo" || estado === "ativo") && <>
          <div className="text-gray-500 text-xs">Avisa mensagem nova de cliente mesmo com o Integra fechado.</div>
          <label className="flex items-start gap-2 cursor-pointer"><input type="radio" checked={modo === "minhas"} onChange={() => setModo("minhas")} className="mt-0.5" /><span><b>Minhas conversas</b><br /><span className="text-gray-500 text-xs">só as que estão comigo</span></span></label>
          <label className="flex items-start gap-2 cursor-pointer"><input type="radio" checked={modo === "todas"} onChange={() => setModo("todas")} className="mt-0.5" /><span><b>Todas fora da IA</b><br /><span className="text-gray-500 text-xs">as minhas + as com atendente ou sem ninguém</span></span></label>
          <div className="flex gap-2 pt-1">
            <button disabled={ocupado} onClick={() => ativar(modo)} className="flex-1 h-8 rounded-lg text-white text-xs font-medium disabled:opacity-60" style={{ background: AZUL }} data-testid="ativar-notificacoes">
              {ocupado ? "Aguarde…" : ativo ? "Salvar e testar" : "Ativar notificações"}
            </button>
            {ativo && <button disabled={ocupado} onClick={desativar} className="h-8 px-3 rounded-lg border text-xs">Desligar</button>}
          </div>
        </>}
        {estado === "carregando" && <div className="text-gray-400 text-xs">Verificando…</div>}
      </PopoverContent>
    </Popover>
  );
}

// Contato (a pessoa) + o que já sabemos do cliente — a IA lê e grava no mesmo lugar.
// Nome do cliente da conversa, editavel (ex.: conversa iniciada pela equipe que ficou com o
// nome do nosso proprio WhatsApp). Da para digitar o nome ou escolher um cliente do Integra.
function NomeCliente({ convId, nomeAtual }: { convId: string; nomeAtual: string }) {
  const { toast } = useToast();
  const [editando, setEditando] = useState(false);
  const [nome, setNome] = useState("");
  const [busca, setBusca] = useState("");
  useEffect(() => { const t = setTimeout(() => setBusca(nome.trim()), 350); return () => clearTimeout(t); }, [nome]);
  const { data } = useQuery<any>({
    queryKey: ["/api/integra-chat/clientes-busca?q=" + encodeURIComponent(busca)],
    enabled: editando && busca.length >= 2,
  });
  const salvar = useMutation({
    mutationFn: (b: any) => apiRequest("POST", `/api/integra-chat/conversations/${convId}/nome`, b),
    onSuccess: () => {
      setEditando(false);
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", convId, "contato"] });
      toast({ title: "Nome do cliente atualizado" });
    },
    onError: (e: any) => toast({ title: "Não foi possível salvar", description: e?.message, variant: "destructive" }),
  });
  if (!editando) {
    return (
      <button onClick={() => { setNome(nomeAtual); setEditando(true); }} title="Alterar o nome do cliente"
        className="group flex items-center gap-1.5 font-semibold text-[15px] hover:text-[#3b5bdb]" data-testid="editar-nome-cliente">
        <span>{nomeAtual}</span><PenLine className="h-3.5 w-3.5 text-gray-400 group-hover:text-[#3b5bdb]" />
      </button>
    );
  }
  const clientes: any[] = data?.clientes || [];
  return (
    <div className="w-full text-left space-y-1.5" data-testid="form-nome-cliente">
      <div className="text-[11px] text-gray-500">Nome do cliente</div>
      <input autoFocus value={nome} onChange={e => setNome(e.target.value)} placeholder="Nome ou busque um cliente do Integra"
        onKeyDown={e => { if (e.key === "Enter" && nome.trim()) salvar.mutate({ nome: nome.trim() }); if (e.key === "Escape") setEditando(false); }}
        className="w-full border rounded-lg px-2 py-1.5 text-[13px] outline-none focus:border-[#3b5bdb]" data-testid="input-nome-cliente" />
      {clientes.length > 0 && (
        <div className="border rounded-lg max-h-48 overflow-y-auto">
          <div className="px-2 pt-1.5 text-[10px] uppercase tracking-wide text-gray-400">Clientes do Integra</div>
          {clientes.map((c: any) => (
            <button key={c.id} onClick={() => salvar.mutate({ nome: c.nome, customerId: c.id })} disabled={salvar.isPending}
              className="w-full text-left px-2 py-1.5 hover:bg-[#eef1fb]" data-testid={`cliente-busca-${c.id}`}>
              <div className="text-[13px] font-medium truncate">{c.nome}</div>
              <div className="text-[11px] text-gray-500 truncate">{[c.razao !== c.nome ? c.razao : null, c.documento, c.cidade].filter(Boolean).join(" · ")}</div>
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <button disabled={!nome.trim() || salvar.isPending} onClick={() => salvar.mutate({ nome: nome.trim() })}
          className="flex-1 h-8 rounded-lg bg-[#3b5bdb] text-white text-xs font-medium disabled:opacity-50" data-testid="salvar-nome-cliente">Salvar nome</button>
        <button onClick={() => setEditando(false)} className="h-8 px-3 rounded-lg border text-xs">Cancelar</button>
      </div>
      <div className="text-[11px] text-gray-400">Escolha um cliente da lista para vincular a conversa ao cadastro.</div>
    </div>
  );
}

function ContatoCliente({ convId }: { convId: string }) {
  const { toast } = useToast();
  const { data } = useQuery<any>({ queryKey: ["/api/integra-chat/conversations", convId, "contato"] });
  const [nome, setNome] = useState<string | null>(null);
  const [nota, setNota] = useState("");
  const salvar = useMutation({
    mutationFn: (b: any) => apiRequest("POST", `/api/integra-chat/conversations/${convId}/contato`, b),
    onSuccess: () => {
      setNome(null); setNota("");
      queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", convId, "contato"] });
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
      toast({ title: "Salvo" });
    },
    onError: () => toast({ title: "Não foi possível salvar", variant: "destructive" }),
  });
  const atual = data?.contato || "";
  return (
    <div className="space-y-2" data-testid="contato-cliente">
      <div>
        <div className="text-[11px] text-gray-500">Contato (quem fala pelo cliente)</div>
        <div className="flex gap-1.5 mt-0.5">
          <input value={nome ?? atual} onChange={e => setNome(e.target.value)} placeholder="Nome do contato"
            className="flex-1 border rounded-lg px-2 py-1 text-[13px] outline-none" data-testid="contato-nome" />
          {nome !== null && nome.trim() && nome.trim() !== atual && (
            <button onClick={() => salvar.mutate({ contato: nome.trim() })} className="px-2 rounded-lg bg-[#3b5bdb] text-white text-xs">Salvar</button>
          )}
        </div>
      </div>
      <div>
        <div className="text-[11px] text-gray-500">O que já sabemos do cliente</div>
        <div className="mt-0.5 space-y-0.5 max-h-40 overflow-y-auto">
          {(data?.notas || []).map((n: any, i: number) => <div key={i} className="text-[12px] text-gray-700">• {n.texto} <span className="text-gray-400">({n.dia})</span></div>)}
          {!(data?.notas || []).length && <div className="text-[12px] text-gray-400">Nada anotado ainda</div>}
        </div>
        <div className="flex gap-1.5 mt-1">
          <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Anotar (ex.: recebe após 14h)"
            onKeyDown={e => { if (e.key === "Enter" && nota.trim()) salvar.mutate({ nota: nota.trim() }); }}
            className="flex-1 border rounded-lg px-2 py-1 text-[12px] outline-none" data-testid="contato-nota" />
          {nota.trim() && <button onClick={() => salvar.mutate({ nota: nota.trim() })} className="px-2 rounded-lg border text-[#3b5bdb] text-xs">Anotar</button>}
        </div>
      </div>
    </div>
  );
}

function Info({ rotulo, valor }: { rotulo: string; valor: string }) {
  return <div><div className="text-[11px] text-gray-400">{rotulo}</div><div className="text-gray-800">{valor}</div></div>;
}
function RespostasRapidas({ itens, onEscolher }: { itens: any[]; onEscolher: (t: string) => void }) {
  const [q, setQ] = useState("");
  const lista = itens.filter((t: any) => !q || `${t.title || t.name || ""} ${t.content || ""} ${t.shortcut || ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar resposta rápida" className="w-full border rounded-lg px-2.5 py-1.5 mb-2 outline-none" />
      <div className="max-h-72 overflow-y-auto space-y-1">
        {lista.map((t: any, i: number) => (
          <button key={t.id || i} onClick={() => onEscolher(t.content || "")} className="w-full text-left px-2 py-1.5 rounded hover:bg-gray-50">
            <div className="font-medium text-xs">{t.title || t.name || t.shortcut || "Resposta"}</div>
            <div className="text-[11px] text-gray-500 line-clamp-2">{t.content}</div>
          </button>
        ))}
        {lista.length === 0 && <div className="text-xs text-gray-400 px-2 py-3">Nenhuma resposta rápida</div>}
      </div>
    </div>
  );
}

const LIMITE_ALTERAR_MS = 3 * 60 * 1000;
function AcoesMensagem({ m, conversas, nomeConversa, atual, onEncaminhar, onCopiar, meuId, onApagar, onEditar }: any) {
  const [aberto, setAberto] = useState(false);
  const [editando, setEditando] = useState(false);
  const [novoTexto, setNovoTexto] = useState("");
  const minhaMsg = !!meuId && m.senderType === "agent" && String(m.senderId || "") === String(meuId) && !(m.metadata as any)?.apagadaPeloAtendente;
  const [agora, setAgora] = useState(Date.now());
  const restante = minhaMsg ? LIMITE_ALTERAR_MS - (agora - new Date(m.createdAt).getTime()) : 0;
  useEffect(() => {
    if (restante <= 0) return;
    const t = setInterval(() => setAgora(Date.now()), 5000);
    return () => clearInterval(t);
  }, [restante > 0]);
  const podeAlterar = minhaMsg && restante > 0 && !!onApagar;
  const podeEditar = podeAlterar && m.messageType === "text";
  const [q, setQ] = useState("");
  const lista = useMemo(() => {
    const t = q.trim().toLowerCase(), d = t.replace(/\D/g, "");
    return (conversas || []).filter((c: any) => c.id !== atual && (!t
      || String(nomeConversa(c)).toLowerCase().includes(t) || (d.length >= 3 && String(c.customerPhone || "").includes(d))))
      .sort((a: any, b: any) => new Date(b.lastMessageTime || 0).getTime() - new Date(a.lastMessageTime || 0).getTime()) /* so ordem relativa */
      .slice(0, 40);
  }, [conversas, q, atual]);
  return (
    <div className={`flex items-center gap-0.5 ${aberto || editando ? "opacity-100" : "opacity-0 group-hover:opacity-100"} transition-opacity`}>
      {podeEditar && (
        <Popover open={editando} onOpenChange={(v) => { setEditando(v); if (v) setNovoTexto(String(m.content || "")); }}>
          <PopoverTrigger asChild>
            <button title={`Editar (até ${Math.ceil(restante / 60000)} min)`} className="h-7 w-7 rounded-full bg-white/80 text-gray-500 hover:text-gray-800 shadow-sm flex items-center justify-center" data-testid={`editar-msg-${m.id}`}><PenLine className="h-3.5 w-3.5" /></button>
          </PopoverTrigger>
          <PopoverContent className="w-80 p-2">
            <div className="text-xs font-semibold mb-2">Editar mensagem</div>
            <textarea autoFocus value={novoTexto} onChange={e => setNovoTexto(e.target.value)} rows={4} className="w-full border rounded-lg px-2.5 py-1.5 text-sm outline-none resize-y" data-testid="editar-msg-texto" />
            <div className="flex items-center justify-between mt-2">
              <span className="text-[10px] text-gray-400">Pode editar até {Math.ceil(restante / 60000)} min após o envio</span>
              <div className="flex gap-1">
                <button onClick={() => setEditando(false)} className="h-7 px-3 rounded-full text-xs text-gray-600 hover:bg-gray-100">Cancelar</button>
                <button disabled={!novoTexto.trim()} onClick={() => { onEditar(novoTexto.trim()); setEditando(false); }} className="h-7 px-3 rounded-full text-xs text-white bg-[#3b5bdb] disabled:opacity-50" data-testid="salvar-edicao-msg">Salvar</button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      )}
      {podeAlterar && (
        <button onClick={onApagar} title={`Apagar para o cliente (até ${Math.ceil(restante / 60000)} min)`} className="h-7 w-7 rounded-full bg-white/80 text-gray-500 hover:text-red-600 shadow-sm flex items-center justify-center" data-testid={`apagar-msg-${m.id}`}><Trash2 className="h-3.5 w-3.5" /></button>
      )}
      <button onClick={onCopiar} title="Copiar" className="h-7 w-7 rounded-full bg-white/80 text-gray-500 hover:text-gray-800 shadow-sm flex items-center justify-center"><Copy className="h-3.5 w-3.5" /></button>
      <Popover open={aberto} onOpenChange={(v) => { setAberto(v); if (!v) setQ(""); }}>
        <PopoverTrigger asChild>
          <button title="Encaminhar" className="h-7 w-7 rounded-full bg-white/80 text-gray-500 hover:text-gray-800 shadow-sm flex items-center justify-center" data-testid="encaminhar"><Forward className="h-3.5 w-3.5" /></button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2">
          <div className="text-xs font-semibold mb-2">Encaminhar para</div>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar conversa" className="w-full border rounded-lg px-2.5 py-1.5 mb-2 outline-none" />
          <div className="max-h-64 overflow-y-auto">
            {lista.map((c: any) => (
              <button key={c.id} onClick={() => { onEncaminhar(c.id); setAberto(false); setQ(""); }} className="w-full text-left px-2 py-1.5 rounded hover:bg-gray-50 truncate">
                {nomeConversa(c)}
              </button>
            ))}
            {lista.length === 0 && <div className="text-xs text-gray-400 px-2 py-3">Nenhuma conversa</div>}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

// TROCAR NUMERO (16/12/2026): o atendente passa a falar com o cliente por outro numero, sem
// perder o historico. Lista so os numeros que ele pode usar; os fora do ar aparecem com o motivo.
function TrocarNumero({ convId }: { convId: string }) {
  const { toast } = useToast();
  const [aberto, setAberto] = useState(false);
  const { data, isLoading, error } = useQuery<any>({
    queryKey: ["/api/integra-chat/conversations", convId, "numeros"],
    queryFn: async () => {
      const r = await fetch(`/api/integra-chat/conversations/${convId}/numeros`, { credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || `Erro ${r.status}`);
      return d;
    },
    enabled: aberto, staleTime: 0,
  });
  const trocar = useMutation({
    mutationFn: async (telefone: string) => {
      const r = await fetch(`/api/integra-chat/conversations/${convId}/trocar-numero`, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify({ telefone }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d?.success === false) throw new Error(d?.error || `Erro ${r.status}`);
      return d;
    },
    onSuccess: (d: any) => {
      setAberto(false);
      toast({ title: d?.semMudanca ? "A conversa já está neste número" : `Conversa passou para o número ${d.canal}` });
      queryClient.invalidateQueries({ queryKey: ["/api/chat/conversations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/integra-chat/conversations", convId] });
    },
    onError: (e: any) => toast({ title: "Não trocou o número", description: e.message, variant: "destructive" }),
  });
  const numeros: any[] = data?.numeros || [];
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button className="text-gray-400 hover:text-[#3b5bdb] shrink-0" title="Trocar número" data-testid="trocar-numero" onClick={e => e.stopPropagation()}>
          <ArrowRightLeft className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2" onClick={e => e.stopPropagation()}>
        <div className="text-xs font-semibold mb-1">Trocar número da conversa</div>
        <div className="text-[11px] text-gray-500 mb-2">O histórico continua. As próximas mensagens saem pelo número escolhido, mesmo se o cliente responder no antigo.</div>
        {isLoading && <div className="text-xs text-gray-400 flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Carregando…</div>}
        {error && <div className="text-xs text-red-600">{(error as any).message}</div>}
        <div className="space-y-1">
          {numeros.map((n: any) => (
            <button key={n.canal} disabled={!n.disponivel || n.atual || trocar.isPending} onClick={() => trocar.mutate(n.telefone)}
              className="w-full text-left px-2 py-1.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-60 disabled:hover:bg-transparent" data-testid={`trocar-numero-${n.canal}`}>
              <div className="font-medium flex items-center gap-1">{n.nome}{n.atual && <span className="text-[10px] text-green-700">(atual)</span>}</div>
              {!n.disponivel && !n.atual && <div className="text-[10px] text-gray-500">Indisponível: {n.motivo}</div>}
            </button>
          ))}
          {!isLoading && !error && numeros.length === 0 && <div className="text-xs text-gray-400">Nenhum número disponível para você.</div>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
