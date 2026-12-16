import { useState, useMemo, useCallback } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { apiRequest, queryClient } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import PaymentLinkDialog from '@/components/PaymentLinkDialog';
import { TrocaRecorrenciaPedido } from '@/components/TrocaRecorrencia';
import PedidoGynServDialog from '@/components/PedidoGynServDialog';
import DescontoBoletoBox from '@/components/DescontoBoletoBox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import RoutePlannerDialog from "@/components/RoutePlannerDialog";
import RelatorioProdutosSelecionados from '@/components/RelatorioProdutosSelecionados';
import { Link } from 'wouter';
import { toast } from '@/hooks/use-toast';
import BackToDashboardButton from '@/components/BackToDashboardButton';
import { generateDanfePdf, generateMultiDanfePdf, type DanfeInvoice } from '@/lib/danfe-generator';
import { generateMultiCobrancaPdf, generateCompletoPdf, type CobrancaData } from '@/lib/cobranca-generator';
import { generateOrcamentoPdf } from '@/lib/orcamento-generator';
import {
  Package, ArrowRight, ArrowLeft, Loader2, Trash2, Eye,
  ClipboardList, FileText, Printer, Clock, Truck, CheckCircle2,
  RefreshCw, ChevronRight, ChevronLeft, User, DollarSign, MapPin, Search,
  Power, CheckSquare, X, ArrowRightCircle, Copy, ChevronDown, Ban, Calendar, ArrowDownUp, Globe,
  Star, StarOff, Store, Network, XCircle
} from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useDelegacaoMarks, TagDelegacao } from '@/components/SobDelegacaoBadge';
import { hojeBR, diasUteisEntre } from '@shared/tempo';
import { VoiceWrap } from "@/components/VoiceDictateButton";

interface BillingPipelineItem {
  id: string;
  salesCardId: string;
  customerId: string;
  customerName: string;
  // RAIA AMORIX (19/nov/2026): pedido de cliente da carteira do distribuidor (sem NF da Honest)
  amorixSellout?: boolean;
  amorixPdfEm?: string | null;
  amorixEnviadoEm?: string | null;
  amorixEnviadoPor?: string | null;
  amorixEntregueEm?: string | null;
  faturarHonestPor?: string | null;
  customerAltName?: string | null; // nome alternativo (ex.: razão social) — usado só na busca
  customerCity?: string | null; // cidade/município do cadastro do cliente (exibida no card)
  customerDocument: string | null;
  sellerId: string | null;
  sellerName: string | null;
  stage: string;
  isPriority?: boolean; // prioridade na roteirização (etapas aguardando rota)
  orderNumber: string | null;
  invoiceNumber: string | null;
  saleValue: string | null;
  fiscalStatus?: string | null;
  fiscalError?: string | null;
  source?: string | null;
  paidOnline?: boolean;
  // REDE — só vem preenchido quando o cliente do pedido é LOCAL DE ENTREGA de uma
  // rede que já tem destinatário marcado: a NF-e sairá no CNPJ abaixo, não no dele.
  redeNome?: string | null;
  redeDestinatarioNome?: string | null;
  redeDestinatarioDoc?: string | null;
  redeDestinatarioCidade?: string | null;
  redeDestinatarioUf?: string | null;
  // PONTO DE ENTREGA sem CNPJ escolhido pelo vendedor no pedido: a nota continua
  // no CNPJ do cliente e a mercadoria desce neste endereço.
  pontoEntregaNome?: string | null;
  pontoEntregaEndereco?: string | null;
  pontoEntregaBairro?: string | null;
  pontoEntregaCidade?: string | null;
  pontoEntregaUf?: string | null;
  deliveryDriverName?: string | null; // entregador da rota (cards em_rota/em_rota_bsb)
  deliveryRouteRascunho?: boolean; // card em "Aguardando Rota" que já está num rascunho de rota
  deliveryRouteDate?: string | null;  // data programada da rota (YYYY-MM-DD)
  paymentMethod: string | null;
  operationType: string | null;
  boletoDays?: number | null;
  boletoParcelas?: string | null; // boleto parcelado do pedido: "21/28" ou "28/35"
  products: Array<{ id: string; name: string; quantity: number; unitPrice: number; totalPrice: number }> | null;
  notes: string | null;
  trocaPhotoUrl?: string | null; // 1ª foto da troca (compatibilidade)
  trocaPhotoUrls?: string[];     // todas as fotos dos produtos anexadas na troca (até 3)
  trocaRecorrencia?: { motivoLabel: string; n: number; ordinal: string; janelaDias: number; exigeObsAdmin?: boolean } | null;
  trocaDescontoBoleto?: boolean; // 05/11/2026: troca compensada por desconto em boleto (aplicado manualmente pelo financeiro)
  omieInstanceId: string | null;
  omieInstanceName: string | null;
  scheduledBillingDate: string | null;
  stageHistory: Array<{ stage: string; changedAt: string; changedBy: string; detalhe?: string }>;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

const STAGES = [
  { key: 'bloqueado', label: 'Bloqueados', icon: Power, color: 'bg-red-600', badgeColor: 'bg-red-100 text-red-800' },
  { key: 'agendado', label: 'Agendado', icon: Clock, color: 'bg-cyan-500', badgeColor: 'bg-cyan-100 text-cyan-800' },
  { key: 'pedido', label: 'Pedido', icon: ClipboardList, color: 'bg-blue-500', badgeColor: 'bg-blue-100 text-blue-800' },
  // RAIA AMORIX (19/nov/2026): pedido de cliente da carteira Amorix. Sai de "Pedido" para ca' (em vez
  // de A Faturar): PDF do pedido enviado a Amorix, que fatura e entrega. Dali vai direto a Entregue.
  { key: 'amorix', label: 'Amorix', icon: Package, color: 'bg-indigo-600', badgeColor: 'bg-indigo-100 text-indigo-800' },
  { key: 'a_faturar', label: 'A Faturar', icon: FileText, color: 'bg-yellow-500', badgeColor: 'bg-yellow-100 text-yellow-800' },
  { key: 'faturado', label: 'Faturado', icon: FileText, color: 'bg-orange-500', badgeColor: 'bg-orange-100 text-orange-800' },
  { key: 'impresso', label: 'Impresso', icon: Printer, color: 'bg-purple-500', badgeColor: 'bg-purple-100 text-purple-800' },
  // ANÁPOLIS (16/dez/2026): coluna de espera de rota dos pedidos de Anápolis. Substitui as colunas
  // BSB / Ag. Rota BSB / Em Rota BSB, que saíram do funil (cards dessas etapas migram no boot).
  { key: 'anapolis', label: 'Anápolis', icon: MapPin, color: 'bg-teal-600', badgeColor: 'bg-teal-100 text-teal-800' },
  { key: 'outras_cidades', label: 'Outras Cidades', icon: MapPin, color: 'bg-violet-500', badgeColor: 'bg-violet-100 text-violet-800' },
  { key: 'aguardando_rota', label: 'Aguardando Rota', icon: Clock, color: 'bg-gray-500', badgeColor: 'bg-gray-100 text-gray-800' },
  { key: 'em_rota', label: 'Em Rota', icon: Truck, color: 'bg-indigo-500', badgeColor: 'bg-indigo-100 text-indigo-800' },
  { key: 'entregue', label: 'Entregue', icon: CheckCircle2, color: 'bg-green-500', badgeColor: 'bg-green-100 text-green-800' },
  // Etapa final: cards "excluidos" vem para ca em vez de sumir. Restauravel.
  { key: 'lixeira', label: 'Lixeira', icon: Trash2, color: 'bg-gray-700', badgeColor: 'bg-gray-200 text-gray-700' },
] as const;

// Eventos do "Histórico de Etapas" que NÃO são etapas do funil (não estão em STAGES).
// Ex.: liberação de um pedido que estava em Bloqueados — registra quem liberou e quando.
const HISTORY_EVENT_LABELS: Record<string, { label: string; badgeColor: string }> = {
  liberado: { label: 'Liberado de Bloqueados', badgeColor: 'bg-red-100 text-red-800' },
  edicao: { label: 'Alteração', badgeColor: 'bg-blue-100 text-blue-800' },
};

const PAYMENT_LABELS: Record<string, string> = {
  a_vista: 'À Vista',
  boleto: 'Boleto',
  pix: 'PIX',
  cartao: 'Cartão',
  card: 'Cartão',
  dinheiro: 'Dinheiro',
};

const OPERATION_LABELS: Record<string, string> = {
  venda: 'Venda',
  bonificacao: 'Bonificação',
  troca: 'Troca',
  amostra: 'Amostra',
  reposicao: 'Reposição',
};

// Categoria de "Tipo de Operação" exibida no card (cancelado = status fiscal; senão o operationType do pedido)
const RETURNED_FISCAL = ['returned', 'devolvida', 'devolvido'];

// Etapas cujos cards podem virar entrega (mesma origem usada por getPendingDeliveries no servidor)
const ROUTABLE_STAGES = new Set(['impresso', 'aguardando_rota', 'aguardando_rota_bsb', 'anapolis']);

/* ---------------------- MARCADOR DE ATRASO NA ENTREGA ----------------------
   Da etapa "Faturado" ate ANTES de "Entregue", o card mostra a data em que foi
   faturado e a cor do tempo que ele ja passou parado, contado em DIAS UTEIS
   (fim de semana e feriado nacional nao contam — shared/tempo.ts):
     0 ou 1 dia util  -> verde     2 dias uteis -> amarelo
     3 dias uteis     -> vermelho  acima de 3   -> roxo
   Fora dessas etapas (pedido, a faturar, entregue, lixeira...) nao aparece. */
const DELAY_STAGES = new Set([
  'faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb',
  'outras_cidades', 'aguardando_rota', 'em_rota',
]);

const DELAY_LEVELS = [
  { max: 1, cls: 'border-green-400 text-green-800 bg-green-50', label: 'no prazo' },
  { max: 2, cls: 'border-yellow-400 text-yellow-800 bg-yellow-50', label: 'atencao' },
  { max: 3, cls: 'border-red-400 text-red-800 bg-red-50', label: 'atrasado' },
  { max: Infinity, cls: 'border-purple-500 text-purple-800 bg-purple-100', label: 'atraso critico' },
] as const;

/** Dia ('YYYY-MM-DD') em que o pedido entrou em "Faturado".
 *  Usa a ULTIMA passagem por 'faturado' no historico de etapas; se o card nao
 *  tiver historico (importados antigos), cai para a data de criacao. */
function faturadoEm(item: BillingPipelineItem): string | null {
  const hist = Array.isArray(item.stageHistory) ? item.stageHistory : [];
  for (let i = hist.length - 1; i >= 0; i--) {
    if (hist[i]?.stage === 'faturado' && hist[i]?.changedAt) {
      return String(hist[i].changedAt).slice(0, 10);
    }
  }
  return item.createdAt ? new Date(item.createdAt).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;
}

/** Marcador de atraso do card, ou null quando a etapa nao pede marcador. */
function delayMarker(item: BillingPipelineItem, stageKey: string) {
  if (!DELAY_STAGES.has(String(stageKey))) return null;
  const dia = faturadoEm(item);
  if (!dia) return null;
  const diasUteis = diasUteisEntre(dia, hojeBR());
  const nivel = DELAY_LEVELS.find(n => diasUteis <= n.max)!;
  return {
    dia,
    diasUteis,
    cls: nivel.cls,
    title: `Faturado em ${dia.split('-').reverse().join('/')} — ${diasUteis} dia(s) util(eis) sem entregar (${nivel.label})`,
  };
}

// Etapas em que faz sentido marcar prioridade de entrega (o pedido ainda vai ser roteirizado)
const STAGES_PRIORIZAVEIS = new Set(['aguardando_rota', 'aguardando_rota_bsb', 'impresso', 'bsb', 'anapolis']);

const CANCELLED_ONLY_FISCAL = ['cancelled', 'canceled', 'cancelada'];
const RED_FISCAL = [...CANCELLED_ONLY_FISCAL, ...RETURNED_FISCAL];
const ERROR_FISCAL = ['rejected', 'rejeitada', 'denied', 'draft'];
function isItemReturned(item: any): boolean {
  return RETURNED_FISCAL.includes((item?.fiscalStatus || '').toLowerCase());
}
function isItemCancelled(item: any): boolean {
  return CANCELLED_ONLY_FISCAL.includes((item?.fiscalStatus || '').toLowerCase());
}
function operationCategory(item: any): string | null {
  if (isItemCancelled(item)) return 'cancelado';
  if (isItemReturned(item)) return 'devolvida';
  return item?.operationType || null;
}
const CATEGORY_LABELS: Record<string, string> = {
  venda: 'Venda',
  cancelado: 'Cancelado',
  devolvida: 'Devolvida',
  devolucao: 'Devolução',
  amostra: 'Amostra',
  bonificacao: 'Bonificação',
  troca: 'Troca',
  reposicao: 'Reposição',
};
// Selo da operação no card: troca compensada por desconto em boleto (05/11/2026) ganha rótulo
// próprio — o financeiro aplica o desconto MANUALMENTE; o sistema não altera título nem boleto.
const TROCA_DESCONTO_BOLETO_LABEL = 'Troca - Desconto em Boleto';
// RAIA AMORIX: pedido sell-out ativo (sem a excecao "faturar pela Honest").
const ehSellout = (item: any) => !!item?.amorixSellout && !item?.faturarHonestPor;
const fmtDtBR = (v: any) => { try { const d = new Date(v); return isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
function operationLabel(item: any, cat: string | null): string {
  if (cat === 'troca' && item?.trocaDescontoBoleto) return TROCA_DESCONTO_BOLETO_LABEL;
  return (cat && (CATEGORY_LABELS[cat] || OPERATION_LABELS[cat])) || cat || '';
}
const CATEGORY_ORDER = ['venda', 'cancelado', 'devolvida', 'devolucao', 'amostra', 'bonificacao', 'troca', 'reposicao'];

/** CNPJ/CPF pontuado — o financeiro confere a raiz do CNPJ a olho. */
function docBR(d: any): string {
  const s = String(d || '').replace(/\D/g, '');
  if (s.length === 14) return `${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5, 8)}/${s.slice(8, 12)}-${s.slice(12)}`;
  if (s.length === 11) return `${s.slice(0, 3)}.${s.slice(3, 6)}.${s.slice(6, 9)}-${s.slice(9)}`;
  return s || '';
}
// Cores das tags: Venda=verde, Cancelado=vermelho escuro, Devolução=vermelho claro, Amostra=azul, Troca=amarelo
// (correspondência por texto para tolerar variações de chave, ex.: 'devolucao'/'devolução')
function operationBadgeClass(cat: string | null): string {
  const c = normName(cat || '');
  if (c.includes('cancel')) return 'border-red-600 text-red-900 bg-red-100';
  if (c === 'devolvida') return 'border-red-600 text-red-900 bg-red-100';
  if (c.includes('devolu')) return 'border-red-200 text-red-400 bg-red-50';
  if (c.includes('venda')) return 'border-green-300 text-green-700 bg-green-50';
  if (c.includes('amostra')) return 'border-blue-300 text-blue-700 bg-blue-50';
  if (c.includes('troca')) return 'border-yellow-300 text-yellow-700 bg-yellow-50';
  return 'border-slate-300 text-slate-700';
}

// Cor da tag da EMPRESA do grupo: fundo escuro + fonte clara (BSB=verde, GYN=azul, SERV=amarelo, IND=roxo)
function instanceBadgeClass(name: string | null): string {
  const n = (name || '').toUpperCase();
  if (n.includes('BSB')) return 'bg-green-700 text-green-100 border-green-700';
  if (n.includes('GYN')) return 'bg-blue-700 text-blue-100 border-blue-700';
  if (n.includes('SERV')) return 'bg-yellow-700 text-yellow-100 border-yellow-700';
  if (n.includes('IND')) return 'bg-purple-700 text-purple-100 border-purple-700';
  return 'bg-gray-200 text-gray-700 border-gray-300';
}

// Etapas em que a INSTÂNCIA (empresa emissora) ainda pode ser trocada. Depois de faturado a NF já
// foi emitida no CNPJ antigo e o financeiro já nasceu na conta daquela instância — trocar ali só
// geraria divergência, por isso a troca é liberada apenas antes do faturamento.
const STAGES_INSTANCIA_EDITAVEL = new Set(['bloqueado', 'agendado', 'pedido', 'a_faturar']);
// PRAZO DO BOLETO editável (gestor) até o faturamento. Depois disso os títulos/duplicatas já existem.
const STAGES_PRAZO_BOLETO_EDITAVEL = new Set(['bloqueado', 'agendado', 'pedido', 'a_faturar', 'amorix']);
const PRAZOS_BOLETO_UNICOS = [7, 10, 14, 15, 21, 28, 30, 32, 35];
// Boleto parcelado: uma NF faturada em 2 boletos (metade em cada prazo).
const PRAZOS_BOLETO_PARCELADOS = ['21/28', '28/35'];

// ALERTA DE BLOQUEIO: etapas do funil (fora de Bloqueados/Entregue/Lixeira) em que, se o MESMO
// cliente tiver simultaneamente um card em Bloqueados, o nome fantasia deve aparecer em VERMELHO
// com o motivo do bloqueio no tooltip — sinalizando pendencia a resolver antes do faturamento.
const STAGES_ALERTA_BLOQUEIO = new Set(['agendado', 'pedido', 'a_faturar', 'faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb', 'outras_cidades', 'aguardando_rota', 'em_rota']);

// Normaliza um nome para comparação (minúsculas, sem acentos, sem pontuação, espaços colapsados)
function normName(s: string): string {
  return (s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
// Dois nomes são a mesma pessoa se: iguais normalizados; OU mesmo primeiro nome e (um só tem 1 token,
// ou o 2º token de um é prefixo do 2º token do outro — ex.: "Natalia B" ~ "Natalia Barbosa", "Ezequiel" ~ "Ezequiel DF")
function sellerMatches(aTokens: string[], bTokens: string[]): boolean {
  if (!aTokens.length || !bTokens.length) return false;
  if (aTokens.join(' ') === bTokens.join(' ')) return true;
  if (aTokens[0] !== bTokens[0]) return false;
  if (aTokens.length === 1 || bTokens.length === 1) return true;
  const a2 = aTokens[1], b2 = bTokens[1];
  return a2.startsWith(b2) || b2.startsWith(a2);
}

// Dropdown de seleção múltipla com checkboxes
function MultiSelectFilter({ label, options, selected, onToggle, onClear, testid }: {
  label: string;
  options: { value: string; label: string }[];
  selected: Set<string>;
  onToggle: (v: string) => void;
  onClear: () => void;
  testid?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="h-9 border rounded-md px-3 text-sm bg-white dark:bg-gray-800 dark:border-gray-600 flex items-center gap-1.5 whitespace-nowrap"
          data-testid={testid}
        >
          <span>{label}{selected.size > 0 ? ` (${selected.size})` : ''}</span>
          <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2 max-h-72 overflow-auto" align="start">
        <div className="flex items-center justify-between mb-1 px-1">
          <span className="text-xs font-semibold text-gray-500">{label}</span>
          {selected.size > 0 && (
            <button onClick={onClear} className="text-xs text-blue-600 hover:underline">Limpar</button>
          )}
        </div>
        {options.length === 0 && <p className="text-xs text-gray-400 py-2 px-1">Nenhuma opção</p>}
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-2 py-1 px-1 rounded hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer text-sm">
            <Checkbox checked={selected.has(o.value)} onCheckedChange={() => onToggle(o.value)} className="h-4 w-4" />
            <span className="truncate">{o.label}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function formatCurrency(value: string | number | null) {
  if (!value) return 'R$ 0,00';
  const num = typeof value === 'string' ? parseFloat(value) : value;
  return `R$ ${num.toFixed(2).replace('.', ',')}`;
}

function formatDate(dateStr: string) {
  const d = new Date(dateStr);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// Caixa de "Adicionar observação" ISOLADA num componente próprio: o texto vive no estado LOCAL
// aqui, então digitar re-renderiza só esta caixinha — não o pipeline inteiro (o que deixava a
// digitação travada, pois o board com centenas de cards reconciliava a cada tecla).
function AddNoteBox({ onAdd, pending }: { onAdd: (text: string) => Promise<void>; pending: boolean }) {
  const [text, setText] = useState('');
  const submit = async () => {
    const t = text.trim();
    if (!t) return;
    try { await onAdd(t); setText(''); } catch { /* mantém o texto se falhar */ }
  };
  return (
    <div>
      <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-1 block">Adicionar observação (registra data, hora e quem incluiu)</label>
      <VoiceWrap><textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="Escreva a observação..."
        className="pr-10 w-full border rounded px-2 py-1 text-sm"
        data-testid="textarea-add-note"
      /></VoiceWrap>
      <div className="flex justify-end mt-1">
        <Button
          size="sm"
          onClick={submit}
          disabled={!text.trim() || pending}
          data-testid="button-add-note"
        >
          {pending ? 'Adicionando…' : 'Adicionar observação'}
        </Button>
      </div>
    </div>
  );
}

export default function BillingPipeline() {
  const [search, setSearch] = useState('');
  // Classificação por data de criação em cada raia (asc = A-Z / mais antigos primeiro).
  const [stageSort, setStageSort] = useState<Record<string, 'asc' | 'desc'>>({});
  // PERF (11/out/2026): cada coluna renderiza em janelas de cards (o resto entra pelo botao
  // "Mostrar mais"). Entregue com 1 ano = ~10 mil cards; sem isto o DOM passava de 360 mil nos.
  const CARDS_POR_JANELA = 60;
  const [cardsVisiveis, setCardsVisiveis] = useState<Record<string, number>>({});
  const [showLegend, setShowLegend] = useState(false);
  const [showDrafts, setShowDrafts] = useState(false);
  const [showGynServ, setShowGynServ] = useState(false); // pedido de venda GYN -> SERV (04/out/2026)
  const [sellerFilter, setSellerFilter] = useState<Set<string>>(new Set());
  const [opFilter, setOpFilter] = useState<Set<string>>(new Set());
  const [instanceFilter, setInstanceFilter] = useState<Set<string>>(new Set());
  const [driverFilter, setDriverFilter] = useState<Set<string>>(new Set()); // entregador (cards em rota)
  const [cityFilter, setCityFilter] = useState<Set<string>>(new Set()); // cidade/município do cliente
  // Filtro de datas (por data de criação do pedido). Vazios = sem filtro; só executa quando preenchidos.
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [detailItem, setDetailItem] = useState<BillingPipelineItem | null>(null);
  // Registros internos do card (observações do pipeline). Ficam SÓ no card — não substituem a
  // observação do vendedor e NUNCA vão para a NF (guardados em store separado no servidor).
  const { data: cardNotes = [], refetch: refetchCardNotes } = useQuery<string[]>({
    queryKey: ['/api/billing-pipeline', 'card-notes', detailItem?.id],
    queryFn: async () => (detailItem ? await apiRequest('GET', `/api/billing-pipeline/${detailItem.id}/card-notes`) : []),
    enabled: !!detailItem && ['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(String(detailItem?.stage || '')),
    staleTime: 0,
  });
  // CARTAO: pedido cujo link de pagamento esta sendo exibido.
  const [linkPedido, setLinkPedido] = useState<{ id: string; nome?: string | null; numero?: string | null } | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [editData, setEditData] = useState<any>(null);
  const { data: usersList = [] } = useQuery<any[]>({ queryKey: ['/api/users'] });
  // Pick-list de Vendedor (edição do card): SOMENTE vendedores ativos do módulo Vendedores
  // (role vendedor/telemarketing, ativos, sem nomes de sistema) — não todos os usuários.
  const { data: sellersList = [] } = useQuery<any[]>({ queryKey: ['/api/sellers/active'] });
  const { data: productCatalog = [] } = useQuery<any[]>({ queryKey: ['/api/products'] });
  // Empresas do grupo (emissora) — pick-list da edição do pedido no modal de detalhes.
  const { data: omieInstancesList = [] } = useQuery<any[]>({ queryKey: ['/api/companies/public'], staleTime: 5 * 60 * 1000 });

  // Rascunhos para o painel do pipeline. O servidor decide o escopo:
  // admin + Lanucy veem todos; vendedor ve so os seus.
  const { data: draftsData } = useQuery<{ seeAll: boolean; total: number; drafts: any[] }>({
    queryKey: ['/api/billing-pipeline/drafts'],
    queryFn: async () => await apiRequest('GET', '/api/billing-pipeline/drafts'),
    staleTime: 60 * 1000,
  });
  const draftsList: any[] = Array.isArray(draftsData?.drafts) ? draftsData!.drafts : [];
  const draftsTotal = draftsData?.total ?? draftsList.length;
  // Agrupar por vendedor (nome), ordenado por quantidade desc.
  const draftsBySeller = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const d of draftsList) {
      const key = d.sellerName || 'Sem vendedor';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(d);
    }
    return Array.from(map.entries())
      .map(([seller, items]) => ({ seller, items }))
      .sort((a, b) => b.items.length - a.items.length || a.seller.localeCompare(b.seller));
  }, [draftsList]);
  const irParaCartoes = () => { window.location.href = '/?view=sales-cards&status=draft'; };
  const [prodSearch, setProdSearch] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchStageTarget, setBatchStageTarget] = useState<string | null>(null);
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState(false);
  // (26/out/2026) Relatório de quantidade de produtos dos pedidos selecionados
  const [relatorioProdutosOpen, setRelatorioProdutosOpen] = useState(false);
  // Agendamento de faturamento ("Faturar em"): ao mover p/ "Agendado" pedimos a data antes de mover.
  const [scheduleTarget, setScheduleTarget] = useState<{ item: BillingPipelineItem; stage: string } | null>(null);
  const [scheduleDate, setScheduleDate] = useState('');
  // Arrastar-e-soltar (mouse): mover card de uma raia para outra. Reaproveita moveToStage,
  // que já trata confirmações (Lixeira/Bloqueados), o popup de agendamento e as travas.
  const [dragItem, setDragItem] = useState<BillingPipelineItem | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const [isPrintingDanfe, setIsPrintingDanfe] = useState(false);
  const [isPrintingCobranca, setIsPrintingCobranca] = useState(false);
  const [isPrintingCompleto, setIsPrintingCompleto] = useState(false);

  const { data: currentUser } = useQuery({
    queryKey: ['/api/auth/user'],
  });

  const isFlavio = (currentUser as any)?.email === 'flavio@bebahonest.com.br';
  const podePedidoGynServ = ['admin', 'coordinator', 'administrative'].includes(String((currentUser as any)?.role || ''));
  // REGRA (Flavio): trocar o vendedor de um pedido so admin (role) + 3 admins + Lanucy.
  const canEditSeller = String((currentUser as any)?.role || '') === 'admin' || ['cinthiamarque90@gmail.com','flaviobaylao@gmail.com','flavio@bebahonest.com.br','lanucy@bebahonest.com.br'].includes(String((currentUser as any)?.email || '').toLowerCase());
  // Bloqueio manual de pedido: apenas os 3 admins (mesma lista da Rota do Dia).
  const canBlockOrders = ['cinthiamarque90@gmail.com', 'flaviobaylao@gmail.com', 'flavio@bebahonest.com.br']
    .includes(String((currentUser as any)?.email || '').toLowerCase());
  // Edição (mover/excluir/selecionar em lote): admins. Telemarketing tem acesso
  // SOMENTE de leitura (consulta + filtros). As mutações também são bloqueadas no backend.
  const canEdit = ['admin', 'coordinator', 'administrative'].includes(String((currentUser as any)?.role || ''));
  // INSTÂNCIA (empresa emissora da NF): administrativo e admins podem trocar em QUALQUER etapa,
  // inclusive já faturado (correção de empresa/filial emitente). Coordenação continua só nas
  // etapas pré-faturamento (STAGES_INSTANCIA_EDITAVEL). O backend já persiste a troca de
  // instância de qualquer manager, sem trava de etapa.
  const canEditInstance = ['admin', 'administrative'].includes(String((currentUser as any)?.role || ''));
  // EDICAO RESTRITA: vendedor externo / telemarketing edita SOMENTE o proprio pedido
  // (sellerId == seu id), nos status Agendado/Pedido, e so produtos/qtd, forma de pagamento
  // e 'Faturar em'. A trava real esta no backend; aqui apenas refletimos na tela.
  const myUserId = (currentUser as any)?.id;
  const isSellerRole = ['vendedor', 'telemarketing'].includes(String((currentUser as any)?.role || ''));
  const SELLER_EDIT_STAGES = ['agendado', 'pedido'];
  const canSellerEditItem = (it: any) => isSellerRole && !!it && String(it.sellerId || '') === String(myUserId) && SELLER_EDIT_STAGES.includes(String(it.stage));

  // PERF (11/out/2026): o GET /api/billing-pipeline passou a devolver SO' os cards ativos
  // (~110). Entregue e Lixeira (98% da tabela, ~6.800 cards) vem em consultas proprias,
  // limitadas a uma janela de dias que o usuario amplia na propria coluna.
  const { data: ativosItems = [], isLoading } = useQuery<BillingPipelineItem[]>({
    queryKey: ['/api/billing-pipeline'],
    // Board de operação: atualiza ao VOLTAR O FOCO para a tela (troca de janela/aba e retorno).
    // NÃO usar polling contínuo aqui: o refetch a cada 30s de todas as telas abertas
    // sobrecarregava o servidor. O foco cobre o fluxo real (lançou pedido -> volta pro pipeline).
    refetchOnWindowFocus: true,
    staleTime: 15000,
  });
  const [diasFinais, setDiasFinais] = useState<Record<'entregue' | 'lixeira', number>>({ entregue: 7, lixeira: 30 });
  const { data: entregueItems = [] } = useQuery<BillingPipelineItem[]>({
    queryKey: ['/api/billing-pipeline', 'stage', 'entregue', diasFinais.entregue],
    queryFn: async () => await apiRequest('GET', `/api/billing-pipeline?stage=entregue&dias=${diasFinais.entregue}`),
    staleTime: 60000,
  });
  const { data: lixeiraItems = [] } = useQuery<BillingPipelineItem[]>({
    queryKey: ['/api/billing-pipeline', 'stage', 'lixeira', diasFinais.lixeira],
    queryFn: async () => await apiRequest('GET', `/api/billing-pipeline?stage=lixeira&dias=${diasFinais.lixeira}`),
    staleTime: 60000,
  });
  const rawItems = useMemo<BillingPipelineItem[]>(() => {
    const seen = new Set<string>();
    const out: BillingPipelineItem[] = [];
    for (const it of [...ativosItems, ...entregueItems, ...lixeiraItems]) {
      if (!it || seen.has(it.id)) continue;
      seen.add(it.id); out.push(it);
    }
    return out;
  }, [ativosItems, entregueItems, lixeiraItems]);

  // Situacao do estoque EM USO dos pedidos ainda nao faturados (badge no card).
  // PERF: sem polling — o servidor calcula em lote e cacheia; aqui atualiza ao voltar o foco
  // e nas invalidacoes de '/api/billing-pipeline' (prefixo) feitas pelas mutations.
  const { data: stockStatus = {} } = useQuery<Record<string, { ok: boolean; details: string; filial: string | null }>>({
    queryKey: ['/api/billing-pipeline/stock-status'],
    refetchOnWindowFocus: true,
    staleTime: 30000,
  });
  const { data: blockedOrders = [] } = useQuery<any[]>({
    queryKey: ['/api/blocked-orders'],
    refetchOnWindowFocus: true,
    staleTime: 15000,
  });

  // PERF (11/out/2026): a tela NAO baixa mais /api/customers (5.786 cadastros, 2,4 MB). Nome
  // fantasia, razao social, cidade e vendedor da carteira ja' vem em cada card, resolvidos
  // pelo servidor (getBillingPipelineItems). `customersList` e' montada a partir dos cards.
  const customersList = useMemo<any[]>(() => {
    const seen = new Map<string, any>();
    for (const i of (rawItems as any[])) {
      const id = i?.customerId; if (!id || seen.has(id)) continue;
      seen.set(id, { id, cnpj: i.customerDocument, cpf: null, fantasyName: i.customerFantasyName, name: i.customerRazaoSocial, city: i.customerCity, sellerId: i.customerSellerId });
    }
    for (const b of (blockedOrders as any[])) {
      const id = b?.customerId; if (!id || seen.has(id) || !b.customer) continue;
      seen.set(id, { id, cnpj: b.customer.cnpj, cpf: b.customer.cpf, fantasyName: b.customer.fantasyName, name: b.customer.name, city: b.customer.city, sellerId: b.customer.sellerId });
    }
    return Array.from(seen.values());
  }, [rawItems, blockedOrders]);

  // Mapas para resolver SEMPRE o Nome Fantasia no card (independe do que veio gravado em customer_name —
  // ex.: itens reconciliados por NF trazem a razão social da nota). Resolve por id e, como reforço,
  // por CNPJ/CPF (cobre itens com customerId sintético 'omie-client-…').
  const onlyDigits = (s: any) => String(s || '').replace(/\D/g, '');
  const customerById = useMemo(() => {
    const m = new Map<string, any>();
    for (const c of (customersList as any[])) if (c?.id) m.set(c.id, c);
    return m;
  }, [customersList]);
  const customerByDoc = useMemo(() => {
    const m = new Map<string, any>();
    for (const c of (customersList as any[])) { const d = onlyDigits(c?.cnpj) || onlyDigits(c?.cpf); if (d) m.set(d, c); }
    return m;
  }, [customersList]);
  const resolveCustomer = (i: any) => customerById.get(i?.customerId) || customerByDoc.get(onlyDigits(i?.customerDocument));

  // VENDEDOR do card = DONO DA CARTEIRA do cliente (do cadastro). É separado de "Pedido feito por"
  // (quem implantou = sellerName do item). Resolve o nome do vendedor da carteira a partir do
  // sellerId do cadastro do cliente (usa vendedores ativos e, se não achar, a lista geral de usuários).
  const resolveCarteiraSeller = (i: any): string => {
    const c = resolveCustomer(i);
    const embutido = ((c as any)?.seller ? `${(c as any).seller.firstName || ''} ${(c as any).seller.lastName || ''}`.trim() : '') || (c as any)?.sellerName;
    if (embutido && String(embutido).trim()) return String(embutido).trim();
    const sid = (c as any)?.sellerId;
    if (!sid) return '';
    const s = (sellersList as any[]).find((x: any) => String(x?.id) === String(sid));
    if (s?.name && String(s.name).trim()) return String(s.name).trim();
    const u = (usersList as any[]).find((x: any) => String(x?.id) === String(sid));
    if (u) return (`${u.firstName || ''} ${u.lastName || ''}`.trim()) || u.name || u.email || '';
    return '';
  };

  // ── PADRONIZAÇÃO DE CIDADE ──────────────────────────────────────────────────
  // O cadastro tem a mesma cidade grafada de formas diferentes ("BRASILIA" vs
  // "Brasília", "APARECIDA DE GOIANIA" vs "Aparecida de Goiânia"). Colapsamos por
  // uma chave sem acento/caixa e exibimos SEMPRE em Título, preservando o acento
  // quando ao menos um cadastro tem a versão acentuada.
  const cidadeKey = (s: any) => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  const PALAVRAS_MINUSCULAS_CIDADE = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'di', 'du']);
  const tituloCidade = (s: any) => String(s || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
    .map((w, i) => (i > 0 && PALAVRAS_MINUSCULAS_CIDADE.has(w.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))
      ? w : (w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
  // Nota de qualidade de uma grafia: prefere a que TEM acento e a que não é toda em maiúsculas.
  const _grafiaScore = (v: string) => {
    const temAcento = v.normalize('NFD').replace(/[\u0300-\u036f]/g, '') !== v ? 2 : 0;
    const temMinuscula = v !== v.toUpperCase() ? 1 : 0;
    return temAcento + temMinuscula;
  };
  // Chave -> melhor rótulo (Título, com acento quando existe em algum cadastro).
  const cidadeLabelByKey = useMemo(() => {
    const melhor = new Map<string, string>();
    for (const c of (customersList as any[])) {
      const raw = String(c?.city || '').trim();
      if (!raw) continue;
      const k = cidadeKey(raw);
      const prev = melhor.get(k);
      if (!prev || _grafiaScore(raw) > _grafiaScore(prev) || (_grafiaScore(raw) === _grafiaScore(prev) && raw.length > prev.length)) {
        melhor.set(k, raw);
      }
    }
    const m = new Map<string, string>();
    for (const [k, v] of melhor) m.set(k, tituloCidade(v));
    return m;
  }, [customersList]);
  const cidadeDisplay = (s: any): string | null => {
    const raw = String(s || '').trim();
    if (!raw) return null;
    return cidadeLabelByKey.get(cidadeKey(raw)) || tituloCidade(raw);
  };

  // Regra: TODO card do pipeline exibe o NOME FANTASIA do cliente (fallback: razão social do cadastro;
  // depois o que veio gravado). O nome original vira customerAltName, para a busca também encontrá-lo.
  const items = useMemo(() => (rawItems as BillingPipelineItem[]).map((i) => {
    const c = resolveCustomer(i);
    const fantasy = ((c?.fantasyName || '').trim()) || ((c?.name || '').trim());
    // Cidade/município do cadastro do cliente — PADRONIZADA (Título, sem duplicar por caixa/acento).
    const cidade = cidadeDisplay(c?.city);
    const base: any = (fantasy && fantasy !== i.customerName)
      ? { ...i, customerName: fantasy, customerAltName: i.customerName }
      : { ...i };
    base.customerCity = cidade;
    return base as BillingPipelineItem;
  }), [rawItems, customerById, customerByDoc, cidadeLabelByKey]);

  const { data: modeStatus } = useQuery<{ active: boolean; activatedBy: string | null }>({
    queryKey: ['/api/billing-pipeline/mode'],
    refetchInterval: 120000,
  });

  const syncNowMutation = useMutation({
    mutationFn: async () => {
      // Cutover (08/jul): pipeline gerido no 2.0 — apenas recarrega a tela, sem puxar do Integra 1.0.
      await queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      await queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      return true;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      toast({ title: 'Pipeline atualizado', description: 'Tela recarregada (fonte: Integra 2.0)' });
    },
    onError: (error: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: 'Falha ao sincronizar', description: error.message, variant: 'destructive' });
    }
  });

  const toggleModeMutation = useMutation({
    mutationFn: async (active: boolean) => {
      return await apiRequest('POST', '/api/billing-pipeline/mode', { active });
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline/mode'] });
      toast({
        title: data.active ? 'Faturamento interno ATIVADO' : 'Faturamento interno DESATIVADO',
        description: data.active
          ? 'Todos os novos pedidos serao encaminhados para o pipeline interno'
          : 'Pedidos deixam de ser encaminhados automaticamente',
      });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao alterar modo', description: error.message, variant: 'destructive' });
    }
  });

  // ABERTURA DE ESTOQUE DO DIA (22/out/2026): faturamento barrado até a contagem física do dia
  // ser registrada → pop-up com o motivo (resposta 400 { aberturaEstoqueError: true }).
  const [aberturaBloqueio, setAberturaBloqueio] = useState<{ message: string; details?: string; podeAbrir?: boolean } | null>(null);
  const tratarBloqueioAbertura = (error: any): boolean => {
    if (!error?.aberturaEstoqueError) return false;
    setAberturaBloqueio({ message: error.message || 'Faturamento bloqueado: Abertura de Estoque do Dia pendente', details: error.details, podeAbrir: !!error.podeAbrir });
    return true;
  };

  // RAIA AMORIX (19/nov/2026)
  const amorixEnviarMutation = useMutation({
    mutationFn: async (id: string) => apiRequest('POST', `/api/billing-pipeline/${id}/amorix/enviar`, {}),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] }); toast({ title: 'Pedido enviado à Amorix', description: 'PDF enviado pelo WhatsApp e card na raia Amorix.' }); setDetailItem(null); },
    onError: (e: any) => toast({ title: 'Não foi possível enviar', description: e?.message || 'Erro', variant: 'destructive' }),
  });
  const amorixEntregueMutation = useMutation({
    mutationFn: async (id: string) => apiRequest('POST', `/api/billing-pipeline/${id}/amorix/entregue`, {}),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] }); toast({ title: 'Entregue pela Amorix' }); setDetailItem(null); },
    onError: (e: any) => toast({ title: 'Erro', description: e?.message || 'Erro', variant: 'destructive' }),
  });
  const amorixFaturarHonestMutation = useMutation({
    mutationFn: async (id: string) => apiRequest('POST', `/api/billing-pipeline/${id}/amorix/faturar-honest`, {}),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] }); toast({ title: 'Exceção registrada', description: 'Este pedido passa a seguir o fluxo normal (NF-e pela Honest).' }); setDetailItem(null); },
    onError: (e: any) => toast({ title: 'Erro', description: e?.message || 'Erro', variant: 'destructive' }),
  });

  const moveStageMutation = useMutation({
    mutationFn: async ({ id, stage, scheduledBillingDate }: { id: string; stage: string; scheduledBillingDate?: string }) => {
      const body: any = { stage };
      if (scheduledBillingDate !== undefined) body.scheduledBillingDate = scheduledBillingDate || null;
      return await apiRequest('PATCH', `/api/billing-pipeline/${id}/stage`, body);
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      if (data?.fiscalInvoiceId) {
        toast({
          title: 'NF-e criada automaticamente',
          description: `Pedido faturado e NF-e ${data.invoiceNumber || ''} gerada com sucesso`,
        });
      } else {
        toast({ title: 'Stage atualizado com sucesso' });
      }
    },
    onError: (error: any) => {
      if (tratarBloqueioAbertura(error)) return;
      // Bloqueio por estoque em uso: mostra produto a produto o que falta.
      if (error?.stockError) {
        toast({
          title: error.message || 'Faturamento bloqueado: estoque em uso insuficiente',
          description: <div className="whitespace-pre-line text-xs">{String(error.details || '')}</div>,
          variant: 'destructive',
          duration: 15000,
        });
        return;
      }
      toast({ title: 'Erro ao mover item', description: error.message, variant: 'destructive' });
    }
  });

  const [retryingId, setRetryingId] = useState<string | null>(null);
  const retryInvoiceMutation = useMutation({
    mutationFn: async (id: string) => await apiRequest('POST', `/api/billing-pipeline/${id}/retry-invoice`, {}),
    onMutate: (id: string) => { setRetryingId(id); },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: data?.already ? 'NF-e já autorizada' : 'Faturamento reprocessado', description: 'NF-e transmitida com sucesso.' });
    },
    onError: (error: any) => {
      if (tratarBloqueioAbertura(error)) return;
      toast({ title: 'Falha ao re-tentar faturamento', description: error?.stockError && error?.details ? <div className="whitespace-pre-line text-xs">{String(error.details)}</div> : (error?.message || 'Erro ao transmitir a NF-e.'), variant: 'destructive', ...(error?.stockError ? { duration: 15000 } : {}) });
    },
    onSettled: () => setRetryingId(null),
  });

  const updateItemMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => await apiRequest('PATCH', `/api/billing-pipeline/${id}`, data),
    onSuccess: (_r: any, vars: any) => {
      toast({ title: 'Pedido atualizado' });
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      setEditMode(false);
      setDetailItem((prev) => prev ? ({ ...prev, ...vars.data } as any) : prev);
    },
    onError: (e: any) => toast({ title: 'Erro ao salvar', description: e.message, variant: 'destructive' }),
  });
  // Pedido BLOQUEADO não é item do pipeline (vive em blocked_orders) — a edição vai por um endpoint
  // próprio, senão o PATCH do pipeline atualiza zero linhas e a alteração "não pega" no card.
  const updateBlockedMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => await apiRequest('PATCH', `/api/blocked-orders/${id}`, data),
    onSuccess: (_r: any) => {
      toast({ title: 'Pedido atualizado' });
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      setEditMode(false);
      setDetailItem((prev) => prev ? ({
        ...prev,
        products: _r?.products ?? prev.products,
        saleValue: _r?.totalAmount ?? prev.saleValue,
        paymentMethod: _r?.paymentMethod ?? prev.paymentMethod,
        operationType: _r?.operationType ?? prev.operationType,
      } as any) : prev);
    },
    onError: (e: any) => toast({ title: 'Erro ao salvar', description: e?.message || 'Erro', variant: 'destructive' }),
  });
  const addNoteMutation = useMutation({
    mutationFn: async ({ id, text }: { id: string; text: string }) => await apiRequest('POST', `/api/billing-pipeline/${id}/note`, { text }),
    onSuccess: (resp: any) => {
      refetchCardNotes();
      // A observação é gravada no campo notes do item/sales_card (a mesma caixa OBSERVAÇÕES). O card
      // não recarregava sozinho, então a nota "sumia" até reabrir. Agora atualizamos o card na hora
      // (acrescentando a entrada) e invalidamos as listas para persistir a exibição ao reabrir.
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      const entry = resp && resp.entry ? String(resp.entry) : '';
      if (entry) setDetailItem((prev) => prev ? ({ ...prev, notes: (prev.notes ? String(prev.notes) + '\n' : '') + entry } as any) : prev);
      toast({ title: 'Observação adicionada', description: 'Registrada no card com data, hora e seu nome.' });
    },
    onError: (e: any) => toast({ title: 'Erro ao adicionar observação', description: e?.message || 'Tente novamente.', variant: 'destructive' }),
  });
  // Recusar troca (03/nov/2026): card vai para a Lixeira e o vendedor recebe o motivo no WhatsApp.
  const recusarTrocaMutation = useMutation({
    mutationFn: async ({ id, motivo }: { id: string; motivo: string }) => await apiRequest('POST', `/api/billing-pipeline/${id}/recusar-troca`, { motivo }),
    onSuccess: (resp: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      setDetailItem(null);
      const w = resp?.whatsapp;
      toast({
        title: 'Troca recusada',
        description: `Card enviado para a Lixeira. ${w === 'enviado' ? 'Vendedor avisado no WhatsApp.' : w === 'sem_telefone' ? 'O vendedor não tem telefone cadastrado — avise-o por outro meio.' : w === 'sem_vendedor' ? 'Pedido sem vendedor para avisar.' : 'Não foi possível enviar o WhatsApp ao vendedor — avise-o por outro meio.'}`,
        variant: w === 'enviado' ? undefined : 'destructive',
      });
    },
    onError: (e: any) => toast({ title: 'Erro ao recusar a troca', description: e?.message || 'Tente novamente.', variant: 'destructive' }),
  });
  const duplicateMutation = useMutation({
    mutationFn: async (id: string) => await apiRequest('POST', `/api/billing-pipeline/${id}/duplicate`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: 'Pedido duplicado', description: 'Uma cópia foi criada na etapa "Pedido", pronta para faturar.' });
      setDetailItem(null);
    },
    onError: (e: any) => toast({ title: 'Erro ao duplicar', description: e?.message || 'Não foi possível duplicar o pedido.', variant: 'destructive' }),
  });
  // Gera o PDF do orçamento do pedido (mesmo layout do rascunho/SaleModal), a partir
  // dos dados já salvos no item do pipeline — sem precisar abrir a tela de Cartões.
  const handleGerarPdfPedido = (item: BillingPipelineItem | null) => {
    if (!item) return;
    const prods = Array.isArray(item.products) ? item.products : [];
    if (!prods.length) {
      toast({ title: 'Pedido sem produtos', description: 'Este pedido não tem itens para gerar o PDF.', variant: 'destructive' });
      return;
    }
    try {
      const doc = (item.customerDocument || '').replace(/\D/g, '');
      const isCnpj = doc.length > 11;
      const partes = String(item.sellerName || '').trim().split(/\s+/);
      // A partir de "Faturado" (e etapas seguintes), o pedido já tem NF — o PDF sai
      // com o número da NF. Antes disso (pedido, agendado, a faturar…), sai com o
      // número do pedido. A presença de invoiceNumber também força o modo NF.
      const FATURADO_EM_DIANTE = new Set(['faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb', 'outras_cidades', 'aguardando_rota', 'em_rota', 'entregue']);
      const faturado = FATURADO_EM_DIANTE.has(item.stage) || !!item.invoiceNumber;
      generateOrcamentoPdf({
        customer: {
          fantasyName: item.customerName,
          name: item.customerName,
          cnpj: isCnpj ? item.customerDocument : null,
          cpf: !isCnpj && doc ? item.customerDocument : null,
        },
        seller: item.sellerName ? { firstName: partes[0] || '', lastName: partes.slice(1).join(' ') } : null,
        products: prods.map((p) => ({ name: p.name, quantity: p.quantity, unitPrice: p.unitPrice, totalPrice: p.totalPrice })),
        paymentMethod: item.paymentMethod,
        boletoDays: (item.boletoParcelas || item.boletoDays) as any,
        operationType: item.operationType,
        docTitle: faturado ? 'PEDIDO FATURADO' : 'PEDIDO DE VENDA',
        numberLabel: faturado ? 'Número da NF' : 'Número do Pedido',
        numberValue: faturado ? (item.invoiceNumber || item.orderNumber || '-') : (item.orderNumber || '-'),
        showOrcamentoNotes: false,
        fileNamePrefix: faturado ? 'nf' : 'pedido',
      });
      toast({ title: 'PDF gerado', description: 'O PDF do pedido foi baixado.' });
    } catch (e: any) {
      toast({ title: 'Erro ao gerar PDF', description: String(e?.message || e), variant: 'destructive' });
    }
  };
  const startEdit = () => {
    if (!detailItem) return;
    setEditData({
      saleValue: detailItem.saleValue ?? '',
      paymentMethod: detailItem.paymentMethod ?? '',
      operationType: detailItem.operationType ?? '',
      boletoDays: detailItem.boletoDays ?? '',
      boletoParcelas: detailItem.boletoParcelas ?? null,
      sellerId: detailItem.sellerId ?? '',
      sellerName: detailItem.sellerName ?? '',
      invoiceNumber: detailItem.invoiceNumber ?? '',
      omieInstanceId: (detailItem as any).omieInstanceId ?? '',
      omieInstanceName: (detailItem as any).omieInstanceName ?? '',
      scheduledBillingDate: detailItem.scheduledBillingDate ? String(detailItem.scheduledBillingDate).slice(0, 10) : '',
      notes: detailItem.notes ?? '',
      products: (detailItem.products || []).map((pp: any) => ({ ...pp })),
    });
    setProdSearch('');
    setEditMode(true);
  };
  const saveEdit = () => {
    if (!detailItem || !editData) return;
    // 🚫 Item sem quantidade nao pode ser salvo: linha zerada vira item fantasma
    // na NF-e (foi o que aconteceu nas NF 104366/104367). Para tirar o produto do
    // pedido use a lixeira da linha — nao zere a quantidade.
    const _zeradas = (editData.products || []).filter((p: any) => !(parseFloat(String(p?.quantity ?? 0).replace(',', '.')) > 0));
    if (_zeradas.length > 0) {
      toast({
        title: 'Item sem quantidade',
        description: `${_zeradas.length} item(ns) com quantidade zero: ${_zeradas.map((p: any) => p?.name || 'sem nome').join(', ')}. Informe a quantidade ou remova a linha do pedido.`,
        variant: 'destructive',
      });
      return;
    }
    // "Faturar em" alterada tem de ser futura (mesma regra do agendamento por arraste).
    // Só valida quando o usuário MUDOU a data para hoje/passado — não força corrigir
    // datas antigas já gravadas quando ele nem toca no campo.
    const _origSched = detailItem.scheduledBillingDate ? String(detailItem.scheduledBillingDate).slice(0, 10) : '';
    const _newSched = editData.scheduledBillingDate ? String(editData.scheduledBillingDate).slice(0, 10) : '';
    if (_newSched && _newSched !== _origSched && _newSched < amanhaISObr) {
      toast({
        title: 'Data "Faturar em" inválida',
        description: 'A data de faturamento deve ser futura (a partir de amanhã). Para faturar hoje, deixe o pedido na etapa "Pedido".',
        variant: 'destructive',
      });
      return;
    }
    const restricted = !canEdit && isSellerRole; // vendedor/telemarketing dono
    const data = restricted
      ? { products: editData.products, paymentMethod: editData.paymentMethod, scheduledBillingDate: editData.scheduledBillingDate, notes: editData.notes }
      : editData;
    // BLOQUEADO: id é do blocked_orders, não de um item do pipeline → endpoint próprio (senão a
    // edição não persiste). O valor total é recalculado pela soma dos produtos no backend.
    if (String(detailItem.stage) === 'bloqueado') {
      updateBlockedMutation.mutate({ id: detailItem.id, data: { products: editData.products, paymentMethod: editData.paymentMethod, operationType: editData.operationType, saleValue: editData.saleValue, boletoDays: editData.boletoDays, boletoParcelas: editData.boletoParcelas ?? null } });
    } else {
      updateItemMutation.mutate({ id: detailItem.id, data });
    }
  };
  const blockOrderMutation = useMutation({
    mutationFn: async (vars: { id: string; reason?: string }) => await apiRequest('POST', `/api/billing-pipeline/${vars.id}/block`, { reason: vars.reason || '' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      toast({ title: 'Pedido bloqueado', description: 'Movido para a coluna Bloqueados. Só sai de lá por liberação manual.' });
    },
    onError: (error: any) => {
      toast({ title: 'Falha ao bloquear', description: error?.message || 'Erro', variant: 'destructive' });
    },
  });

  const releaseBlockedMutation = useMutation({
    mutationFn: async (vars: string[] | { orderIds: string[]; observacoes?: Record<string, string>; scheduledBillingDate?: string }) =>
      await apiRequest('POST', '/api/blocked-orders/release', Array.isArray(vars) ? { orderIds: vars } : vars),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      const rel = data?.released ?? 0; const errs = data?.errors?.length ?? 0;
      if (errs && !rel) toast({ title: 'Nao foi possivel liberar', description: (data?.errors || []).join(' | '), variant: 'destructive' });
      else if (data?.agendadoPara) toast({ title: 'Pedido liberado e agendado', description: `${rel} pedido(s) em "Agendado" para faturar em ${String(data.agendadoPara).split('-').reverse().join('/')}${errs ? `, ${errs} erro(s)` : ''}` });
      else toast({ title: 'Pedido liberado', description: `${rel} pedido(s) enviado(s) ao faturamento${errs ? `, ${errs} erro(s)` : ''}` });
    },
    onError: (error: any) => { toast({ title: 'Erro ao liberar', description: error.message, variant: 'destructive' }); }
  });

  // Troca recorrente (3ª ou mais do mesmo motivo em 60 dias): pede a observação do admin antes de liberar.
  // scheduledBillingDate (opcional, 'YYYY-MM-DD' futura): libera direto para "Agendado" com essa data.
  const liberarBloqueados = (ids: string[], scheduledBillingDate?: string) => {
    const observacoes: Record<string, string> = {};
    for (const id of ids) {
      const b: any = (blockedOrders as any[]).find((x: any) => x.id === id);
      const rec = b?.trocaRecorrencia;
      if (rec && rec.n >= 3) {
        const nome = b?.customer?.fantasyName || b?.customer?.name || 'cliente';
        const obs = window.prompt(`${nome}: ${rec.ordinal} troca por ${rec.motivoLabel} em ${rec.janelaDias} dias.\nEscreva a observação para liberar (obrigatória):`, '');
        if (obs === null) return;
        if (!obs.trim()) { toast({ title: 'Observação obrigatória', description: `Troca recorrente de ${nome}: informe a observação para liberar.`, variant: 'destructive' }); return; }
        observacoes[id] = obs.trim();
      }
    }
    releaseBlockedMutation.mutate(scheduledBillingDate ? { orderIds: ids, observacoes, scheduledBillingDate } : { orderIds: ids, observacoes });
  };

  const rejectBlockedMutation = useMutation({
    mutationFn: async (orderIds: string[]) => await apiRequest('POST', '/api/blocked-orders/reject', { orderIds }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/blocked-orders'] });
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: 'Card enviado para a Lixeira', description: 'Nada é apagado — o pedido bloqueado pode ser restaurado pela coluna Lixeira.' });
    },
    onError: (error: any) => { toast({ title: 'Erro ao excluir', description: error.message, variant: 'destructive' }); }
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest('DELETE', `/api/billing-pipeline/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      setDeleteConfirm(null);
      toast({ title: 'Card enviado para a Lixeira', description: 'Nada é apagado — você pode restaurá-lo pela coluna Lixeira.' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao mover para a Lixeira', description: error.message, variant: 'destructive' });
    }
  });

  // Restaura um card da Lixeira para a etapa anterior (sem re-disparar faturamento).
  const restoreMutation = useMutation({
    mutationFn: async (id: string) => await apiRequest('POST', `/api/billing-pipeline/${id}/restore`, {}),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: 'Card restaurado', description: res?.restoredTo ? `Voltou para a etapa "${res.restoredTo}".` : undefined });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao restaurar', description: error.message, variant: 'destructive' });
    }
  });

  const batchStageMutation = useMutation({
    mutationFn: async ({ ids, stage }: { ids: string[]; stage: string }) => {
      return await apiRequest('POST', '/api/billing-pipeline/batch/stage', { ids, stage });
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      setSelectedIds(new Set());
      setBatchStageTarget(null);
      const nfeCount = data.results?.filter((r: any) => r.fiscalInvoiceId).length || 0;
      let desc = `${data.successCount}/${data.totalCount} pedidos movidos com sucesso`;
      if (nfeCount > 0) desc += ` (${nfeCount} NF-e criadas)`;
      // Pedidos barrados por falta de estoque em uso ficam onde estavam — avisa quais.
      const semEstoque = (data.results || []).filter((r: any) => !r.success && r.stockError);
      if (semEstoque.length > 0) {
        const nomes = semEstoque.map((r: any) => {
          const it: any = items.find((i: any) => i.id === r.id);
          return `• ${it?.customerName || it?.orderNumber || r.id}: ${r.error || ''}`;
        }).join('\n');
        toast({
          title: `${semEstoque.length} pedido(s) não faturado(s): estoque em uso insuficiente`,
          description: <div className="whitespace-pre-line text-xs">{nomes}</div>,
          variant: 'destructive',
          duration: 20000,
        });
      }
      toast({ title: 'Ação em lote concluída', description: desc });
    },
    onError: (error: any) => {
      if (tratarBloqueioAbertura(error)) { setBatchStageTarget(null); return; }
      toast({ title: 'Erro na ação em lote', description: error.message, variant: 'destructive' });
    }
  });

  const batchDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      return await apiRequest('POST', '/api/billing-pipeline/batch/delete', { ids });
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      setSelectedIds(new Set());
      setBatchDeleteConfirm(false);
      toast({ title: 'Itens removidos', description: `${data.successCount}/${data.totalCount} removidos com sucesso` });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao remover em lote', description: error.message, variant: 'destructive' });
    }
  });

  const groupedByStage = useMemo(() => {
    const groups: Record<string, BillingPipelineItem[]> = {};
    STAGES.forEach(s => { groups[s.key] = []; });
    items.forEach(item => {
      if (groups[item.stage]) {
        groups[item.stage].push(item);
      }
    });
    if (groups['bloqueado']) {
      for (const b of (blockedOrders as any[])) {
        groups['bloqueado'].push({
          id: b.id,
          salesCardId: b.salesCardId,
          customerId: b.customerId,
          // Rotula o card bloqueado pelo NOME FANTASIA (igual ao resto do board), com fallback p/ razão social.
          customerName: (customerById.get(b.customerId)?.fantasyName || '').trim() || b.customer?.fantasyName || b.customer?.name || b.customerName || 'Cliente',
          customerAltName: b.customer?.name ?? customerById.get(b.customerId)?.name ?? null, // razão social — para a busca também encontrar
          customerCity: cidadeDisplay(customerById.get(b.customerId)?.city || b.customer?.city), // cidade PADRONIZADA também no card bloqueado
          customerDocument: b.customer?.cnpj ?? b.customer?.cpf ?? b.customer?.document ?? null,
          sellerId: b.sellerId ?? null,
          sellerName: b.seller ? ((b.seller.firstName || '') + ' ' + (b.seller.lastName || '')).trim() : (b.sellerId ?? null),
          stage: 'bloqueado',
          orderNumber: b.omieOrderId ?? null,
          invoiceNumber: null,
          saleValue: b.totalAmount ?? null,
          paymentMethod: b.paymentMethod ?? null,
          operationType: b.operationType ?? null,
          boletoDays: b.boletoDays ?? null,
          boletoParcelas: b.boletoParcelas ?? null,
          products: b.products ?? null,
          source: b.source ?? undefined,
          paidOnline: b.paidOnline ?? undefined,
          // Observações do card bloqueado = observação do vendedor (o que ele escreveu) em 1º lugar;
          // o motivo automático do bloqueio segue logo abaixo, quando houver.
          notes: ([b.sellerNotes, b.blockDetails].filter((x: any) => x && String(x).trim()).join('\n\n')) || b.blockReason || null,
          trocaPhotoUrl: b.trocaPhotoUrl ?? null,
          trocaPhotoUrls: Array.isArray(b.trocaPhotoUrls) ? b.trocaPhotoUrls : (b.trocaPhotoUrl ? [b.trocaPhotoUrl] : []),
          trocaRecorrencia: b.trocaRecorrencia ?? null,
          trocaDescontoBoleto: b.trocaDescontoBoleto === true,
          omieInstanceId: null,
          omieInstanceName: null,
          stageHistory: [],
          createdBy: null,
          createdAt: b.blockedAt ?? b.createdAt,
          updatedAt: b.updatedAt,
        });
      }
    }
    return groups;
  }, [items, blockedOrders, customerById, cidadeLabelByKey]);

  // Mapa customerId -> motivo(s) do bloqueio, para clientes que tem card em Bloqueados. Usado para
  // pintar o nome de VERMELHO nos cards do MESMO cliente que estao em outras etapas do funil.
  // Desbloqueado (ex.: debito resolvido) -> some de blocked_orders -> o nome volta ao normal sozinho.
  const blockedCustomerReason = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of (blockedOrders as any[])) {
      const cid = String(b?.customerId || '');
      if (!cid) continue;
      const motivo = String(b?.blockDetails || b?.blockReason || 'Pedido bloqueado — pendencia a resolver antes do faturamento').trim();
      const prev = m.get(cid);
      m.set(cid, (prev && !prev.includes(motivo)) ? (prev + ' | ' + motivo) : (prev || motivo));
    }
    return m;
  }, [blockedOrders]);

  // Conjunto de customerIds que têm um PEDIDO DE VENDA (operationType 'venda') em QUALQUER etapa
  // do pipeline (qualquer status). Usado para pintar de VERMELHO o nome das TROCAS/AMOSTRAS que
  // estão em Bloqueados do MESMO cliente: sinaliza que há uma venda no pipeline e a troca/amostra
  // precisa ser avaliada/liberada. Reativo: some quando a troca/amostra é liberada (sai de
  // Bloqueados) ou quando a venda sai do funil.
  const customersComVendaNoFunil = useMemo(() => {
    const s = new Set<string>();
    for (const it of (items as any[])) {
      if (String(it?.operationType || '').toLowerCase() === 'venda') { const c = String(it?.customerId || ''); if (c) s.add(c); }
    }
    return s;
  }, [items]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAllInStage = useCallback((stageKey: string) => {
    const stageItems = groupedByStage[stageKey] || [];
    const stageIds = stageItems.map(i => i.id);
    setSelectedIds(prev => {
      const next = new Set(prev);
      const allSelected = stageIds.every(id => next.has(id));
      if (allSelected) {
        stageIds.forEach(id => next.delete(id));
      } else {
        stageIds.forEach(id => next.add(id));
      }
      return next;
    });
  }, [groupedByStage]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const selectedItems = useMemo(() => {
    return items.filter(i => selectedIds.has(i.id));
  }, [items, selectedIds]);

  const selectedTotal = useMemo(() => {
    return selectedItems.reduce((sum, i) => sum + (i.saleValue ? parseFloat(i.saleValue) : 0), 0);
  }, [selectedItems]);

  const selectedFaturadoCount = useMemo(() => {
    return selectedItems.filter(i => i.invoiceNumber).length;
  }, [selectedItems]);

  // ⭐ Prioridade na roteirização (só nas etapas que ainda serão roteirizadas)
  const priorityMutation = useMutation({
    mutationFn: async ({ id, isPriority }: { id: string; isPriority: boolean }) =>
      await apiRequest('PATCH', `/api/billing-pipeline/${id}/priority`, { isPriority }),
    onSuccess: (_d: any, v: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({ title: v.isPriority ? 'Marcado como prioritário' : 'Prioridade removida',
              description: v.isPriority ? 'Entra primeiro na próxima roteirização.' : undefined });
    },
    onError: (e: any) => toast({ title: 'Erro ao alterar prioridade', description: e?.message, variant: 'destructive' }),
  });

  const batchPriorityMutation = useMutation({
    mutationFn: async ({ ids, isPriority }: { ids: string[]; isPriority: boolean }) =>
      await apiRequest('POST', '/api/billing-pipeline/batch/priority', { ids, isPriority }),
    onSuccess: (d: any, v: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      toast({
        title: v.isPriority ? `${d?.updated || 0} pedido(s) priorizado(s)` : `${d?.updated || 0} pedido(s) sem prioridade`,
        description: d?.ignorados ? `${d.ignorados} ignorado(s) por não estarem aguardando rota.` : undefined,
      });
      clearSelection();
    },
    onError: (e: any) => toast({ title: 'Erro ao alterar prioridade', description: e?.message, variant: 'destructive' }),
  });

  const priorizaveisSelecionados = useMemo(
    () => selectedItems.filter((i: any) => STAGES_PRIORIZAVEIS.has(i.stage)).map((i: any) => i.id),
    [selectedItems]
  );

  // 🚚 Roteirização com IA a partir do Pipeline (cards em Impresso / Aguardando Rota / Anápolis)
  const [routePlannerOpen, setRoutePlannerOpen] = useState(false);
  const routableSelectedIds = useMemo(
    () => selectedItems.filter((i: any) => ROUTABLE_STAGES.has(i.stage)).map((i: any) => i.id),
    [selectedItems]
  );

  const handlePrintDanfe = useCallback(async () => {
    const faturadoItems = selectedItems.filter(i => i.invoiceNumber);
    if (faturadoItems.length === 0) {
      toast({ title: 'Nenhum pedido faturado selecionado', description: 'Selecione pedidos que já possuem nota fiscal gerada', variant: 'destructive' });
      return;
    }

    setIsPrintingDanfe(true);
    try {
      // [22/out/2026] DANFE pelo VINCULO do pedido (sales_card / numero + cliente), nunca so pelo
      // numero: o mesmo numero existe em SERV/BSB/GYN e saia a nota de outra empresa.
      const response = await fetch('/api/billing-pipeline/danfes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ids: faturadoItems.map(i => i.id) }),
      });

      if (!response.ok) throw new Error('Erro ao buscar notas fiscais');
      const invoices: DanfeInvoice[] = await response.json();

      if (invoices.length === 0) {
        toast({ title: 'Nenhuma NF-e encontrada', description: 'As notas fiscais para os pedidos selecionados não foram encontradas', variant: 'destructive' });
        return;
      }

      generateMultiDanfePdf(invoices);

      toast({
        title: `${invoices.length} DANFE${invoices.length > 1 ? 's' : ''} ${invoices.length > 1 ? 'geradas' : 'gerada'}`,
        description: invoices.length > 1
          ? `${invoices.length} notas fiscais reunidas em um único PDF`
          : `Nota fiscal impressa com sucesso`,
      });
    } catch (err: any) {
      toast({ title: 'Erro ao imprimir', description: err.message, variant: 'destructive' });
    } finally {
      setIsPrintingDanfe(false);
    }
  }, [selectedItems]);

  const handlePrintCobrancas = useCallback(async () => {
    if (selectedItems.length === 0) { toast({ title: 'Nenhum pedido selecionado', variant: 'destructive' }); return; }
    setIsPrintingCobranca(true);
    try {
      const ids = selectedItems.map((i) => i.id);
      const resp = await fetch('/api/billing-pipeline/charges', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ids }) });
      if (!resp.ok) throw new Error('Erro ao buscar cobrancas');
      const rows = await resp.json();
      const byItem = new Map<string, any>();
      for (const r of rows) { const cur = byItem.get(r.item_id); if (!cur || ((!cur.boleto && !cur.pix) && (r.boleto || r.pix))) byItem.set(r.item_id, r); }
      const list: CobrancaData[] = selectedItems.map((it) => { const r = byItem.get(it.id) || {}; return { itemId: it.id, customerName: it.customerName, sellerName: it.sellerName, invoiceNumber: it.invoiceNumber, saleValue: it.saleValue, products: it.products, boleto: r.boleto, pix: r.pix }; });
      const n = await generateMultiCobrancaPdf(list);
      if (n === 0) toast({ title: 'Nenhuma cobranca encontrada', description: 'Os pedidos selecionados nao possuem boleto/PIX gerado.', variant: 'destructive' });
      else toast({ title: n + ' cobranca(s) gerada(s)' });
    } catch (err: any) { toast({ title: 'Erro ao imprimir', description: err.message, variant: 'destructive' }); }
    finally { setIsPrintingCobranca(false); }
  }, [selectedItems]);

  const handlePrintCompleto = useCallback(async () => {
    if (selectedItems.length === 0) { toast({ title: 'Nenhum pedido selecionado', variant: 'destructive' }); return; }
    setIsPrintingCompleto(true);
    try {
      const ids = selectedItems.map((i) => i.id);
      const resp = await fetch('/api/billing-pipeline/charges', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ids }) });
      const rows = resp.ok ? await resp.json() : [];
      const byItem = new Map<string, any>();
      for (const r of rows) { const cur = byItem.get(r.item_id); if (!cur || ((!cur.boleto && !cur.pix) && (r.boleto || r.pix))) byItem.set(r.item_id, r); }
      // [22/out/2026] DANFE pelo vinculo do pedido (por item), nunca so pelo numero da NF.
      const danfeByItem = new Map<string, DanfeInvoice>();
      try {
        const fr = await fetch('/api/billing-pipeline/danfes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ids }) });
        if (fr.ok) { const invs: any[] = await fr.json(); for (const inv of invs) { if (inv?.itemId) danfeByItem.set(String(inv.itemId), inv as DanfeInvoice); } }
      } catch (e) {}
      // [02/dez/2026] Cadastro do cliente (CNPJ, endereço, contato, telefone) na folha de pedido —
      // sem NF-e vinculada a folha saía só com o nome.
      const cliByItem = new Map<string, any>();
      try {
        const ir = await fetch('/api/billing-pipeline/items-by-ids', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ids }) });
        if (ir.ok) { const its: any[] = await ir.json(); for (const x of its) { if (x?.id && x.customerInfo) cliByItem.set(String(x.id), x.customerInfo); } }
      } catch (e) {}
      const list: CobrancaData[] = selectedItems.map((it) => { const r = byItem.get(it.id) || {}; const danfe = danfeByItem.get(it.id) || null; return { itemId: it.id, customerName: it.customerName, sellerName: it.sellerName, invoiceNumber: it.invoiceNumber, saleValue: it.saleValue, products: it.products, observation: it.notes, boleto: r.boleto, pix: r.pix, danfe, customerInfo: cliByItem.get(it.id) || null }; });
      const n = await generateCompletoPdf(list);
      toast({ title: n + ' pedido(s) impresso(s)' });
    } catch (err: any) { toast({ title: 'Erro ao imprimir', description: err.message, variant: 'destructive' }); }
    finally { setIsPrintingCompleto(false); }
  }, [selectedItems]);

  // "Faturar em" no agendamento tem de ser FUTURA. Um pedido agendado com data de hoje/passado
  // é promovido na hora para "Pedido" (regra do backend) e "some" de Agendado — então travamos
  // aqui na data mínima = amanhã (dia-calendário no fuso de São Paulo).
  const hojeISObr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const amanhaISObr = (() => {
    const [y, m, d] = hojeISObr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    dt.setUTCDate(dt.getUTCDate() + 1);
    return dt.toISOString().slice(0, 10);
  })();
  // Abre o modal p/ capturar a data "Faturar em" antes de mover o pedido para "Agendado".
  const openSchedule = (item: BillingPipelineItem, stage: string) => {
    setScheduleTarget({ item, stage });
    // Só pré-preenche a data já gravada se ela for futura; hoje/passado não serve para agendar.
    const _cur = item.scheduledBillingDate ? String(item.scheduledBillingDate).slice(0, 10) : '';
    setScheduleDate(_cur && _cur >= amanhaISObr ? _cur : '');
  };
  const closeSchedule = () => { setScheduleTarget(null); setScheduleDate(''); };
  const confirmSchedule = () => {
    if (!scheduleTarget) return;
    if (!scheduleDate) return; // "Faturar em" e obrigatoria para agendar
    // Trava: data de agendamento tem de ser futura (>= amanhã). Hoje/passado faria o card
    // pular direto para "Pedido" ao recarregar (promoção automática), parecendo que sumiu.
    if (scheduleDate < amanhaISObr) {
      toast({
        title: 'Data de agendamento inválida',
        description: 'A data "Faturar em" deve ser futura (a partir de amanhã). Para faturar hoje, deixe o pedido na etapa "Pedido".',
        variant: 'destructive',
      });
      return;
    }
    // Pedido BLOQUEADO: "Agendado" = LIBERAR já agendado para a data (não é PATCH /stage — o id é do blocked_orders).
    if (String(scheduleTarget.item.stage) === 'bloqueado') {
      liberarBloqueados([scheduleTarget.item.id], scheduleDate);
      closeSchedule();
      return;
    }
    moveStageMutation.mutate({ id: scheduleTarget.item.id, stage: scheduleTarget.stage, scheduledBillingDate: scheduleDate });
    closeSchedule();
  };

  const moveItem = (item: BillingPipelineItem, direction: 'forward' | 'backward') => {
    // Card da coluna 'Bloqueados' nao e item do pipeline: avancar = LIBERAR (release), nao PATCH /stage.
    if (item.stage === 'bloqueado') {
      if (direction === 'forward') {
        if (window.confirm(`Liberar o pedido de ${item.customerName} para o faturamento?`)) liberarBloqueados([item.id]);
      }
      return;
    }
    // Card na Lixeira: qualquer seta = RESTAURAR (única saída; não re-fatura).
    if (item.stage === 'lixeira') { restoreMutation.mutate(item.id); return; }
    const currentIdx = STAGES.findIndex(s => s.key === item.stage);
    const nextIdx = direction === 'forward' ? currentIdx + 1 : currentIdx - 1;
    if (nextIdx < 0 || nextIdx >= STAGES.length) return;
    let targetStage: string = STAGES[nextIdx].key;
    // RAIA AMORIX: sell-out pula o faturamento/entrega da Honest.
    if (ehSellout(item)) {
      if (direction === 'forward' && item.stage === 'pedido') targetStage = 'amorix';
      else if (direction === 'forward' && item.stage === 'amorix') { if (window.confirm(`Confirmar que a Amorix entregou o pedido de ${item.customerName}?`)) amorixEntregueMutation.mutate(item.id); return; }
      else if (direction === 'backward' && item.stage === 'amorix') {
        // Voltar da raia = RETIRAR da raia Amorix (o pedido volta ao fluxo normal da Honest).
        if (!window.confirm(`Retirar o pedido de ${item.customerName} da raia Amorix?\nEle volta para "Pedido" e passa a seguir o fluxo normal da Honest (NF-e, estoque, entrega).`)) return;
        targetStage = 'pedido';
      }
    } else if (targetStage === 'amorix') {
      targetStage = direction === 'forward' ? 'a_faturar' : 'pedido';
    }
    // Não "cair" na Lixeira ao avançar de Entregue: exclusão é só pelo botão de lixeira.
    if (targetStage === 'lixeira') return;
    // Mover para "Bloqueados" NAO e mudanca de stage: e BLOQUEAR (tabela blocked_orders via /block).
    if (targetStage === 'bloqueado') {
      if (window.confirm(`Bloquear o pedido de ${item.customerName}? Ele vai para a coluna "Bloqueados".`)) blockOrderMutation.mutate({ id: item.id });
      return;
    }
    // Mover para "Agendado" pede a data de faturamento ("Faturar em") antes de concluir.
    if (targetStage === 'agendado') { openSchedule(item, targetStage); return; }
    moveStageMutation.mutate({ id: item.id, stage: targetStage });
  };

  const moveToStage = (item: BillingPipelineItem, stage: string) => {
    // Card na Lixeira: sair de lá = RESTAURAR (para a etapa anterior; não re-fatura),
    // independentemente do destino escolhido.
    if (item.stage === 'lixeira') { restoreMutation.mutate(item.id); return; }
    // Mover PARA a Lixeira = exclusão (soft): confirma e envia para a Lixeira, sem apagar.
    if (stage === 'lixeira') {
      if (window.confirm(`Enviar o card de ${item.customerName} para a Lixeira? Nada é apagado — dá para restaurar depois.`)) deleteMutation.mutate(item.id);
      return;
    }
    // Card da coluna 'Bloqueados' nao e item do pipeline: alterar a etapa = LIBERAR (release).
    // Para "Agendado": pede a data "Faturar em" e libera direto em Agendado (o popup de data é a confirmação).
    // Demais etapas: o pedido liberado entra em "Pedido" e dali pode ser movido normalmente.
    if (item.stage === 'bloqueado' && stage === 'agendado') { openSchedule(item, 'agendado'); return; }
    if (item.stage === 'bloqueado') {
      if (window.confirm(`Liberar o pedido de ${item.customerName} para o faturamento? Ele entrara na etapa "Pedido".`)) liberarBloqueados([item.id]);
      return;
    }
    // Mover para "Bloqueados" NAO e mudanca de stage: e BLOQUEAR (tabela blocked_orders via /block).
    if (stage === 'bloqueado') {
      if (window.confirm(`Bloquear o pedido de ${item.customerName}? Ele vai para a coluna "Bloqueados" e so sai de la por liberacao manual.`)) blockOrderMutation.mutate({ id: item.id });
      return;
    }
    // Mover para "Agendado" pede a data de faturamento ("Faturar em") antes de concluir.
    if (stage === 'agendado') { openSchedule(item, stage); return; }
    // RAIA AMORIX: sell-out nao vai para etapas fiscais/logisticas; "A Faturar" vira "Amorix";
    // "Entregue" e' a confirmacao de entrega pela Amorix.
    // RAIA AMORIX MANEJÁVEL (02/dez/2026): admin/administração INCLUEM qualquer pedido ainda não faturado
    // na raia (ele passa a ter as regras da raia: PDF, envio e entrega pela Amorix, sem NF da Honest) e
    // RETIRAM cards dela (movendo para outra etapa: o pedido volta ao fluxo normal da Honest).
    if (ehSellout(item) && String(item.stage) === 'amorix') {
      if (stage === 'entregue') { if (window.confirm(`Confirmar que a Amorix entregou o pedido de ${item.customerName}?`)) amorixEntregueMutation.mutate(item.id); return; }
      if (stage !== 'amorix') {
        const _nome = STAGES.find((s) => s.key === stage)?.label || stage;
        if (!window.confirm(`Retirar o pedido de ${item.customerName} da raia Amorix e mover para "${_nome}"?\nEle passa a seguir o fluxo normal da Honest (NF-e, estoque, entrega).`)) return;
      }
    } else if (ehSellout(item)) {
      // FATURAR PEDIDO AMORIX (04/dez/2026): pedido de cliente da Amorix pode ser faturado pela Honest.
      // Etapa fiscal/logística = exceção "Faturar pela Honest" (o servidor grava quem moveu) e segue o fluxo.
      if (stage === 'entregue') { if (window.confirm(`Confirmar que a Amorix entregou o pedido de ${item.customerName}?`)) amorixEntregueMutation.mutate(item.id); return; }
      else if (['a_faturar', 'faturado', 'impresso', 'anapolis', 'bsb', 'aguardando_rota_bsb', 'em_rota_bsb', 'outras_cidades', 'aguardando_rota', 'em_rota'].includes(stage)) {
        const _nome = STAGES.find((s) => s.key === stage)?.label || stage;
        if (!window.confirm(`Faturar pela Honest o pedido de ${item.customerName} (cliente da Amorix) e mover para "${_nome}"?\nEle segue o fluxo normal (NF-e, título, estoque) e fica marcado como "Amorix · faturar pela Honest".`)) return;
      }
    } else if (stage === 'amorix') {
      const _preFat = ['agendado', 'pedido', 'a_faturar'].includes(String(item.stage)) && !(item.invoiceNumber && String(item.invoiceNumber).trim());
      if (!_preFat) {
        toast({ title: 'Pedido já faturado', description: 'Só entram na raia Amorix pedidos ainda não faturados (Agendado, Pedido ou A Faturar, sem NF).', variant: 'destructive' });
        return;
      }
      if (!window.confirm(`Incluir o pedido de ${item.customerName} na raia Amorix?\nEle deixa de ser faturado pela Honest: vira PDF enviado à Amorix, que fatura e entrega.`)) return;
    }
    moveStageMutation.mutate({ id: item.id, stage });
  };

  // Soltar um card arrastado sobre a raia `targetStage`. Só admins/coordenação (canEdit)
  // arrastam; o backend também barra os demais. Ignora soltar na mesma raia. Toda a lógica
  // (confirmar exclusão/bloqueio, popup de agendamento) fica em moveToStage.
  const handleDropOnStage = (targetStage: string) => {
    const it = dragItem;
    setDragOverStage(null);
    setDragItem(null);
    if (!it || !canEdit) return;
    if (String(it.stage) === String(targetStage)) return;
    moveToStage(it, targetStage);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  // Registro de Vendedores (ativos ou inativos) — nome oficial tem prioridade na unificação
  const registrySellers = (usersList as any[])
    .map((u) => {
      const name = `${u.firstName || ''} ${u.lastName || ''}`.trim();
      const tokens = normName(name).split(' ').filter(Boolean);
      return { id: u.id, name, tokens };
    })
    .filter((r) => r.name && r.tokens.length);

  // Resolve o nome CANÔNICO do vendedor de um card (unifica variações: "Natalia B" = "Natália B."; "Ezequiel DF" = "Ezequiel")
  const _sellerCache = new Map<string, string>();
  const canonicalSeller = (item: any): string => {
    const key = `${item.sellerId || ''}|${item.sellerName || ''}`;
    if (_sellerCache.has(key)) return _sellerCache.get(key) as string;
    let result: string | null = null;
    // 1) por sellerId direto no registro
    if (item.sellerId) {
      const byId = registrySellers.find((r) => r.id === item.sellerId);
      if (byId) result = byId.name;
    }
    // 2) por nome (heurística de unificação)
    if (!result && item.sellerName) {
      const pt = normName(item.sellerName).split(' ').filter(Boolean);
      const m = registrySellers.find((r) => sellerMatches(r.tokens, pt));
      if (m) result = m.name;
    }
    if (!result) result = (item.sellerName || '').trim() || 'Sem vendedor';
    _sellerCache.set(key, result);
    return result;
  };

  // Opções dos filtros (apenas o que existe no pipeline)
  // Mantem SO vendedores ativos OU com pendencia em aberto (fonte: /api/sellers/active),
  // eliminando nomes-lixo (chatgpt-ai, instagram, e-mails), duplicados e inativos sem pendencia.
  const allowedSellerNames = new Set(
    (sellersList as any[]).map((s: any) => normName(String(s?.name || ''))).filter(Boolean),
  );
  const sellerOptions = Array.from(new Set((items || []).map((i: any) => canonicalSeller(i))))
    .filter((v) => allowedSellerNames.size === 0 || allowedSellerNames.has(normName(v)) || normName(v) === normName('Sem vendedor'))
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));
  const opOptions = Array.from(new Set((items || []).map((i: any) => operationCategory(i)).filter(Boolean) as string[]))
    .sort((a, b) => (CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b)))
    .map((v) => ({ value: v, label: CATEGORY_LABELS[v] || v }));
  const instanceOptions = Array.from(new Set((items || []).map((i: any) => i.omieInstanceName).filter(Boolean) as string[]))
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));

  // Entregadores presentes nos cards em rota (deliveryDriverName vem do enriquecimento do backend)
  const driverOptions = Array.from(new Set((items || []).map((i: any) => i.deliveryDriverName).filter(Boolean) as string[]))
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));

  // Cidades presentes nos cards — inclui os bloqueados (montados à parte), para o filtro
  // cobrir TODO o pipeline, não só os cards do fluxo normal.
  const cityOptions = Array.from(new Set([
    ...((items || []).map((i: any) => String(i.customerCity || '').trim()).filter(Boolean) as string[]),
    ...((blockedOrders as any[]).map((b: any) => cidadeDisplay(customerById.get(b.customerId)?.city || b.customer?.city) || '').filter(Boolean) as string[]),
  ]))
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    .map((v) => ({ value: v, label: v }));

  const toggleInSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (v: string) =>
    setter((prev) => { const n = new Set(prev); n.has(v) ? n.delete(v) : n.add(v); return n; });

  return (
    <div className="bg-gray-50 dark:bg-gray-900 flex flex-col overflow-hidden" style={{ height: 'calc(100vh - 56px)' }}>
      <div className="p-4 flex flex-col flex-1 min-h-0">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-3">
            <BackToDashboardButton />
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
              Pipeline de Faturamento
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {modeStatus?.active && (
              <Badge className="bg-green-100 text-green-800 border-green-300 animate-pulse text-xs">
                Modo Interno ATIVO
              </Badge>
            )}
            <Badge variant="outline" className="text-sm">
              {items.length} pedidos no pipeline
            </Badge>
            {isFlavio && (
              <Button
                size="sm"
                className={modeStatus?.active
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-purple-600 hover:bg-purple-700 text-white'}
                onClick={() => toggleModeMutation.mutate(!modeStatus?.active)}
                disabled={toggleModeMutation.isPending}
                data-testid="button-faturar-interno"
              >
                {toggleModeMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1" />
                ) : (
                  <Power className="h-4 w-4 mr-1" />
                )}
                {modeStatus?.active ? 'Desativar Interno' : 'Faturar Interno'}
              </Button>
            )}
            {canEdit && (
              <Link href="/delivery-routes">
                <Button
                  variant="outline"
                  size="sm"
                  className="border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100"
                  title="Abrir rotas já salvas de qualquer dia para alterar e reimprimir"
                  data-testid="button-rotas-salvas"
                >
                  <Truck className="h-4 w-4 mr-1" />
                  Rotas salvas
                </Button>
              </Link>
            )}
            {podePedidoGynServ && (
              <Button
                variant="outline"
                size="sm"
                className="border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:border-emerald-700 dark:text-emerald-300"
                onClick={() => setShowGynServ(true)}
                title="Gera o pedido de venda da GYN para a SERV com o que falta para faturar os pedidos pendentes da SERV, a CMV da indústria"
                data-testid="button-pedido-gyn-serv"
              >
                <Truck className="h-4 w-4 mr-1" />
                Pedido GYN → SERV
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => syncNowMutation.mutate()}
              disabled={syncNowMutation.isPending}
            >
              {syncNowMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-1" />
              )}
              Atualizar
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-900/20 dark:border-amber-700 dark:text-amber-300"
              onClick={() => setShowDrafts(true)}
              title={draftsData?.seeAll ? 'Rascunhos de pedido por vendedor' : 'Seus rascunhos de pedido'}
              data-testid="button-rascunhos-pipeline"
            >
              <FileText className="h-4 w-4 mr-1" />
              Rascunhos ({draftsTotal})
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full w-9 px-0 font-bold italic"
              onClick={() => setShowLegend(true)}
              title="Legenda das marcações do pipeline"
              aria-label="Legenda das marcações do pipeline"
              data-testid="button-legenda-pipeline"
            >
              i
            </Button>
          </div>
        </div>

        {/* Filtros: (1) Cliente/NF  (2) Vendedor  (3) Tipo de Operação */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-sm">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por cliente ou NF..."
              className="pl-8 h-9"
              data-testid="input-search-pipeline"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">×</button>
            )}
          </div>
          <MultiSelectFilter
            label="Vendedor"
            options={sellerOptions}
            selected={sellerFilter}
            onToggle={toggleInSet(setSellerFilter)}
            onClear={() => setSellerFilter(new Set())}
            testid="select-seller-pipeline"
          />
          <MultiSelectFilter
            label="Tipo de Operação"
            options={opOptions}
            selected={opFilter}
            onToggle={toggleInSet(setOpFilter)}
            onClear={() => setOpFilter(new Set())}
            testid="select-operation-pipeline"
          />
          <MultiSelectFilter
            label="Instância"
            options={instanceOptions}
            selected={instanceFilter}
            onToggle={toggleInSet(setInstanceFilter)}
            onClear={() => setInstanceFilter(new Set())}
            testid="select-instance-pipeline"
          />
          <MultiSelectFilter
            label="Cidade"
            options={cityOptions}
            selected={cityFilter}
            onToggle={toggleInSet(setCityFilter)}
            onClear={() => setCityFilter(new Set())}
            testid="select-city-pipeline"
          />
          <MultiSelectFilter
            label="Entregador"
            options={driverOptions}
            selected={driverFilter}
            onToggle={toggleInSet(setDriverFilter)}
            onClear={() => setDriverFilter(new Set())}
            testid="select-driver-pipeline"
          />
          {/* Filtro de datas (de/até por data de criação do pedido). Vazios = sem filtro. */}
          <div className="flex items-center gap-1 text-sm">
            <span className="text-gray-500 text-xs">De</span>
            <input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-9 px-2 border rounded-md text-sm"
              data-testid="input-date-from-pipeline"
              aria-label="Data inicial"
            />
            <span className="text-gray-500 text-xs">Até</span>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-9 px-2 border rounded-md text-sm"
              data-testid="input-date-to-pipeline"
              aria-label="Data final"
            />
          </div>
          {(sellerFilter.size > 0 || opFilter.size > 0 || instanceFilter.size > 0 || driverFilter.size > 0 || cityFilter.size > 0 || search || dateFrom || dateTo) && (
            <button
              onClick={() => { setSearch(''); setSellerFilter(new Set()); setOpFilter(new Set()); setInstanceFilter(new Set()); setDriverFilter(new Set()); setCityFilter(new Set()); setDateFrom(''); setDateTo(''); }}
              className="text-gray-400 hover:text-gray-600 text-sm"
              data-testid="clear-all-filters-pipeline"
            >Limpar filtros ×</button>
          )}
        </div>

        {/* Bulk Action Toolbar */}
        {selectedIds.size > 0 && (
          <div className="mb-3 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-700 rounded-lg px-4 py-3 flex items-center justify-between gap-3 animate-in slide-in-from-top-2">
            <div className="flex items-center gap-3">
              <CheckSquare className="h-5 w-5 text-blue-600" />
              <span className="font-semibold text-sm text-blue-800 dark:text-blue-200">
                {selectedIds.size} {selectedIds.size === 1 ? 'pedido selecionado' : 'pedidos selecionados'}
              </span>
              <Badge variant="outline" className="text-xs font-bold text-green-700 border-green-300">
                Total: {formatCurrency(selectedTotal)}
              </Badge>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {STAGES.map(s => {
                const SIcon = s.icon;
                return (
                  <Button
                    key={s.key}
                    size="sm"
                    variant="outline"
                    className="text-xs h-7"
                    onClick={() => setBatchStageTarget(s.key)}
                    disabled={batchStageMutation.isPending}
                  >
                    <SIcon className="h-3 w-3 mr-1" />
                    {s.label}
                  </Button>
                );
              })}
              <div className="w-px h-6 bg-gray-300 mx-1" />
              {priorizaveisSelecionados.length > 0 && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs h-7 border-amber-400 text-amber-700 hover:bg-amber-50"
                    onClick={() => batchPriorityMutation.mutate({ ids: priorizaveisSelecionados, isPriority: true })}
                    disabled={batchPriorityMutation.isPending}
                    title="Priorizar estas entregas na próxima roteirização"
                  >
                    <Star className="h-3 w-3 mr-1" />
                    Priorizar ({priorizaveisSelecionados.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs h-7"
                    onClick={() => batchPriorityMutation.mutate({ ids: priorizaveisSelecionados, isPriority: false })}
                    disabled={batchPriorityMutation.isPending}
                    title="Remover a prioridade destas entregas"
                  >
                    <StarOff className="h-3 w-3 mr-1" />
                    Tirar prioridade
                  </Button>
                </>
              )}
              {routableSelectedIds.length > 0 && (
                <Button
                  size="sm"
                  className="text-xs h-7 bg-purple-600 hover:bg-purple-700 text-white"
                  onClick={() => setRoutePlannerOpen(true)}
                  title="Gerar rotas de entrega com o agente de IA"
                >
                  <Truck className="h-3 w-3 mr-1" />
                  Gerar Rotas IA ({routableSelectedIds.length})
                </Button>
              )}
              {selectedFaturadoCount > 0 && (
                <Button
                  size="sm"
                  className="text-xs h-7 bg-green-600 hover:bg-green-700 text-white"
                  onClick={handlePrintDanfe}
                  disabled={isPrintingDanfe}
                >
                  {isPrintingDanfe ? (
                    <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  ) : (
                    <Printer className="h-3 w-3 mr-1" />
                  )}
                  Imprimir DANFE ({selectedFaturadoCount})
                </Button>
              )}
              {selectedItems.length > 0 && (
                <Button
                  size="sm"
                  className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white"
                  onClick={handlePrintCobrancas}
                  disabled={isPrintingCobranca}
                >
                  {isPrintingCobranca ? (
                    <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  ) : (
                    <Printer className="h-3 w-3 mr-1" />
                  )}
                  Imprimir Cobrancas ({selectedItems.length})
                </Button>
              )}
              {selectedItems.length > 0 && (
                <Button
                  size="sm"
                  className="text-xs h-7 bg-blue-600 hover:bg-blue-700 text-white"
                  onClick={handlePrintCompleto}
                  disabled={isPrintingCompleto}
                >
                  {isPrintingCompleto ? (
                    <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  ) : (
                    <Printer className="h-3 w-3 mr-1" />
                  )}
                  Imprimir Completo ({selectedItems.length})
                </Button>
              )}
              {selectedItems.length > 0 && (
                <Button
                  size="sm"
                  className="text-xs h-7 bg-teal-600 hover:bg-teal-700 text-white"
                  onClick={() => setRelatorioProdutosOpen(true)}
                  title="Soma das quantidades por produto nos pedidos selecionados"
                  data-testid="button-relatorio-produtos"
                >
                  <Package className="h-3 w-3 mr-1" />
                  Qtd. Produtos ({selectedItems.length})
                </Button>
              )}
              <Button
                size="sm"
                variant="destructive"
                className="text-xs h-7"
                onClick={() => setBatchDeleteConfirm(true)}
                disabled={batchDeleteMutation.isPending}
              >
                <Trash2 className="h-3 w-3 mr-1" />
                Remover
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-xs h-7"
                onClick={clearSelection}
              >
                <X className="h-3 w-3 mr-1" />
                Limpar
              </Button>
            </div>
          </div>
        )}

        <RelatorioProdutosSelecionados
          open={relatorioProdutosOpen}
          onOpenChange={setRelatorioProdutosOpen}
          items={selectedItems}
          stageLabel={(s) => STAGES.find((st) => st.key === s)?.label || s}
        />

        <RoutePlannerDialog
          open={routePlannerOpen}
          onOpenChange={setRoutePlannerOpen}
          orderIds={routableSelectedIds}
          onSaved={() => clearSelection()}
        />

        {/* Kanban Board */}
        <div className="flex gap-3 overflow-x-auto overflow-y-hidden pb-4 flex-1 min-h-0">
          {STAGES.map((stage) => {
            const _q = search.trim().toLowerCase();
            const stageItems = (groupedByStage[stage.key] || []).filter(i => {
              // (1) Busca por cliente (nome fantasia OU razão social), CNPJ/CPF ou NF
              const _qDigits = _q.replace(/\D/g, '');
              const matchesText = !_q
                || (i.customerName || '').toLowerCase().includes(_q)
                || ((i as any).customerAltName || '').toLowerCase().includes(_q)
                || (i.invoiceNumber || '').toLowerCase().includes(_q)
                || (_qDigits.length >= 3 && (i.customerDocument || '').replace(/\D/g, '').includes(_qDigits));
              // (2) Vendedor (nome canônico) — múltipla seleção
              const matchesSeller = sellerFilter.size === 0 || sellerFilter.has(canonicalSeller(i));
              // (3) Tipo de Operação — múltipla seleção
              const cat = operationCategory(i);
              const matchesOp = opFilter.size === 0 || (cat != null && opFilter.has(cat));
              // (4) Instância — múltipla seleção
              const matchesInstance = instanceFilter.size === 0 || (!!i.omieInstanceName && instanceFilter.has(i.omieInstanceName));
              // (4b) Entregador — múltipla seleção (só cards em rota têm deliveryDriverName;
              // com o filtro ativo, cards sem entregador ficam de fora)
              const matchesDriver = driverFilter.size === 0 || (!!i.deliveryDriverName && driverFilter.has(i.deliveryDriverName));
              // (4c) Cidade do cliente — múltipla seleção (cards sem cidade ficam de fora quando o filtro está ativo).
              const matchesCity = cityFilter.size === 0 || (!!i.customerCity && cityFilter.has(String(i.customerCity)));
              // (5) Datas de/até — por data de criação (America/Sao_Paulo). Só filtra quando preenchido.
              let matchesDate = true;
              if (dateFrom || dateTo) {
                const dISO = i.createdAt
                  ? new Date(i.createdAt).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
                  : '';
                if (!dISO) matchesDate = false;
                else {
                  if (dateFrom && dISO < dateFrom) matchesDate = false;
                  if (dateTo && dISO > dateTo) matchesDate = false;
                }
              }
              return matchesText && matchesSeller && matchesOp && matchesInstance && matchesDriver && matchesCity && matchesDate;
            });
            const stageTotal = stageItems.reduce((sum, i) => sum + (i.saleValue ? parseFloat(i.saleValue) : 0), 0);
            // Classificação por data de criação (A-Z = mais antigos primeiro / Z-A = mais recentes primeiro).
            const sortDir = stageSort[stage.key] || 'desc';
            const sortedStageItems = [...stageItems].sort((a, b) => {
              const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
              const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
              return sortDir === 'asc' ? ta - tb : tb - ta;
            });
            const limiteVisivel = cardsVisiveis[stage.key] || CARDS_POR_JANELA;
            const visibleStageItems = sortedStageItems.length > limiteVisivel ? sortedStageItems.slice(0, limiteVisivel) : sortedStageItems;
            const StageIcon = stage.icon;
            const stageIds = stageItems.map(i => i.id);
            const allStageSelected = stageIds.length > 0 && stageIds.every(id => selectedIds.has(id));
            const someStageSelected = stageIds.some(id => selectedIds.has(id));
            return (
              <div
                key={stage.key}
                className="flex-shrink-0 w-72 flex flex-col min-h-0 max-h-full"
                onDragOver={canEdit ? (e) => {
                  // Só aceita soltar em raia DIFERENTE da origem do card arrastado.
                  if (!dragItem || String(dragItem.stage) === String(stage.key)) return;
                  e.preventDefault();
                  try { e.dataTransfer.dropEffect = 'move'; } catch {}
                  if (dragOverStage !== stage.key) setDragOverStage(stage.key);
                } : undefined}
                onDragLeave={canEdit ? (e) => {
                  // Só limpa o destaque quando o mouse sai de fato da coluna (não ao passar sobre filhos).
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOverStage((cur) => (cur === stage.key ? null : cur));
                  }
                } : undefined}
                onDrop={canEdit ? (e) => { e.preventDefault(); handleDropOnStage(stage.key); } : undefined}>
                <div className={`rounded-t-lg px-3 py-2 ${stage.color} text-white flex items-center justify-between flex-shrink-0 z-20`}>
                  <div className="flex items-center gap-2">
                    {canEdit && stageItems.length > 0 && (
                      <Checkbox
                        checked={allStageSelected}
                        className="border-white data-[state=checked]:bg-white data-[state=checked]:text-gray-900 h-5 w-5"
                        onCheckedChange={() => toggleSelectAllInStage(stage.key)}
                      />
                    )}
                    <StageIcon className="h-4 w-4" />
                    <span className="font-semibold text-sm">{stage.label}</span>
                  </div>
                  <div className="flex flex-col items-end leading-tight">
                    <Badge className="bg-white/20 text-white text-xs">{stageItems.length} {stageItems.length === 1 ? 'pedido' : 'pedidos'}</Badge>
                    <span className="text-[10px] font-semibold text-white/90 mt-0.5">{formatCurrency(stageTotal)}</span>
                  </div>
                </div>
                <div className={`bg-gray-100 dark:bg-gray-800 rounded-b-lg p-2 space-y-2 flex-1 min-h-0 overflow-y-auto transition-colors ${dragOverStage === stage.key ? 'ring-2 ring-inset ring-blue-500 bg-blue-50 dark:bg-blue-950/40' : ''}`}>
                  {/* Seletor de classificação por data de criação (A-Z / Z-A) */}
                  <div className="flex items-center justify-end gap-1">
                    {(stage.key === 'entregue' || stage.key === 'lixeira') && (
                      <select
                        value={diasFinais[stage.key]}
                        onChange={(e) => setDiasFinais(prev => ({ ...prev, [stage.key]: Number(e.target.value) }))}
                        className="text-[11px] text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded px-1 py-0.5 bg-white dark:bg-gray-900"
                        title="Período mostrado nesta coluna (cards mais antigos ficam fora para a tela carregar rápido)"
                        data-testid={`dias-stage-${stage.key}`}
                      >
                        <option value={7}>7 dias</option>
                        <option value={30}>30 dias</option>
                        <option value={90}>90 dias</option>
                        <option value={365}>1 ano</option>
                        <option value={3650}>Tudo</option>
                      </select>
                    )}
                    <button
                      onClick={() => setStageSort(prev => ({ ...prev, [stage.key]: (prev[stage.key] || 'desc') === 'asc' ? 'desc' : 'asc' }))}
                      className="flex items-center gap-1 text-[11px] text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded px-1.5 py-0.5 bg-white dark:bg-gray-900 hover:bg-gray-200 dark:hover:bg-gray-700"
                      title="Classificar por data de criação"
                      data-testid={`sort-stage-${stage.key}`}
                    >
                      <Calendar className="h-3 w-3" />
                      <span>Data</span>
                      <ArrowDownUp className="h-3 w-3" />
                      <span className="font-semibold">{sortDir === 'asc' ? 'A-Z' : 'Z-A'}</span>
                    </button>
                  </div>
                  {stageItems.length === 0 && (
                    <div className="text-center text-gray-400 text-sm py-8">
                      Nenhum pedido
                    </div>
                  )}
                  {visibleStageItems.map((item) => (
                    <div
                      key={item.id}
                      draggable={canEdit}
                      onDragStart={canEdit ? (e) => {
                        // Não iniciar o arraste a partir de botões/checkbox/menus dentro do card.
                        const t = e.target as HTMLElement;
                        if (t && t.closest('button, input, a, textarea, select, [role="checkbox"], [role="menuitem"]')) {
                          e.preventDefault();
                          return;
                        }
                        setDragItem(item);
                        try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); } catch {}
                      } : undefined}
                      onDragEnd={() => { setDragItem(null); setDragOverStage(null); }}
                      className={`${canEdit ? 'cursor-grab active:cursor-grabbing' : ''} ${dragItem?.id === item.id ? 'opacity-40' : ''}`}
                    >
                    <KanbanCard
                      item={item}
                      stage={stage}
                      catalog={productCatalog as any[]}
                      selected={selectedIds.has(item.id)}
                      onToggleSelect={() => toggleSelect(item.id)}
                      onMoveForward={() => moveItem(item, 'forward')}
                      onMoveBackward={() => moveItem(item, 'backward')}
                      onViewDetail={() => setDetailItem(item)}
                      onDelete={() => stage.key === 'bloqueado'
                        ? (window.confirm(`Enviar o pedido bloqueado de ${item.customerName} para a Lixeira? Nada é apagado — dá para restaurar depois.`) && rejectBlockedMutation.mutate([item.id]))
                        : setDeleteConfirm(item.id)}
                      isFirst={stage.key === STAGES[0].key}
                      isLast={stage.key === STAGES[STAGES.length - 1].key}
                      isMoving={moveStageMutation.isPending}
                      onRetryInvoice={() => retryInvoiceMutation.mutate(item.id)}
                      isRetrying={retryingId === item.id}
                      canBlock={canBlockOrders}
                      onBlock={() => {
                        const reason = window.prompt(`Bloquear o pedido de ${item.customerName}?\n\nMotivo (opcional):`, '');
                        if (reason !== null) blockOrderMutation.mutate({ id: item.id, reason });
                      }}
                      isBlocking={blockOrderMutation.isPending}
                      canEdit={canEdit}
                      canPriority={canEdit && STAGES_PRIORIZAVEIS.has(item.stage)}
                      onTogglePriority={() => priorityMutation.mutate({ id: item.id, isPriority: !item.isPriority })}
                      blockedReason={
                        stage.key === 'bloqueado'
                          // TROCA ou AMOSTRA em Bloqueados fica em vermelho quando o MESMO cliente tem
                          // um PEDIDO DE VENDA no pipeline (qualquer status). Volta ao preto ao liberar
                          // o bloqueado (sai de Bloqueados) ou quando a venda sai do funil.
                          ? ((['troca', 'amostra'].includes(String(item.operationType)) && customersComVendaNoFunil.has(String(item.customerId || '')))
                              ? 'Cliente tem pedido de venda no pipeline — avalie/libere a troca/amostra'
                              : null)
                          // Demais cards do funil: vermelho quando o MESMO cliente tem algo em
                          // Bloqueados (inclui a VENDA quando há troca/amostra bloqueada do cliente).
                          : (STAGES_ALERTA_BLOQUEIO.has(String(item.stage)) ? (blockedCustomerReason.get(String(item.customerId || '')) || null) : null)
                      }
                      stockIssue={stockStatus[item.id] && !stockStatus[item.id].ok ? (stockStatus[item.id].details || 'Estoque em uso insuficiente') : null}
                    />
                    </div>
                  ))}
                  {sortedStageItems.length > visibleStageItems.length && (
                    <button
                      onClick={() => setCardsVisiveis(prev => ({ ...prev, [stage.key]: (prev[stage.key] || CARDS_POR_JANELA) + 100 }))}
                      className="w-full text-xs text-blue-700 dark:text-blue-300 border border-dashed border-blue-300 rounded py-1.5 bg-white dark:bg-gray-900 hover:bg-blue-50"
                      data-testid={`mostrar-mais-${stage.key}`}
                    >
                      Mostrar mais ({sortedStageItems.length - visibleStageItems.length} restantes)
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Detail Modal */}
      <Dialog open={!!detailItem} onOpenChange={() => { setDetailItem(null); setEditMode(false); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div>
                <DialogTitle className="text-lg">Detalhes do Pedido</DialogTitle>
                <DialogDescription className="mt-1">
                  {detailItem?.orderNumber ? `Pedido ${detailItem.orderNumber}` : detailItem?.salesCardId ? `Card ${detailItem.salesCardId.slice(0, 8)}` : 'Informações do pedido'}
                </DialogDescription>
              </div>
              {detailItem && (
                <div className="flex items-center gap-2">
                  <Badge className={STAGES.find(s => s.key === detailItem.stage)?.badgeColor || 'bg-gray-100'}>
                    {STAGES.find(s => s.key === detailItem.stage)?.label || detailItem.stage}
                  </Badge>
                  {/* CARTAO: gerar/mostrar o link de pagamento do pedido (25/ago/2026).
                      So aparece se o pedido ainda nao esta pago online. */}
                  {!editMode && detailItem.salesCardId && !detailItem.paidOnline && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs"
                      onClick={() => setLinkPedido({ id: detailItem.salesCardId, nome: detailItem.customerName || null, numero: detailItem.orderNumber || null })}
                      data-testid="button-payment-link"
                    >
                      💳 Link de pagamento
                    </Button>
                  )}
                  {!editMode ? (
                    (canEdit || canSellerEditItem(detailItem)) ? (
                      <Button size="sm" variant="outline" className="text-xs" onClick={startEdit} data-testid="button-edit-order">✏️ Editar</Button>
                    ) : null
                  ) : (<span className="text-xs text-blue-600 font-medium">Editando…</span>)}
                </div>
              )}
            </div>
          </DialogHeader>
          {detailItem && (
            <div className="space-y-5">
              <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-3">
                  <User className="h-4 w-4 text-gray-500" />
                  <span className="font-semibold text-sm text-gray-700 dark:text-gray-300">Cliente</span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2 sm:col-span-1">
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Nome / Razão Social</label>
                    <p className="font-semibold text-sm">{detailItem.customerName}</p>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">CPF / CNPJ</label>
                    <p className="text-sm font-mono">{detailItem.customerDocument || '-'}</p>
                  </div>
                </div>
              </div>

              {/* REDE — destinatário e local de entrega diferentes. Aparece só quando
                  o cliente do pedido está marcado como LOCAL DE ENTREGA de uma rede
                  que já tem destinatário: quem fatura precisa ver para quem a nota
                  vai sair antes de emitir. */}
              {/* Ponto de entrega sem CNPJ: os dois boxes que vao sair na nota. */}
              {detailItem.pontoEntregaNome && (
                <div className="rounded-lg p-4 border border-sky-200 bg-sky-50 dark:bg-sky-950/30">
                  <div className="flex items-center gap-2 mb-3">
                    <MapPin className="h-4 w-4 text-sky-700" />
                    <span className="font-semibold text-sm text-sky-900 dark:text-sky-200">Ponto de entrega</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[10px] uppercase tracking-wider text-sky-500 font-medium">A nota sai para</label>
                      <p className="font-semibold text-sm">{detailItem.customerName}</p>
                      <p className="text-xs font-mono text-gray-600">{detailItem.customerDocument || '-'}</p>
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[10px] uppercase tracking-wider text-sky-500 font-medium">A mercadoria desce em</label>
                      <p className="font-semibold text-sm">{detailItem.pontoEntregaNome}</p>
                      <p className="text-xs text-gray-600">
                        {[detailItem.pontoEntregaEndereco, detailItem.pontoEntregaBairro, detailItem.pontoEntregaCidade].filter(Boolean).join(', ')}
                        {detailItem.pontoEntregaUf ? `/${detailItem.pontoEntregaUf}` : ''}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-sky-800 mt-3">
                    O ponto não tem CNPJ próprio: a NF-e sai com o <b>destinatário</b> no CNPJ do cliente e o
                    endereço acima no quadro <b>LOCAL DE ENTREGA</b>.
                  </p>
                </div>
              )}

              {detailItem.redeDestinatarioNome && (
                <div className="rounded-lg p-4 border border-violet-200 bg-violet-50 dark:bg-violet-950/30">
                  <div className="flex items-center gap-2 mb-3">
                    <Network className="h-4 w-4 text-violet-700" />
                    <span className="font-semibold text-sm text-violet-900 dark:text-violet-200">
                      Rede{detailItem.redeNome ? ` · ${detailItem.redeNome}` : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[10px] uppercase tracking-wider text-violet-500 font-medium">A nota sai para</label>
                      <p className="font-semibold text-sm">{detailItem.redeDestinatarioNome}</p>
                      <p className="text-xs font-mono text-gray-600">{docBR(detailItem.redeDestinatarioDoc) || '-'}</p>
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[10px] uppercase tracking-wider text-violet-500 font-medium">A mercadoria desce em</label>
                      <p className="font-semibold text-sm">{detailItem.customerName}</p>
                      <p className="text-xs font-mono text-gray-600">{detailItem.customerDocument || '-'}</p>
                    </div>
                  </div>
                  <p className="text-xs text-violet-800 mt-3">
                    A NF-e e o boleto nascem no CNPJ do destinatário, com a condição de pagamento dele.
                    O endereço do cliente acima vai no quadro <b>LOCAL DE ENTREGA</b> da DANFE.
                  </p>
                </div>
              )}

              <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-3">
                  <DollarSign className="h-4 w-4 text-gray-500" />
                  <span className="font-semibold text-sm text-gray-700 dark:text-gray-300">Dados do Pedido</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Valor Total</label>
                    {editMode && canEdit ? (
                      <input type="number" step="0.01" value={editData?.saleValue ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, saleValue: e.target.value }))} className="w-full border rounded px-2 py-1 text-sm font-bold" />
                    ) : (<p className="font-bold text-lg text-green-700">{formatCurrency(editMode ? (editData?.saleValue ?? detailItem.saleValue) : detailItem.saleValue)}</p>)}
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Pagamento</label>
                    {editMode ? (
                      <select value={editData?.paymentMethod ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, paymentMethod: e.target.value }))} className="w-full border rounded px-2 py-1 text-sm">
                        <option value="">-</option>
                        {Object.entries(PAYMENT_LABELS).map(([k, v]) => (<option key={k} value={k}>{v}</option>))}
                      </select>
                    ) : (<p className="text-sm">{PAYMENT_LABELS[detailItem.paymentMethod || ''] || detailItem.paymentMethod || '-'}</p>)}
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Operação</label>
                    {editMode && canEdit ? (
                      <select value={editData?.operationType ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, operationType: e.target.value }))} className="w-full border rounded px-2 py-1 text-sm">
                        <option value="">-</option>
                        {Object.entries(OPERATION_LABELS).map(([k, v]) => (<option key={k} value={k}>{v}</option>))}
                      </select>
                    ) : (<p className="text-sm">{String(detailItem.operationType || '').toLowerCase() === 'troca' && detailItem.trocaDescontoBoleto
                      ? TROCA_DESCONTO_BOLETO_LABEL
                      : (OPERATION_LABELS[detailItem.operationType || ''] || detailItem.operationType || '-')}</p>)}
                  </div>
                  {/* PRAZO DO BOLETO: só aparece quando o pagamento é boleto. O admin pode alterar o
                      prazo nos pedidos BLOQUEADOS (ex.: boleto acima de 7 dias). */}
                  {((editMode ? editData?.paymentMethod : detailItem.paymentMethod) === 'boleto') && (
                    <div>
                      <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Prazo do boleto (dias)</label>
                      {editMode && canEdit && STAGES_PRAZO_BOLETO_EDITAVEL.has(String(detailItem.stage)) ? (
                        <select
                          value={editData?.boletoParcelas || (editData?.boletoDays != null ? String(editData.boletoDays) : '')}
                          onChange={(e) => {
                            const v = e.target.value;
                            setEditData((d: any) => v.includes('/')
                              ? { ...d, boletoParcelas: v, boletoDays: parseInt(v.split('/')[0], 10) }
                              : { ...d, boletoParcelas: null, boletoDays: v });
                          }}
                          className="w-full border rounded px-2 py-1 text-sm"
                          title="Prazo do boleto. 21/28 e 28/35 = uma NF com 2 boletos, metade do valor em cada prazo."
                          data-testid="select-boleto-days"
                        >
                          <option value="">-</option>
                          {Array.from(new Set([...PRAZOS_BOLETO_UNICOS, ...(editData?.boletoDays && !editData?.boletoParcelas ? [Number(editData.boletoDays)] : [])]))
                            .sort((a, b) => a - b)
                            .map((d) => (<option key={d} value={String(d)}>{d} dias</option>))}
                          {PRAZOS_BOLETO_PARCELADOS.map((p) => (<option key={p} value={p}>{p} dias (2 boletos)</option>))}
                        </select>
                      ) : (<p className="text-sm">{detailItem.boletoParcelas
                        ? `${detailItem.boletoParcelas} dias (2 boletos)`
                        : (detailItem.boletoDays ? `${detailItem.boletoDays} dias` : '-')}</p>)}
                    </div>
                  )}
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Instância</label>
                    {editMode && (canEditInstance || (canEdit && STAGES_INSTANCIA_EDITAVEL.has(String(detailItem.stage)))) ? (
                      <select
                        value={editData?.omieInstanceId ?? ''}
                        onChange={(e) => {
                          const inst = (omieInstancesList as any[]).find((x: any) => x.id === e.target.value);
                          setEditData((d: any) => ({ ...d, omieInstanceId: e.target.value, omieInstanceName: inst ? (inst.displayName || inst.name) : '' }));
                        }}
                        className="w-full border rounded px-2 py-1 text-sm"
                        title="Empresa emissora da NF-e e da cobrança deste pedido (GYN, BSB, IND, SERV)."
                        data-testid="select-instance-order"
                      >
                        <option value="">Não definida</option>
                        {(omieInstancesList as any[]).filter((i: any) => i.isActive !== false).map((i: any) => (
                          <option key={i.id} value={i.id}>{i.displayName || i.name}</option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-sm">
                        <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold ${instanceBadgeClass(detailItem.omieInstanceName)}`}>
                          {detailItem.omieInstanceName || 'Não definida'}
                        </span>
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Vendedor</label>
                    {/* VENDEDOR = DONO DA CARTEIRA do cliente (do cadastro). Sempre visível, não editável aqui. */}
                    <p className="text-sm">{resolveCarteiraSeller(detailItem) || '-'}</p>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Pedido feito por</label>
                    {/* PEDIDO FEITO POR = quem IMPLANTOU o pedido (vendedor/telemarketing do item). Editável por gestores. */}
                    {editMode && canEditSeller ? (
                      <select value={editData?.sellerId ?? ''} onChange={(e) => { const u = (sellersList as any[]).find((x) => x.id === e.target.value); setEditData((d: any) => ({ ...d, sellerId: e.target.value, sellerName: u ? u.name : d.sellerName })); }} className="w-full border rounded px-2 py-1 text-sm">
                        <option value="">{editData?.sellerName || '-'}</option>
                        {(sellersList as any[]).map((u) => (<option key={u.id} value={u.id}>{u.name}</option>))}
                      </select>
                    ) : (<p className="text-sm">{detailItem.sellerName || '-'}</p>)}
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Faturar em</label>
                    {editMode ? (
                      <input type="date" min={amanhaISObr} value={editData?.scheduledBillingDate ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, scheduledBillingDate: e.target.value }))} className="w-full border rounded px-2 py-1 text-sm" data-testid="input-faturar-em" />
                    ) : (<p className="text-sm">{detailItem.scheduledBillingDate ? new Date(detailItem.scheduledBillingDate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-'}</p>)}
                  </div>
                  {(detailItem.invoiceNumber || (editMode && canEdit)) && (
                    <div>
                      <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Nota Fiscal</label>
                      {editMode && canEdit ? (
                        <input value={editData?.invoiceNumber ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, invoiceNumber: e.target.value }))} className="w-full border rounded px-2 py-1 text-sm font-mono" />
                      ) : (<p className="text-sm font-mono font-semibold text-orange-700">{detailItem.invoiceNumber}</p>)}
                    </div>
                  )}
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Criado por</label>
                    <p className="text-sm">{detailItem.createdBy || '-'}</p>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Data de Criação</label>
                    <p className="text-sm">{formatDate(detailItem.createdAt)}</p>
                  </div>
                  {/* QTD TOTAL + PESO TOTAL (kg): somatório dos itens do pedido. Peso = Σ(qtd × peso
                      bruto por unidade do cadastro), em kg. Itens sem peso cadastrado não entram no
                      total (marcado com "*parcial"). */}
                  {(() => {
                    const prods = Array.isArray(detailItem.products) ? detailItem.products : [];
                    let qtd = 0, pesoG = 0, semPeso = 0;
                    for (const p of prods as any[]) {
                      const q = parseFloat(String(p?.quantity ?? 0)) || 0;
                      qtd += q;
                      const cat = (productCatalog as any[]).find((c: any) => String(c.id) === String(p?.id))
                        || (productCatalog as any[]).find((c: any) => String(c.name || '').trim().toLowerCase() === String(p?.name || '').trim().toLowerCase());
                      const pb = cat ? (parseFloat(String((cat as any).pesoBrutoG ?? 0)) || 0) : 0;
                      if (pb > 0) pesoG += q * pb; else if (q > 0) semPeso += 1;
                    }
                    const pesoKg = pesoG / 1000;
                    return (
                      <>
                        <div>
                          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Qtd total de itens</label>
                          <p className="text-sm font-semibold">{qtd.toLocaleString('pt-BR')}</p>
                        </div>
                        <div>
                          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Peso total</label>
                          <p className="text-sm font-semibold">
                            {pesoKg > 0 ? `${pesoKg.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg` : '—'}
                            {semPeso > 0 ? <span className="ml-1 text-[10px] font-normal text-gray-400" title="Há itens sem peso cadastrado — total parcial">*parcial</span> : null}
                          </p>
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* DESCONTO EXTRA NO BOLETO: só a cobrança, soma com o % do cadastro, registra quem lançou. */}
              <DescontoBoletoBox itemId={detailItem.id} canEdit={canEdit} operationType={detailItem.operationType} />

              {((detailItem.products && detailItem.products.length > 0) || editMode) && (
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Package className="h-4 w-4 text-gray-500" />
                    <span className="font-semibold text-sm text-gray-700 dark:text-gray-300">Produtos ({detailItem.products.length})</span>
                  </div>
                  <div className="border rounded-lg overflow-hidden">
                    <table className="w-full text-xs">
                      <thead className="bg-gray-100 dark:bg-gray-700">
                        <tr>
                          <th className="text-left p-2.5 font-semibold">#</th>
                          <th className="text-left p-2.5 font-semibold">Produto</th>
                          <th className="text-right p-2.5 font-semibold">Qtd</th>
                          <th className="text-right p-2.5 font-semibold">Vlr Unit.</th>
                          <th className="text-right p-2.5 font-semibold">Vlr Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {editMode ? (editData?.products || []).map((p: any, i: number) => (
                          <tr key={i} className="border-t">
                            <td className="p-1.5 text-gray-400">{i + 1}</td>
                            <td className="p-1.5"><input disabled={!canEdit} value={p.name || ''} onChange={(e) => setEditData((d: any) => { const pr = [...d.products]; pr[i] = { ...pr[i], name: e.target.value }; const _sv = pr.reduce((t: number, x: any) => t + (parseFloat(x.totalPrice) || 0), 0); return { ...d, products: pr, saleValue: _sv.toFixed(2) }; })} className="w-full border rounded px-1 py-0.5 text-xs" /></td>
                            <td className="text-right p-1.5"><input type="number" step="0.001" value={p.quantity ?? ''} onChange={(e) => setEditData((d: any) => { const pr = [...d.products]; const q = parseFloat(e.target.value) || 0; pr[i] = { ...pr[i], quantity: q, totalPrice: q * (parseFloat(pr[i].unitPrice) || 0) }; const _sv = pr.reduce((t: number, x: any) => t + (parseFloat(x.totalPrice) || 0), 0); return { ...d, products: pr, saleValue: _sv.toFixed(2) }; })} className="w-16 border rounded px-1 py-0.5 text-xs text-right" /></td>
                            <td className="text-right p-1.5"><input type="number" step="0.01" disabled={!canEdit} value={p.unitPrice ?? ''} onChange={(e) => setEditData((d: any) => { const pr = [...d.products]; const u = parseFloat(e.target.value) || 0; pr[i] = { ...pr[i], unitPrice: u, totalPrice: (parseFloat(pr[i].quantity) || 0) * u }; const _sv = pr.reduce((t: number, x: any) => t + (parseFloat(x.totalPrice) || 0), 0); return { ...d, products: pr, saleValue: _sv.toFixed(2) }; })} className="w-20 border rounded px-1 py-0.5 text-xs text-right" /></td>
                            <td className="text-right p-1.5 font-semibold whitespace-nowrap">{formatCurrency(p.totalPrice)} <button onClick={() => setEditData((d: any) => { const pr = d.products.filter((_: any, x: number) => x !== i); const _sv = pr.reduce((t: number, x: any) => t + (parseFloat(x.totalPrice) || 0), 0); return { ...d, products: pr, saleValue: _sv.toFixed(2) }; })} className="text-red-500 ml-1">✕</button></td>
                          </tr>
                        )) : detailItem.products?.map((p, i) => (
                          <tr key={i} className="border-t hover:bg-gray-50 dark:hover:bg-gray-800">
                            <td className="p-2.5 text-gray-400">{i + 1}</td>
                            <td className="p-2.5 font-medium">{p.name}</td>
                            <td className="text-right p-2.5">{p.quantity}</td>
                            <td className="text-right p-2.5">{formatCurrency(p.unitPrice)}</td>
                            <td className="text-right p-2.5 font-semibold">{formatCurrency(p.totalPrice)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-gray-50 dark:bg-gray-700">
                        <tr className="border-t-2">
                          <td colSpan={4} className="p-2.5 text-right font-bold">Total:</td>
                          <td className="text-right p-2.5 font-bold text-green-700">{formatCurrency(editMode ? editData?.saleValue : detailItem.saleValue)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {editMode && (
                    <div className="mt-2 relative">
                      <input
                        value={prodSearch}
                        onChange={(e) => setProdSearch(e.target.value)}
                        placeholder="🔍 Buscar produto para adicionar ao pedido…"
                        className="w-full border rounded px-2 py-1.5 text-xs"
                        data-testid="input-add-product-search"
                      />
                      {prodSearch.trim() && (
                        <div className="absolute z-20 left-0 right-0 border rounded mt-1 max-h-48 overflow-auto bg-white dark:bg-gray-800 shadow-lg">
                          {(productCatalog as any[])
                            .filter((pc: any) => (pc.name || '').toLowerCase().includes(prodSearch.toLowerCase()) && !(editData?.products || []).some((ep: any) => ep.id && ep.id === pc.id))
                            .slice(0, 25)
                            .map((pc: any) => {
                              const up = parseFloat(pc.price ?? pc.unitPrice ?? '0') || 0;
                              return (
                                <button
                                  key={pc.id}
                                  type="button"
                                  onClick={() => {
                                    setEditData((d: any) => {
                                      const pr = [...(d.products || []), { id: pc.id, name: pc.name, quantity: 1, unitPrice: up, totalPrice: up }];
                                      const _sv = pr.reduce((t: number, x: any) => t + (parseFloat(x.totalPrice) || 0), 0);
                                      return { ...d, products: pr, saleValue: _sv.toFixed(2) };
                                    });
                                    setProdSearch('');
                                  }}
                                  className="w-full text-left px-2 py-1.5 text-xs hover:bg-blue-50 dark:hover:bg-gray-700 flex justify-between items-center gap-2 border-b last:border-b-0"
                                >
                                  <span className="truncate">{pc.name}</span>
                                  <span className="text-gray-500 whitespace-nowrap">{formatCurrency(up)}</span>
                                </button>
                              );
                            })}
                          {(productCatalog as any[]).filter((pc: any) => (pc.name || '').toLowerCase().includes(prodSearch.toLowerCase()) && !(editData?.products || []).some((ep: any) => ep.id && ep.id === pc.id)).length === 0 && (
                            <div className="px-2 py-1.5 text-xs text-gray-400">Nenhum produto encontrado.</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {(detailItem.notes || (editMode && (canEdit || canSellerEditItem(detailItem)))) && (
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-1 block">Observações</label>
                  {editMode && (canEdit || canSellerEditItem(detailItem)) ? (
                    <VoiceWrap><textarea value={editData?.notes ?? ''} onChange={(e) => setEditData((d: any) => ({ ...d, notes: e.target.value }))} rows={2} className="pr-10 w-full border rounded px-2 py-1 text-sm" /></VoiceWrap>
                  ) : (
                    <div className="text-sm bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 p-3 rounded-lg">
                      <p className="whitespace-pre-line">{detailItem.notes}</p>
                      {String(detailItem.operationType || '').toLowerCase() === 'troca' && detailItem.salesCardId && (
                        <TrocaRecorrenciaPedido salesCardId={detailItem.salesCardId} />
                      )}
                    </div>
                  )}
                </div>
              )}

              {(() => {
                const fotos = (detailItem.trocaPhotoUrls && detailItem.trocaPhotoUrls.length > 0)
                  ? detailItem.trocaPhotoUrls
                  : (detailItem.trocaPhotoUrl ? [detailItem.trocaPhotoUrl] : []);
                if (fotos.length === 0) return null;
                return (
                  <div>
                    <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-1 block">
                      {fotos.length === 1 ? 'Foto da troca' : `Fotos da troca (${fotos.length})`}
                    </label>
                    <div className={fotos.length === 1 ? '' : 'grid grid-cols-3 gap-2'}>
                      {fotos.map((url, i) => (
                        <a key={i} href={url} target="_blank" rel="noopener noreferrer" title="Abrir em tamanho real">
                          <img
                            src={url}
                            alt={`Foto ${i + 1} dos produtos da troca`}
                            className={`w-full rounded-lg border bg-white cursor-zoom-in ${fotos.length === 1 ? 'max-h-72 object-contain' : 'h-28 object-cover'}`}
                            data-testid={`img-pipeline-troca-photo-${i}`}
                          />
                        </a>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(String(detailItem.stage)) && Array.isArray(cardNotes) && cardNotes.length > 0 && (
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-1 block">Registros internos (ficam só no card — não vão para a NF)</label>
                  <div className="space-y-1.5">
                    {cardNotes.map((n, i) => (
                      <p key={i} className="text-sm bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-2.5 rounded-lg whitespace-pre-line">{n}</p>
                    ))}
                  </div>
                </div>
              )}

              {['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(String(detailItem.stage)) && (canEdit || canSellerEditItem(detailItem)) && (
                <AddNoteBox
                  pending={addNoteMutation.isPending}
                  onAdd={async (text) => { if (detailItem) await addNoteMutation.mutateAsync({ id: detailItem.id, text }); }}
                />
              )}

              {detailItem.stageHistory && detailItem.stageHistory.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Clock className="h-4 w-4 text-gray-500" />
                    <span className="font-semibold text-sm text-gray-700 dark:text-gray-300">Histórico de Etapas</span>
                  </div>
                  <div className="space-y-1.5">
                    {detailItem.stageHistory.map((h, i) => {
                      const stageInfo = STAGES.find(s => s.key === h.stage);
                      const evt = HISTORY_EVENT_LABELS[h.stage as string];
                      return (
                        <div key={i} className="text-xs bg-gray-50 dark:bg-gray-800 p-2.5 rounded-lg">
                          <div className="flex items-center justify-between">
                            <Badge className={stageInfo?.badgeColor || evt?.badgeColor || 'bg-gray-100'}>{stageInfo?.label || evt?.label || h.stage}</Badge>
                            <span className="text-gray-500">{h.changedBy} - {formatDate(h.changedAt)}</span>
                          </div>
                          {(h as any).detalhe && (
                            <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-300">Campos: {(h as any).detalhe}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {editMode && (
                <div className="border-t pt-4 flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setEditMode(false)}>Cancelar</Button>
                  <Button size="sm" onClick={saveEdit} disabled={updateItemMutation.isPending || updateBlockedMutation.isPending} className="bg-green-600 hover:bg-green-700 text-white" data-testid="button-save-order">{(updateItemMutation.isPending || updateBlockedMutation.isPending) ? 'Salvando…' : 'Salvar alterações'}</Button>
                </div>
              )}
              {!editMode && (
              <div className="border-t pt-4 space-y-4">
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-2 block">Ações</label>
                  <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300"
                    onClick={() => detailItem && duplicateMutation.mutate(detailItem.id)}
                    disabled={duplicateMutation.isPending}
                    data-testid="button-duplicate-order"
                  >
                    {duplicateMutation.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Copy className="h-3 w-3 mr-1" />}
                    Duplicar Pedido
                  </Button>
                  {detailItem.amorixSellout && canEdit && (
                    <>
                      {ehSellout(detailItem) ? (
                        <>
                          <Button size="sm" variant="outline" className="text-xs border-indigo-300 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:text-indigo-300" asChild data-testid="button-amorix-pdf">
                            <a href={`/api/billing-pipeline/${detailItem.id}/amorix/pdf`} target="_blank" rel="noreferrer"><FileText className="h-3 w-3 mr-1" />PDF para a Amorix</a>
                          </Button>
                          {!['entregue', 'lixeira'].includes(String(detailItem.stage)) && (
                            <Button size="sm" className="text-xs bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => amorixEnviarMutation.mutate(detailItem.id)} disabled={amorixEnviarMutation.isPending} data-testid="button-amorix-enviar">
                              {amorixEnviarMutation.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Package className="h-3 w-3 mr-1" />}
                              {detailItem.amorixEnviadoEm ? 'Reenviar à Amorix' : 'Enviar à Amorix (WhatsApp)'}
                            </Button>
                          )}
                          {String(detailItem.stage) === 'amorix' && (
                            <Button size="sm" variant="outline" className="text-xs border-green-400 text-green-700 hover:bg-green-50" onClick={() => window.confirm(`Confirmar que a Amorix entregou o pedido de ${detailItem.customerName}?`) && amorixEntregueMutation.mutate(detailItem.id)} disabled={amorixEntregueMutation.isPending} data-testid="button-amorix-entregue">
                              <CheckCircle2 className="h-3 w-3 mr-1" />Entregue pela Amorix
                            </Button>
                          )}
                          {['pedido', 'agendado', 'amorix'].includes(String(detailItem.stage)) && (
                            <Button size="sm" variant="outline" className="text-xs border-amber-400 text-amber-700 hover:bg-amber-50" onClick={() => window.confirm(`Exceção: faturar pela Honest o pedido de ${detailItem.customerName}? Ele passa a seguir o fluxo normal (NF-e, título, estoque).`) && amorixFaturarHonestMutation.mutate(detailItem.id)} disabled={amorixFaturarHonestMutation.isPending} data-testid="button-amorix-faturar-honest">
                              Faturar pela Honest (exceção)
                            </Button>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center text-[11px] px-2 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200">Exceção: faturar pela Honest ({detailItem.faturarHonestPor})</span>
                      )}
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                    onClick={() => handleGerarPdfPedido(detailItem)}
                    title="Baixar o PDF deste pedido com os itens, cliente e forma de pagamento"
                    data-testid="button-pdf-order"
                  >
                    <FileText className="h-3 w-3 mr-1" />
                    Gerar PDF
                  </Button>
                  {String(detailItem.operationType || '').toLowerCase() === 'troca'
                    && ['bloqueado', 'agendado', 'pedido', 'a_faturar'].includes(String(detailItem.stage || ''))
                    && canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs border-red-400 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300"
                      onClick={() => {
                        if (!detailItem) return;
                        const motivo = window.prompt(`Recusar a troca de ${detailItem.customerName}?\nO card vai para a Lixeira e o vendedor recebe o motivo no WhatsApp.\n\nMotivo da recusa:`, '');
                        if (motivo === null) return;
                        if (motivo.trim().length < 3) { toast({ title: 'Motivo obrigatório', description: 'Escreva o motivo da recusa.', variant: 'destructive' }); return; }
                        recusarTrocaMutation.mutate({ id: detailItem.id, motivo: motivo.trim() });
                      }}
                      disabled={recusarTrocaMutation.isPending}
                      data-testid="button-recusar-troca"
                    >
                      {recusarTrocaMutation.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <XCircle className="h-3 w-3 mr-1" />}
                      Recusar troca
                    </Button>
                  )}
                  </div>
                </div>
                <div>
                <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-2 block">Mover para etapa</label>
                <div className="flex flex-wrap gap-1.5">
                  {STAGES.filter(s => s.key !== detailItem.stage).map(s => {
                    const SIcon = s.icon;
                    return (
                      <Button
                        key={s.key}
                        size="sm"
                        variant="outline"
                        className="text-xs"
                        onClick={() => {
                          moveToStage(detailItem, s.key);
                          setDetailItem(null);
                        }}
                        disabled={moveStageMutation.isPending}
                      >
                        <SIcon className="h-3 w-3 mr-1" />
                        {s.label}
                      </Button>
                    );
                  })}
                </div>
                </div>
              </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* PAINEL DE RASCUNHOS por vendedor (botão "Rascunhos (N)" no cabeçalho) */}
      <Dialog open={showDrafts} onOpenChange={setShowDrafts}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-amber-600" />
              Rascunhos de pedido ({draftsTotal})
            </DialogTitle>
            <DialogDescription>
              {draftsData?.seeAll
                ? 'Pedidos salvos como rascunho, agrupados por vendedor. Ainda não enviados ao pipeline.'
                : 'Seus pedidos salvos como rascunho, ainda não enviados ao pipeline.'}
            </DialogDescription>
          </DialogHeader>

          {draftsBySeller.length === 0 ? (
            <p className="text-sm text-gray-500 py-6 text-center">Nenhum rascunho no momento.</p>
          ) : (
            <div className="space-y-4">
              {draftsBySeller.map(({ seller, items }) => (
                <div key={seller} className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-gray-800/60">
                    <span className="font-semibold text-sm flex items-center gap-1.5">
                      <User className="h-3.5 w-3.5 text-gray-400" />
                      {seller}
                    </span>
                    <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:text-amber-300">
                      {items.length} rascunho{items.length > 1 ? 's' : ''}
                    </Badge>
                  </div>
                  <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                    {items.map((d: any) => (
                      <li key={d.id} className="flex items-center justify-between px-3 py-2 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium truncate">{d.customerName}</p>
                          <p className="text-xs text-gray-500 capitalize">{d.operationType || 'venda'}</p>
                        </div>
                        <span className="text-sm font-medium text-green-600 whitespace-nowrap ml-2">
                          {d.saleValue != null
                            ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(parseFloat(d.saleValue) || 0)
                            : '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          <DialogFooter className="mt-2">
            <Button
              className="w-full bg-honest-blue hover:bg-blue-700"
              onClick={irParaCartoes}
              data-testid="button-ir-cartoes-rascunhos"
            >
              <ArrowRightCircle className="h-4 w-4 mr-2" />
              Abrir na tela de Cartões
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      {/* LEGENDA das marcações visuais do pipeline (botão "i" no cabeçalho) */}
      <Dialog open={showLegend} onOpenChange={setShowLegend}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Legenda — marcações do pipeline</DialogTitle>
            <DialogDescription>O que cada cor, selo e destaque significa nos cards.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <div>
              <p className="font-semibold mb-1">Fundo e borda do card</p>
              <ul className="space-y-1">
                <li className="flex items-start gap-2"><span className="mt-0.5 inline-block w-4 h-4 rounded bg-red-50 border border-red-300 flex-shrink-0"></span><span><b>Vermelho</b> — pedido bloqueado ou NF cancelada/devolvida.</span></li>
                <li className="flex items-start gap-2"><span className="mt-0.5 inline-block w-4 h-4 rounded bg-orange-50 border border-orange-300 flex-shrink-0"></span><span><b>Laranja</b> — erro de faturamento (NF rejeitada/negada ou com erro).</span></li>
                <li className="flex items-start gap-2"><span className="mt-0.5 inline-block w-4 h-4 rounded bg-green-50 border border-green-300 flex-shrink-0"></span><span><b>Verde</b> — faturado com NF autorizada.</span></li>
                <li className="flex items-start gap-2"><span className="mt-0.5 inline-block w-4 h-4 rounded ring-2 ring-amber-400 flex-shrink-0"></span><span><b>Anel âmbar</b> — pedido prioritário na roteirização. <b>Anel azul</b> — card selecionado.</span></li>
                <li className="text-xs text-gray-600 dark:text-gray-300">A <b>borda esquerda</b> do card usa a cor da etapa (raia) em que ele está.</li>
              </ul>
            </div>
            <div>
              <p className="font-semibold mb-1">Nome do cliente em <span className="text-red-600">vermelho</span></p>
              <p className="text-xs text-gray-600 dark:text-gray-300">O cliente tem um card em <b>Bloqueados</b> e, ao mesmo tempo, um card em outra etapa do funil. Passe o cursor sobre o nome para ver o motivo do bloqueio. Resolvido o bloqueio, o nome volta ao preto.</p>
              <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">Também vale o inverso: uma <b>Troca ou Amostra em Bloqueados</b> fica em vermelho quando o mesmo cliente tem um <b>pedido de venda no pipeline</b> (em qualquer status) — e o card dessa venda também fica vermelho. Os dois voltam ao preto quando o pedido bloqueado é liberado.</p>
            </div>
            <div>
              <p className="font-semibold mb-1">Atraso na entrega (de Faturado até a entrega)</p>
              <p className="text-xs text-gray-600 dark:text-gray-300 mb-1">Mostra a data de faturamento e os dias úteis parado sem entregar:</p>
              <div className="flex flex-wrap gap-1">
                <Badge variant="outline" className="text-[10px] border-green-400 text-green-800 bg-green-50">no prazo (0–1)</Badge>
                <Badge variant="outline" className="text-[10px] border-yellow-400 text-yellow-800 bg-yellow-50">atenção (2)</Badge>
                <Badge variant="outline" className="text-[10px] border-red-400 text-red-800 bg-red-50">atrasado (3)</Badge>
                <Badge variant="outline" className="text-[10px] border-purple-500 text-purple-800 bg-purple-100">crítico (+3)</Badge>
              </div>
            </div>
            <div>
              <p className="font-semibold mb-1">Selos do card</p>
              <div className="flex flex-wrap gap-1 mb-1">
                <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-700 bg-amber-50 font-semibold">PRIORIDADE</Badge>
                <Badge variant="outline" className="text-[10px] border-orange-300 text-orange-700 bg-orange-50">HOTSITE</Badge>
                <Badge variant="outline" className="text-[10px] border-purple-300 text-purple-700 bg-purple-100 font-semibold">INSTAGRAM</Badge>
                <Badge className="text-[10px] bg-emerald-600 text-white border-emerald-700 font-semibold">BALCÃO</Badge>
                <Badge variant="outline" className="text-[10px] border-red-400 text-red-700 bg-red-100 font-semibold">Pago</Badge>
                <Badge variant="outline" className="text-[10px] border-red-300 text-red-700 bg-red-50 font-semibold">Não pago</Badge>
                <Badge variant="outline" className="text-[10px] border-cyan-300 text-cyan-800 bg-cyan-50 font-semibold">Faturar em DD/MM</Badge>
              </div>
              <ul className="space-y-0.5 text-xs text-gray-600 dark:text-gray-300">
                <li><b>PRIORIDADE</b> (estrela âmbar): entra primeiro na roteirização.</li>
                <li><b>HOTSITE / INSTAGRAM / BALCÃO</b>: canal de origem (loja online / Direct-IA / venda presencial na maquininha).</li>
                <li><b>Pago / Não pago</b>: situação do pagamento online.</li>
                <li><b>Faturar em</b>: data programada de faturamento (âmbar “definir” = agendado sem data).</li>
              </ul>
            </div>
            <div>
              <p className="font-semibold mb-1">Tipo de operação</p>
              <p className="text-xs text-gray-600 dark:text-gray-300">Venda, Troca, Amostra, Bonificação ou Reposição — cada tipo tem sua cor. Trocas e amostras passam por Bloqueados (aprovação manual).</p>
            </div>
            <div>
              <p className="font-semibold mb-1">Instância emissora da NF</p>
              <div className="flex flex-wrap gap-1">
                <Badge variant="secondary" className="text-[10px] bg-green-700 text-green-100 border-green-700">BSB</Badge>
                <Badge variant="secondary" className="text-[10px] bg-blue-700 text-blue-100 border-blue-700">GYN</Badge>
                <Badge variant="secondary" className="text-[10px] bg-yellow-700 text-yellow-100 border-yellow-700">SERV</Badge>
                <Badge variant="secondary" className="text-[10px] bg-purple-700 text-purple-100 border-purple-700">IND</Badge>
              </div>
            </div>
            <div>
              <p className="font-semibold mb-1">Outros</p>
              <ul className="space-y-1 text-xs text-gray-600 dark:text-gray-300">
                <li className="flex items-center gap-2"><Badge variant="outline" className="text-[10px] border-green-300 text-green-700 bg-green-50">NF 000000</Badge><span>número da nota fiscal emitida.</span></li>
                <li className="flex items-center gap-2"><Badge variant="outline" className="text-[10px] border-sky-300 text-sky-800 bg-sky-50">Ponto de entrega</Badge><span>mesma NF, endereço de descarga diferente.</span></li>
                <li><b>Estrela</b> no canto do card: marca/desmarca prioridade de roteirização.</li>
                <li>Forma de pagamento: Boleto, À Vista, PIX, Cartão, Dinheiro.</li>
                <li>Ordenação de cada raia (A-Z / Z-A): por data de criação. Padrão <b>Z-A</b> (mais recentes primeiro).</li>
              </ul>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteConfirm} onOpenChange={() => setDeleteConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirmar Exclusao</DialogTitle>
            <DialogDescription>
              Tem certeza que deseja remover este pedido do pipeline de faturamento?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirm(null)}>Cancelar</Button>
            <Button
              variant="destructive"
              onClick={() => deleteConfirm && deleteMutation.mutate(deleteConfirm)}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Trash2 className="h-4 w-4 mr-1" />}
              Remover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Agendar faturamento ("Faturar em") ao mover para a etapa Agendado */}
      <Dialog open={!!scheduleTarget} onOpenChange={(o) => { if (!o) closeSchedule(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Agendar faturamento</DialogTitle>
            <DialogDescription>
              Escolha a data em que o pedido de <strong>{scheduleTarget?.item.customerName}</strong> deve ser faturado.
              A data aparece no card e no detalhe, e o pedido volta sozinho para "Pedido" nesse dia.
              {String(scheduleTarget?.item.stage) === 'bloqueado' && (
                <span className="block mt-2 text-amber-700">Este pedido está em <strong>Bloqueados</strong>: ao agendar, ele é <strong>liberado</strong> e vai para "Agendado".</span>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <label className="text-[11px] uppercase tracking-wider text-gray-500 font-medium">Faturar em</label>
            <Input type="date" min={amanhaISObr} value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)} className="mt-1" data-testid="input-agendar-faturar-em" />
            <p className="text-[11px] text-gray-500 mt-1">A data deve ser futura (a partir de amanhã). Para faturar hoje, mantenha o pedido na etapa "Pedido".</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeSchedule}>Cancelar</Button>
            <Button onClick={confirmSchedule} disabled={moveStageMutation.isPending || releaseBlockedMutation.isPending || !scheduleDate || scheduleDate < amanhaISObr} className="bg-cyan-600 hover:bg-cyan-700 text-white" data-testid="button-confirmar-agendamento">
              {moveStageMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Clock className="h-4 w-4 mr-1" />}
              Agendar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Batch Stage Confirm */}
      <Dialog open={!!batchStageTarget} onOpenChange={() => setBatchStageTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mover em Lote</DialogTitle>
            <DialogDescription>
              Mover {selectedIds.size} {selectedIds.size === 1 ? 'pedido' : 'pedidos'} para{' '}
              <strong>{STAGES.find(s => s.key === batchStageTarget)?.label}</strong>?
            </DialogDescription>
          </DialogHeader>
          {(() => {
            const blockedSet = new Set((blockedOrders as any[]).map((b: any) => b.id));
            const blockedCount = Array.from(selectedIds).filter(id => blockedSet.has(id)).length;
            return blockedCount > 0 ? (
              <div className="text-xs text-amber-700 bg-amber-50 dark:bg-amber-950 dark:text-amber-300 rounded px-2 py-1.5">
                {blockedCount} {blockedCount === 1 ? 'pedido bloqueado será LIBERADO' : 'pedidos bloqueados serão LIBERADOS'} para o faturamento (entram na etapa "Pedido"), não movidos para a etapa selecionada.
              </div>
            ) : null;
          })()}
          <div className="text-sm text-gray-600 dark:text-gray-400 space-y-1 max-h-40 overflow-y-auto">
            {selectedItems.map(item => (
              <div key={item.id} className="flex items-center justify-between py-1 border-b last:border-0">
                <span className="truncate flex-1">{item.customerName}</span>
                <span className="text-green-700 font-semibold ml-2">{formatCurrency(item.saleValue)}</span>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchStageTarget(null)}>Cancelar</Button>
            <Button
              onClick={() => {
                if (!batchStageTarget) return;
                // Cards da coluna "Bloqueados" carregam o id de blocked_orders (NAO existe em
                // billing_pipeline). Mover em lote precisa separar: bloqueados => LIBERAR (release),
                // demais => mudanca de etapa normal. Sem isso o batch/stage devolvia "Item nao encontrado".
                const blockedSet = new Set((blockedOrders as any[]).map((b: any) => b.id));
                const allIds = Array.from(selectedIds);
                const blockedIds = allIds.filter(id => blockedSet.has(id));
                const pipelineIds = allIds.filter(id => !blockedSet.has(id));
                if (blockedIds.length) liberarBloqueados(blockedIds);
                if (pipelineIds.length) {
                  batchStageMutation.mutate({ ids: pipelineIds, stage: batchStageTarget });
                } else {
                  setBatchStageTarget(null);
                  setSelectedIds(new Set());
                }
              }}
              disabled={batchStageMutation.isPending || releaseBlockedMutation.isPending}
            >
              {(batchStageMutation.isPending || releaseBlockedMutation.isPending) ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <ArrowRightCircle className="h-4 w-4 mr-1" />}
              Mover {selectedIds.size} pedidos
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Batch Delete Confirm */}
      <Dialog open={batchDeleteConfirm} onOpenChange={() => setBatchDeleteConfirm(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remover em Lote</DialogTitle>
            <DialogDescription>
              Tem certeza que deseja remover {selectedIds.size} {selectedIds.size === 1 ? 'pedido' : 'pedidos'} do pipeline?
            </DialogDescription>
          </DialogHeader>
          <div className="text-sm text-gray-600 dark:text-gray-400 space-y-1 max-h-40 overflow-y-auto">
            {selectedItems.map(item => (
              <div key={item.id} className="flex items-center justify-between py-1 border-b last:border-0">
                <span className="truncate flex-1">{item.customerName}</span>
                <span className="text-green-700 font-semibold ml-2">{formatCurrency(item.saleValue)}</span>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchDeleteConfirm(false)}>Cancelar</Button>
            <Button
              variant="destructive"
              onClick={() => batchDeleteMutation.mutate(Array.from(selectedIds))}
              disabled={batchDeleteMutation.isPending}
            >
              {batchDeleteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Trash2 className="h-4 w-4 mr-1" />}
              Remover {selectedIds.size} pedidos
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ABERTURA DE ESTOQUE DO DIA: pop-up de bloqueio do faturamento */}
      <Dialog open={!!aberturaBloqueio} onOpenChange={(o) => { if (!o) setAberturaBloqueio(null); }}>
        <DialogContent className="max-w-lg border-red-300">
          <DialogHeader>
            <DialogTitle className="text-red-700 flex items-center gap-2">🔒 {aberturaBloqueio?.message || 'Faturamento bloqueado'}</DialogTitle>
            <DialogDescription className="whitespace-pre-line text-sm text-slate-700 pt-2">
              {aberturaBloqueio?.details || 'A Abertura de Estoque do Dia ainda não foi registrada.'}
            </DialogDescription>
          </DialogHeader>
          <div className="text-xs text-slate-500">Os responsáveis (Flávio, Lanucy e Naiara) foram notificados por chamado sobre esta tentativa.</div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setAberturaBloqueio(null)}>Entendi</Button>
            {aberturaBloqueio?.podeAbrir && (
              <Link href="/abertura-estoque"><Button className="bg-amber-600 hover:bg-amber-700">Fazer a abertura agora</Button></Link>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pedido de venda GYN -> SERV (abastecimento da Puro Servicos a CMV) */}
      <PedidoGynServDialog open={showGynServ} onClose={() => setShowGynServ(false)} />

      {/* CARTAO: link de pagamento do pedido */}
      <PaymentLinkDialog
        open={!!linkPedido}
        onOpenChange={(o) => { if (!o) setLinkPedido(null); }}
        salesCardId={linkPedido?.id}
        customerName={linkPedido?.nome}
        orderNumber={linkPedido?.numero}
        autoSendWhatsapp
      />

    </div>
  );
}

function KanbanCard({
  item,
  stage,
  selected,
  onToggleSelect,
  onMoveForward,
  onMoveBackward,
  onViewDetail,
  onDelete,
  isFirst,
  isLast,
  isMoving,
  onRetryInvoice,
  isRetrying,
  canBlock,
  onBlock,
  isBlocking,
  canEdit = true,
  canPriority = false,
  onTogglePriority,
  blockedReason,
  stockIssue,
  catalog,
}: {
  item: BillingPipelineItem;
  stage: typeof STAGES[number];
  selected: boolean;
  onToggleSelect: () => void;
  onMoveForward: () => void;
  onMoveBackward: () => void;
  onViewDetail: () => void;
  onDelete: () => void;
  isFirst: boolean;
  isLast: boolean;
  isMoving: boolean;
  onRetryInvoice: () => void;
  isRetrying: boolean;
  canBlock?: boolean;
  onBlock?: () => void;
  isBlocking?: boolean;
  canEdit?: boolean;
  canPriority?: boolean;
  onTogglePriority?: () => void;
  blockedReason?: string | null;
  stockIssue?: string | null;
  catalog?: any[];
}) {
  const delegMarks = useDelegacaoMarks();
  const fs = (item.fiscalStatus || '').toLowerCase();
  const isBlocked = stage.key === 'bloqueado';
  // Resumo dos itens do card: quantidade total e peso (kg) = Σ(qtd × peso bruto por unidade,
  // do cadastro de produtos). Itens sem peso cadastrado não entram no peso (marcado com "*").
  const _prods = Array.isArray((item as any).products) ? (item as any).products : [];
  let _qtdTotal = 0, _pesoG = 0, _semPeso = 0;
  for (const p of _prods as any[]) {
    const q = parseFloat(String(p?.quantity ?? 0)) || 0;
    _qtdTotal += q;
    const c = (catalog || []).find((x: any) => String(x.id) === String(p?.id))
      || (catalog || []).find((x: any) => String(x.name || '').trim().toLowerCase() === String(p?.name || '').trim().toLowerCase());
    const pb = c ? (parseFloat(String((c as any).pesoBrutoG ?? 0)) || 0) : 0;
    if (pb > 0) _pesoG += q * pb; else if (q > 0) _semPeso += 1;
  }
  const _pesoKg = _pesoG / 1000;
  // "Cancelado" é só status fiscal real — NÃO estar na coluna Bloqueados. Assim o card bloqueado
  // mostra a tag de Tipo de Operação (Venda/Amostra) registrada no pedido, não "Cancelado".
  const isRed = RED_FISCAL.includes(fs);
  const isBillingError = !isRed && !isBlocked && (ERROR_FISCAL.includes(fs) || !!item.fiscalError);
  const isBilledOk = !isRed && !isBillingError && !isBlocked && (fs === 'authorized' || fs === 'autorizada' || !!item.invoiceNumber);
  const statusBg = selected
    ? 'ring-2 ring-blue-500 bg-blue-50 dark:bg-blue-900/20'
    : (isRed || isBlocked)
      ? 'bg-red-50 dark:bg-red-900/20 border border-red-300'
      : isBillingError
        ? 'bg-orange-50 dark:bg-orange-900/20 border border-orange-300'
        : isBilledOk
          ? 'bg-green-50 dark:bg-green-900/20 border border-green-300'
          : '';
  return (
    <Card
      className={`shadow-sm hover:shadow-md transition-all cursor-pointer border-l-4 ${statusBg} ${item.isPriority ? 'ring-2 ring-amber-400' : ''}`}
      style={{ borderLeftColor: `var(--${stage.key}-color, #6b7280)` }}
      onClick={onViewDetail}
    >
      <CardContent className="p-3 space-y-2">
        <div className="flex items-start gap-2">
          {canEdit && (
          <Checkbox
            checked={selected}
            onCheckedChange={() => onToggleSelect()}
            onClick={(e) => e.stopPropagation()}
            className="mt-0.5 h-6 w-6 flex-shrink-0"
          />
          )}
          <div className="flex-1 min-w-0">
            <p className={`font-semibold text-sm ${blockedReason ? 'text-red-600 dark:text-red-400 cursor-help' : ''}`} title={blockedReason || undefined}><TagDelegacao customerId={item.customerId} marks={delegMarks} /><span className="align-middle">{item.customerName}</span></p>
            {stockIssue && (
              <span className="inline-block mt-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 cursor-help whitespace-pre-line" title={stockIssue}>
                Sem estoque em uso — faturamento bloqueado
              </span>
            )}
            {item.amorixSellout && (
              <span className={`inline-block mt-0.5 mr-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border ${ehSellout(item) ? 'bg-indigo-100 text-indigo-800 border-indigo-300' : 'bg-amber-50 text-amber-800 border-amber-300'}`}
                title={ehSellout(item) ? 'Cliente da carteira Amorix: sem NF da Honest — PDF enviado à Amorix' : `Exceção: faturar pela Honest (${item.faturarHonestPor})`}>
                {ehSellout(item)
                  ? (item.stage === 'entregue' ? 'via Amorix' : item.amorixEnviadoEm ? `Enviado à Amorix ${fmtDtBR(item.amorixEnviadoEm)}` : 'Amorix · PDF a enviar')
                  : 'Amorix · faturar pela Honest'}
              </span>
            )}
            {(item.sellerName || item.customerCity) && (
              <p className="text-xs text-gray-500 flex items-center gap-1 flex-wrap">
                {item.sellerName && (
                  <span className="flex items-center gap-1">
                    <User className="h-3 w-3" />
                    {item.sellerName}
                  </span>
                )}
                {item.customerCity && (
                  <span className="flex items-center gap-1" title="Cidade do cliente">
                    <MapPin className="h-3 w-3" />
                    {item.customerCity}
                  </span>
                )}
              </p>
            )}
          </div>
          {canPriority && (
            <button
              onClick={(e) => { e.stopPropagation(); onTogglePriority?.(); }}
              className={item.isPriority ? 'text-amber-500 hover:text-amber-600' : 'text-gray-300 hover:text-amber-500'}
              title={item.isPriority ? 'Prioritário na roteirização — clique para remover' : 'Marcar como prioritário na roteirização'}
            >
              <Star className="h-4 w-4" fill={item.isPriority ? 'currentColor' : 'none'} />
            </button>
          )}
          <button onClick={(e) => { e.stopPropagation(); onViewDetail(); }} className="text-gray-400 hover:text-gray-600">
            <Eye className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm font-bold text-green-700 flex items-center gap-1">
            <DollarSign className="h-3 w-3" />
            {formatCurrency(item.saleValue)}
          </span>
          {item.paymentMethod && (
            <Badge variant="outline" className="text-[10px]">
              {PAYMENT_LABELS[item.paymentMethod] || item.paymentMethod}
            </Badge>
          )}
        </div>

        {_qtdTotal > 0 && (
          <div className="flex items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400">
            <span className="flex items-center gap-1" title="Quantidade total de itens">
              <Package className="h-3 w-3" />{_qtdTotal.toLocaleString('pt-BR')} un
            </span>
            <span title={_semPeso > 0 ? 'Peso total (bruto) — há itens sem peso cadastrado (parcial)' : 'Peso total (bruto)'}>
              · {_pesoKg > 0 ? `${_pesoKg.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg` : '—'}{_semPeso > 0 ? '*' : ''}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1">
          {(() => {
            const m = delayMarker(item, stage.key);
            if (!m) return null;
            return (
              <Badge
                variant="outline"
                className={`text-[10px] font-semibold ${m.cls}`}
                title={m.title}
                data-testid={`atraso-entrega-${item.id}`}
              >
                <Calendar className="h-2.5 w-2.5 mr-0.5" />
                {m.dia.split('-').reverse().join('/')} · {m.diasUteis}du
              </Badge>
            );
          })()}
          {item.isPriority && (
            <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-700 bg-amber-50 font-semibold" title="Entra primeiro na roteirização">
              <Star className="h-2.5 w-2.5 mr-0.5" fill="currentColor" />
              PRIORIDADE
            </Badge>
          )}
          {item.source === 'hotsite' && (
            <Badge variant="outline" className="text-[10px] border-orange-300 text-orange-700 bg-orange-50" title="Pedido recebido pelo Hotsite (loja online)">
              <Globe className="h-2.5 w-2.5 mr-0.5" />
              HOTSITE
            </Badge>
          )}
          {item.source === 'instagram' && (
            <Badge variant="outline" className="text-[10px] border-purple-300 text-purple-700 bg-purple-100 font-semibold" title="Pedido recebido pelo Instagram Direct (atendente IA)">
              INSTAGRAM
            </Badge>
          )}
          {/*
            BALCÃO — venda feita na maquininha Cielo Smart.
            Preenchimento SÓLIDO de propósito: os demais selos deste card são
            contornados, então o sólido separa à primeira vista o pedido que
            nasceu presencial (dinheiro já recebido, sem entrega a combinar) dos
            que vieram de canal remoto e ainda dependem de pagamento e rota.
          */}
          {item.source === 'balcao' && (
            <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white border-emerald-700 font-semibold" title="Venda presencial no balcão, cobrada na maquininha Cielo Smart">
              <Store className="h-2.5 w-2.5 mr-0.5" />
              BALCÃO
            </Badge>
          )}
          {/*
            `item.source === 'balcao'` conta como pago SEM depender de consulta:
            o card de balcao so e criado DEPOIS que a Cielo aprova a cobranca
            (ver criarSalesCardBalcao, chamada dentro da liquidacao). Ou seja,
            card de balcao que existe e venda que ja foi paga — sempre.
            Deduzir aqui evita varrer 5 mil linhas para descobrir o obvio.
          */}
          {(item.paidOnline || item.source === 'balcao') ? (
            <Badge variant="outline" className="text-[10px] border-red-400 text-red-700 bg-red-100 font-semibold" title="Pagamento confirmado na loja (cartão/Google Pay/PIX)">
              <CheckCircle2 className="h-2.5 w-2.5 mr-0.5" />
              Pago
            </Badge>
          ) : (item.source === 'hotsite' || item.source === 'instagram' || item.paymentMethod === 'card' || item.paymentMethod === 'cartao' || item.sellerId === 'chatgpt-ai' || String(item.createdBy || '').includes('chatgpt')) && (
            <Badge variant="outline" className="text-[10px] border-red-300 text-red-700 bg-red-50 font-semibold" title="Pagamento ainda não confirmado">
              <Ban className="h-2.5 w-2.5 mr-0.5" />
              Não pago
            </Badge>
          )}
          {item.scheduledBillingDate ? (
            <Badge variant="outline" className="text-[10px] border-cyan-300 text-cyan-800 bg-cyan-50 font-semibold" title="Data programada para faturamento (Faturar em)">
              <Calendar className="h-2.5 w-2.5 mr-0.5" />
              Faturar em {String(item.scheduledBillingDate).slice(0, 10).split('-').reverse().join('/')}
            </Badge>
          ) : (item.stage === 'agendado' && (
            <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-800 bg-amber-50 font-semibold" title="Pedido agendado sem data de faturamento — defina em Editar">
              <Calendar className="h-2.5 w-2.5 mr-0.5" />
              Faturar em: definir
            </Badge>
          ))}
          {(() => {
            const cat = operationCategory(item);
            if (!cat) return null;
            return (
              <Badge variant="outline" className={`text-[10px] ${operationBadgeClass(cat)}${cat === 'troca' && item.trocaDescontoBoleto ? ' font-semibold border-yellow-500' : ''}`}
                title={cat === 'troca' && item.trocaDescontoBoleto ? 'Troca compensada por desconto em boleto — o financeiro aplica o desconto manualmente' : undefined}
                data-testid={cat === 'troca' && item.trocaDescontoBoleto ? `badge-troca-desconto-boleto-${item.id}` : undefined}>
                {operationLabel(item, cat)}
                {cat === 'troca' && item.trocaRecorrencia ? ` · ${item.trocaRecorrencia.motivoLabel}${item.trocaRecorrencia.n >= 2 ? ` · ${item.trocaRecorrencia.ordinal} em ${item.trocaRecorrencia.janelaDias} dias` : ''}` : ''}
              </Badge>
            );
          })()}
          {item.omieInstanceName && (
            <Badge variant="secondary" className={`text-[10px] ${instanceBadgeClass(item.omieInstanceName)}`}>
              <MapPin className="h-2.5 w-2.5 mr-0.5" />
              {item.omieInstanceName}
            </Badge>
          )}
          {item.invoiceNumber && (
            <Badge variant="outline" className="text-[10px] border-green-300 text-green-700 bg-green-50">
              NF {item.invoiceNumber}
            </Badge>
          )}
          {/* PONTO DE ENTREGA sem CNPJ: mesma nota, outro endereco de descarga.
              O entregador e' quem mais precisa dessa linha. */}
          {item.pontoEntregaNome && (
            <Badge
              variant="outline"
              className="text-[10px] border-sky-300 text-sky-800 bg-sky-50"
              title={`Entregar em ${item.pontoEntregaNome} — ${[item.pontoEntregaEndereco, item.pontoEntregaBairro, item.pontoEntregaCidade].filter(Boolean).join(', ')}${item.pontoEntregaUf ? `/${item.pontoEntregaUf}` : ''}. A NF-e sai no CNPJ do cliente, com este endereço no quadro LOCAL DE ENTREGA.`}
              data-testid={`badge-ponto-entrega-${item.id}`}
            >
              <MapPin className="h-2.5 w-2.5 mr-0.5" />
              Entrega: {item.pontoEntregaNome}
            </Badge>
          )}
          {/* REDE: este pedido entrega aqui, mas a nota sai em outro CNPJ. Quem
              fatura precisa ver isso no card, nao so' ao abrir o pedido. */}
          {item.redeDestinatarioNome && (
            <Badge
              variant="outline"
              className="text-[10px] border-violet-300 text-violet-800 bg-violet-50"
              title={`Rede${item.redeNome ? ` ${item.redeNome}` : ''}: a NF-e sai para ${item.redeDestinatarioNome}${item.redeDestinatarioDoc ? ` (${docBR(item.redeDestinatarioDoc)})` : ''}, com a condição de pagamento dele. A mercadoria é entregue neste cliente, que vai no quadro LOCAL DE ENTREGA da nota.`}
              data-testid={`badge-rede-entrega-${item.id}`}
            >
              <Network className="h-2.5 w-2.5 mr-0.5" />
              NF-e p/ {item.redeDestinatarioNome}
            </Badge>
          )}
        </div>

        {item.deliveryDriverName && (
          <div
            className={`flex items-center gap-1 text-[11px] rounded px-1.5 py-0.5 border ${item.deliveryRouteRascunho ? 'text-amber-900 bg-amber-50 border-amber-300' : 'text-indigo-800 bg-indigo-50 border-indigo-200'}`}
            title={item.deliveryRouteRascunho ? 'Já está num RASCUNHO de rota (salva sem enviar). Vai para "Em Rota" quando a rota for enviada.' : 'Entregador e data programada da rota'}
            data-testid={`rota-info-${item.id}`}
          >
            <Truck className="h-3 w-3 flex-shrink-0" />
            {item.deliveryRouteRascunho && <span className="font-semibold uppercase text-[9px] tracking-wide">rascunho</span>}
            <span className="font-semibold truncate">{item.deliveryDriverName}</span>
            {item.deliveryRouteDate && (
              <span className="ml-auto whitespace-nowrap">{String(item.deliveryRouteDate).slice(0, 10).split('-').reverse().join('/')}</span>
            )}
          </div>
        )}

        <div className="text-[10px] text-gray-400">
          {formatDate(item.createdAt)}
        </div>

        {canEdit && isBillingError && (
          <div className="rounded bg-orange-50 dark:bg-orange-900/20 border border-orange-200 p-1.5 space-y-1">
            <p className="text-[10px] text-orange-700 leading-snug">
              <span className="font-semibold">Falha no faturamento:</span>{' '}
              {item.fiscalError || 'NF-e não autorizada (ficou em rascunho).'}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-6 w-full text-[11px] border-orange-300 text-orange-700 hover:bg-orange-100"
              disabled={isRetrying}
              onClick={(e) => { e.stopPropagation(); onRetryInvoice(); }}
            >
              <RefreshCw className={`h-3 w-3 mr-1 ${isRetrying ? 'animate-spin' : ''}`} />
              {isRetrying ? 'Re-tentando...' : 'Re-tentar faturamento'}
            </Button>
          </div>
        )}
        {canEdit && (
        <div className="flex items-center justify-between pt-1 border-t">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={(e) => { e.stopPropagation(); onMoveBackward(); }}
            disabled={isFirst || isMoving}
          >
            <ChevronLeft className="h-3 w-3" />
          </Button>
          <div className="flex items-center gap-1">
            {canBlock && !isBlocked && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1 text-xs text-orange-600 hover:text-orange-800"
                title="Bloquear pedido (admin)"
                disabled={isBlocking}
                onClick={(e) => { e.stopPropagation(); onBlock && onBlock(); }}
              >
                <Ban className="h-3 w-3" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1 text-xs text-red-500 hover:text-red-700"
              onClick={(e) => { e.stopPropagation(); onDelete(); }}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={(e) => { e.stopPropagation(); onMoveForward(); }}
            disabled={isLast || isMoving}
          >
            <ChevronRight className="h-3 w-3" />
          </Button>
        </div>
        )}
      </CardContent>
    </Card>
  );
}
