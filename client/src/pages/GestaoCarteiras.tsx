import { useEffect, useMemo, useState } from "react";
import { cidadeCanonica } from "@/lib/cidadePadrao";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import BackToDashboardButton from "@/components/BackToDashboardButton";
import { QuarentenaTag, useQuarentenaMap } from "@/components/QuarentenaTag";
import ClientActionsModal from "@/components/ClientActionsModal";
import { useMotivoInativacao } from "@/components/useMotivoInativacao";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  LineChart, Line, BarChart, Bar, LabelList, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from "recharts";
import { Briefcase, Users, TrendingUp, Wallet, Download, Info, Search, ArrowUp, ArrowDown, ChevronsUpDown, Clock, UserCog, Ban } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest } from "@/lib/queryClient";
import { Textarea } from "@/components/ui/textarea";
import { exportToExcel, MultiSelect } from "@/lib/tableTools";
import { escalaEixo, picoDaSerie } from "@/lib/escalaEixo";
import { tendenciaDaSerie } from "@/lib/tendencia";
import RedeClientes from "@/pages/RedeClientes";
import AgendaRota from "@/pages/AgendaRota";
import DossieVendedor from "@/pages/DossieVendedor";
import ClientesAtivos from "@/components/ClientesAtivos";

// ── Paleta validada (scripts/validate_palette.js — light, surface #ffffff) ──────
// Classe e ordinal: rampa de UM tom (azul), escuro (A) -> claro (D).
// PJ/PF e categorico: slots 1 e 2 da ordem fixa; cinza para "nao identificado".
const COR_TIPO: Record<string, string> = { PJ: "#2a78d6", PF: "#eb6834", "Não identificado": "#898781" };
const CINZA = "#898781";
// Barras da situação da carteira — ordem importa: a validação é por par
// adjacente (azul→vermelho→âmbar→violeta passa em todas as checagens).
const COR_BARRA = { faturamento: "#2a78d6", debito: "#d03b3b", inativos: "#eda100", perdidos: "#4a3aa7" };
// Data de conquista: azul = entrou ou voltou; vermelho = saiu.
const COR_CONQUISTA = { entrada: "#2a78d6", saida: "#d03b3b" };
// ── Escala do gráfico de evolução ────────────────────────────────────────────
// Antes eram dois tetos fixos (600 mil sem recorte, 350 mil com um cliente ou
// uma rede). O teto fixo dava a comparação mês a mês, mas achatava o recorte
// pequeno: uma rede de R$ 22 mil num eixo de 350 mil vira linha reta no zero.
// Agora o teto sai do próprio pico do que está desenhado, sempre parando num
// número redondo (1 / 2 / 2,5 / 5 vezes potência de 10). A escala continua
// parada DENTRO do mesmo recorte — o que era o objetivo do teto fixo — e só se
// mexe quando o recorte muda. Regra e testes em @/lib/escalaEixo.
const PASSO_MINIMO_EIXO = 100; // em reais: evita eixo de centavos
/** Rótulo curto do eixo: 25000 -> "25k", 2500 -> "2,5k", 2000000 -> "2M". */
const rotuloEixo = (v: any) => {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}k`;
  return n.toLocaleString("pt-BR");
};

const SERIE_TITULOS = "#2a78d6";
const SERIE_NF = "#eb6834";

const BRL = (v: any) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const BRL0 = (v: any) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const NUM = (v: any) => Number(v || 0).toLocaleString("pt-BR");
const MES_ABREV = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
/** '2026-06-24' -> '24/06/26'. Data curta, para caber na coluna. */
const dataBR = (d: any) => {
  const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : "";
};

const labelMes = (m: string) => {
  const [a, b] = String(m || "").split("-");
  return b ? `${MES_ABREV[Number(b) - 1]}/${a.slice(2)}` : m;
};

type Cliente = {
  chave: string; customerId?: string | null; doc: string | null; nome: string; tipo: string; vendedor: string; cidade: string;
  segmento: string; cadastrado: boolean; ativo: boolean; total: number; titulos: number;
  mesesComCompra: number; primeiraCompra: string | null; ultimaCompra: string | null;
  mediaSimples: number; mediaPonderada: number;
  potencialMes: number; debito: number; situacao: "ativo" | "inativo" | "perdido"; mesesSemComprar: number;
  conquista: string | null; cadastroEm: string | null; primeiraVenda: string | null;
  eventos?: Array<{ data: string; tipo: string }>;
  // Classe do cliente: letra = nivel de faturamento, sinal = positivacao de pagamento.
  classe?: string; pontualidade?: number | null; titulosMedidos?: number;
  piorAtraso?: number; atrasoMedio?: number; diasVencido?: number;
  // Último título emitido no período: atraso em dias e em que estado ele está.
  atrasoUltimo?: number | null; situacaoUltimo?: string; vencimentoUltimo?: string | null;
  // Aba "Implantação e repescagem".
  implantador?: string; implantadorData?: string | null; implantadorPedido?: string | null;
  repescagens?: number; ultimaRepescagem?: string | null;
  ultimaVendaData?: string | null; ultimaVendaValor?: number; mediaUlt3?: number; faturamentos?: number;
};

/** dd/mm/aaaa a partir de "aaaa-mm-dd"; traço quando vazio. */
const dBR = (v?: string | null) => (v ? String(v).slice(0, 10).split("-").reverse().join("/") : "—");

/**
 * REATIVADO SEM REGISTRO — cadastro ATIVO hoje cujo ÚLTIMO evento de status é uma
 * inativação. Alguém devolveu o cliente para ativo por um caminho que não passou
 * pela trilha do cadastro. Acontecia antes do gatilho de banco de 06/09/2026, que
 * passou a registrar qualquer mudança de `is_active`, inclusive por SQL direto —
 * a causa conhecida é o sync antigo do Omie, anterior ao desvínculo.
 * Sem isolar esses casos eles ficam contando como ativos na carteira, na agenda e
 * nas rotas, e a linha "inativado dd/mm/aa" num cliente Ativo parece erro do filtro.
 */
/**
 * A inclinação da tendência em uma frase: para que serve a reta é responder
 * "está subindo ou caindo, e quanto por mês?". Abaixo de 0,5% ao mês a reta é
 * ruído — dizer "subindo R$ 12 por mês" seria precisão falsa.
 */
const rumoDaTendencia = (t: { porMes: number; pctPorMes: number | null }) => {
  const pct = t.pctPorMes;
  if (pct !== null && Math.abs(pct) < 0.5) return "praticamente estável";
  const sobe = t.porMes >= 0;
  const passo = `${BRL0(Math.abs(t.porMes))} por mês`;
  // Vírgula decimal: toFixed escreve "1.5" e o resto da tela fala pt-BR.
  const emPct = pct === null
    ? ""
    : ` (${sobe ? "+" : "−"}${Math.abs(pct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% ao mês sobre a média do período)`;
  return `${sobe ? "subindo" : "caindo"} ${passo}${emPct}`;
};

const reativadoSemRegistro = (c: Cliente) => {
  if (!c.cadastrado || !c.ativo) return false;
  const ev = c.eventos || [];
  const ultimo = ev[ev.length - 1];
  return !!ultimo && ultimo.tipo === "inativado";
};

/** As 8 classes na ordem da tela. Mesma lista do servidor (CLASSES_ORDEM). */
const CLASSES_ORDEM = ["A+", "A-", "B+", "B-", "C+", "C-", "D+", "D-"];
const CLASSE_COR: Record<string, string> = { A: "#184f95", B: "#3987e5", C: "#86b6ef", D: "#c8ddf8" };

function KpiCard(props: { icon: any; titulo: string; valor: string; nota?: string; cor?: string }) {
  const Icon = props.icon;
  return (
    <Card>
      <CardContent className="pt-4 pb-3 px-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
          <Icon className="h-4 w-4" />{props.titulo}
        </div>
        <p className={`text-2xl font-bold ${props.cor || ""}`}>{props.valor}</p>
        {props.nota ? <p className="text-xs text-muted-foreground">{props.nota}</p> : null}
      </CardContent>
    </Card>
  );
}

/** "Gilmar M (240)" -> "Gilmar M". A contagem entre parênteses muda com o
 *  período, então ela nunca pode fazer parte da chave de comparação. */
const baseNome = (r: string) => String(r || "").replace(/\s*\([\d.,]+\)\s*$/, "").trim();

// ── Cidade: o cadastro tem "GOIANIA", "Goiania", "Goiânia", "goiania " para o
// mesmo lugar.
// A grafia é padronizada aqui igual à aba Agenda — filtro e coluna têm que dizer
// a mesma coisa, senão o usuário não confia em nenhum dos dois.
/** Chave de agrupamento: sem acento, sem caixa, sem espaço sobrando. */
const chaveCidade = (s: any) =>
  String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
/** Preposições ficam em minúscula: "Aparecida de Goiânia", não "De". */
const MINUSCULAS_CIDADE = new Set(["de", "da", "do", "das", "dos", "e", "d'"]);
const tituloCidade = (s: any) =>
  String(s || "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w, i) => (i > 0 && MINUSCULAS_CIDADE.has(w) ? w : w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1)))
    .join(" ");
/** Quantos acentos a grafia tem: entre as variações, a mais acentuada vence. */
const acentosCidade = (s: any) => (String(s || "").normalize("NFD").match(/[\u0300-\u036f]/g) || []).length;

/** Rótulo dentro da fatia: só nas fatias com folga (>=6%), para não colidir. */
const rotuloFatia = (p: any) => (p.percent >= 0.06 ? `${(p.percent * 100).toFixed(0)}%` : "");

// ── Anotações por cliente (o "relóginho" ao lado do nome) ─────────────────────
type Anotacao = { id: string; chave: string; cliente: string; balde: string; texto: string; autor: string; quando: string };

/** Relógio ao lado do nome do cliente: abre o histórico e deixa escrever mais um
 *  registro. Cada registro guarda quem escreveu e quando — nada é editável
 *  depois de salvo, porque o valor disso é ser um diário, não um campo. */
function RelogioAnotacoes(props: { chave: string; nome: string; balde: string; notas: Anotacao[]; onSalvo: () => void }) {
  const { chave, nome, balde, notas } = props;
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const n = notas.length;

  const salvar = async () => {
    const t = texto.trim();
    if (!t || salvando) return;
    setSalvando(true); setErro("");
    try {
      const r = await fetch("/api/carteira/anotacoes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ chave, clienteNome: nome, balde, texto: t }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) throw new Error(j?.error || "Não deu para salvar o registro.");
      setTexto("");
      props.onSalvo();
    } catch (e: any) {
      setErro(e?.message || "Não deu para salvar o registro.");
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`btn-anotacao-${chave}`}
          title={n ? `${n} ${n === 1 ? "registro" : "registros"}` : "Sem registros — clique para escrever"}
          className={`relative inline-flex items-center align-middle mr-1.5 shrink-0 rounded p-0.5 hover:bg-muted transition ${n ? "text-primary" : "text-muted-foreground/60"}`}
        >
          <Clock className="h-3.5 w-3.5" />
          {n ? (
            <span className="absolute -top-1.5 -right-1.5 min-w-[14px] h-[14px] px-[3px] rounded-full bg-primary text-primary-foreground text-[9px] font-bold leading-[14px] text-center">
              {n > 9 ? "9+" : n}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-0" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="px-3 py-2 border-b">
          <p className="text-sm font-semibold leading-tight">{nome}</p>
          <p className="text-xs text-muted-foreground">
            {n ? `${n} ${n === 1 ? "registro" : "registros"}` : "Nenhum registro ainda"}
          </p>
        </div>
        <div className="max-h-56 overflow-auto px-3 py-2 space-y-2">
          {n === 0 ? (
            <p className="text-xs text-muted-foreground py-2">
              Escreva o que ficou combinado com esse cliente. O registro fica com o seu nome e a data.
            </p>
          ) : (
            notas.map((a) => (
              <div key={a.id} className="text-xs border-l-2 border-muted pl-2">
                <p className="whitespace-pre-wrap break-words">{a.texto}</p>
                <p className="text-muted-foreground mt-0.5">{a.autor} · {a.quando}</p>
              </div>
            ))
          )}
        </div>
        <div className="border-t p-2 space-y-2">
          <Textarea voice
            value={texto}
            onChange={(e) => setTexto(e.target.value.slice(0, 4000))}
            placeholder="Novo registro…"
            rows={3}
            className="text-xs resize-none"
            data-testid={`txt-anotacao-${chave}`}
          />
          {erro ? <p className="text-xs text-destructive">{erro}</p> : null}
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-7 text-xs" disabled={!texto.trim() || salvando} onClick={salvar} data-testid={`btn-salvar-anotacao-${chave}`}>
              {salvando ? "Salvando…" : "Salvar registro"}
            </Button>
            <span className="text-[10px] text-muted-foreground ml-auto">{texto.length}/4000</span>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function GestaoCarteiras() {
  const { pedirMotivo, MotivoModal } = useMotivoInativacao();
  const hoje = new Date();
  const mesHoje = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
  const [inicio, setInicio] = useState("2025-01");
  const [fim, setFim] = useState(mesHoje);
  const [vendedores, setVendedores] = useState<string[]>([]); // vazio = todos
  const [visao, setVisao] = useState<"situacao" | "clientes">("situacao");
  const [balde, setBalde] = useState<"inativos" | "perdidos" | "debito">("inativos");
  const [ordSitCol, setOrdSitCol] = useState<string>("");
  const [ordSitDir, setOrdSitDir] = useState<"asc" | "desc">("asc");
  // Alvo do gráfico de evolução: um cliente, uma REDE (grupo de filiais) ou
  // nada (a carteira inteira do recorte). Um estado só — os dois não convivem.
  const [alvoSerie, setAlvoSerie] = useState<{ tipo: "cliente" | "rede"; id: string } | null>(null);
  const [ordem, setOrdem] = useState<"total" | "ponderada">("total");
  const [classeSel, setClasseSel] = useState<"todas" | "A" | "B" | "C" | "D">("todas");
  const [sinalSel, setSinalSel] = useState<"todos" | "+" | "-">("todos");
  const [busca, setBusca] = useState("");
  // Aba da tabela de clientes: a carteira em si ou o recorte de implantação/repescagem.
  const [abaLista, setAbaLista] = useState<"carteira" | "implantacao">("carteira");
  // Ordenacao por coluna (A-Z / Z-A). Vazio = manda o botao "Por faturamento
  // total / Por media ponderada". Terceiro clique na mesma coluna desliga.
  const [ordCol, setOrdCol] = useState("");
  const [ordDir, setOrdDir] = useState<"asc" | "desc">("asc");
  // Aba do quadro de ticket medio: a distribuicao crua ou a classe A+/A-/.../D-.
  const [abaQuadro, setAbaQuadro] = useState<"ticket" | "classes">("ticket");
  const [visiveis, setVisiveis] = useState(50);
  // Aba da tela: a carteira (faturamento, classe, situacao) ou a agenda de
  // atendimentos do mes. Sao dois assuntos com recortes de tempo diferentes.
  // A aba "Gráficos" saiu em 13/11/2026: os dois gráficos dela passaram a viver
  // dentro do Dossiê do vendedor, que já é a tela de olhar vendedor.
  // "Variação de Vendas" veio do Dashboard em 10/12/2026 (com as observações por cliente/rede).
  const [aba, setAba] = useState<"carteira" | "variacao" | "dossie" | "rota" | "rede">("carteira");

  const { data, isLoading, error } = useQuery<any>({
    queryKey: ["/api/reports/gestao-carteiras", inicio, fim],
    queryFn: async () => {
      const r = await fetch(`/api/reports/gestao-carteiras?inicio=${inicio}&fim=${fim}`, { credentials: "include" });
      if (!r.ok) throw new Error("Falha ao carregar o dashboard de carteiras");
      return r.json();
    },
  });

  // Anotações da carteira: uma busca só para a tela inteira, indexada por
  // cliente. O relógio é frequente demais para valer uma requisição por linha.
  const qc = useQueryClient();
  const { data: anotacoes = [] } = useQuery<Anotacao[]>({
    queryKey: ["/api/carteira/anotacoes"],
    queryFn: async () => {
      const r = await fetch("/api/carteira/anotacoes", { credentials: "include" });
      if (!r.ok) return [];
      return r.json();
    },
    staleTime: 30000,
  });
  const anotacoesPorChave = useMemo(() => {
    const m = new Map<string, Anotacao[]>();
    for (const a of Array.isArray(anotacoes) ? anotacoes : []) {
      const k = String(a?.chave || "");
      if (!k) continue;
      const lista = m.get(k);
      if (lista) lista.push(a); else m.set(k, [a]);
    }
    return m;
  }, [anotacoes]);
  const recarregaAnotacoes = () => { qc.invalidateQueries({ queryKey: ["/api/carteira/anotacoes"] }); };

  // Vendedores ATIVOS -- mesma fonte usada em "Vendedores" e no filtro de
  // "Clientes Ativos". O dropdown de vendedor lista somente quem esta ativo.
  const { data: vendedoresAtivos = [] } = useQuery<Array<{ id: string; name: string; allIds?: string[] }>>({
    queryKey: ["/api/sellers/active"],
    staleTime: 30000,
  });

  // ── SELEÇÃO E ALTERAÇÃO EM MASSA (só admin) ────────────────────────────────
  // Trocar vendedor usa POST /api/customers/bulk-update (que passa por
  // storage.updateCustomer e por isso já move a visit_agenda pendente para o
  // novo vendedor). Inativar usa POST /api/customers/bulk-inactivate, que o
  // servidor já restringe a admin.
  const { user } = useAuth();
  const ehAdmin = (user as any)?.role === "admin";
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [novoVendedor, setNovoVendedor] = useState("");
  const [dataQuarentena, setDataQuarentena] = useState("");
  // Status do CADASTRO (o mesmo que a coluna "Status atual" mostra) — não
  // confundir com a situação da carteira, onde "perdido" é cadastro ativo que
  // parou de comprar.
  const [statusSel, setStatusSel] = useState<"todos" | "ativo" | "inativo" | "sem-cadastro" | "reativado-sem-registro">("todos");
  const [aplicando, setAplicando] = useState(false);

  const d = data || {};
  // Vendedor e telemarketing recebem do servidor SO a carteira deles — o filtro
  // de vendedor some, porque não há o que escolher.
  const escopoRestrito = d?.escopo?.restrito === true;
  const meses: string[] = d?.periodo?.meses || [];
  const todos: Cliente[] = d?.clientes || [];

  // Normaliza o nome do vendedor igual a dedup do endpoint /api/sellers/active.
  const normVend = (s: any) => String(s || "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
  const nomesAtivos = useMemo(
    () => new Set((vendedoresAtivos || []).map((s: any) => normVend(s.name))),
    [vendedoresAtivos],
  );
  // Opcoes do dropdown: so vendedores ativos. Se a lista de ativos ainda nao
  // carregou (ou vier vazia), cai para todos -- evita esvaziar o filtro.
  const vendedoresDropdown = useMemo(() => {
    const lista: any[] = d?.vendedores || [];
    return nomesAtivos.size ? lista.filter((v: any) => nomesAtivos.has(normVend(v.vendedor))) : lista;
  }, [d, nomesAtivos]);

  // Rotulo do dropdown = nome + quantos clientes ele tem NO PERIODO escolhido.
  const opcoesVend = useMemo(
    () => vendedoresDropdown.map((v: any) => `${v.vendedor} (${v.clientes})`),
    [vendedoresDropdown],
  );
  // O rotulo carrega a contagem, e a contagem MUDA quando o periodo muda
  // ("Gilmar M (240)" vira "Gilmar M (233)"). Por isso o filtro casa pelo NOME,
  // nunca pelo rotulo inteiro — foi o que zerou a tela ao trocar o mes de inicio.
  const nomesSel = useMemo(() => new Set(vendedores.map(baseNome)), [vendedores]);

  // E, quando as opcoes se renovam, remapeia a selecao para os rotulos novos,
  // senao o checkbox aparece desmarcado mesmo com o filtro valendo.
  useEffect(() => {
    if (!opcoesVend.length) return;
    setVendedores((prev) => {
      if (!prev.length) return prev;
      const porNome = new Map(opcoesVend.map((o) => [baseNome(o), o]));
      const next = prev.filter((r) => porNome.has(baseNome(r))).map((r) => porNome.get(baseNome(r)) as string);
      const igual = next.length === prev.length && next.every((v, i) => v === prev[i]);
      return igual ? prev : next;
    });
  }, [opcoesVend]);

  const filtrarVend = nomesSel.size > 0;
  // Filtro PJ / PF: vazio = todos. Recorta a carteira inteira (KPIs, ABC, faixas, listas).
  const [tipoPessoa, setTipoPessoa] = useState<string>("");
  // Filtro de quarentena (Sim = cliente com Data de Início do Fornecimento no
  // futuro). Como a carteira é agregada e não traz o serviceStartDate por linha,
  // olhamos o customerId no mapa de quarentena (cache de /api/customers).
  const [quarentenaSel, setQuarentenaSel] = useState<string>(""); // "", "sim", "nao"
  const qMap = useQuarentenaMap();
  // Filtro de REPESCAGEM (Flavio, 18/10/2026). "Em repescagem" e' o estado de
  // AGORA, a mesma regra da tag "Em Repescagem" dos cards de cliente — a regua
  // mora em server/repescagem-ativa.ts, e por isso as duas telas nunca discordam.
  // O cliente sai da lista assim que for atendido (visita, atendimento virtual
  // ou pedido), sem esperar o fechamento automatico da repescagem.
  const [repescagemSel, setRepescagemSel] = useState<string>(""); // "", "sim", "nao"
  const { data: repAtiva } = useQuery<{ ids: string[] }>({
    queryKey: ["/api/repescagem/em-repescagem"],
    queryFn: async () => {
      const r = await fetch("/api/repescagem/em-repescagem", { credentials: "include" });
      if (!r.ok) throw new Error("falha ao ler repescagem");
      return r.json();
    },
    staleTime: 5 * 60 * 1000,
  });
  const repSet = useMemo(() => new Set((repAtiva?.ids || []).map(String)), [repAtiva]);
  const [acaoCliente, setAcaoCliente] = useState<{ id: string; name: string } | null>(null);
  // Como o filtro aparece em varias frases: 1 vendedor mostra o nome, mais de um
  // vira "nas N carteiras selecionadas".
  const rotuloCarteira = !filtrarVend
    ? ""
    : nomesSel.size === 1
      ? ` na carteira de ${Array.from(nomesSel)[0]}`
      : ` nas ${nomesSel.size} carteiras selecionadas`;

  // Filtro de CIDADE: múltipla escolha, vazio = todas. Recorta a carteira
  // inteira, igual ao filtro de vendedor e ao PJ/PF.
  const [cidades, setCidades] = useState<string[]>([]);
  /** Grafia canônica: entre as variações do cadastro vence a mais acentuada. */
  // Cidade PADRONIZADA (nomenclatura unica): mapeia p/ o nome oficial GO/DF.
  const cidadePadrao = cidadeCanonica;
  const opcoesCidade = useMemo(() => {
    const base = filtrarVend ? todos.filter((c) => nomesSel.has(c.vendedor)) : todos;
    return Array.from(new Set(base.map((c) => cidadePadrao(c.cidade) || "(sem cidade)")))
      .sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [todos, nomesSel, filtrarVend, cidadePadrao]);
  // Cidade que sumiu da base (troquei de vendedor) não pode seguir filtrando escondida.
  useEffect(() => {
    setCidades((sel) => sel.filter((c) => opcoesCidade.includes(c)));
  }, [opcoesCidade]);

  const filtrarTipo = tipoPessoa !== "";
  const filtrarCidade = cidades.length > 0;
  const filtrarQuarentena = quarentenaSel !== "";
  const filtrarRepescagem = repescagemSel !== "";
  const filtrando = filtrarVend || filtrarTipo || filtrarCidade || filtrarQuarentena || filtrarRepescagem;
  const clientes = useMemo(() => {
    let out = filtrarVend ? todos.filter((c) => nomesSel.has(c.vendedor)) : todos;
    if (filtrarTipo) out = out.filter((c) => c.tipo === tipoPessoa);
    if (filtrarCidade) {
      const sel = new Set(cidades);
      out = out.filter((c) => sel.has(cidadePadrao(c.cidade) || "(sem cidade)"));
    }
    if (filtrarQuarentena) {
      out = out.filter((c) => {
        const emQ = !!c.customerId && qMap.has(String(c.customerId));
        return quarentenaSel === "sim" ? emQ : !emQ;
      });
    }
    if (filtrarRepescagem) {
      out = out.filter((c) => {
        const emR = !!c.customerId && repSet.has(String(c.customerId));
        return repescagemSel === "sim" ? emR : !emR;
      });
    }
    return out;
  }, [todos, nomesSel, filtrarVend, filtrarTipo, tipoPessoa, filtrarCidade, cidades, cidadePadrao, filtrarQuarentena, quarentenaSel, qMap, filtrarRepescagem, repescagemSel, repSet]);

  /** Complemento de frase quando há cidade escolhida. */
  const rotuloCidade = !filtrarCidade
    ? ""
    : cidades.length === 1
      ? ` em ${cidades[0]}`
      : ` em ${cidades.length} cidades`;


  // A classe (A+/A-/.../D-) vem pronta do servidor em cada cliente: a letra e o
  // nivel de faturamento (ticket medio) e o sinal e a positivacao de pagamento.
  // Diferente da antiga curva ABC, ela NAO depende do recorte da tela — o mesmo
  // cliente tem a mesma classe com ou sem filtro de vendedor.
  const classeLabelDe = (c: Cliente) => String(c.classe || "");
  const letraDe = (c: Cliente) => classeLabelDe(c).charAt(0) || "D";
  const sinalDe = (c: Cliente) => (classeLabelDe(c).charAt(1) === "+" ? "+" : "-");

  // Quantidade de clientes por faixa de TICKET MEDIO (substituiu a pizza PJ x PF).
  // Ticket medio = potencialMes: total do cliente ÷ meses em que ele comprou.
  // Sem filtro usamos o calculo do servidor (a lista da tela vem truncada em 2000).
  const faixas = useMemo(() => {
    if (!filtrando) return d?.faixasTicket || [];
    return (d?.faixasTicket || []).map((f: any) => {
      const dentro = clientes.filter((c) => c.potencialMes >= f.min && (f.max == null || c.potencialMes <= f.max));
      return {
        ...f,
        clientes: dentro.length,
        pj: dentro.filter((c) => c.tipo === "PJ").length,
        pf: dentro.filter((c) => c.tipo === "PF").length,
        valor: dentro.reduce((s: number, c: any) => s + c.total, 0),
        faturamentoMes: dentro.reduce((s: number, c: any) => s + c.mediaSimples, 0),
      };
    });
  }, [d, clientes, filtrando]);
  const faixasTotais = useMemo(() => ({
    clientes: faixas.reduce((s: number, f: any) => s + (f.clientes || 0), 0),
    pj: faixas.reduce((s: number, f: any) => s + (f.pj || 0), 0),
    pf: faixas.reduce((s: number, f: any) => s + (f.pf || 0), 0),
    faturamentoMes: faixas.reduce((s: number, f: any) => s + (f.faturamentoMes || 0), 0),
  }), [faixas]);
  // CLASSE A+/A-/.../D- — mesma logica do servidor, so agrupando o campo `classe`
  // NOTA A+/A-/.../D- — mesma logica do servidor, so agrupando o campo `nota`
  // que ja vem pronto em cada cliente (assim tela e API nunca divergem).
  const classes = useMemo(() => {
    if (!filtrando) return d?.classes || [];
    const base: any[] = d?.classes || [];
    return CLASSES_ORDEM.map((n) => {
      const dentro = clientes.filter((c) => c.classe === n);
      return {
        classe: n,
        letra: n[0],
        sinal: n[1],
        label: base.find((b: any) => b.classe === n)?.label || "",
        clientes: dentro.length,
        pj: dentro.filter((c) => c.tipo === "PJ").length,
        pf: dentro.filter((c) => c.tipo === "PF").length,
        valor: dentro.reduce((s: number, c: any) => s + c.total, 0),
        // Mesma medida que define a letra (média ponderada), para a linha fechar com ela.
        faturamentoMes: dentro.reduce((s: number, c: any) => s + (c.mediaPonderada || 0), 0),
        debito: dentro.reduce((s: number, c: any) => s + (c.debito || 0), 0),
        comDebito: dentro.filter((c) => (c.debito || 0) > 0).length,
        semMedicao: dentro.filter((c) => c.pontualidade == null).length,
      };
    });
  }, [d, clientes, filtrando]);
  const classesTotais = useMemo(() => ({
    clientes: classes.reduce((s: number, n: any) => s + (n.clientes || 0), 0),
    faturamentoMes: classes.reduce((s: number, n: any) => s + (n.faturamentoMes || 0), 0),
    debito: classes.reduce((s: number, n: any) => s + (n.debito || 0), 0),
    semMedicao: classes.reduce((s: number, n: any) => s + (n.semMedicao || 0), 0),
  }), [classes]);

  // 14/11/2026 (Flavio) — PERDIDO E DEVEDOR NÃO SE MISTURAM. "Perdidos" e "Com
  // débito" se cruzavam: o mesmo cliente parado que ainda devia entrava nos
  // dois, e quem dividia o trabalho contava a mesma pessoa duas vezes. O
  // DÉBITO TEM PRIORIDADE, porque é a ação mais urgente e a mais concreta:
  // quem deve fica em "Com débito" — e a coluna "Parado há" na mesma linha não
  // deixa esquecer que ele também parou de comprar. "Perdidos" passa a ser o
  // que o nome diz: quem não compra E não deve nada.
  const temDebito = (c: Cliente) => (c.debito || 0) > 0;
  const perdidoLimpo = (c: Cliente) => c.situacao === "perdido" && !temDebito(c);
  const noBalde = (c: Cliente, b: "inativos" | "perdidos" | "debito") =>
    b === "debito" ? temDebito(c) : b === "inativos" ? c.situacao === "inativo" : perdidoLimpo(c);

  // Lista que sustenta as barras: um balde por vez, ordenada pelo que importa
  // em cada um (potencial nos parados, valor em aberto no débito).
  const listaSituacao = useMemo(() => {
    if (balde === "debito") {
      return clientes.filter((c) => noBalde(c, "debito")).sort((a, b) => b.debito - a.debito);
    }
    return clientes.filter((c) => noBalde(c, balde)).sort((a, b) => b.potencialMes - a.potencialMes);
  }, [clientes, balde]);

  const totalSituacao = useMemo(
    () => listaSituacao.reduce((s, c) => s + (balde === "debito" ? c.debito : c.potencialMes), 0),
    [listaSituacao, balde],
  );

  // Ordenação da lista de situação (clique no cabeçalho). Sem coluna escolhida,
  // vale a ordem natural do balde (potencial ou débito, do maior para o menor).
  const listaSituacaoOrdenada = useMemo(() => {
    if (!ordSitCol) return listaSituacao;
    const valor = (c: Cliente) => {
      if (ordSitCol === "nome") return (c.nome || "").toLocaleLowerCase("pt-BR");
      if (ordSitCol === "vendedor") return (c.vendedor || "").toLocaleLowerCase("pt-BR");
      if (ordSitCol === "valor") return balde === "debito" ? c.debito || 0 : c.potencialMes || 0;
      if (ordSitCol === "ultima") return c.ultimaVendaData || "0000-00-00";
      if (ordSitCol === "ultimaValor") return c.ultimaVendaValor || 0;
      return c.mesesSemComprar >= 99 ? -1 : c.mesesSemComprar; // "parado há"
    };
    const arr = [...listaSituacao].sort((a2, b2) => {
      const x = valor(a2), y = valor(b2);
      const cmp = typeof x === "string" || typeof y === "string"
        ? String(x).localeCompare(String(y), "pt-BR")
        : (x as number) - (y as number);
      return ordSitDir === "asc" ? cmp : -cmp;
    });
    return arr;
  }, [listaSituacao, ordSitCol, ordSitDir, balde]);

  // A série do gráfico segue o período; com filtro de vendedor ela é recomposta
  // a partir dos clientes daquela carteira (por isso o back manda porMes).
  // Cliente escolhido para o gráfico (vazio = a carteira toda do recorte).
  // Redes de cliente: só nome + chaves dos membros, para o filtro do gráfico.
  const { data: redesResumo = [] } = useQuery<Array<{ id: string; nome: string; chaves: string[]; clientes: number }>>({
    queryKey: ["/api/carteira/redes/resumo"],
    queryFn: async () => {
      const r = await fetch("/api/carteira/redes/resumo", { credentials: "include" });
      if (!r.ok) return [];
      return r.json();
    },
    staleTime: 60000,
  });

  const clienteDaSerie = useMemo(
    () => (alvoSerie?.tipo === "cliente" ? todos.find((c) => c.chave === alvoSerie.id) || null : null),
    [alvoSerie, todos],
  );
  const redeDaSerie = useMemo(
    () => (alvoSerie?.tipo === "rede" ? (redesResumo || []).find((r) => r.id === alvoSerie.id) || null : null),
    [alvoSerie, redesResumo],
  );
  /** Nome do que está no gráfico agora — vale para o título e para as frases. */
  const rotuloAlvoSerie = clienteDaSerie?.nome || (redeDaSerie ? `Rede ${redeDaSerie.nome}` : "");

  const serie = useMemo(() => {
    const base: any[] = d?.serie || [];
    // Um cliente só: a série é o histórico dele, mês a mês.
    if (clienteDaSerie) {
      const pm: any = (clienteDaSerie as any).porMes || {};
      return meses.map((m) => ({ mes: m, valor: Number(pm[m]) || 0, titulos: 0, clientes: 0, valorTitulos: null }));
    }
    // Rede: a série é a SOMA das filiais, mês a mês. Filial que não aparece no
    // recorte (outro vendedor, outro tipo) simplesmente não soma — o gráfico
    // respeita os filtros de cima, como todo o resto da tela.
    if (redeDaSerie) {
      const doGrupo = new Set(redeDaSerie.chaves);
      const soma = new Map<string, number>();
      for (const c of clientes as any[]) {
        if (!doGrupo.has(c.chave)) continue;
        for (const [m, v] of Object.entries(c.porMes || {})) soma.set(m, (soma.get(m) || 0) + (Number(v) || 0));
      }
      return meses.map((m) => ({ mes: m, valor: soma.get(m) || 0, titulos: 0, clientes: 0, valorTitulos: null }));
    }
    if (!filtrarVend) return base;
    const soma = new Map<string, number>();
    for (const c of clientes as any[]) {
      for (const [m, v] of Object.entries(c.porMes || {})) soma.set(m, (soma.get(m) || 0) + (Number(v) || 0));
    }
    return meses.map((m) => ({ mes: m, valor: soma.get(m) || 0, titulos: 0, clientes: 0, valorTitulos: null }));
  }, [d, clientes, meses, filtrarVend, clienteDaSerie, redeDaSerie]);

  // A linha laranja (NF-e) só existe na carteira inteira e sem recorte — quando
  // ela aparece, o pico do eixo tem que considerar as DUAS linhas, senão a de
  // cima sai cortada.
  // A linha principal é o FATURAMENTO (NF-e autorizada do INTEGRA a partir de
  // abr/2026; antes disso, títulos, que era a única base existente). A linha
  // laranja é o comparativo: o que a COBRANÇA viu (títulos emitidos). A diferença
  // entre as duas é informação — título cancelado por razão de cobrança, venda
  // faturada por fora, título repetido.
  const mostraLinhaNf = !filtrarVend && !alvoSerie && (d?.fonte?.mesesComTitulos || 0) > 0;

  // ── LINHA DE TENDÊNCIA (PONDERADA) ──────────────────────────────────────────
  // Reta de mínimos quadrados PONDERADOS sobre a linha azul (faturamento),
  // com peso por recência: o mês mais antigo do período pesa 1 e o mais recente
  // pesa N — a MESMA régua da "média ponderada/mês" da tabela de clientes. Sem
  // peso, um pico velho segura a reta para cima muito depois de ter acabado, e o
  // gráfico contradiz a coluna de média ponderada logo abaixo dele.
  // O mês em curso fica FORA da conta — está pela metade e puxaria a reta para
  // baixo (com peso máximo, por ser o mais recente) — mas a reta é DESENHADA em
  // cima dele também, projetada, para o gráfico não terminar com um pedaço vazio.
  // Regra e testes em @/lib/tendencia.
  const ultimoMesEmCurso = String((serie || [])[(serie || []).length - 1]?.mes || "") === mesHoje;
  const tendencia = useMemo(
    () => tendenciaDaSerie((serie || []).map((p: any) => Number(p?.valor) || 0), { ignorarUltimo: ultimoMesEmCurso }),
    [serie, ultimoMesEmCurso],
  );
  /** A série com a coluna da reta — é o que vai para o gráfico. */
  const serieDesenhada = useMemo(
    () => (serie || []).map((p: any, i: number) => ({ ...p, tendencia: tendencia ? tendencia.pontos[i] : null })),
    [serie, tendencia],
  );

  // Teto do eixo tirado do próprio desenho: número redondo logo acima do maior
  // mês do recorte. Recorte pequeno (um cliente, uma rede) ganha uma escala do
  // tamanho dele em vez de ficar achatado no pé de um eixo de centenas de
  // milhares; dentro do mesmo recorte a escala fica parada, que é o que permite
  // comparar um mês com o outro.
  const escala = useMemo(() => {
    const valores: Array<number | null | undefined> = [];
    for (const p of (serieDesenhada || []) as any[]) {
      valores.push(Number(p?.valor));
      if (mostraLinhaNf) valores.push(Number(p?.valorTitulos));
      // A reta entra no cálculo: num período de alta forte ela pode terminar
      // acima do maior mês, e aí sairia cortada no topo.
      valores.push(Number(p?.tendencia));
    }
    return escalaEixo(picoDaSerie(valores), { passoMinimo: PASSO_MINIMO_EIXO });
  }, [serieDesenhada, mostraLinhaNf]);

  /** Em uma frase: sobre quantos clientes é a escala que está no eixo. */
  const recorteDaSerie = useMemo(() => {
    if (clienteDaSerie) return "1 cliente";
    if (redeDaSerie) {
      const n = Number(redeDaSerie.clientes) || 0;
      return `rede com ${NUM(n)} ${n === 1 ? "filial" : "filiais"}`;
    }
    // Sem recorte de vendedor a linha vem pronta do servidor e é a carteira
    // inteira — os filtros de tipo e cidade não mexem nela.
    const n = filtrarVend ? clientes.length : todos.length;
    return `${NUM(n)} ${n === 1 ? "cliente" : "clientes"}${filtrarVend ? " no filtro" : " da carteira"}`;
  }, [clienteDaSerie, redeDaSerie, clientes, todos, filtrarVend]);

  // Os KPIs do topo seguem QUALQUER filtro, nao so' o de vendedor. Ate 18/10/2026
  // a condicao era `filtrarVend`: com Tipo, Cidade, Quarentena ou Repescagem
  // ligados, a tabela mostrava o recorte e o topo continuava com o total da
  // carteira inteira — 18 clientes embaixo e 1.886 em cima na mesma tela.
  const kpis = useMemo(() => {
    if (!filtrando) return d?.kpis || {};
    const tot = clientes.reduce((s, c) => s + c.total, 0);
    const ult = serie[serie.length - 1];
    const pen = serie.length > 1 ? serie[serie.length - 2] : null;
    return {
      faturamento: tot,
      clientes: clientes.length,
      mediaMensal: meses.length ? tot / meses.length : 0,
      ticketMedioCliente: clientes.length ? tot / clientes.length : 0,
      mesAtual: ult?.valor || 0,
      mesAtualLabel: ult?.mes || null,
      mesAnterior: pen?.valor || 0,
      varPct: pen && pen.valor > 0 && ult ? ((ult.valor - pen.valor) / pen.valor) * 100 : null,
    };
  }, [d, clientes, serie, meses, filtrando]);

  // Contagem por letra da classe dentro do recorte atual (vendedor/PJ-PF), para os chips.
  const porLetra = useMemo(() => {
    const acc: Record<string, { clientes: number; valor: number; mais: number; menos: number }> = {
      A: { clientes: 0, valor: 0, mais: 0, menos: 0 }, B: { clientes: 0, valor: 0, mais: 0, menos: 0 },
      C: { clientes: 0, valor: 0, mais: 0, menos: 0 }, D: { clientes: 0, valor: 0, mais: 0, menos: 0 },
    };
    for (const c of clientes) {
      const k = letraDe(c);
      if (!acc[k]) continue;
      acc[k].clientes++; acc[k].valor += c.total;
      if (sinalDe(c) === "+") acc[k].mais++; else acc[k].menos++;
    }
    return acc;
  }, [clientes]);
  const totalMais = useMemo(() => clientes.filter((c) => sinalDe(c) === "+").length, [clientes]);

  // ATRASO DO ÚLTIMO TÍTULO — o retrato mais recente do cliente, não o histórico.
  // Valor usado na ordenação de cada coluna clicável (texto ordena A-Z, número por valor).
  const valorDaColuna = (c: Cliente, k: string): string | number => {
    switch (k) {
      case "nome": return c.nome || "";
      case "tipo": return c.tipo || "";
      case "classe": return c.classe || "";
      case "vendedor": return c.vendedor || "";
      case "total": return c.total || 0;
      case "conquista": return c.conquista || "9999-99-99"; // sem data vai para o fim
      case "status": return !c.cadastrado ? "3 sem cadastro" : c.ativo ? "1 Ativo" : "2 Inativo";
      case "mediaPonderada": return c.mediaPonderada || 0;
      case "mediaSimples": return c.mediaSimples || 0;
      case "mesesComCompra": return c.mesesComCompra || 0;
      case "ultimaCompra": return c.ultimaCompra || "";
      case "debito": return c.debito || 0;
      case "implantador": return c.implantador || "zzz";
      case "implantadorData": return c.implantadorData || "0000-00-00";
      case "repescagens": return c.repescagens || 0;
      case "ultimaRepescagem": return c.ultimaRepescagem || "0000-00-00";
      case "ultimaVendaData": return c.ultimaVendaData || "0000-00-00";
      case "mediaUlt3": return c.mediaUlt3 || 0;
      case "faturamentos": return c.faturamentos || 0;
      default: return "";
    }
  };
  // 1º clique = A-Z, 2º = Z-A, 3º volta para a ordem do botão.
  const clicarColuna = (k: string) => {
    if (ordCol !== k) { setOrdCol(k); setOrdDir("asc"); return; }
    if (ordDir === "asc") { setOrdDir("desc"); return; }
    setOrdCol(""); setOrdDir("asc");
  };

  const clicarSituacao = (k: string) => {
    if (ordSitCol !== k) { setOrdSitCol(k); setOrdSitDir("asc"); return; }
    if (ordSitDir === "asc") { setOrdSitDir("desc"); return; }
    setOrdSitCol(""); setOrdSitDir("asc");
  };
  const thSituacao = (k: string, label: string, cls = "", direita = false) => {
    const ativa = ordSitCol === k;
    return (
      <TableHead className={cls}>
        <button
          type="button"
          onClick={() => clicarSituacao(k)}
          data-testid={`th-situacao-${k}`}
          className={`inline-flex items-center gap-1 hover:text-foreground transition ${direita ? "flex-row-reverse" : ""} ${ativa ? "text-foreground font-semibold" : ""}`}
        >
          {label}
          {ativa
            ? (ordSitDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
            : <ChevronsUpDown className="h-3 w-3 opacity-40" />}
        </button>
      </TableHead>
    );
  };

  const thOrdenavel = (k: string, label: string, cls = "", direita = false) => {
    const ativa = ordCol === k;
    return (
      <TableHead
        className={`cursor-pointer select-none group ${cls}`}
        onClick={() => clicarColuna(k)}
        title={ativa ? (ordDir === "asc" ? "Ordenado A-Z — clique para Z-A" : "Ordenado Z-A — clique para voltar ao padrão") : "Clique para ordenar A-Z"}
        aria-sort={ativa ? (ordDir === "asc" ? "ascending" : "descending") : "none"}
        data-testid={`th-ordenar-${k}`}
      >
        <span className={`inline-flex items-center gap-1 ${direita ? "flex-row-reverse" : ""}`}>
          <span>{label}</span>
          {ativa ? (
            ordDir === "asc" ? <ArrowUp className="h-3 w-3 shrink-0 opacity-70" /> : <ArrowDown className="h-3 w-3 shrink-0 opacity-70" />
          ) : (
            <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-0 group-hover:opacity-40 transition-opacity" />
          )}
        </span>
      </TableHead>
    );
  };

  // Relação completa: filtra por classe (letra e sinal) e por busca, e ordena pelo critério escolhido.
  const listaFiltrada = useMemo(() => {
    const alvo = busca.trim().toLocaleLowerCase("pt-BR");
    // So-digitos da busca. Sem esse guarda, procurar por texto casaria com TODO
    // mundo: "moreira".replace(/\D/g,"") vira "" e includes("") e sempre true.
    const alvoDoc = alvo.replace(/\D/g, "");
    const arr = clientes.filter((c) => {
      if (classeSel !== "todas" && letraDe(c) !== classeSel) return false;
      if (sinalSel !== "todos" && sinalDe(c) !== sinalSel) return false;
      if (statusSel === "reativado-sem-registro") {
        if (!reativadoSemRegistro(c)) return false;
      } else if (statusSel !== "todos") {
        const st = !c.cadastrado ? "sem-cadastro" : c.ativo ? "ativo" : "inativo";
        if (st !== statusSel) return false;
      }
      if (!alvo) return true;
      return (
        c.nome.toLocaleLowerCase("pt-BR").includes(alvo) ||
        cidadePadrao(c.cidade).toLocaleLowerCase("pt-BR").includes(alvo) ||
        (c.vendedor || "").toLocaleLowerCase("pt-BR").includes(alvo) ||
        (alvoDoc.length >= 3 && (c.doc || "").includes(alvoDoc))
      );
    });
    if (ordCol) {
      const dir = ordDir === "asc" ? 1 : -1;
      arr.sort((a, b) => {
        const va = valorDaColuna(a, ordCol);
        const vb = valorDaColuna(b, ordCol);
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
        return String(va).localeCompare(String(vb), "pt-BR") * dir;
      });
    } else {
      arr.sort((a, b) => (ordem === "total" ? b.total - a.total : b.mediaPonderada - a.mediaPonderada));
    }
    return arr;
  }, [clientes, classeSel, sinalSel, statusSel, busca, ordem, ordCol, ordDir]);

  // Mexeu no filtro, volta para o começo da lista.
  useEffect(() => { setVisiveis(50); }, [classeSel, sinalSel, statusSel, busca, ordem, ordCol, ordDir, vendedores, inicio, fim]);

  const listaVisivel = useMemo(() => listaFiltrada.slice(0, visiveis), [listaFiltrada, visiveis]);
  const totalFiltrado = useMemo(() => listaFiltrada.reduce((s, c) => s + c.total, 0), [listaFiltrada]);
  const debitoFiltrado = useMemo(() => listaFiltrada.reduce((s, c) => s + (c.debito || 0), 0), [listaFiltrada]);

  // Só quem tem cadastro pode ser alterado: cliente que existe apenas como
  // faturamento (sem linha em customers) não tem id para o bulk mexer.
  const idsSelecionaveis = useMemo(
    () => listaFiltrada.map((c) => c.customerId).filter((x): x is string => !!x),
    [listaFiltrada],
  );
  const todosSelecionados = idsSelecionaveis.length > 0 && idsSelecionaveis.every((id) => selecionados.has(id));
  const marcarTodos = () => {
    setSelecionados((atual) => {
      if (todosSelecionados) return new Set();
      return new Set(idsSelecionaveis);
    });
  };
  const alternarUm = (id?: string | null) => {
    if (!id) return;
    setSelecionados((atual) => {
      const nova = new Set(atual);
      if (nova.has(id)) nova.delete(id); else nova.add(id);
      return nova;
    });
  };
  // Filtro mudou: o que sumiu da lista não pode continuar selecionado escondido.
  useEffect(() => {
    setSelecionados((atual) => {
      if (!atual.size) return atual;
      const validos = new Set(idsSelecionaveis);
      const nova = new Set(Array.from(atual).filter((id) => validos.has(id)));
      return nova.size === atual.size ? atual : nova;
    });
  }, [idsSelecionaveis]);

  const recarregar = () => {
    qc.invalidateQueries({ queryKey: ["/api/reports/gestao-carteiras"] });
    qc.invalidateQueries({ queryKey: ["/api/customers"] });
    qc.invalidateQueries({ queryKey: ["/api/active-customers"] });
  };

  async function trocarVendedorEmMassa() {
    const ids = Array.from(selecionados);
    if (!ids.length || !novoVendedor) return;
    const nome = vendedoresAtivos.find((v) => v.id === novoVendedor)?.name || "o vendedor escolhido";
    if (!window.confirm(`Passar ${ids.length} cliente(s) para ${nome}?`)) return;
    setAplicando(true);
    try {
      const r: any = await apiRequest("POST", "/api/customers/bulk-update", { ids, fields: { sellerId: novoVendedor } });
      const j = typeof r?.json === "function" ? await r.json() : r;
      alert(`${j?.updated ?? ids.length} cliente(s) passaram para ${nome}.`);
      setSelecionados(new Set());
      setNovoVendedor("");
      recarregar();
    } catch (e: any) {
      alert(e?.message || "Não deu para trocar o vendedor.");
    } finally {
      setAplicando(false);
    }
  }

  /**
   * QUARENTENA — mesma ação e mesma regra do botão de quarentena do Inbox
   * (SolicitacoesAlteracao.tsx): grava a "Data de Início do Fornecimento"
   * (serviceStartDate) no cadastro. É essa data que faz a agenda ser
   * regenerada e nenhuma visita ser marcada antes dela. Lá é um cliente por
   * vez, pelo PATCH /api/customers/:id; aqui vai pelo bulk-update, que aceita
   * o mesmo campo e regenera a agenda exatamente pelo mesmo motivo.
   */
  async function quarentenaEmMassa() {
    const ids = Array.from(selecionados);
    if (!ids.length || !dataQuarentena) return;
    if (!window.confirm(
      `Colocar ${ids.length} cliente(s) em quarentena até ${dataQuarentena.split("-").reverse().join("/")}?`
      + " As visitas voltam a ser agendadas só a partir dessa data.",
    )) return;
    setAplicando(true);
    try {
      const r: any = await apiRequest("POST", "/api/customers/bulk-update", { ids, fields: { serviceStartDate: dataQuarentena } });
      const j = typeof r?.json === "function" ? await r.json() : r;
      alert(
        `${j?.updated ?? ids.length} cliente(s) em quarentena até ${dataQuarentena.split("-").reverse().join("/")}.`
        + (j?.agendaRegenerada ? ` Agenda regenerada para ${j.agendaRegenerada}.` : ""),
      );
      setSelecionados(new Set());
      setDataQuarentena("");
      recarregar();
    } catch (e: any) {
      alert(e?.message || "Não deu para aplicar a quarentena.");
    } finally {
      setAplicando(false);
    }
  }

  async function inativarEmMassa() {
    const ids = Array.from(selecionados);
    if (!ids.length) return;
    const motivo = await pedirMotivo({ titulo: `Inativar ${ids.length} cliente(s)`, descricao: "Os cards de venda futuros deles são apagados. Informe o motivo (mín. 5 caracteres) — ele aparece na coluna Motivo da Gestão de Clientes." });
    if (!motivo) return;
    setAplicando(true);
    try {
      const r: any = await apiRequest("POST", "/api/customers/bulk-inactivate", { ids, motivo });
      const j = typeof r?.json === "function" ? await r.json() : r;
      alert(
        `${j?.inactivated ?? 0} cliente(s) inativado(s).`
        + (j?.alreadyInactive ? ` ${j.alreadyInactive} já estavam inativos.` : "")
        + (j?.deletedCards ? ` ${j.deletedCards} card(s) de venda futuros removidos.` : ""),
      );
      setSelecionados(new Set());
      recarregar();
    } catch (e: any) {
      alert(e?.message || "Não deu para inativar.");
    } finally {
      setAplicando(false);
    }
  }

  // ── Situação da carteira (4 barras) ───────────────────────────────────────
  // Fluxos em R$/mês; o débito é estoque (total vencido em aberto hoje) e vai
  // rotulado como tal. Tudo sai da lista já filtrada por vendedor.
  const barras = useMemo(() => {
    const totalPeriodo = clientes.reduce((s, c) => s + c.total, 0);
    const fatMes = meses.length ? totalPeriodo / meses.length : 0;
    const debito = clientes.reduce((s, c) => s + (c.debito || 0), 0);
    const inat = clientes.filter((c) => c.situacao === "inativo");
    // Perdido é só quem não compra E não deve — quem deve está no balde do débito.
    const perd = clientes.filter(perdidoLimpo);
    const soma = (arr: Cliente[]) => arr.reduce((s, c) => s + (c.potencialMes || 0), 0);
    return [
      { chave: "faturamento", nome: "Faturamento", valor: fatMes, cor: COR_BARRA.faturamento, unidade: "por mês", nota: `${NUM(clientes.length)} clientes · ${BRL0(totalPeriodo)} no período`, clientes: clientes.length },
      { chave: "debito", nome: "Débito da carteira", valor: debito, cor: COR_BARRA.debito, unidade: "vencido em aberto", nota: `${NUM(clientes.filter((c) => (c.debito || 0) > 0).length)} clientes com título vencido`, clientes: clientes.filter((c) => (c.debito || 0) > 0).length },
      { chave: "inativos", nome: "Inativos", valor: soma(inat), cor: COR_BARRA.inativos, unidade: "potencial por mês", nota: `${NUM(inat.length)} clientes com cadastro inativado`, clientes: inat.length },
      { chave: "perdidos", nome: "Perdidos", valor: soma(perd), cor: COR_BARRA.perdidos, unidade: "potencial por mês", nota: `${NUM(perd.length)} clientes sem comprar há 3+ meses e sem débito`, clientes: perd.length },
    ];
  }, [clientes, meses]);

  const opcoesMes = useMemo(() => {
    const out: string[] = [];
    let y = 2025, m = 1;
    while (`${y}-${String(m).padStart(2, "0")}` <= mesHoje) {
      out.push(`${y}-${String(m).padStart(2, "0")}`);
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }, [mesHoje]);

  const exportar = () => {
    exportToExcel(
      listaFiltrada
        .map((c, i) => ({
          "#": i + 1, Cliente: c.nome, "CPF/CNPJ": c.doc || "", Tipo: c.tipo,
          Classe: c.classe || "", Vendedor: c.vendedor, Cidade: cidadePadrao(c.cidade), Segmento: c.segmento,
          "Faturamento no período": Number(c.total.toFixed(2)),
          "Média ponderada/mês": Number(c.mediaPonderada.toFixed(2)),
          "Média simples/mês": Number(c.mediaSimples.toFixed(2)),
          "Meses com compra": c.mesesComCompra, "Última compra": c.ultimaCompra || "",
          "Data de conquista": c.conquista || "", "Cadastro no sistema": c.cadastroEm || "",
          "Inativado em": (c.eventos||[]).filter(e=>e.tipo==="inativado").map(e=>e.data).join(" / "),
          "Reativado em": (c.eventos||[]).filter(e=>e.tipo==="reativado").map(e=>e.data).join(" / "),
          Situação: c.situacao, "Potencial/mês": Number((c.potencialMes || 0).toFixed(2)),
          "Débito vencido": Number((c.debito || 0).toFixed(2)),
          "Dias vencido": c.diasVencido || 0,
          "Pontualidade %": c.pontualidade == null ? "" : Number((c.pontualidade * 100).toFixed(1)),
          "Títulos medidos": c.titulosMedidos || 0,
          "Pior atraso pago (dias)": c.piorAtraso || 0,
          "Atraso do último título (dias)": c.atrasoUltimo ?? "",
          "Situação do último título": c.situacaoUltimo || "",
          "Vencimento do último título": c.vencimentoUltimo || "",
          "Quem implantou o último pedido": c.implantador || "",
          "Data do último pedido": c.implantadorData || "",
          "Repescagens (vezes)": c.repescagens || 0,
          "Última repescagem": c.ultimaRepescagem || "",
          "Última venda faturada": c.ultimaVendaData || "",
          "Valor da última venda": Number((c.ultimaVendaValor || 0).toFixed(2)),
          "Média últ. 3 faturamentos": Number((c.mediaUlt3 || 0).toFixed(2)),
          "Qtd. faturamentos": c.faturamentos || 0,
        })),
      `gestao-carteiras_${inicio}_a_${fim}${classeSel !== "todas" ? `_classe-${classeSel}` : ""}${sinalSel !== "todos" ? (sinalSel === "+" ? "_em-dia" : "_atrasa") : ""}${nomesSel.size === 1 ? `_${Array.from(nomesSel)[0].replace(/[^A-Za-z0-9]+/g, "-")}` : ""}`,
    );
  };

  // ── EXPORTAR O BALDE ABERTO ────────────────────────────────────────────────
  // Sai a lista INTEIRA do balde, nao os 200 que cabem na tela. O arquivo
  // carrega o recorte no nome (balde + periodo + vendedor), porque quem recebe
  // por e-mail nao ve os filtros que estavam na tela.
  const exportarSituacao = () => {
    const rotulo = balde === "inativos" ? "Inativos" : balde === "perdidos" ? "Perdidos" : "Com débito";
    const linhas = listaSituacaoOrdenada.map((c, i) => ({
      "#": i + 1,
      Cliente: c.nome,
      Vendedor: c.vendedor,
      "CPF/CNPJ": c.doc || "",
      Cidade: cidadePadrao(c.cidade),
      Situação: c.situacao,
      Classe: c.classe || "",
      "Potencial/mês": Number((c.potencialMes || 0).toFixed(2)),
      "Débito vencido": Number((c.debito || 0).toFixed(2)),
      "Parado há (meses)": c.mesesSemComprar >= 99 ? "" : c.mesesSemComprar,
      "Última compra": c.ultimaVendaData || "",
      "Valor da última compra": Number((c.ultimaVendaValor || 0).toFixed(2)),
      "Último mês com compra": c.ultimaCompra || "",
      "Meses com compra": c.mesesComCompra,
      "Faturamento no período": Number((c.total || 0).toFixed(2)),
    }));
    exportToExcel(linhas, `clientes-por-situacao_${balde}_${inicio}_a_${fim}${filtrarVend ? `_${rotuloCarteira.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : ""}`, {
      aba: rotulo.slice(0, 31),
      fonte: 12,
      centralizar: "texto",
      // Razao social de cliente passa de 50 caracteres com folga; no teto
      // padrao (46) o nome sai cortado dentro da propria celula.
      larguraMaxima: 60,
      filtro: true,
    });
  };

  const varPct = kpis?.varPct;

  return (
    <div className="p-6 space-y-6">
      {MotivoModal}
      <BackToDashboardButton />

      <div className="flex items-center gap-3">
        <Briefcase className="h-8 w-8 text-blue-600" />
        <div>
          <h1 className="text-3xl font-bold">Gestão de Carteiras — Vendas</h1>
          <p className="text-muted-foreground">
            {escopoRestrito ? "Sua carteira — classe" : "Classe"} do cliente, perfil da carteira e evolução do faturamento de {labelMes(inicio)} a {labelMes(fim)}
          </p>
        </div>
      </div>

      {/* Abas da tela — cada assunto com a sua cor, para nao se confundirem:
          azul = dinheiro da carteira, ambar = agenda de atendimento, verde =
          rede de cliente. A antiga "Agenda da carteira" saiu em 04/10/2026 e
          deu lugar a "Agenda de Rota", que conta pela regua da Rota do Dia. */}
      <div className="flex gap-2 border-b">
        {([
          { k: "carteira", rotulo: "Carteira", ativa: "border-blue-600 text-blue-700 bg-blue-50", parada: "text-blue-700/60 hover:text-blue-700 hover:bg-blue-50/50" },
          { k: "variacao", rotulo: "Variação de Vendas", ativa: "border-violet-600 text-violet-700 bg-violet-50", parada: "text-violet-700/60 hover:text-violet-700 hover:bg-violet-50/50" },
          { k: "dossie", rotulo: "Dossiê do vendedor", ativa: "border-rose-600 text-rose-700 bg-rose-50", parada: "text-rose-700/60 hover:text-rose-700 hover:bg-rose-50/50" },
          { k: "rota", rotulo: "Agenda de Rota", ativa: "border-amber-500 text-amber-700 bg-amber-50", parada: "text-amber-700/60 hover:text-amber-700 hover:bg-amber-50/50" },
          { k: "rede", rotulo: "Rede de Cliente", ativa: "border-emerald-600 text-emerald-700 bg-emerald-50", parada: "text-emerald-700/60 hover:text-emerald-700 hover:bg-emerald-50/50" },
        ] as const).map((t) => (
          <button
            key={t.k}
            type="button"
            data-testid={`aba-${t.k}`}
            onClick={() => setAba(t.k)}
            className={`px-4 py-2 text-sm -mb-px border-b-2 rounded-t-md transition ${
              aba === t.k ? `${t.ativa} font-semibold` : `border-transparent ${t.parada}`
            }`}
          >
            {t.rotulo}
          </button>
        ))}
      </div>

      {aba === "variacao" ? <ClientesAtivos /> : aba === "rede" ? <RedeClientes /> : aba === "rota" ? <AgendaRota /> : aba === "dossie" ? <DossieVendedor /> : (
      <>
      {/* Filtros — uma linha acima dos gráficos */}
      <Card>
        <CardContent className="py-3 px-4 flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs text-muted-foreground block mb-1">De</label>
            <Select value={inicio} onValueChange={setInicio}>
              <SelectTrigger className="w-[130px]" data-testid="select-inicio"><SelectValue /></SelectTrigger>
              <SelectContent>{opcoesMes.map((m) => <SelectItem key={m} value={m}>{labelMes(m)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Até</label>
            <Select value={fim} onValueChange={setFim}>
              <SelectTrigger className="w-[130px]" data-testid="select-fim"><SelectValue /></SelectTrigger>
              <SelectContent>{opcoesMes.map((m) => <SelectItem key={m} value={m}>{labelMes(m)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {/* Multipla escolha: vazio = todos os vendedores. No escopo restrito
              vira um selo, porque o corte ja veio pronto do servidor. */}
          <div className="pt-[21px]">
            {escopoRestrito ? (
              <div className="px-3 py-2 border rounded-md text-sm bg-muted/40 text-muted-foreground whitespace-nowrap" data-testid="selo-minha-carteira">
                Carteira: <span className="font-medium text-foreground">{d?.escopo?.vendedor || "minha carteira"}</span>
              </div>
            ) : (
              <MultiSelect
                label="Vendedor"
                options={opcoesVend}
                selected={vendedores}
                onChange={setVendedores}
                testId="select-vendedor"
              />
            )}
          </div>
          {/* Cidade: múltipla escolha, vazio = todas. Mesmo alcance do vendedor. */}
          <div className="pt-[21px]">
            <MultiSelect
              label="Cidade"
              options={opcoesCidade}
              selected={cidades}
              onChange={setCidades}
              testId="select-cidade"
            />
          </div>
          {/* Recorte PJ / PF da carteira inteira: vale para KPIs, ABC, faixas e listas. */}
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Tipo</label>
            <Select value={tipoPessoa || "todos"} onValueChange={(v) => setTipoPessoa(v === "todos" ? "" : v)}>
              <SelectTrigger className="w-[150px]" data-testid="select-tipo-pessoa">
                <SelectValue placeholder="PJ / PF" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">PJ e PF</SelectItem>
                <SelectItem value="PJ">Somente PJ</SelectItem>
                <SelectItem value="PF">Somente PF</SelectItem>
                <SelectItem value="Não identificado">Não identificado</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* Quarentena: Sim = Data de Início do Fornecimento no futuro (mesmo critério da marca). */}
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Quarentena</label>
            <Select value={quarentenaSel || "todos"} onValueChange={(v) => setQuarentenaSel(v === "todos" ? "" : v)}>
              <SelectTrigger className="w-[160px]" data-testid="select-quarentena">
                <SelectValue placeholder="Quarentena" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="sim">Em quarentena</SelectItem>
                <SelectItem value="nao">Fora de quarentena</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Repescagem</label>
            <Select value={repescagemSel || "todos"} onValueChange={(v) => setRepescagemSel(v === "todos" ? "" : v)}>
              <SelectTrigger className="w-[180px]" data-testid="select-repescagem">
                <SelectValue placeholder="Repescagem" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="sim">Em repescagem{repAtiva ? ` (${repSet.size})` : ""}</SelectItem>
                <SelectItem value="nao">Fora da repescagem</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="ml-auto">
            <Button variant="outline" onClick={exportar} data-testid="button-export">
              <Download className="h-4 w-4 mr-2" />Exportar Excel
            </Button>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="text-center text-muted-foreground py-16">Carregando dados da carteira…</div>
      ) : error ? (
        <div className="text-center text-red-600 py-16">Não foi possível carregar o dashboard.</div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <KpiCard icon={Wallet} titulo="Faturamento no período" valor={BRL0(kpis?.faturamento)}
              nota={`${meses.length} meses · média ${BRL0(kpis?.mediaMensal)}/mês`} cor="text-emerald-600" />
            <KpiCard icon={Users} titulo="Clientes que compraram" valor={NUM(kpis?.clientes)}
              nota={`ticket médio ${BRL0(kpis?.ticketMedioCliente)} no período`} />
            <KpiCard icon={TrendingUp} titulo={`Faturamento ${labelMes(kpis?.mesAtualLabel || fim)}`} valor={BRL0(kpis?.mesAtual)}
              nota={`${(kpis?.mesAtualLabel || fim) === mesHoje ? "mês em curso · " : ""}${varPct === null || varPct === undefined ? "sem base de comparação" : `${varPct >= 0 ? "+" : ""}${varPct.toFixed(1)}% vs mês anterior`}`}
              cor={varPct === null || varPct === undefined ? "" : varPct >= 0 ? "text-emerald-600" : "text-red-600"} />
            <KpiCard icon={Briefcase} titulo="Clientes classe A" valor={NUM(porLetra.A.clientes)}
              nota={`acima de R$ 1.501/mês · ${NUM(porLetra.A.mais)} pagam em dia`} cor="text-blue-700" />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Barras — situação da carteira (substituiu a pizza da curva ABC) */}
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle>{visao === "situacao" ? "Situação da carteira" : "Clientes por situação"}</CardTitle>
                    <CardDescription>
                      {visao === "situacao"
                        ? "Quanto entra e quanto está parado. Valores por mês, menos o débito, que é o total vencido em aberto hoje."
                        : "Quem está por trás de cada barra — clique no balde para trocar a lista"}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {/* So' na lista: na visao de barras nao ha lista para levar. */}
                    {visao === "clientes" ? (
                      <Button size="sm" variant="outline" onClick={exportarSituacao}
                        disabled={listaSituacao.length === 0}
                        title={`Baixar os ${NUM(listaSituacao.length)} clientes deste balde`}
                        data-testid="button-export-situacao">
                        <Download className="h-4 w-4 mr-1.5" />Exportar Excel
                      </Button>
                    ) : null}
                    <Button size="sm" variant={visao === "situacao" ? "default" : "outline"} onClick={() => setVisao("situacao")} data-testid="button-situacao">Situação</Button>
                    <Button size="sm" variant={visao === "clientes" ? "default" : "outline"} onClick={() => setVisao("clientes")} data-testid="button-lista-situacao">Clientes</Button>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-muted-foreground" aria-label="Como cada número é montado" data-testid="button-info-situacao">
                          <Info className="h-4 w-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-[440px] max-w-[92vw] text-sm space-y-3">
                        {visao === "situacao" ? (
                          <>
                            <p className="text-muted-foreground">
                              Tudo abaixo respeita os filtros de cima: o período de {labelMes(inicio)} a {labelMes(fim)}
                              {filtrarVend ? `${rotuloCarteira}` : " e a carteira inteira"}. Inativos e Perdidos nunca se
                              cruzam, e Perdidos também não se cruza com Com débito: quem está parado mas ainda deve
                              conta só no débito.
                            </p>
                            <div>
                              <p className="font-semibold flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_BARRA.faturamento }} />
                                Faturamento — {BRL0(barras[0]?.valor)} por mês
                              </p>
                              <p className="text-muted-foreground mt-1">
                                O que foi faturado no período dividido pelos {meses.length} meses dele. Entram só títulos de <b>venda</b>:
                                ficam de fora cancelado, NF cancelada, devolução, troca, amostra, bonificação, remessa,
                                transferência entre as empresas do grupo (PURO, BARUC), aporte de sócio, empréstimo,
                                adiantamento e pedido mandado para a lixeira.
                              </p>
                            </div>
                            <div>
                              <p className="font-semibold flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_BARRA.debito }} />
                                Débito da carteira — {BRL0(barras[1]?.valor)}
                              </p>
                              <p className="text-muted-foreground mt-1">
                                Títulos <b>vencidos e ainda em aberto hoje</b> (valor do título menos o que já foi pago),
                                pela mesma régua da aba Contas a Receber. É uma foto de hoje, não do período — o período
                                define apenas de quais clientes estamos falando.
                              </p>
                            </div>
                            <div>
                              <p className="font-semibold flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_BARRA.inativos }} />
                                Inativos — {BRL0(barras[2]?.valor)} por mês
                              </p>
                              <p className="text-muted-foreground mt-1">
                                Clientes com o <b>cadastro inativado</b>. De cada um, o que ele faturava <b>nos meses em que
                                comprava</b> (total dele ÷ meses com compra) — não diluímos pelos meses parados. É uma conta
                                otimista: supõe que todos voltariam ao ritmo antigo.
                              </p>
                            </div>
                            <div>
                              <p className="font-semibold flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_BARRA.perdidos }} />
                                Perdidos — {BRL0(barras[3]?.valor)} por mês
                              </p>
                              <p className="text-muted-foreground mt-1">
                                Cadastro <b>ativo</b>, comprou em 3 meses ou mais, está <b>há 3 meses ou mais sem comprar</b>{" "}
                                e <b>não tem título vencido em aberto</b> — o churn que ninguém marcou, limpo de cobrança.
                                Quem está parado mas ainda deve fica só em "Com débito", porque ali a ação é outra;
                                a coluna "Parado há" na lista mostra que ele também parou. Mesmo cálculo de potencial dos inativos.
                                {meses.length < 6 ? " Atenção: com menos de 6 meses de período esta barra tende a zerar, porque não cabem 3 meses comprando mais 3 parado." : ""}
                              </p>
                            </div>
                          </>
                        ) : (
                          <>
                            <p className="font-semibold">Clientes por situação</p>
                            <p className="text-muted-foreground">
                              A lista nominal por trás das barras, no mesmo recorte de período e vendedor.
                            </p>
                            <ul className="text-muted-foreground list-disc pl-4 space-y-1">
                              <li><b>Inativos</b> — cadastro inativado. Mostra o potencial de cada um (o que faturava nos meses em que comprava) e há quanto tempo está parado.</li>
                              <li><b>Perdidos</b> — cadastro ativo, comprou em 3 meses ou mais, está há 3+ meses sem comprar e <b>não deve nada</b>.</li>
                              <li><b>Com débito</b> — quem tem título vencido em aberto hoje, do maior para o menor.</li>
                            </ul>
                            <p className="text-muted-foreground">
                              <b>Perdidos e Com débito não se cruzam</b>: cliente parado que ainda deve aparece só em
                              "Com débito", porque ali a ação é cobrar, não vender — e a coluna "Parado há" na lista
                              mostra que ele também parou de comprar. Inativos (cadastro inativado) é uma situação de
                              cadastro, não de cobrança: quem foi inativado devendo continua aparecendo nos dois.
                              O Exportar Excel deste card leva o balde aberto, cliente a cliente, com vendedor,
                              potencial e débito; o de cima, no topo da tela, leva a carteira inteira.
                            </p>
                          </>
                        )}
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {visao === "situacao" ? (
                  <>
                    <ResponsiveContainer width="100%" height={290}>
                      <BarChart data={barras} layout="vertical" margin={{ top: 8, right: 96, left: 8, bottom: 4 }} barCategoryGap="28%">
                        <CartesianGrid strokeDasharray="3 3" stroke="#ececea" horizontal={false} />
                        <XAxis type="number" tickFormatter={(v: any) => (Number(v) >= 1000 ? `${Math.round(Number(v) / 1000)}k` : String(v))}
                          tick={{ fontSize: 12, fill: "#898781" }} tickLine={false} axisLine={{ stroke: "#ececea" }} />
                        <YAxis type="category" dataKey="nome" width={140} tick={{ fontSize: 13, fill: "#52514e" }} tickLine={false} axisLine={false} />
                        <Tooltip
                          cursor={{ fill: "#00000008" }}
                          formatter={(v: any, _n: any, p: any) => [`${BRL(v)} (${p?.payload?.unidade})`, p?.payload?.nome]}
                          labelFormatter={() => ""}
                        />
                        <Bar dataKey="valor" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                          {barras.map((b) => <Cell key={b.chave} fill={b.cor} />)}
                          <LabelList dataKey="valor" position="right" formatter={(v: any) => BRL0(v)}
                            style={{ fontSize: 12, fontWeight: 600, fill: "#0b0b0b" }} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                    <div className="mt-2 border-t pt-2 text-sm">
                      {barras.map((b) => (
                        <div key={b.chave} className="flex items-start justify-between gap-3 py-0.5">
                          <span className="flex items-center gap-2">
                            <span className="inline-block h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: b.cor }} />
                            {b.nome} <span className="text-muted-foreground text-xs">({b.unidade}) · {b.nota}</span>
                          </span>
                          <span className="font-medium whitespace-nowrap">{BRL0(b.valor)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    {/* Baldes: trocam a lista sem sair do card */}
                    <div className="flex items-center gap-1.5 flex-wrap mb-2">
                      {([
                        { k: "inativos", rotulo: "Inativos", cor: COR_BARRA.inativos, n: clientes.filter((c) => noBalde(c, "inativos")).length },
                        { k: "perdidos", rotulo: "Perdidos", cor: COR_BARRA.perdidos, n: clientes.filter((c) => noBalde(c, "perdidos")).length },
                        { k: "debito", rotulo: "Com débito", cor: COR_BARRA.debito, n: clientes.filter((c) => noBalde(c, "debito")).length },
                      ] as const).map((b) => (
                        <button
                          key={b.k}
                          onClick={() => setBalde(b.k as any)}
                          data-testid={`chip-balde-${b.k}`}
                          className={`px-2.5 py-1.5 rounded-md border text-sm transition flex items-center gap-2 ${balde === b.k ? "border-foreground/40 bg-muted font-semibold" : "border-transparent bg-muted/40 hover:bg-muted"}`}
                        >
                          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: b.cor }} />
                          {b.rotulo} <span className="text-muted-foreground">{NUM(b.n)}</span>
                        </button>
                      ))}
                      <span className="ml-auto text-sm font-semibold whitespace-nowrap">
                        {BRL0(totalSituacao)}{balde === "debito" ? "" : "/mês"}
                      </span>
                    </div>

                    <div className="max-h-[268px] overflow-auto border rounded-md">
                      <Table>
                        <TableHeader className="sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_hsl(var(--border))]">
                          <TableRow>
                            <TableHead className="w-8">#</TableHead>
                            {thSituacao("nome", "Cliente")}
                            {thSituacao("vendedor", "Vendedor", "w-32 whitespace-nowrap")}
                            {thSituacao("ultima", "Última compra", "w-24 whitespace-nowrap")}
                            {thSituacao("ultimaValor", "Valor da última", "text-right whitespace-nowrap", true)}
                            {thSituacao("valor", balde === "debito" ? "Vencido em aberto" : "Potencial/mês", "text-right whitespace-nowrap", true)}
                            {thSituacao("parado", "Parado há", "text-right w-20 whitespace-nowrap", true)}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {listaSituacaoOrdenada.slice(0, 200).map((c, i) => (
                            <TableRow key={c.chave} data-testid={`row-situacao-${i}`}>
                              <TableCell className="text-muted-foreground text-xs">{i + 1}</TableCell>
                              <TableCell className="font-medium leading-tight">
                                <RelogioAnotacoes
                                  chave={c.chave}
                                  nome={c.nome}
                                  balde={balde}
                                  notas={anotacoesPorChave.get(c.chave) || []}
                                  onSalvo={recarregaAnotacoes}
                                />
                                {c.customerId ? (
                                  <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => setAcaoCliente({ id: c.customerId as string, name: c.nome })} data-testid="btn-acoes-cliente">{c.nome}</button>
                                ) : c.nome}
                                <QuarentenaTag customerId={c.customerId || undefined} />
                                <span className="block text-xs text-muted-foreground">
                                  {c.cidade ? cidadePadrao(c.cidade) : "sem cidade"}
                                  {balde === "debito" && c.situacao !== "ativo" ? ` · ${c.situacao}` : ""}
                                </span>
                              </TableCell>
                              {/* Vendedor em coluna propria: da para ordenar por
                                  ele e ver de quem e' cada cliente parado sem
                                  precisar ler linha por linha. */}
                              <TableCell className="text-sm leading-tight">
                                <span className={c.vendedor === "Sem vendedor" ? "text-muted-foreground italic" : ""}>
                                  {c.vendedor}
                                </span>
                              </TableCell>
                              {/* Ultima compra: a data e o valor DAQUELE
                                  faturamento. Numa lista de cliente parado e a
                                  primeira pergunta — quando foi e de quanto. */}
                              <TableCell className="text-sm whitespace-nowrap">
                                {c.ultimaVendaData ? c.ultimaVendaData.split("-").reverse().join("/") : <span className="text-muted-foreground">—</span>}
                              </TableCell>
                              <TableCell className="text-sm text-right whitespace-nowrap">
                                {c.ultimaVendaValor ? BRL(c.ultimaVendaValor) : <span className="text-muted-foreground">—</span>}
                              </TableCell>
                              <TableCell className="text-right font-semibold whitespace-nowrap">
                                {BRL(balde === "debito" ? c.debito : c.potencialMes)}
                              </TableCell>
                              <TableCell className="text-right text-sm whitespace-nowrap">
                                {c.mesesSemComprar >= 99 ? "—" : c.mesesSemComprar === 0 ? "comprou agora" : `${c.mesesSemComprar} ${c.mesesSemComprar === 1 ? "mês" : "meses"}`}
                              </TableCell>
                            </TableRow>
                          ))}
                          {listaSituacao.length === 0 ? (
                            <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                              Nenhum cliente neste balde no recorte atual.
                            </TableCell></TableRow>
                          ) : null}
                        </TableBody>
                      </Table>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">
                      {listaSituacao.length > 200
                        ? `Mostrando os 200 maiores de ${NUM(listaSituacao.length)} clientes.`
                        : `${NUM(listaSituacao.length)} clientes neste balde.`}
                      {" "}O Exportar Excel aqui do card leva a lista completa deste balde, com vendedor, potencial e débito.
                    </p>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Quantidade de clientes por ticket médio + a classe A+/A-/.../D- */}
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                <CardTitle>
                  {abaQuadro === "ticket" ? "Quantidade de clientes por ticket médio" : "Classe do cliente"}
                </CardTitle>
                <CardDescription>
                  {abaQuadro === "ticket" ? (
                    <>
                      Ticket médio = faturado no cliente ÷ meses em que ele comprou (o ritmo dele quando compra).
                      O faturamento da faixa é quanto ela entrega por mês no período.
                    </>
                  ) : (
                    <>
                      A <strong>letra</strong> é o nível de faturamento: a <strong>média ponderada/mês</strong> do cliente, em 4 degraus.
                      O <strong>sinal</strong> é a positivação de pagamento: <strong>+</strong> para quem pagou ao menos
                      80% dos títulos em até 3 dias do vencimento <em>e</em> não deve nada hoje; <strong>−</strong> para
                      o resto.
                    </>
                  )}
                </CardDescription>
                  </div>
                  {/* "i": de onde vem cada coluna do quadro. O texto acompanha a
                      aba aberta — explicar ticket enquanto a tela mostra classe
                      seria pior do que não explicar. */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="De onde vêm estes números" data-testid="info-ticket-medio">
                        <Info className="h-4 w-4" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-[420px] max-w-[92vw] text-sm space-y-3">
                      {abaQuadro === "ticket" ? (
                        <>
                          <p className="font-semibold">De onde vêm estes números</p>
                          <p className="text-muted-foreground">
                            A base é a mesma do resto da tela: <b>títulos de venda emitidos</b> em Contas a Receber no
                            período de {labelMes(inicio)} a {labelMes(fim)}, já sem devolução, troca, amostra,
                            bonificação, remessa, transferência, aporte, NF-e cancelada e pedido na lixeira. O quadro
                            obedece os filtros de cima (vendedor, cidade, PJ/PF).
                          </p>
                          <div>
                            <p className="font-semibold">Em que faixa o cliente cai</p>
                            <p className="text-muted-foreground mt-1">
                              Pelo <b>ticket médio dele</b> = faturado no período ÷ <b>meses em que ele comprou</b>. É o
                              ritmo do cliente <i>quando</i> compra — mês parado não dilui. Quem não comprou nada no
                              período não aparece em faixa nenhuma.
                            </p>
                          </div>
                          <div>
                            <p className="font-semibold">Como as quantidades de clientes são contadas</p>
                            <p className="text-muted-foreground mt-1">
                              Cada linha conta <b>clientes distintos</b>, e cliente aqui é <b>um CPF/CNPJ</b> — sem
                              documento no título, vale o nome normalizado. Filial com CNPJ próprio conta separado
                              (para ver o grupo somado, use a aba <b>Rede de Cliente</b>).
                            </p>
                            <p className="text-muted-foreground mt-1">
                              <b>PJ e PF</b> saem do documento: 14 dígitos é PJ, 11 é PF; sem documento, vale o tipo do
                              cadastro. Quem não dá para identificar entra em <b>Clientes</b> mas não em PJ nem em PF —
                              por isso <b>PJ + PF pode dar menos que o total</b>.
                            </p>
                          </div>
                          <div>
                            <p className="font-semibold">Fat. médio/mês da faixa</p>
                            <p className="text-muted-foreground mt-1">
                              É outra conta, de propósito: soma da <b>média mensal</b> de cada cliente da faixa
                              (faturado ÷ <b>todos os {NUM(meses.length)} meses</b> do período, contando os parados).
                              Por isso a soma das faixas fecha com o faturamento médio por mês da carteira — e por isso
                              uma faixa de ticket baixo pode entregar muito, quando tem muita gente dentro.
                            </p>
                          </div>
                          <p className="text-muted-foreground text-xs border-t pt-2">
                            <b>%</b> é a fatia de clientes da faixa; <b>% do fat.</b> é a fatia do faturamento médio/mês.
                            As duas colunas raramente batem — e é justamente a diferença entre elas que mostra onde o
                            dinheiro está concentrado.
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="font-semibold">De onde vêm estes números</p>
                          <p className="text-muted-foreground">
                            Mesma base do quadro de ticket: títulos de venda emitidos de {labelMes(inicio)} a{" "}
                            {labelMes(fim)}, com as mesmas exclusões e obedecendo os filtros de cima.
                          </p>
                          <div>
                            <p className="font-semibold">A letra (A a D)</p>
                            <p className="text-muted-foreground mt-1">
                              Vem da <b>média ponderada/mês</b> do cliente: a média mensal do período com peso crescente
                              por recência (o mês mais antigo pesa 1; o mais recente pesa {NUM(meses.length)}). Quem
                              esfriou desce de letra sozinho.
                            </p>
                          </div>
                          <div>
                            <p className="font-semibold">O sinal (+ ou −)</p>
                            <p className="text-muted-foreground mt-1">
                              É a positivação de pagamento: <b>+</b> para quem pagou ao menos 80% dos títulos do período
                              em até 3 dias do vencimento <i>e</i> não tem nada vencido em aberto hoje. A folga de 3 dias
                              existe porque boleto que vence em fim de semana ou feriado só compensa no dia útil
                              seguinte. Cliente sem nenhuma data de baixa registrada é julgado só pelo débito de hoje.
                            </p>
                          </div>
                          <p className="text-muted-foreground text-xs border-t pt-2">
                            A classe <b>não</b> depende do recorte da tela: o mesmo cliente tem a mesma classe com ou sem
                            filtro de vendedor. <b>Débito hoje</b> é o vencido em aberto agora, não do período.
                          </p>
                        </>
                      )}
                    </PopoverContent>
                  </Popover>
                </div>
                {/* Abas do quadro */}
                <div className="flex gap-1 pt-2" role="tablist">
                  {([
                    { k: "ticket", t: "Ticket médio" },
                    { k: "classes", t: "Classe A–D" },
                  ] as const).map((a) => (
                    <button
                      key={a.k}
                      role="tab"
                      aria-selected={abaQuadro === a.k}
                      onClick={() => setAbaQuadro(a.k)}
                      data-testid={`tab-quadro-${a.k}`}
                      className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
                        abaQuadro === a.k
                          ? "bg-primary text-primary-foreground border-primary font-medium"
                          : "bg-background text-muted-foreground border-border hover:bg-muted"
                      }`}
                    >
                      {a.t}
                    </button>
                  ))}
                </div>
              </CardHeader>
              <CardContent>
                <div className={abaQuadro === "ticket" ? "overflow-x-auto" : "hidden"}>
                  <table className="w-full text-sm">
                    <thead className="text-muted-foreground">
                      <tr className="text-left border-b">
                        <th className="py-2 pr-2 text-right w-20">Clientes</th>
                        <th className="py-2 px-1 text-right w-14">PJ</th>
                        <th className="py-2 px-1 text-right w-14">PF</th>
                        <th className="py-2 px-2">Ticket médio</th>
                        <th className="py-2 px-2 text-right w-16">%</th>
                        <th className="py-2 pl-2 text-right w-32">Fat. médio/mês</th>
                        <th className="py-2 pl-2 text-right w-20">% do fat.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {faixas.map((f: any) => (
                        <tr key={f.chave} className="border-b last:border-0" data-testid={`faixa-${f.chave}`}>
                          <td className="py-2 pr-2 text-right font-semibold">{NUM(f.clientes || 0)}</td>
                          <td className="py-2 px-1 text-right text-muted-foreground">{NUM(f.pj || 0)}</td>
                          <td className="py-2 px-1 text-right text-muted-foreground">{NUM(f.pf || 0)}</td>
                          <td className="py-2 px-2 whitespace-nowrap">{f.label}</td>
                          <td className="py-2 px-2 text-right">
                            {faixasTotais.clientes ? ((f.clientes / faixasTotais.clientes) * 100).toFixed(1).replace(".", ",") : "0,0"}%
                          </td>
                          <td className="py-2 pl-2 text-right font-medium whitespace-nowrap">{BRL0(f.faturamentoMes || 0)}</td>
                          <td className="py-2 pl-2 text-right text-muted-foreground">
                            {faixasTotais.faturamentoMes ? ((f.faturamentoMes / faixasTotais.faturamentoMes) * 100).toFixed(1).replace(".", ",") : "0,0"}%
                          </td>
                        </tr>
                      ))}
                      <tr className="font-semibold">
                        <td className="py-2 pr-2 text-right">{NUM(faixasTotais.clientes)}</td>
                        <td className="py-2 px-1 text-right">{NUM(faixasTotais.pj)}</td>
                        <td className="py-2 px-1 text-right">{NUM(faixasTotais.pf)}</td>
                        <td className="py-2 px-2">Total</td>
                        <td className="py-2 px-2 text-right">100,0%</td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">{BRL0(faixasTotais.faturamentoMes)}</td>
                        <td className="py-2 pl-2 text-right">100,0%</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* ── Aba CLASSE ─────────────────────────────────────────────── */}
                <div className={abaQuadro === "classes" ? "overflow-x-auto" : "hidden"}>
                  <table className="w-full text-sm">
                    <thead className="text-muted-foreground">
                      <tr className="text-left border-b">
                        <th className="py-2 pr-2 w-14">Classe</th>
                        <th className="py-2 px-2 text-right w-20">Clientes</th>
                        <th className="py-2 px-2 text-right w-16">%</th>
                        <th className="py-2 px-2">Nível de faturamento</th>
                        <th className="py-2 pl-2 text-right w-32">Média ponderada/mês</th>
                        <th className="py-2 pl-2 text-right w-28">Débito hoje</th>
                      </tr>
                    </thead>
                    <tbody>
                      {classes.map((n: any) => (
                        <tr
                          key={n.classe}
                          className={`border-b last:border-0 ${n.sinal === "-" ? "" : "bg-muted/20"}`}
                          data-testid={`classe-${n.letra}${n.sinal === "+" ? "mais" : "menos"}`}
                        >
                          <td className="py-2 pr-2">
                            <span
                              className="inline-flex items-center justify-center min-w-[2.25rem] rounded px-1.5 py-0.5 text-xs font-bold text-white"
                              style={{
                                background: CLASSE_COR[n.letra] || CINZA,
                                color: n.letra === "D" ? "#0f172a" : "#ffffff",
                                opacity: n.sinal === "-" ? 0.75 : 1,
                              }}
                            >
                              {n.letra}
                              {n.sinal === "+" ? "+" : "−"}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right font-semibold">{NUM(n.clientes || 0)}</td>
                          <td className="py-2 px-2 text-right text-muted-foreground">
                            {classesTotais.clientes ? ((n.clientes / classesTotais.clientes) * 100).toFixed(1).replace(".", ",") : "0,0"}%
                          </td>
                          <td className="py-2 px-2 whitespace-nowrap">
                            {n.label}
                            <span className="text-muted-foreground">
                              {" · "}
                              {n.sinal === "+" ? "paga em dia" : "atrasa ou está devendo"}
                            </span>
                          </td>
                          <td className="py-2 pl-2 text-right font-medium whitespace-nowrap">{BRL0(n.faturamentoMes || 0)}</td>
                          <td
                            className={`py-2 pl-2 text-right whitespace-nowrap ${(n.debito || 0) > 0 ? "text-destructive font-medium" : "text-muted-foreground"}`}
                          >
                            {(n.debito || 0) > 0 ? BRL0(n.debito) : "—"}
                          </td>
                        </tr>
                      ))}
                      <tr className="font-semibold">
                        <td className="py-2 pr-2">Total</td>
                        <td className="py-2 px-2 text-right">{NUM(classesTotais.clientes)}</td>
                        <td className="py-2 px-2 text-right">100,0%</td>
                        <td className="py-2 px-2" />
                        <td className="py-2 pl-2 text-right whitespace-nowrap">{BRL0(classesTotais.faturamentoMes)}</td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap text-destructive">{BRL0(classesTotais.debito)}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p className="text-xs text-muted-foreground mt-3 leading-relaxed">
                    A pontualidade é medida nos títulos do período que têm data de baixa registrada.
                    {classesTotais.semMedicao > 0 && (
                      <>
                        {" "}
                        <strong>{NUM(classesTotais.semMedicao)}</strong> cliente
                        {classesTotais.semMedicao === 1 ? " não tem" : "s não têm"} nenhum título com data de pagamento
                        (importação antiga trouxe o valor pago, mas não a data) — esse
                        {classesTotais.semMedicao === 1 ? "" : "s"} entra
                        {classesTotais.semMedicao === 1 ? "" : "m"} na classe só pelo débito de hoje.
                      </>
                    )}
                    {" "}A coluna Classe também sai no Exportar Excel, cliente a cliente.
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Linha — evolução mensal */}
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle>
                    Evolução do faturamento
                    {rotuloAlvoSerie ? <span className="text-base font-normal text-muted-foreground"> · {rotuloAlvoSerie}</span> : null}
                  </CardTitle>
                  <CardDescription>
                    Base: {d?.fonte?.base || "NF-e de venda autorizada emitida pelo INTEGRA"}
                    {!filtrarVend && !alvoSerie && (d?.fonte?.mesesComTitulos || 0) > 0 ? " · linha laranja tracejada = títulos emitidos no Contas a Receber (cobrança), para comparar" : ""}
                    {fim === mesHoje ? " · o último mês ainda está em curso" : ""}
                  </CardDescription>
                  {/* Filtro do gráfico: um CLIENTE ou uma REDE inteira. As redes
                      vêm primeiro na lista, prefixadas com "Rede: ", porque são
                      poucas e é o recorte que se procura de propósito. Vazio = a
                      carteira inteira do recorte. */}
                  <div className="flex items-center gap-2 mt-2">
                    <div className="relative w-[340px] max-w-full">
                      <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        list="alvos-da-serie"
                        defaultValue=""
                        placeholder="Ver um cliente ou uma rede — digite o nome"
                        className="pl-8 h-8"
                        data-testid="input-cliente-serie"
                        onChange={(e) => {
                          const alvo = String(e.target.value || "").trim().toLocaleLowerCase("pt-BR");
                          if (!alvo) { setAlvoSerie(null); return; }
                          const rede = (redesResumo || []).find((r) => `rede: ${r.nome}`.toLocaleLowerCase("pt-BR") === alvo);
                          if (rede) { setAlvoSerie({ tipo: "rede", id: rede.id }); return; }
                          const achado = clientes.find((c) => c.nome.toLocaleLowerCase("pt-BR") === alvo);
                          if (achado) setAlvoSerie({ tipo: "cliente", id: achado.chave });
                        }}
                      />
                      <datalist id="alvos-da-serie">
                        {(redesResumo || []).map((r) => (
                          <option key={`rede-${r.id}`} value={`Rede: ${r.nome}`} />
                        ))}
                        {clientes.slice(0, 1200).map((c) => <option key={c.chave} value={c.nome} />)}
                      </datalist>
                    </div>
                    {alvoSerie ? (
                      <Button size="sm" variant="ghost" className="h-8" data-testid="button-limpar-cliente-serie"
                        onClick={() => { setAlvoSerie(null); const el = document.querySelector('[data-testid="input-cliente-serie"]') as HTMLInputElement | null; if (el) el.value = ""; }}>
                        Limpar
                      </Button>
                    ) : null}
                    {redeDaSerie ? (
                      <span className="text-xs text-muted-foreground" data-testid="nota-rede-serie">
                        soma de {NUM(redeDaSerie.clientes)} {redeDaSerie.clientes === 1 ? "filial" : "filiais"} da rede
                      </span>
                    ) : null}
                  </div>
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-muted-foreground" aria-label="O que entra em cada linha" data-testid="button-info-faturamento">
                      <Info className="h-4 w-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-[420px] max-w-[92vw] text-sm space-y-3">
                    <div>
                      <p className="font-semibold flex items-center gap-2">
                        <span className="inline-block h-0.5 w-5 rounded" style={{ background: SERIE_TITULOS }} />
                        Faturamento (títulos emitidos)
                      </p>
                      <p className="text-muted-foreground mt-1">
                        Soma dos títulos de <b>venda</b> lançados em Contas a Receber, pela data de emissão. É a base de tudo
                        nesta tela — os gráficos de pizza e a tabela saem dela.
                      </p>
                    </div>
                    <div>
                      <p className="font-semibold">Nunca entram no faturamento</p>
                      <ul className="text-muted-foreground mt-1 list-disc pl-4 space-y-0.5">
                        <li>título cancelado ou excluído</li>
                        <li>NF-e cancelada, rejeitada ou de entrada</li>
                        <li>devolução, troca, amostra, bonificação, brinde e remessa</li>
                        <li>empresas do grupo e parceiros que não são cliente (PURO, BARUC)</li>
                        <li>aporte de sócio, empréstimo e adiantamento</li>
                        <li>pedido mandado para a lixeira do pipeline</li>
                      </ul>
                    </div>
                    <div>
                      <p className="font-semibold flex items-center gap-2">
                        <span className="inline-block h-0.5 w-5 rounded" style={{ background: SERIE_NF, backgroundImage: `repeating-linear-gradient(90deg, ${SERIE_NF} 0 4px, transparent 4px 7px)` }} />
                        NF-e de venda autorizada
                      </p>
                      <p className="text-muted-foreground mt-1">
                        Linha de conferência: NF-e autorizada em produção com CFOP de venda, uma linha por CNPJ + série + número
                        (mata nota lançada em duplicidade). É a mesma regra oficial do dashboard. Só aparece a partir de mar/26 —
                        a base de notas não cobre 2025, e por isso o faturamento da tela sai dos títulos, não das notas.
                      </p>
                    </div>
                    {!filtrarVend && d?.excluidos?.valor > 0 ? (
                      <div className="border-t pt-2">
                        <p className="font-semibold">Fora da carteira no período</p>
                        <ul className="text-muted-foreground mt-1 space-y-0.5">
                          {(d.excluidos.detalhe || []).map((x: any, i: number) => (
                            <li key={i}>{BRL0(x.valor)} — {x.motivo}</li>
                          ))}
                          {d?.excluidos?.cancelados?.titulos > 0 ? (
                            <li>{BRL0(d.excluidos.cancelados.valor)} — títulos cancelados</li>
                          ) : null}
                        </ul>
                      </div>
                    ) : null}
                  </PopoverContent>
                </Popover>
              </div>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={320}>
                <LineChart data={serieDesenhada} margin={{ top: 8, right: 16, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ececea" vertical={false} />
                  <XAxis dataKey="mes" tickFormatter={labelMes} tick={{ fontSize: 12, fill: "#898781" }} tickLine={false} axisLine={{ stroke: "#ececea" }} />
                  {/* Dominio e marcas vem do proprio recorte (ver @/lib/escalaEixo):
                      numero redondo logo acima do maior mes desenhado, com no
                      maximo 8 divisoes. `allowDataOverflow` faz o dominio valer
                      de verdade — sem ele o Recharts estica o eixo por conta
                      propria e as marcas deixam de bater com a grade.
                      `interval={0}` forca TODOS os rotulos: sem ele o Recharts
                      esconde um sim outro nao quando ficam apertados. */}
                  <YAxis
                    domain={[0, escala.max]}
                    ticks={escala.ticks}
                    interval={0}
                    allowDataOverflow
                    tickFormatter={rotuloEixo}
                    tick={{ fontSize: 12, fill: "#898781" }} tickLine={false} axisLine={false} width={52} />
                  <Tooltip formatter={(v: any, n: any) => [BRL(v), n]} labelFormatter={(l: any) => labelMes(String(l))} />
                  <Legend />
                  <Line type="linear" dataKey="valor" name="Faturamento (NF-e autorizada)" stroke={SERIE_TITULOS} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 6 }} />
                  {mostraLinhaNf ? (
                    <Line type="linear" dataKey="valorTitulos" name="Títulos emitidos (cobrança)" stroke={SERIE_NF} strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3 }} connectNulls={false} />
                  ) : null}
                  {/* Tendência: reta de referência, não é uma terceira medição —
                      por isso cinza (a cor neutra do texto), sem marcador em cada
                      mês e sem destaque no hover. Ela acompanha a linha azul; quem
                      lê não pode confundi-la com mais um faturamento. */}
                  {tendencia ? (
                    <Line type="linear" dataKey="tendencia" name={`Tendência ponderada (${tendencia.meses} ${tendencia.meses === 1 ? "mês" : "meses"})`}
                      stroke={CINZA} strokeWidth={2} strokeDasharray="2 4" dot={false} activeDot={false} isAnimationActive={false} />
                  ) : null}
                </LineChart>
              </ResponsiveContainer>
              {tendencia ? (
                <p className="text-xs text-muted-foreground mt-2" data-testid="nota-tendencia-serie">
                  <b>Tendência ponderada</b> (linha cinza tracejada): o faturamento está{" "}
                  {rumoDaTendencia(tendencia)} — reta de mínimos quadrados sobre {NUM(tendencia.meses)}{" "}
                  {tendencia.meses === 1 ? "mês" : "meses"}, com <b>peso por recência</b>: o mês mais antigo pesa 1
                  e o mais recente pesa {NUM(tendencia.pesoMaior)}, a mesma régua da média ponderada da tabela
                  abaixo. Sem peso, um pico velho segura a reta para cima muito depois de ter acabado.
                  {tendencia.projetouUltimo
                    ? ` O mês em curso (${labelMes(String(serie[serie.length - 1]?.mes || ""))}) fica fora da conta — está pela metade e, sendo o de maior peso, puxaria a reta para baixo; sobre ele a reta é só projetada.`
                    : ""}
                  {" "}Ela mostra o rumo do período, não o que vai acontecer no mês que vem.
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground mt-2" data-testid="nota-escala-serie">
                Escala de 0 a {BRL0(escala.max)}, de {BRL0(escala.passo)} em {BRL0(escala.passo)} — ajustada ao que
                está selecionado ({recorteDaSerie}). Dentro do mesmo recorte a escala não se mexe, então dá para
                comparar um mês com o outro; ao trocar de filtro, de cliente ou de rede, o teto acompanha o novo
                tamanho. Compare alturas entre dois recortes só olhando o eixo.
              </p>
              {!filtrarVend && d?.excluidos?.valor > 0 ? (
                <p className="text-xs text-muted-foreground mt-2">
                  Fora da carteira: {BRL0(d.excluidos.valor)} em {NUM(d.excluidos.titulos)} títulos que não são venda
                  (NF-e cancelada, devolução, troca, amostra, bonificação, transferência entre as empresas do grupo, aporte de sócio).
                  Detalhe no <b>i</b> acima.
                </p>
              ) : null}
            </CardContent>
          </Card>

          {/* Tabela — top 20 */}
          <Card>
            <CardHeader className="pb-2 space-y-3">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <CardTitle>Clientes da carteira</CardTitle>
                  <CardDescription>
                    {abaLista === "carteira" ? (
                      <>
                        Relação completa do período. Média ponderada dá mais peso aos meses recentes
                        (o mês mais antigo do período pesa 1; o mais recente, {meses.length}).
                      </>
                    ) : (
                      <>
                        Quem digitou o último pedido de cada cliente, quantas vezes ele caiu em repescagem
                        e o valor médio dos 3 últimos faturamentos. Os mesmos filtros da outra aba valem aqui.
                      </>
                    )}
                  </CardDescription>
                  {/* Abas da tabela — as duas leem a MESMA lista filtrada */}
                  <div className="flex gap-1 pt-2" role="tablist">
                    {([
                      { k: "carteira", t: "Carteira" },
                      { k: "implantacao", t: "Implantação e repescagem" },
                    ] as const).map((a) => (
                      <button
                        key={a.k}
                        role="tab"
                        aria-selected={abaLista === a.k}
                        onClick={() => setAbaLista(a.k)}
                        data-testid={`tab-lista-${a.k}`}
                        className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
                          abaLista === a.k
                            ? "bg-primary text-primary-foreground border-primary font-medium"
                            : "bg-background text-muted-foreground border-border hover:bg-muted"
                        }`}
                      >
                        {a.t}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-1 shrink-0">
                  <Button size="sm" variant={ordem === "total" ? "default" : "outline"} onClick={() => setOrdem("total")} data-testid="button-ordem-total">Por faturamento total</Button>
                  <Button size="sm" variant={ordem === "ponderada" ? "default" : "outline"} onClick={() => setOrdem("ponderada")} data-testid="button-ordem-ponderada">Por média ponderada</Button>
                </div>
              </div>

              {/* Filtro pela CLASSE: a letra (nível de faturamento) e o sinal (pagamento) */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setClasseSel("todas")}
                  data-testid="chip-classe-todas"
                  className={`px-3 py-1.5 rounded-md border text-sm transition ${classeSel === "todas" ? "border-foreground/40 bg-muted font-semibold" : "border-transparent bg-muted/40 hover:bg-muted"}`}
                >
                  Todas as classes <span className="text-muted-foreground">({NUM(clientes.length)})</span>
                </button>
                {(["A", "B", "C", "D"] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => setClasseSel(classeSel === k ? "todas" : k)}
                    data-testid={`chip-classe-${k}`}
                    className={`px-3 py-1.5 rounded-md border text-sm transition flex items-center gap-2 ${classeSel === k ? "border-foreground/40 bg-muted font-semibold" : "border-transparent bg-muted/40 hover:bg-muted"}`}
                  >
                    <span
                      className="inline-flex h-4 w-4 items-center justify-center rounded text-[10px] font-bold"
                      style={{ background: CLASSE_COR[k], color: k === "D" ? "#0f172a" : "#ffffff" }}
                    >{k}</span>
                    Classe {k}
                    <span className="text-muted-foreground">
                      {NUM(porLetra[k]?.clientes || 0)} · {BRL0(porLetra[k]?.valor || 0)}
                    </span>
                  </button>
                ))}
                {/* Sinal: paga em dia (+) x atrasa ou está devendo (-) */}
                <div className="flex rounded-md border overflow-hidden">
                  {([
                    { k: "todos", t: `+ e −` },
                    { k: "+", t: `Só + (${NUM(totalMais)})` },
                    { k: "-", t: `Só − (${NUM(clientes.length - totalMais)})` },
                  ] as const).map((o) => (
                    <button
                      key={o.k}
                      onClick={() => setSinalSel(o.k)}
                      data-testid={`chip-sinal-${o.k === "+" ? "mais" : o.k === "-" ? "menos" : "todos"}`}
                      className={`px-3 py-1.5 text-sm transition ${sinalSel === o.k ? "bg-muted font-semibold" : "bg-background hover:bg-muted/60 text-muted-foreground"}`}
                    >
                      {o.t}
                    </button>
                  ))}
                </div>
                {/* Status do CADASTRO — espelha exatamente a coluna "Status atual". */}
                <div className="flex rounded-md border overflow-hidden">
                  {([
                    { k: "todos", t: "Todos os status" },
                    { k: "ativo", t: `Ativos (${NUM(clientes.filter((c) => c.cadastrado && c.ativo).length)})` },
                    { k: "inativo", t: `Inativos (${NUM(clientes.filter((c) => c.cadastrado && !c.ativo).length)})` },
                    { k: "sem-cadastro", t: `Sem cadastro (${NUM(clientes.filter((c) => !c.cadastrado).length)})` },
                    // Chip de conferência: cadastro ATIVO hoje cujo último registro de
                    // status é uma inativação. Isola de uma vez os que voltaram a ativo
                    // sem passar pela trilha, para conferir e reinativar em massa.
                    { k: "reativado-sem-registro", t: `Reativado s/ registro (${NUM(clientes.filter(reativadoSemRegistro).length)})` },
                  ] as const).map((o) => (
                    <button
                      key={o.k}
                      onClick={() => setStatusSel(o.k)}
                      data-testid={`chip-status-${o.k}`}
                      className={`px-3 py-1.5 text-sm transition ${statusSel === o.k ? "bg-muted font-semibold" : "bg-background hover:bg-muted/60 text-muted-foreground"}`}
                    >
                      {o.t}
                    </button>
                  ))}
                </div>
                <div className="relative ml-auto w-[260px] max-w-full">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={busca}
                    onChange={(e) => setBusca(e.target.value)}
                    placeholder="Buscar cliente, cidade, vendedor ou CNPJ"
                    className="pl-8 h-9"
                    data-testid="input-busca-cliente"
                  />
                </div>
              </div>

              <p className="text-xs text-muted-foreground">
                A letra é o nível de faturamento pela média ponderada/mês — A: acima de R$ 1.501 · B: R$ 800 a 1.500 · C: R$ 300 a 799 · D: até R$ 299,99.
                O sinal é o pagamento — <strong>+</strong> pagou ao menos 80% dos títulos em até 3 dias do vencimento e não deve nada hoje;
                {" "}<strong>−</strong> atrasa ou está devendo. A classe não muda com o filtro de vendedor: é a mesma do cliente em toda a empresa.
              </p>
            </CardHeader>
            <CardContent>
              {/* O scroll é DA TABELA (não da página): sem um teto de altura aqui, o
                  `overflow-x-auto` do wrapper vira o container de rolagem do sticky e
                  o cabeçalho gruda no topo da tabela inteira — ou seja, nunca acompanha
                  a rolagem. Com max-h + overflow-auto o cabeçalho fica de fato fixo. */}
              {ehAdmin && selecionados.size > 0 && (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 mb-2 dark:border-amber-700 dark:bg-amber-950/40"
                  data-testid="barra-massa-carteira"
                >
                  <span className="text-sm font-medium">
                    {NUM(selecionados.size)} cliente{selecionados.size === 1 ? "" : "s"} selecionado{selecionados.size === 1 ? "" : "s"}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setSelecionados(new Set())} data-testid="button-limpar-selecao">
                    Limpar
                  </Button>

                  <div className="h-5 w-px bg-amber-300 dark:bg-amber-700" />

                  <UserCog className="h-4 w-4 text-muted-foreground" />
                  <Select value={novoVendedor} onValueChange={setNovoVendedor}>
                    <SelectTrigger className="h-8 w-56 text-sm" data-testid="select-novo-vendedor">
                      <SelectValue placeholder="Passar para o vendedor…" />
                    </SelectTrigger>
                    <SelectContent>
                      {vendedoresAtivos.map((v) => (
                        <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    disabled={!novoVendedor || aplicando}
                    onClick={trocarVendedorEmMassa}
                    data-testid="button-aplicar-vendedor"
                  >
                    {aplicando ? "Aplicando…" : "Trocar vendedor"}
                  </Button>

                  <div className="h-5 w-px bg-amber-300 dark:bg-amber-700" />

                  <Clock className="h-4 w-4 text-muted-foreground" />
                  <input
                    type="date"
                    value={dataQuarentena}
                    onChange={(e) => setDataQuarentena(e.target.value)}
                    className="h-8 rounded-md border px-2 text-sm bg-background"
                    title="Data de Início do Fornecimento: as visitas só voltam a ser agendadas a partir dela"
                    data-testid="input-data-quarentena"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-amber-500 text-amber-800 hover:bg-amber-100 dark:text-amber-300"
                    disabled={!dataQuarentena || aplicando}
                    onClick={quarentenaEmMassa}
                    data-testid="button-quarentena-massa"
                  >
                    Quarentena
                  </Button>

                  <div className="h-5 w-px bg-amber-300 dark:bg-amber-700" />

                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={aplicando}
                    onClick={inativarEmMassa}
                    data-testid="button-inativar-massa"
                  >
                    <Ban className="h-4 w-4 mr-1" />
                    Inativar selecionados
                  </Button>
                </div>
              )}
              <div className={abaLista === "carteira" ? "[&>div]:max-h-[70vh] [&>div]:overflow-auto" : "hidden"}>
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_hsl(var(--border))]">
                  <TableRow>
                    {ehAdmin && (
                      <TableHead className="w-8">
                        <Checkbox
                          checked={todosSelecionados}
                          onCheckedChange={marcarTodos}
                          aria-label="Selecionar todos os clientes filtrados"
                          title={`Selecionar os ${NUM(idsSelecionaveis.length)} clientes do filtro atual (não só os que estão na tela)`}
                          data-testid="check-todos-carteira"
                        />
                      </TableHead>
                    )}
                    <TableHead className="w-10">#</TableHead>
                    {thOrdenavel("nome", "Cliente")}
                    {thOrdenavel("conquista", "Data de conquista", "w-32")}
                    {thOrdenavel("status", "Status atual", "w-24")}
                    {thOrdenavel("tipo", "Tipo", "w-16")}
                    {thOrdenavel("classe", "Classe", "w-16")}
                    {thOrdenavel("vendedor", "Vendedor")}
                    {thOrdenavel("total", "Faturamento no período", "text-right", true)}
                    {thOrdenavel("mediaPonderada", "Média ponderada/mês", "text-right", true)}
                    {thOrdenavel("mediaSimples", "Média simples/mês", "text-right", true)}
                    {thOrdenavel("mesesComCompra", "Meses c/ compra", "text-right w-24", true)}
                    {thOrdenavel("ultimaCompra", "Última compra", "w-24")}
                    {thOrdenavel("debito", "Débito", "text-right w-28", true)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {listaVisivel.map((c, i) => {
                    const letra = letraDe(c);
                    const positivo = sinalDe(c) === "+";
                    // Últimas idas e vindas do cadastro (a coluna mostra no máximo 3).
                    const eventosVisiveis = (c.eventos || []).slice(-3);
                    return (
                      <TableRow key={c.chave} data-testid={`row-cliente-${i}`}>
                        {ehAdmin && (
                          <TableCell>
                            <Checkbox
                              checked={!!c.customerId && selecionados.has(c.customerId)}
                              onCheckedChange={() => alternarUm(c.customerId)}
                              disabled={!c.customerId}
                              aria-label={`Selecionar ${c.nome}`}
                              title={c.customerId ? undefined : "Sem cadastro: só aparece pelo faturamento"}
                              data-testid={`check-cliente-${i}`}
                            />
                          </TableCell>
                        )}
                        <TableCell className="text-muted-foreground">{i + 1}</TableCell>
                        <TableCell className="font-medium">
                          {c.customerId ? (
                            <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => setAcaoCliente({ id: c.customerId as string, name: c.nome })} data-testid="btn-acoes-cliente">{c.nome}</button>
                          ) : c.nome}
                          <QuarentenaTag customerId={c.customerId || undefined} />
                          {/* Situacao da carteira, a mesma do gráfico de barras acima.
                              INATIVO = cadastro desativado (a empresa já disse que ele saiu).
                              PERDIDO = cadastro ativo, comprava com regularidade e parou —
                              é o churn silencioso, o único balde em que dá para reagir. */}
                          {c.situacao === "inativo" ? (
                            <span
                              className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-muted text-muted-foreground align-middle"
                              title="Cadastro inativado"
                              data-testid={`tag-inativo-${i}`}
                            >inativo</span>
                          ) : c.situacao === "perdido" ? (
                            <span
                              className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded align-middle font-semibold"
                              style={{ background: `${COR_BARRA.perdidos}1a`, color: COR_BARRA.perdidos }}
                              title={`Comprava com regularidade e está há ${c.mesesSemComprar} ${c.mesesSemComprar === 1 ? "mês" : "meses"} sem comprar`}
                              data-testid={`tag-perdido-${i}`}
                            >perdido</span>
                          ) : null}
                          {c.cidade ? <span className="block text-xs text-muted-foreground">{cidadePadrao(c.cidade)}</span> : null}
                        </TableCell>
                        {/* Data de conquista + idas e vindas: azul para entrada e
                            volta (cadastro/reativação), vermelho para inativação. */}
                        <TableCell className="whitespace-nowrap" data-testid={`cell-conquista-${i}`}>
                          {c.conquista ? (
                            <span className="text-sm font-medium" style={{ color: COR_CONQUISTA.entrada }} title={
                              `Cadastro no sistema: ${c.cadastroEm ? dataBR(c.cadastroEm) : "sem data"}` +
                              (c.primeiraVenda ? ` · 1ª compra: ${dataBR(c.primeiraVenda)}` : "")
                            }>{dataBR(c.conquista)}</span>
                          ) : <span className="text-muted-foreground">—</span>}
                          {eventosVisiveis.map((e, k) => {
                            // REATIVAÇÃO SEM REGISTRO: o último evento do cadastro é uma
                            // inativação, mas o cadastro está ATIVO hoje. Alguém devolveu o
                            // cliente para ativo por um caminho que não passou pela trilha —
                            // acontecia antes do gatilho de banco de 06/09/2026, que passou a
                            // registrar qualquer mudança de is_active, inclusive por SQL direto.
                            // Sem esta marca a linha parece contradição (aparece "inativado" num
                            // cliente que o filtro mostra como Ativo) e o erro parece ser do filtro.
                            const semRegistro = k === eventosVisiveis.length - 1 && reativadoSemRegistro(c);
                            return (
                              <span
                                key={k}
                                className="block text-[11px] leading-tight"
                                style={{ color: e.tipo === "inativado" ? COR_CONQUISTA.saida : COR_CONQUISTA.entrada }}
                                title={e.tipo === "inativado"
                                  ? (semRegistro
                                    ? "Cliente inativado nesta data e ATIVO hoje, sem registro da reativação na trilha do cadastro. A trilha só registra mudanças feitas fora do app desde 06/09/2026."
                                    : "Cliente inativado nesta data")
                                  : "Cliente reativado nesta data"}
                              >
                                {e.tipo === "inativado" ? "inativado " : "reativado "}{dataBR(e.data)}
                                {semRegistro ? (
                                  <span className="text-muted-foreground" data-testid={`aviso-reativacao-sem-registro-${i}`}>
                                    {" "}· reativado sem registro
                                  </span>
                                ) : null}
                              </span>
                            );
                          })}
                        </TableCell>
                        {/* Status ATUAL do cadastro — não confundir com a situação
                            da carteira (perdido é cadastro ativo que parou de comprar). */}
                        <TableCell className="whitespace-nowrap">
                          {c.cadastrado ? (
                            <span
                              className="text-xs px-1.5 py-0.5 rounded font-medium"
                              style={c.ativo
                                ? { background: `${COR_CONQUISTA.entrada}1a`, color: COR_CONQUISTA.entrada }
                                : { background: `${COR_CONQUISTA.saida}1a`, color: COR_CONQUISTA.saida }}
                            >{c.ativo ? "Ativo" : "Inativo"}</span>
                          ) : (
                            <span className="text-xs text-muted-foreground" title="Faturou no período mas não tem cadastro casável por documento">sem cadastro</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: `${COR_TIPO[c.tipo] || CINZA}1a`, color: COR_TIPO[c.tipo] || CINZA }}>{c.tipo === "Não identificado" ? "—" : c.tipo}</span>
                        </TableCell>
                        <TableCell>
                          <span
                            className="text-xs font-bold px-1.5 py-0.5 rounded"
                            title={positivo ? "Paga em dia e não deve nada hoje" : "Atrasa pagamentos ou está devendo hoje"}
                            style={{ background: CLASSE_COR[letra] || CINZA, color: letra === "D" ? "#0f172a" : "#ffffff", opacity: positivo ? 1 : 0.75 }}
                          >
                            {letra}{positivo ? "+" : "−"}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm">{c.vendedor}</TableCell>
                        <TableCell className="text-right font-semibold">{BRL(c.total)}</TableCell>
                        <TableCell className="text-right">{BRL(c.mediaPonderada)}</TableCell>
                        <TableCell className="text-right text-muted-foreground">{BRL(c.mediaSimples)}</TableCell>
                        <TableCell className="text-right">{c.mesesComCompra}/{meses.length}</TableCell>
                        <TableCell className="text-sm">{labelMes(c.ultimaCompra || "")}</TableCell>
                        <TableCell className={`text-right whitespace-nowrap ${(c.debito || 0) > 0 ? "text-destructive font-medium" : "text-muted-foreground"}`}>
                          {(c.debito || 0) > 0 ? BRL(c.debito) : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {listaFiltrada.length === 0 ? (
                    <TableRow><TableCell colSpan={ehAdmin ? 14 : 13} className="text-center text-muted-foreground py-6">
                      {busca.trim() ? "Nenhum cliente encontrado para essa busca." : "Nenhum cliente com faturamento no período."}
                    </TableCell></TableRow>
                  ) : null}
                </TableBody>
              </Table>
              </div>

              {/* ── Aba IMPLANTAÇÃO E REPESCAGEM ─────────────────────────────
                  Mesma `listaVisivel` da outra aba: todo filtro (vendedor, cidade,
                  classe, sinal, status, busca) e toda ordenação já chegam aplicados,
                  e o dado vem do endpoint a cada carga — muda cadastro ou carteira,
                  muda aqui. */}
              <div className={abaLista === "implantacao" ? "[&>div]:max-h-[70vh] [&>div]:overflow-auto" : "hidden"}>
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_hsl(var(--border))]">
                  <TableRow>
                    <TableHead className="w-10">#</TableHead>
                    {thOrdenavel("nome", "Cliente")}
                    {thOrdenavel("classe", "Classe", "w-16")}
                    {thOrdenavel("vendedor", "Vendedor da carteira")}
                    {thOrdenavel("implantador", "Implantou o último pedido")}
                    {thOrdenavel("implantadorData", "Data do pedido", "w-28")}
                    {thOrdenavel("repescagens", "Repescagens", "text-right w-28", true)}
                    {thOrdenavel("ultimaRepescagem", "Última repescagem", "w-32")}
                    {thOrdenavel("ultimaVendaData", "Última venda", "w-28")}
                    {thOrdenavel("mediaUlt3", "Média últ. 3 faturamentos", "text-right w-40", true)}
                    {thOrdenavel("faturamentos", "Faturamentos", "text-right w-24", true)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {listaVisivel.map((c, i) => {
                    const letra = letraDe(c);
                    const positivo = sinalDe(c) === "+";
                    const outro = !!c.implantador && c.implantador !== c.vendedor;
                    const rep = c.repescagens || 0;
                    return (
                      <TableRow key={c.chave} data-testid={`row-implantacao-${i}`}>
                        <TableCell className="text-muted-foreground">{i + 1}</TableCell>
                        <TableCell className="font-medium">
                          {c.customerId ? (
                            <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => setAcaoCliente({ id: c.customerId as string, name: c.nome })} data-testid="btn-acoes-cliente">{c.nome}</button>
                          ) : c.nome}
                          <QuarentenaTag customerId={c.customerId || undefined} />
                          {c.cidade ? <span className="block text-xs text-muted-foreground">{cidadePadrao(c.cidade)}</span> : null}
                        </TableCell>
                        <TableCell>
                          <span
                            className="text-xs font-bold px-1.5 py-0.5 rounded"
                            style={{ background: CLASSE_COR[letra] || CINZA, color: letra === "D" ? "#0f172a" : "#ffffff", opacity: positivo ? 1 : 0.75 }}
                          >
                            {letra}{positivo ? "+" : "−"}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm">{c.vendedor}</TableCell>
                        <TableCell className="text-sm">
                          {c.implantador ? (
                            <span
                              className={outro ? "font-medium text-amber-700 dark:text-amber-400" : ""}
                              title={outro ? "Quem digitou o pedido não é o dono da carteira" : "O próprio dono da carteira digitou o pedido"}
                            >
                              {c.implantador}
                            </span>
                          ) : (
                            <span className="text-muted-foreground" title="Cliente sem pedido registrado no pipeline (venda importada ou anterior ao fluxo de pedidos)">—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{dBR(c.implantadorData)}</TableCell>
                        <TableCell className={`text-right font-medium ${rep === 0 ? "text-muted-foreground" : rep >= 8 ? "text-destructive" : ""}`}>
                          {rep === 0 ? "—" : NUM(rep)}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{dBR(c.ultimaRepescagem)}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{dBR(c.ultimaVendaData)}</TableCell>
                        <TableCell className="text-right font-medium whitespace-nowrap">
                          {(c.mediaUlt3 || 0) > 0 ? BRL(c.mediaUlt3) : "—"}
                        </TableCell>
                        <TableCell className="text-right text-muted-foreground">{c.faturamentos || 0}</TableCell>
                      </TableRow>
                    );
                  })}
                  {listaFiltrada.length === 0 ? (
                    <TableRow><TableCell colSpan={11} className="text-center text-muted-foreground py-6">
                      {busca.trim() ? "Nenhum cliente encontrado para essa busca." : "Nenhum cliente com faturamento no período."}
                    </TableCell></TableRow>
                  ) : null}
                </TableBody>
              </Table>
              </div>

              {abaLista === "implantacao" ? (
                <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                  <strong>Implantou o último pedido</strong> sai do pipeline de faturamento, não do cadastro: vale a regra
                  de que o pedido fica com quem o digitou. Em âmbar quando é diferente do dono da carteira.
                  {" "}<strong>Repescagens</strong> conta ciclos vermelhos distintos
                  {d?.repescagemDesde ? <> — o histórico começa em {dBR(d.repescagemDesde)}</> : null}.
                  {" "}<strong>Última venda</strong> e <strong>média dos 3 últimos faturamentos</strong> saem de Contas a Receber,
                  com as parcelas do mesmo faturamento agrupadas, e consideram a vida toda do cliente — não o período do filtro.
                </p>
              ) : null}

              <div className="flex items-center justify-between gap-3 flex-wrap mt-3">
                <p className="text-xs text-muted-foreground">
                  Mostrando {NUM(listaVisivel.length)} de {NUM(listaFiltrada.length)} clientes
                  {classeSel !== "todas" ? ` da classe ${classeSel}` : ""}
                  {sinalSel !== "todos" ? (sinalSel === "+" ? " que pagam em dia" : " que atrasam ou estão devendo") : ""}
                  {rotuloCarteira}{rotuloCidade} · {BRL0(totalFiltrado)} no período
                  {debitoFiltrado > 0 ? <> · <span className="text-destructive font-medium">{BRL0(debitoFiltrado)} de débito vencido</span></> : " · sem débito vencido"}.
                  {d?.clientesTruncado ? " Base limitada aos 2.000 maiores." : ""}
                </p>
                {listaVisivel.length < listaFiltrada.length ? (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setVisiveis((v) => v + 100)} data-testid="button-mostrar-mais">
                      Mostrar mais 100
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setVisiveis(listaFiltrada.length)} data-testid="button-mostrar-todos">
                      Mostrar todos ({NUM(listaFiltrada.length)})
                    </Button>
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </>
      )}
      </>
      )}

      <ClientActionsModal
        open={!!acaoCliente}
        onClose={() => setAcaoCliente(null)}
        customerId={acaoCliente?.id || null}
        customerName={acaoCliente?.name || null}
      />
    </div>
  );
}
