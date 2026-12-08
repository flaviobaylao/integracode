import { exportToExcel, ExportExcelButton, DateRangeFilter, dateInRange, useTableSort, SortableTh } from "@/lib/tableTools";
import { useState, useMemo, useEffect } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { apiRequest, queryClient } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { toast } from '@/hooks/use-toast';
import BackToDashboardButton from '@/components/BackToDashboardButton';
import {
  FileText, Plus, Send, XCircle, Trash2, Eye, RefreshCw,
  CheckCircle2, Clock, AlertTriangle, ShieldCheck, Award,
  Loader2, ChevronLeft, ChevronsUpDown, Check, Printer, RotateCcw, Download, Calendar
} from 'lucide-react';
import { generateDanfePdf } from '@/lib/danfe-generator';
import { useVendedoresStatus } from "@/lib/vendedoresAtivos";

// ── CSC da NFC-e por certificado ────────────────────────────────────────────
// O CSC e o segredo que assina o QR Code da NFC-e (modelo 65). Sem ele a venda
// de balcao nao emite documento fiscal nenhum. Mora aqui, junto do certificado,
// porque e a mesma unidade de credencial: um par por CNPJ emitente.
//
// O valor NUNCA volta do servidor — o GET responde so "configurado" e o ID do
// CSC (que nao e segredo). Por isso o campo abre sempre em branco: ele serve
// para GRAVAR, nunca para conferir o que ja esta la.
function CscCertificado({ certId, cnpj }: { certId: string; cnpj: string }) {
  const [aberto, setAberto] = useState(false);
  const [csc, setCsc] = useState('');
  const [idCsc, setIdCsc] = useState('');

  const status = useQuery<{ configurado: boolean; idCsc: string }>({
    queryKey: [`/api/digital-certificates/${certId}/csc`],
  });

  const salvar = useMutation({
    mutationFn: () => apiRequest('PUT', `/api/digital-certificates/${certId}/csc`, { csc, idCsc }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/digital-certificates/${certId}/csc`] });
      setCsc(''); setIdCsc(''); setAberto(false);
      toast({ title: 'CSC salvo', description: `A NFC-e do CNPJ ${cnpj} ja pode ser emitida.` });
    },
    onError: (e: any) => toast({ title: 'Nao foi possivel salvar', description: String(e?.message || e), variant: 'destructive' }),
  });

  return (
    <>
      <Button variant="ghost" size="sm" className="h-8" onClick={() => setAberto(true)}>
        {status.data?.configurado ? (
          <Badge className="bg-green-100 text-green-800 border-green-300">CSC {status.data.idCsc}</Badge>
        ) : (
          <Badge variant="secondary">Sem CSC</Badge>
        )}
      </Button>

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>CSC da NFC-e — {cnpj}</DialogTitle>
            <DialogDescription>
              Codigo de Seguranca do Contribuinte, emitido no portal da SEFAZ. E ele que assina
              o QR Code da NFC-e. Guardamos o valor e nunca o exibimos de volta.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>ID do CSC</Label>
              <Input value={idCsc} onChange={e => setIdCsc(e.target.value)} placeholder="1" inputMode="numeric" />
            </div>
            <div>
              <Label>CSC (token)</Label>
              <Input value={csc} onChange={e => setCsc(e.target.value)} placeholder="cole aqui o CSC da SEFAZ" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAberto(false)}>Cancelar</Button>
            <Button disabled={!csc || !idCsc || salvar.isPending} onClick={() => salvar.mutate()}>
              {salvar.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Salvar CSC
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface FiscalInvoice {
  id: string;
  invoiceNumber: string;
  series: string;
  issuerName: string;
  issuerCnpj: string;
  issuerIe: string;
  issuerAddress: string;
  issuerUf: string;
  issuerCityCode: string;
  issuerCity: string;
  issuerPhone: string;
  customerName: string;
  customerCnpjCpf: string;
  customerIe: string;
  customerAddress: string;
  customerBairro: string;
  customerCep: string;
  customerCity: string;
  customerUf: string;
  customerPhone: string;
  cfop: string;
  natureOfOperation: string;
  operationType: string;
  omieInstanceId: string;
  status: string;
  environment: string;
  totalProducts: string;
  totalDiscount: string;
  totalFreight: string;
  totalInsurance: string;
  totalOtherExpenses: string;
  totalIcms: string;
  totalPis: string;
  totalCofins: string;
  totalIpi: string;
  totalInvoice: string;
  totalBaseIcms: string;
  totalBaseIcmsSt: string;
  totalIcmsSt: string;
  paymentMethod: string;
  dueDate: string;
  notes: string;
  accessKey: string;
  protocolNumber: string;
  fiscalScenarioId: string;
  emissionDate: string;
  authorizationDate: string;
  createdAt: string;
  updatedAt: string;
  items?: FiscalInvoiceItem[];
  events?: FiscalInvoiceEvent[];
  // Resumo dos titulos (Contas a Receber) gerados por esta NF-e — anexado pelo servidor.
  cobranca?: CobrancaNf | null;
}

// Resumo de cobranca/recebimento de uma NF-e (agregado dos titulos).
interface CobrancaNf {
  titulos: number;
  valorTitulos: number;
  valorRecebido: number;
  vencidoAberto: number;
  aVencerAberto: number;
  status: 'recebida' | 'parcial' | 'a_vencer' | 'vencida';
  tipoCobranca: string | null;
  metodos: string[];
  primeiroVencimento: string | null;
  ultimoVencimento: string | null;
  dataPagamento: string | null;
  conta: string | null;
  responsavelBaixa: string | null;
}

interface FiscalInvoiceItem {
  id: string;
  invoiceId: string;
  itemNumber: number;
  productCode: string;
  productName: string;
  ncm: string;
  cfop: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  totalPrice: string;
  discount: string;
  csosn: string;
  cstIcms: string;
  baseIcms: string;
  aliqIcms: string;
  valorIcms: string;
  aliqIpi: string;
  cstPis: string;
  valorPis: string;
  cstCofins: string;
  valorCofins: string;
  valorIpi: string;
}

interface FiscalInvoiceEvent {
  id: string;
  invoiceId: string;
  eventType: string;
  status: string;
  description: string;
  sefazResponse: string;
  createdBy: string;
  createdAt: string;
}

interface FiscalScenario {
  id: string;
  name: string;
  cfop: string;
  natureOfOperation: string;
  taxRegime: string;
  icmsRate: string;
  pisRate: string;
  cofinsRate: string;
  ipiRate: string;
  isActive: boolean;
  createdAt: string;
}

interface DigitalCertificate {
  id: string;
  companyName: string;
  cnpj: string;
  serialNumber: string;
  issuer: string;
  validFrom: string;
  validUntil: string;
  certificateType: string;
  isActive: boolean;
  createdAt: string;
}

interface DashboardStats {
  totalInvoices: number;
  byStatus: {
    draft: number;
    authorized: number;
    cancelled: number;
    rejected: number;
  };
  totalValue: number;
  totalScenarios: number;
  activeCertificates: number;
}

const statusConfig: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline'; className: string }> = {
  draft: { label: 'Rascunho', variant: 'secondary', className: 'bg-yellow-100 text-yellow-800 border-yellow-300' },
  authorized: { label: 'Autorizada', variant: 'default', className: 'bg-green-100 text-green-800 border-green-300' },
  cancelled: { label: 'Cancelada', variant: 'destructive', className: 'bg-red-100 text-red-800 border-red-300' },
  rejected: { label: 'Rejeitada', variant: 'outline', className: 'bg-orange-100 text-orange-800 border-orange-300' },
  processing: { label: 'Processando', variant: 'default', className: 'bg-blue-100 text-blue-800 border-blue-300' },
  returned: { label: 'Devolvida', variant: 'destructive', className: 'bg-purple-100 text-purple-800 border-purple-300' },
  denied: { label: 'Denegada', variant: 'destructive', className: 'bg-gray-800 text-white border-gray-900' },
  inutilizada: { label: 'Inutilizada', variant: 'outline', className: 'bg-gray-100 text-gray-600 border-gray-300' },
};

function getStatusBadge(status: string) {
  const config = statusConfig[status] || { label: status, variant: 'outline' as const, className: '' };
  return <Badge variant={config.variant} className={config.className}>{config.label}</Badge>;
}

function formatCurrency(value: string | number) {
  const num = typeof value === 'string' ? parseFloat(value) : value;
  if (isNaN(num)) return 'R$ 0,00';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(num);
}

// ─────────────────────────────────────────────────────────────────────────────
// COBRANCA — rotulos e badge do status de pagamento dos titulos da NF-e.
// ─────────────────────────────────────────────────────────────────────────────
const TIPO_COBRANCA_LABEL: Record<string, string> = {
  dinheiro: 'Dinheiro', boleto: 'Boleto', cartao: 'Cartão',
  cartao_credito: 'Cartão crédito', cartao_debito: 'Cartão débito',
  pix: 'PIX', transferencia: 'Transferência', cheque: 'Cheque',
  outros: 'Outros', varios: 'Vários',
};
function tipoCobrancaLabel(v: string | null | undefined): string {
  if (!v) return '-';
  return TIPO_COBRANCA_LABEL[v] || v;
}

const PAG_STATUS_CFG: Record<string, { label: string; className: string }> = {
  recebida: { label: 'Recebida', className: 'border-green-300 bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
  parcial:  { label: 'Parcial',  className: 'border-amber-300 bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  vencida:  { label: 'Vencida',  className: 'border-red-300 bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  a_vencer: { label: 'A vencer', className: 'border-blue-300 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
};
function pagStatusBadge(cobranca: CobrancaNf | null | undefined) {
  if (!cobranca || !cobranca.titulos) {
    return <span className="text-xs text-muted-foreground">Sem título</span>;
  }
  const cfg = PAG_STATUS_CFG[cobranca.status] || { label: cobranca.status, className: '' };
  return <Badge variant="outline" className={cfg.className}>{cfg.label}</Badge>;
}

function formatDate(dateString: string) {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function formatDateTime(dateString: string) {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

// ─────────────────────────────────────────────────────────────────────────────
// TIPO DE FATURAMENTO — classifica a NF-e pela natureza da operacao e pelo CFOP.
// Mesma taxonomia da Regra Oficial de Faturamento (vigente 01/07/2026): so 'venda'
// entra no faturamento; o resto e operacao acessoria.
// ─────────────────────────────────────────────────────────────────────────────
export type TipoFaturamento =
  | 'venda' | 'amostra' | 'bonificacao' | 'troca'
  | 'transferencia' | 'remessa' | 'devolucao' | 'outros';

const CFOP_VENDA = new Set(['5101','5102','5103','5104','5105','5106','5401','5402','5403','5405','6101','6102','6103','6104','6105','6106','6107','6108','6401','6402','6403','6404','6405']);
const CFOP_AMOSTRA = new Set(['5911','6911']);
const CFOP_BONIFICACAO = new Set(['5910','6910','5936','6936']);
const CFOP_TRANSFERENCIA = new Set(['5151','5152','6151','6152','5408','5409','6408','6409']);
const CFOP_DEVOLUCAO = new Set(['1201','1202','2201','2202','1208','1209','2208','2209','1409','2409','5201','5202','5208','5209','6201','6202','6208','6209']);
const CFOP_REMESSA = new Set(['5901','5902','5905','5908','5915','5920','6901','6902','6905','6915','6554']);

export function tipoFaturamento(inv: any): TipoFaturamento {
  const nat = String(inv?.natureOfOperation || '').toUpperCase();
  const cfop = String(inv?.cfop || '').replace(/\D/g, '');
  if (/TROCA/.test(nat)) return 'troca';
  if (/DEVOL/.test(nat) || CFOP_DEVOLUCAO.has(cfop)
      || String(inv?.finNfe || '') === '4'
      || String(inv?.operationType || '') === 'entrada') return 'devolucao';
  if (/AMOSTRA/.test(nat) || CFOP_AMOSTRA.has(cfop)) return 'amostra';
  if (/BONIFICA|DOACAO|DOA\u00c7\u00c3O|BRINDE/.test(nat) || CFOP_BONIFICACAO.has(cfop)) return 'bonificacao';
  if (/TRANSFER/.test(nat) || CFOP_TRANSFERENCIA.has(cfop)) return 'transferencia';
  if (/REMESSA/.test(nat) || CFOP_REMESSA.has(cfop)) return 'remessa';
  if (CFOP_VENDA.has(cfop) || /VENDA/.test(nat)) return 'venda';
  return 'outros';
}

export const TIPOS_FATURAMENTO: { value: TipoFaturamento; label: string }[] = [
  { value: 'venda', label: 'Venda' },
  { value: 'amostra', label: 'Amostra' },
  { value: 'bonificacao', label: 'Bonificacao' },
  { value: 'troca', label: 'Troca' },
  { value: 'transferencia', label: 'Transferencia' },
  { value: 'remessa', label: 'Remessa' },
  { value: 'devolucao', label: 'Devolucao' },
  { value: 'outros', label: 'Outros' },
];

const TIPO_LABEL: Record<string, string> = Object.fromEntries(TIPOS_FATURAMENTO.map(t => [t.value, t.label]));

// ─────────────────────────────────────────────────────────────────────────────
// MOTIVO (Flavio, 23/set/2026) — so para DEVOLUCAO, AMOSTRA, BONIFICACAO e TROCA,
// e so com texto ESCRITO POR GENTE. Venda nao tem motivo: a coluna fica vazia.
//
// Onde o texto mora, conferido na base de producao (104 notas desses 4 tipos):
//   • devolucao -> fiscal_invoices.notes nasce como "NF-e de DEVOLUCAO referente a
//     NF-e no X (chave: Y). Motivo: <justificativa digitada>". So o que vem depois
//     de "Motivo:" e do usuario.
//   • amostra / bonificacao / troca -> notes da nota e sempre "Pedido pipeline
//     interno - INT-xxxx" (puro sistema). O texto de verdade esta na observacao do
//     PEDIDO (billing_pipeline.notes), que o backend devolve em `orderNotes`.
// Com essa ordem, 99 das 104 notas exibem motivo; as 5 restantes nao tem texto
// nenhum em lugar nenhum — e correto ficarem em branco.
//
// As observacoes acrescentadas pela tela do pipeline vem carimbadas
// "[dd/mm/aaaa hh:mm — Fulano] texto": o carimbo sai e o texto fica.
// ─────────────────────────────────────────────────────────────────────────────
const TIPOS_COM_MOTIVO = new Set<TipoFaturamento>(['devolucao', 'amostra', 'bonificacao', 'troca']);

/** Linhas que o proprio sistema escreve — nunca sao "motivo". */
const TEXTO_DO_SISTEMA: RegExp[] = [
  /^pedido pipeline interno\b/i,
  /^nf rejeitada na sefaz\b/i,
  /^baixa autom[áa]tica\b/i,
  /^baixa automatica\b/i,
  /^cancelada automaticamente\b/i,
  /^aten[çc][ãa]o: nf-e\b/i,
  /^entrada por transferencia\b/i,
  /^recebido por transferencia\b/i,
  /^registro fantasma\b/i,
  /^duplicado de\b/i,
  /^nf-e de devolu[çc][ãa]o referente\b/i,
  /^liberado para faturamento\b/i,
  /^email do destinat[áa]rio\b/i,
  /^inf\. contribuinte\b/i,
  /^redu[çc][ãa]o de base de c[áa]lculo\b/i,
];

/** Tira os carimbos e descarta as linhas escritas pelo sistema. */
function apenasTextoDeUsuario(txt: any): string {
  return String(txt || '')
    .split(/\r?\n/)
    .map(l => l.replace(/^\s*\[\d{2}\/\d{2}\/\d{4}[^\]]*\]\s*/, '').trim())
    .filter(l => l && !TEXTO_DO_SISTEMA.some(re => re.test(l)))
    .join(' · ')
    .trim();
}

export function motivoFaturamento(inv: any): string {
  if (!TIPOS_COM_MOTIVO.has(tipoFaturamento(inv))) return '';
  const m = /motivo:\s*([\s\S]+)$/i.exec(String(inv?.notes || ''));
  if (m && m[1].trim()) return m[1].trim();
  const doPedido = apenasTextoDeUsuario(inv?.orderNotes);
  if (doPedido) return doPedido;
  return apenasTextoDeUsuario(inv?.notes);
}

const SEM_VENDEDOR = '__sem__';
const nomeVendedor = (inv: any) => String(inv?.sellerName || '').trim();

export default function FiscalInvoices() {
  const { inativo: vendInativo } = useVendedoresStatus(); // dez/2026: vendedor inativo fora dos picklists
  const [activeTab, setActiveTab] = useState('invoices');
  const [statusFilter, setStatusFilter] = useState('all');
  // Filtro por status de pagamento do titulo (derivado de cobranca; aplicado no cliente).
  const [payFilter, setPayFilter] = useState('all');
  const [envFilter, setEnvFilter] = useState('all');
  const [issuerFilter, setIssuerFilter] = useState('all'); // CNPJ (só dígitos) do emitente/filial, ou 'all'
  // Tipo de faturamento (multipla escolha). Vazio = todos os tipos.
  const [tipoFilter, setTipoFilter] = useState<string[]>([]);
  const toggleTipo = (v: string) => setTipoFilter(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v]);
  // Vendedor (multipla escolha). Vazio = todos. O vendedor e quem implantou o
  // pedido — o backend resolve e devolve em inv.sellerName.
  const [vendedorFilter, setVendedorFilter] = useState<string[]>([]);
  const toggleVendedor = (v: string) => setVendedorFilter(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v]);
  const [nfSearch, setNfSearch] = useState('');
  // Busca no SERVIDOR (tabela inteira, não só as 1000 recentes) com debounce.
  const [nfSearchServer, setNfSearchServer] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setNfSearchServer(nfSearch.trim()), 400);
    return () => clearTimeout(t);
  }, [nfSearch]);
  const { sortKey, sortDir, toggleSort, sortRows } = useTableSort();
  const [dtStart, setDtStart] = useState('');
  const [dtEnd, setDtEnd] = useState('');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showDetailDialog, setShowDetailDialog] = useState(false);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showReturnDialog, setShowReturnDialog] = useState(false);
  const [showCertDialog, setShowCertDialog] = useState(false);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);
  const [cancelJustification, setCancelJustification] = useState('');
  const [returnJustification, setReturnJustification] = useState('');
  const [certFile, setCertFile] = useState<File | null>(null);
  const [certPassword, setCertPassword] = useState('');
  const [newInvoice, setNewInvoice] = useState({
    customerName: '',
    customerCnpjCpf: '',
    customerIe: '',
    customerAddress: '',
    customerBairro: '',
    customerCep: '',
    customerCity: '',
    customerUf: '',
    customerPhone: '',
    fiscalScenarioId: '',
    cfop: '',
    natureOfOperation: '',
    paymentMethod: 'a_vista',
    environment: 'homologacao',
    notes: '',
    operationType: 'saida',
    omieInstanceId: '',
    issuerName: '',
    issuerCnpj: '',
    issuerIe: '',
    issuerAddress: '',
    issuerUf: '',
    issuerCityCode: '',
    issuerCity: '',
    issuerPhone: '',
    items: [] as Array<{ productCode: string; productName: string; ncm: string; cfop: string; quantity: string; unitPrice: string }>,
  });
  const [newItem, setNewItem] = useState({ productCode: '', productName: '', ncm: '', cfop: '', quantity: '1', unitPrice: '0' });
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [productSearchOpen, setProductSearchOpen] = useState(false);
  const [productSearch, setProductSearch] = useState('');

  const { data: companyDataList } = useQuery<any[]>({
    queryKey: ['/api/nfe/company-data'],
    enabled: showCreateDialog,
  });

  const { data: allCustomers, isLoading: loadingCustomers } = useQuery<any[]>({
    queryKey: ['/api/customers/all-for-sales'],
    enabled: showCreateDialog,
  });

  const { data: allProducts, isLoading: loadingProducts } = useQuery<any[]>({
    queryKey: ['/api/products'],
    enabled: showCreateDialog,
  });

  const filteredCustomers = useMemo(() => {
    if (!allCustomers) return [];
    const q = customerSearch.toLowerCase();
    if (!q) return allCustomers.slice(0, 50);
    return allCustomers.filter(c =>
      (c.name || '').toLowerCase().includes(q) ||
      (c.companyName || '').toLowerCase().includes(q) ||
      (c.fantasyName || '').toLowerCase().includes(q) ||
      (c.cnpj || '').includes(q) ||
      (c.cpf || '').includes(q)
    ).slice(0, 50);
  }, [allCustomers, customerSearch]);

  const filteredProducts = useMemo(() => {
    if (!allProducts) return [];
    const q = productSearch.toLowerCase();
    if (!q) return allProducts.filter((p: any) => p.isActive !== false).slice(0, 50);
    return allProducts.filter((p: any) =>
      p.isActive !== false && (
        (p.name || '').toLowerCase().includes(q) ||
        (p.omieCode || '').toLowerCase().includes(q) ||
        (p.omieCodigo || '').toLowerCase().includes(q)
      )
    ).slice(0, 50);
  }, [allProducts, productSearch]);

  const { data: stats, isLoading: loadingStats } = useQuery<DashboardStats>({
    queryKey: ['/api/fiscal-dashboard'],
  });

  const buildInvoiceUrl = () => {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (envFilter !== 'all') params.set('environment', envFilter);
    if (nfSearchServer) params.set('search', nfSearchServer);
    // Periodo vai para o SERVIDOR. Antes o De/Ate era aplicado so no navegador, sobre as 1.000
    // notas mais recentes por data de criacao — um mes fechado vinha pela metade.
    if (dtStart) params.set('startDate', dtStart);
    if (dtEnd) params.set('endDate', dtEnd);
    const qs = params.toString();
    return `/api/fiscal-invoices${qs ? `?${qs}` : ''}`;
  };

  const { data: invoices, isLoading: loadingInvoices } = useQuery<FiscalInvoice[]>({
    queryKey: ['/api/fiscal-invoices', statusFilter, envFilter, nfSearchServer, dtStart, dtEnd],
    queryFn: () => fetch(buildInvoiceUrl(), { credentials: 'include' }).then(r => r.json()),
  });
  // Emitente (CNPJ/filial): cada CNPJ tem numeração PRÓPRIA na SEFAZ, então o mesmo número
  // (ex.: 104147) pode existir em filiais diferentes. Permite filtrar/identificar por emitente.
  const onlyDigits = (s: any) => String(s || '').replace(/\D/g, '');
  const issuerOptions = useMemo(() => {
    const map = new Map<string, string>(); // cnpjDigits -> label curto (filial · código)
    for (const c of (companyDataList || [])) {
      const dig = onlyDigits((c as any).cnpj);
      if (!dig) continue;
      const filial = dig.length >= 12 ? `${dig.slice(8, 12)}-${dig.slice(12, 14)}` : dig;
      map.set(dig, `${filial} · ${(c as any).instanceName || (c as any).displayName || ''}`.trim());
    }
    return map;
  }, [companyDataList]);
  const issuerShort = (cnpj: any) => {
    const dig = onlyDigits(cnpj);
    if (!dig) return '-';
    return issuerOptions.get(dig) || (dig.length >= 12 ? `${dig.slice(8, 12)}-${dig.slice(12, 14)}` : dig);
  };
  // Chave do status de pagamento de uma NF (para filtro e contagem).
  const payKey = (inv: any): string => (inv?.cobranca?.titulos ? inv.cobranca.status : 'sem_titulo');
  const invoicesFiltered = (invoices || []).filter((inv: any) =>
    (!nfSearch || String(inv.customerName || '').toLowerCase().includes(nfSearch.toLowerCase()) || String(inv.invoiceNumber || '').includes(nfSearch))
    && (issuerFilter === 'all' || onlyDigits(inv.issuerCnpj) === issuerFilter)
    && (tipoFilter.length === 0 || tipoFilter.includes(tipoFaturamento(inv)))
    && (vendedorFilter.length === 0 || vendedorFilter.includes(nomeVendedor(inv) || SEM_VENDEDOR))
    && (payFilter === 'all' || payKey(inv) === payFilter)
    // Mesma data da Regra Oficial do servidor: emissao -> autorizacao -> criacao. Usar so
    // emissionDate aqui derrubaria notas que o servidor ja tinha incluido pelo COALESCE.
    && dateInRange(inv.emissionDate || inv.authorizationDate || inv.createdAt, dtStart, dtEnd));
  // TOTAIS DE COBRANCA (mesma lista filtrada): faturado, recebido, vencido e a vencer.
  // Faturado = soma dos titulos; Recebido = soma do que ja foi baixado; Vencido/A vencer =
  // saldo em aberto conforme o vencimento. Faturado ~= Recebido + Vencido + A vencer.
  const cobrancaTotais = useMemo(() => {
    let faturado = 0, recebido = 0, vencido = 0, aVencer = 0, semTitulo = 0;
    for (const inv of invoicesFiltered as any[]) {
      const c = inv.cobranca;
      if (!c || !c.titulos) { semTitulo++; continue; }
      faturado += Number(c.valorTitulos || 0);
      recebido += Number(c.valorRecebido || 0);
      vencido += Number(c.vencidoAberto || 0);
      aVencer += Number(c.aVencerAberto || 0);
    }
    return { faturado, recebido, vencido, aVencer, semTitulo };
  }, [invoicesFiltered]);
  const totalFiltrado = useMemo(
    () => invoicesFiltered.reduce((acc: number, inv: any) => acc + Number(inv.totalInvoice || 0), 0),
    [invoicesFiltered]);
  // DUPLICIDADE. Duas notas com o mesmo (CNPJ emitente, serie, numero) e impossivel
  // legalmente — quando acontece, e registro repetido. Esta tela e gestao de documento
  // fiscal e por isso MOSTRA todas as linhas (a nota existe na SEFAZ e precisa ser vista
  // para ser cancelada); o dashboard mede faturamento e conta cada nota UMA vez. Dai a
  // diferenca classica entre as duas telas — ex.: julho/2026, 851 linhas x 843 notas,
  // R$ 2.552,00. Marcar aqui evita que alguem descubra isso so na conferencia.
  const dupInfo = useMemo(() => {
    const chave = (inv: any) =>
      `${onlyDigits(inv.issuerCnpj)}|${String(inv.series ?? '')}|${String(inv.invoiceNumber ?? '')}`;
    const cont = new Map<string, number>();
    for (const inv of invoicesFiltered) { const k = chave(inv); cont.set(k, (cont.get(k) || 0) + 1); }
    const repetidas = new Set<string>();
    let unicas = 0, valorUnico = 0, excedentes = 0, valorExcedente = 0;
    const visto = new Set<string>();
    for (const inv of invoicesFiltered) {
      const k = chave(inv);
      const n = cont.get(k) || 1;
      if (n > 1) repetidas.add(k);
      if (visto.has(k)) { excedentes++; valorExcedente += Number(inv.totalInvoice || 0); }
      else { visto.add(k); unicas++; valorUnico += Number(inv.totalInvoice || 0); }
    }
    return { chave, repetidas, unicas, valorUnico, excedentes, valorExcedente };
  }, [invoicesFiltered]);
  // CONTADORES DO TOPO: calculados sobre `invoicesFiltered` — a MESMA lista que alimenta a
  // tabela e a linha "N nota(s) no filtro". Antes vinham de /api/fiscal-dashboard (global) e
  // ignoravam Status/Ambiente/Emitente/Tipo/Periodo/busca, entao o card dizia 1000 notas
  // enquanto a tela mostrava 899. Derivando da mesma fonte, card e listagem nao divergem.
  const cardStats = (() => {
    let authorized = 0, draft = 0, valorAutorizado = 0;
    for (const inv of invoicesFiltered as any[]) {
      if (inv.status === 'authorized') { authorized++; valorAutorizado += Number(inv.totalInvoice || 0); }
      else if (inv.status === 'draft') draft++;
    }
    return { total: invoicesFiltered.length, authorized, draft, valorAutorizado };
  })();
  const filtroAtivo = statusFilter !== 'all' || envFilter !== 'all' || issuerFilter !== 'all'
    || tipoFilter.length > 0 || vendedorFilter.length > 0 || payFilter !== 'all' || !!nfSearch.trim() || !!dtStart || !!dtEnd;
  // Opcoes do filtro de vendedor: os nomes que existem na lista carregada, em ordem.
  // "(sem vendedor)" cobre a nota cujo pedido nao tem vendedor resolvido.
  const vendedorOptions = useMemo(() => {
    const nomes = new Set<string>();
    let temVazio = false;
    for (const inv of (invoices || []) as any[]) {
      const n = nomeVendedor(inv);
      if (n) nomes.add(n); else temVazio = true;
    }
    const lista = Array.from(nomes).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return temVazio ? [...lista, SEM_VENDEDOR] : lista;
  }, [invoices]);
  const rotuloVendedor = (v: string) => (v === SEM_VENDEDOR ? '(sem vendedor)' : v);
  // A listagem vem limitada pelo servidor (1000 notas; 500 quando ha busca textual). Se voltou
  // exatamente o teto, a tela esta olhando uma AMOSTRA das mais recentes — os cards precisam
  // dizer isso, senao o numero e lido como se fosse o total da base.
  const limiteServidor = nfSearchServer ? 500 : 1000;
  const amostraTruncada = (invoices?.length || 0) >= limiteServidor;
  const nf = (n: number) => n.toLocaleString('pt-BR');
  const invoicesView = sortRows(invoicesFiltered, (inv: any, key: string) => {
    switch (key) {
      case 'number': return Number(inv.invoiceNumber || 0);
      case 'issuer': return issuerShort(inv.issuerCnpj);
      case 'customer': return inv.customerName || '';
      case 'cfop': return inv.cfop || '';
      case 'seller': return nomeVendedor(inv);
      case 'motivo': return motivoFaturamento(inv);
      case 'value': return Number(inv.totalInvoice || 0);
      case 'status': return inv.status || '';
      case 'env': return inv.environment || '';
      case 'date': return inv.createdAt ? new Date(inv.createdAt).getTime() : 0;
      default: return '';
    }
  });


  const { data: invoiceDetail, isLoading: loadingDetail } = useQuery<FiscalInvoice>({
    queryKey: ['/api/fiscal-invoices', selectedInvoiceId],
    queryFn: () => fetch(`/api/fiscal-invoices/${selectedInvoiceId}`, { credentials: 'include' }).then(r => r.json()),
    enabled: !!selectedInvoiceId && showDetailDialog,
  });

  const { data: scenarios } = useQuery<FiscalScenario[]>({
    queryKey: ['/api/fiscal-scenarios'],
  });

  const { data: certificates } = useQuery<DigitalCertificate[]>({
    queryKey: ['/api/digital-certificates'],
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiRequest('POST', '/api/fiscal-invoices', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      setShowCreateDialog(false);
      resetNewInvoice();
      toast({ title: 'NF-e criada', description: 'Nota fiscal criada com sucesso.' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao criar NF-e', description: err.message, variant: 'destructive' });
    },
  });

  const emitMutation = useMutation({
    mutationFn: (id: string) => apiRequest('POST', `/api/fiscal-invoices/${id}/emit`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      toast({ title: 'NF-e emitida', description: 'Nota fiscal enviada para a SEFAZ.' });
    },
    onError: (err: any) => {
      if (err?.stockError) {
        toast({
          title: 'NF-e bloqueada: estoque em uso insuficiente',
          description: <div className="whitespace-pre-line text-xs">{String(err.details || err.message || '')}</div>,
          variant: 'destructive',
          duration: 15000,
        });
        return;
      }
      toast({ title: 'Erro ao emitir NF-e', description: err.message, variant: 'destructive' });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: ({ id, justification }: { id: string; justification: string }) =>
      apiRequest('POST', `/api/fiscal-invoices/${id}/cancel`, { justification }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['/api/financial/receivables'] });
      setShowCancelDialog(false);
      setCancelJustification('');
      toast({ title: 'NF-e cancelada', description: 'Nota fiscal cancelada e cobranças vinculadas canceladas com sucesso.' });
    },
    onError: (err: any) => {
      if (err.expired) {
        setShowCancelDialog(false);
        setCancelJustification('');
        toast({
          title: 'Prazo de cancelamento expirado',
          description: 'O cancelamento só é permitido até 24h após a emissão. Utilize a opção de devolução.',
          variant: 'destructive',
        });
        if (selectedInvoiceId) {
          setShowReturnDialog(true);
        }
      } else {
        toast({ title: 'Erro ao cancelar NF-e', description: err.message, variant: 'destructive' });
      }
    },
  });

  const returnMutation = useMutation({
    mutationFn: ({ id, justification }: { id: string; justification: string }) =>
      apiRequest('POST', `/api/fiscal-invoices/${id}/return`, { justification }),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['/api/financial/receivables'] });
      setShowReturnDialog(false);
      setReturnJustification('');
      toast({
        title: 'NF-e de devolução criada',
        description: 'Nota fiscal de devolução gerada e cobranças da venda original canceladas. Realize a emissão da NF-e de devolução para finalizar.',
      });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao criar NF-e de devolução', description: err.message, variant: 'destructive' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest('DELETE', `/api/fiscal-invoices/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      toast({ title: 'NF-e excluída', description: 'Nota fiscal excluída com sucesso.' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao excluir NF-e', description: err.message, variant: 'destructive' });
    },
  });

  const createCertMutation = useMutation({
    mutationFn: async (formData: FormData) => {
      const res = await fetch('/api/digital-certificates', {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: 'Erro ao cadastrar certificado' }));
        throw new Error(err.message || 'Erro ao cadastrar certificado');
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/digital-certificates'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      setShowCertDialog(false);
      setCertFile(null);
      setCertPassword('');
      toast({ title: 'Certificado cadastrado', description: 'Certificado digital importado com sucesso. Dados extraídos automaticamente do arquivo.' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao cadastrar certificado', description: err.message, variant: 'destructive' });
    },
  });

  const deleteCertMutation = useMutation({
    mutationFn: (id: string) => apiRequest('DELETE', `/api/digital-certificates/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/digital-certificates'] });
      queryClient.invalidateQueries({ queryKey: ['/api/fiscal-dashboard'] });
      toast({ title: 'Certificado excluído', description: 'Certificado digital excluído com sucesso.' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao excluir certificado', description: err.message, variant: 'destructive' });
    },
  });

  function handleCreateCert() {
    if (!certFile) {
      toast({ title: 'Arquivo obrigatório', description: 'Selecione o arquivo PFX/P12 do certificado digital.', variant: 'destructive' });
      return;
    }
    if (!certPassword) {
      toast({ title: 'Senha obrigatória', description: 'Informe a senha do certificado digital.', variant: 'destructive' });
      return;
    }
    const formData = new FormData();
    formData.append('pfxFile', certFile);
    formData.append('password', certPassword);
    createCertMutation.mutate(formData);
  }

  function resetNewInvoice() {
    setNewInvoice({
      customerName: '', customerCnpjCpf: '', customerIe: '', customerAddress: '',
      customerBairro: '', customerCep: '', customerCity: '', customerUf: '', customerPhone: '',
      fiscalScenarioId: '', cfop: '', natureOfOperation: '', paymentMethod: 'a_vista',
      environment: 'homologacao', notes: '', operationType: 'saida',
      omieInstanceId: '', issuerName: '', issuerCnpj: '', issuerIe: '',
      issuerAddress: '', issuerUf: '', issuerCityCode: '', issuerCity: '', issuerPhone: '',
      items: [],
    });
    setNewItem({ productCode: '', productName: '', ncm: '', cfop: '', quantity: '1', unitPrice: '0' });
    setCustomerSearch('');
    setProductSearch('');
  }

  function handleAddItem() {
    if (!newItem.productName || !newItem.unitPrice) return;
    setNewInvoice(prev => ({
      ...prev,
      items: [...prev.items, { ...newItem }],
    }));
    setNewItem({ productCode: '', productName: '', ncm: '', cfop: '', quantity: '1', unitPrice: '0' });
  }

  function handleRemoveItem(index: number) {
    setNewInvoice(prev => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== index),
    }));
  }

  function handleInstanceSelect(instanceId: string) {
    const company = companyDataList?.find((c: any) => c.instanceId === instanceId);
    if (company) {
      setNewInvoice(p => ({
        ...p,
        omieInstanceId: instanceId,
        issuerName: company.name,
        issuerCnpj: company.cnpj,
        issuerIe: company.ie,
        issuerAddress: company.address,
        issuerUf: company.uf,
        issuerCityCode: company.cityCode,
        issuerCity: company.city,
        issuerPhone: company.phone,
      }));
    }
  }

  function handleCreateInvoice() {
    if (!newInvoice.omieInstanceId) {
      toast({ title: 'Instância obrigatória', description: 'Selecione a empresa emitente.', variant: 'destructive' });
      return;
    }
    if (!newInvoice.customerName || !newInvoice.customerCnpjCpf) {
      toast({ title: 'Campos obrigatórios', description: 'Preencha o nome e CPF/CNPJ do cliente.', variant: 'destructive' });
      return;
    }
    if (newInvoice.items.length === 0) {
      toast({ title: 'Itens obrigatórios', description: 'Adicione pelo menos um item à NF-e.', variant: 'destructive' });
      return;
    }
    const payload = {
      ...newInvoice,
      items: newInvoice.items.map(item => ({
        ...item,
        totalPrice: (parseFloat(item.quantity || '0') * parseFloat(item.unitPrice || '0')).toString(),
      })),
    };
    createMutation.mutate(payload);
  }

  function handleScenarioSelect(scenarioId: string) {
    const scenario = scenarios?.find(s => s.id === scenarioId);
    if (scenario) {
      setNewInvoice(prev => ({
        ...prev,
        fiscalScenarioId: scenarioId,
        cfop: scenario.cfop,
        natureOfOperation: scenario.natureOfOperation,
      }));
    }
  }

  function openDetail(id: string) {
    setSelectedInvoiceId(id);
    setShowDetailDialog(true);
  }

  async function downloadXml(id: string) {
    try {
      const res = await fetch(`/api/fiscal-invoices/${id}/xml`, { credentials: 'include' });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast({ title: 'XML indisponível', description: j.message || 'Não foi possível baixar o XML desta NF-e.', variant: 'destructive' });
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const m = /filename="?([^"]+)"?/.exec(cd);
      const filename = (m && m[1]) || `nfe_${id}.xml`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      toast({ title: 'Erro', description: 'Falha ao baixar o XML.', variant: 'destructive' });
    }
  }

  function isWithin24h(inv: any): boolean {
    const authDate = inv.authorizationDate || inv.emissionDate || inv.createdAt;
    if (!authDate) return true;
    const hoursSince = (Date.now() - new Date(authDate).getTime()) / (1000 * 60 * 60);
    return hoursSince <= 24;
  }

  function openCancel(id: string) {
    const inv = invoices?.find((i: any) => i.id === id);
    setSelectedInvoiceId(id);
    if (inv && !isWithin24h(inv)) {
      setShowReturnDialog(true);
    } else {
      setShowCancelDialog(true);
    }
  }

  function openReturn(id: string) {
    setSelectedInvoiceId(id);
    setShowReturnDialog(true);
  }

  function isCertificateExpired(validUntil: string) {
    if (!validUntil) return false;
    return new Date(validUntil) < new Date();
  }

  function isCertificateExpiringSoon(validUntil: string) {
    if (!validUntil) return false;
    const days30 = new Date();
    days30.setDate(days30.getDate() + 30);
    return new Date(validUntil) < days30 && new Date(validUntil) >= new Date();
  }

  return (
    <div className="p-6 space-y-6">
      <BackToDashboardButton />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <FileText className="h-8 w-8 text-blue-600" />
          <div>
            <h1 className="text-3xl font-bold">Faturamento NF-e</h1>
            <p className="text-muted-foreground">Gestão de notas fiscais eletrônicas</p>
          </div>
        </div>
        <Button onClick={() => setShowCreateDialog(true)} className="bg-blue-600 hover:bg-blue-700">
          <Plus className="w-4 h-4 mr-2" />
          Nova NF-e
        </Button>
      </div>

      {/* Dashboard Cards — refletem os filtros da aba "Notas Fiscais" (mesma fonte da tabela).
          A linha menor de cada card mantem o numero GLOBAL da base, vindo de /api/fiscal-dashboard. */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4" data-testid="cards-nf">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{filtroAtivo ? 'NF-es no filtro' : 'Total NF-es'}</CardTitle>
            <FileText className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="card-total">{loadingInvoices ? '...' : nf(cardStats.total)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {loadingStats ? ' ' : <>de {nf(stats?.totalInvoices || 0)} na base</>}
              {amostraTruncada && <> · lista limitada as {nf(limiteServidor)} mais recentes</>}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Autorizadas</CardTitle>
            <CheckCircle2 className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600" data-testid="card-autorizadas">{loadingInvoices ? '...' : nf(cardStats.authorized)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {loadingStats ? ' ' : <>de {nf(stats?.byStatus?.authorized || 0)} na base</>}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Rascunho</CardTitle>
            <Clock className="h-4 w-4 text-yellow-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-yellow-600" data-testid="card-rascunho">{loadingInvoices ? '...' : nf(cardStats.draft)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {loadingStats ? ' ' : <>de {nf(stats?.byStatus?.draft || 0)} na base</>}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Valor Total Autorizado</CardTitle>
            <Award className="h-4 w-4 text-blue-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600" data-testid="card-valor">{loadingInvoices ? '...' : formatCurrency(cardStats.valorAutorizado)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {loadingStats ? ' ' : <>de {formatCurrency(stats?.totalValue || 0)} na base</>}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Cobranca — totais dos TITULOS (Contas a Receber) das notas no filtro:
          Faturado ~= Recebido + Vencido + A vencer. */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4" data-testid="cards-cobranca">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Faturado (títulos)</CardTitle>
            <FileText className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="card-faturado">{loadingInvoices ? '...' : formatCurrency(cobrancaTotais.faturado)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {cobrancaTotais.semTitulo > 0 ? <>{nf(cobrancaTotais.semTitulo)} nota(s) sem título</> : <>total dos títulos no filtro</>}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Recebido</CardTitle>
            <CheckCircle2 className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600" data-testid="card-recebido">{loadingInvoices ? '...' : formatCurrency(cobrancaTotais.recebido)}</div>
            <p className="text-xs text-muted-foreground mt-1">baixado nos títulos</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Vencido</CardTitle>
            <Clock className="h-4 w-4 text-red-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-red-600" data-testid="card-vencido">{loadingInvoices ? '...' : formatCurrency(cobrancaTotais.vencido)}</div>
            <p className="text-xs text-muted-foreground mt-1">saldo em aberto vencido</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">A vencer</CardTitle>
            <Calendar className="h-4 w-4 text-blue-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600" data-testid="card-a-vencer">{loadingInvoices ? '...' : formatCurrency(cobrancaTotais.aVencer)}</div>
            <p className="text-xs text-muted-foreground mt-1">saldo em aberto a vencer</p>
          </CardContent>
        </Card>
      </div>
      {filtroAtivo && (
        <p className="text-xs text-muted-foreground -mt-2" data-testid="cards-nf-aviso">
          Os cards acima estao considerando os filtros selecionados na aba "Notas Fiscais".
        </p>
      )}

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="invoices">Notas Fiscais</TabsTrigger>
          <TabsTrigger value="scenarios">Cenários Fiscais</TabsTrigger>
          <TabsTrigger value="certificates">Certificados Digitais</TabsTrigger>
        </TabsList>

        {/* Tab: Notas Fiscais */}
        <TabsContent value="invoices" className="space-y-4">
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <Label className="text-xs">Status</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-[160px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="draft">Rascunho</SelectItem>
                  <SelectItem value="authorized">Autorizada</SelectItem>
                  <SelectItem value="cancelled">Cancelada</SelectItem>
                  <SelectItem value="returned">Devolvida</SelectItem>
                  <SelectItem value="rejected">Rejeitada</SelectItem>
                  <SelectItem value="processing">Processando</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Pagamento</Label>
              <Select value={payFilter} onValueChange={setPayFilter}>
                <SelectTrigger className="w-[160px]" data-testid="filter-pagamento">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="recebida">Recebida</SelectItem>
                  <SelectItem value="parcial">Parcial</SelectItem>
                  <SelectItem value="a_vencer">A vencer</SelectItem>
                  <SelectItem value="vencida">Vencida</SelectItem>
                  <SelectItem value="sem_titulo">Sem título</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Ambiente</Label>
              <Select value={envFilter} onValueChange={setEnvFilter}>
                <SelectTrigger className="w-[160px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="homologacao">Homologação</SelectItem>
                  <SelectItem value="producao">Produção</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Emitente (CNPJ/filial)</Label>
              <Select value={issuerFilter} onValueChange={setIssuerFilter}>
                <SelectTrigger className="w-[190px]" data-testid="filter-issuer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  {Array.from(issuerOptions.entries()).map(([dig, label]) => (
                    <SelectItem key={dig} value={dig}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Tipo de faturamento</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-[220px] justify-between font-normal" data-testid="filter-tipo-faturamento">
                    <span className="truncate">
                      {tipoFilter.length === 0
                        ? 'Todos os tipos'
                        : tipoFilter.length <= 2
                          ? tipoFilter.map(t => TIPO_LABEL[t] || t).join(', ')
                          : `${tipoFilter.length} tipos selecionados`}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[240px] p-0" align="start">
                  <Command>
                    <CommandList>
                      <CommandGroup>
                        {TIPOS_FATURAMENTO.map(t => (
                          <CommandItem
                            key={t.value}
                            onSelect={() => toggleTipo(t.value)}
                            data-testid={`tipo-${t.value}`}
                            className="cursor-pointer"
                          >
                            <Check className={`mr-2 h-4 w-4 ${tipoFilter.includes(t.value) ? 'opacity-100' : 'opacity-0'}`} />
                            {t.label}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                  <div className="flex justify-between border-t p-2">
                    <Button variant="ghost" size="sm" onClick={() => setTipoFilter([])}>Limpar</Button>
                    <Button variant="ghost" size="sm" onClick={() => setTipoFilter(['venda'])}>So venda</Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label className="text-xs">Vendedor</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-[200px] justify-between font-normal" data-testid="filter-vendedor">
                    <span className="truncate">
                      {vendedorFilter.length === 0
                        ? 'Todos os vendedores'
                        : vendedorFilter.length <= 2
                          ? vendedorFilter.map(rotuloVendedor).join(', ')
                          : `${vendedorFilter.length} vendedores`}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[260px] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Buscar vendedor..." />
                    <CommandList>
                      <CommandEmpty>Nenhum vendedor encontrado.</CommandEmpty>
                      <CommandGroup>
                        {vendedorOptions.filter(v => !vendInativo(v)).map(v => (
                          <CommandItem
                            key={v}
                            value={rotuloVendedor(v)}
                            onSelect={() => toggleVendedor(v)}
                            data-testid={`vendedor-${v}`}
                            className="cursor-pointer"
                          >
                            <Check className={`mr-2 h-4 w-4 ${vendedorFilter.includes(v) ? 'opacity-100' : 'opacity-0'}`} />
                            {rotuloVendedor(v)}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                  <div className="flex justify-end border-t p-2">
                    <Button variant="ghost" size="sm" onClick={() => setVendedorFilter([])}>Limpar</Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label className="text-xs">Cliente / Nº</Label>
              <Input placeholder="Buscar cliente ou numero..." value={nfSearch} onChange={(e) => setNfSearch(e.target.value)} className="w-[220px]" data-testid="search-nf" />
            </div>
            <div><Label className="text-xs">Periodo (emissao)</Label><div><DateRangeFilter start={dtStart} end={dtEnd} onChange={(s, e) => { setDtStart(s); setDtEnd(e); }} testId="daterange-nf" /></div></div>
            
            <ExportExcelButton testId="export-nf" onClick={() => exportToExcel(invoicesView.map((inv: any) => ({ Numero: inv.invoiceNumber, Emitente: issuerShort(inv.issuerCnpj), Cliente: inv.customerName, Documento: inv.customerCnpjCpf, Vendedor: nomeVendedor(inv), CFOP: inv.cfop, Tipo: (TIPO_LABEL[tipoFaturamento(inv)] || ''), Motivo: motivoFaturamento(inv), Valor: Number(inv.totalInvoice || 0), Status: inv.status, Ambiente: inv.environment, Data: inv.emissionDate ? new Date(inv.emissionDate).toLocaleDateString("pt-BR") : "", Cobranca: tipoCobrancaLabel(inv.cobranca?.tipoCobranca), Pagamento: (inv.cobranca?.titulos ? (PAG_STATUS_CFG[inv.cobranca.status]?.label || inv.cobranca.status) : 'Sem título'), Vencimento: inv.cobranca?.primeiroVencimento ? new Date(inv.cobranca.primeiroVencimento).toLocaleDateString("pt-BR") : "", "Pago em": inv.cobranca?.dataPagamento ? new Date(inv.cobranca.dataPagamento).toLocaleDateString("pt-BR") : "", Conta: inv.cobranca?.conta || "", "Baixa por": inv.cobranca?.responsavelBaixa || "", Recebido: Number(inv.cobranca?.valorRecebido || 0), "Em aberto": Number((inv.cobranca?.valorTitulos || 0) - (inv.cobranca?.valorRecebido || 0)) })), "notas-fiscais")} />
            <Button variant="outline" size="sm" onClick={() => { setStatusFilter('all'); setEnvFilter('all'); setIssuerFilter('all'); setNfSearch(''); setTipoFilter([]); setVendedorFilter([]); setDtStart(''); setDtEnd(''); }}>
              <RefreshCw className="w-4 h-4 mr-1" /> Limpar
            </Button>
          </div>
          {/* Resultado do FILTRO. Desde 03/ago os 4 cards do topo saem DESTA MESMA lista
              (invoicesFiltered), entao os dois numeros batem sempre. */}
          <div className="text-sm text-muted-foreground" data-testid="resumo-filtro-nf">
            <strong className="text-foreground">{invoicesFiltered.length}</strong> nota(s) no filtro
            {' · '}total <strong className="text-foreground">{formatCurrency(totalFiltrado)}</strong>
            {tipoFilter.length > 0 && <> · tipo: {tipoFilter.map(t => TIPO_LABEL[t] || t).join(', ')}</>}
            {vendedorFilter.length > 0 && <> · vendedor: {vendedorFilter.map(rotuloVendedor).join(', ')}</>}
            {dupInfo.excedentes > 0 && (
              <>
                {' · '}
                <span className="text-amber-700 dark:text-amber-500">
                  <strong>{dupInfo.unicas}</strong> apos deduplicacao
                  {' ('}<strong>{formatCurrency(dupInfo.valorUnico)}</strong>{')'}
                  {' · '}{dupInfo.excedentes} linha(s) em duplicidade somando{' '}
                  <strong>{formatCurrency(dupInfo.valorExcedente)}</strong>
                </span>
              </>
            )}
          </div>

          <Card>
            <CardContent className="p-0">
              {loadingInvoices ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : !invoices?.length ? (
                <div className="text-center py-12 text-muted-foreground">
                  <FileText className="h-12 w-12 mx-auto mb-3 opacity-30" />
                  <p>Nenhuma nota fiscal encontrada</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTh label="Número" colKey="number" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Emitente" colKey="issuer" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Cliente" colKey="customer" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Vendedor" colKey="seller" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="CFOP" colKey="cfop" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Valor Total" colKey="value" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Ambiente" colKey="env" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <SortableTh label="Data" colKey="date" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                      <TableHead>Cobrança</TableHead>
                      <TableHead>Pagamento</TableHead>
                      <TableHead>Vencimento</TableHead>
                      <TableHead>Pago em</TableHead>
                      <TableHead>Conta</TableHead>
                      <TableHead>Baixa por</TableHead>
                      <TableHead>Ações</TableHead>
                      <SortableTh label="Motivo" colKey="motivo" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoicesView.map(inv => (
                      <TableRow key={inv.id} className="cursor-pointer hover:bg-muted/50" onClick={() => openDetail(inv.id)}>
                        <TableCell className="font-mono font-medium">
                          {inv.invoiceNumber || '-'}
                          {dupInfo.repetidas.has(dupInfo.chave(inv)) && (
                            <span
                              className="ml-2 align-middle rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                              title="Mesmo CNPJ emitente, serie e numero de outra linha. O dashboard conta esta nota uma unica vez."
                              data-testid="badge-duplicada"
                            >
                              duplicada
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground" title={inv.issuerCnpj || ''}>{issuerShort(inv.issuerCnpj)}</TableCell>
                        <TableCell>
                          <div>
                            <p className="font-medium text-sm">{inv.customerName}</p>
                            <p className="text-xs text-muted-foreground">{inv.customerCnpjCpf}</p>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {nomeVendedor(inv) || <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell>{inv.cfop || '-'}</TableCell>
                        <TableCell className="font-medium">{formatCurrency(inv.totalInvoice || '0')}</TableCell>
                        <TableCell>{getStatusBadge(inv.status)}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={inv.environment === 'producao' ? 'border-red-300 text-red-700' : 'border-blue-300 text-blue-700'}>
                            {inv.environment === 'producao' ? 'Produção' : 'Homologação'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm">{formatDate(inv.createdAt)}</TableCell>
                        {/* Cobranca — tipo, status, vencimento, baixa (data/conta/responsavel) dos titulos */}
                        <TableCell className="text-sm whitespace-nowrap">
                          {inv.cobranca?.titulos
                            ? <>{tipoCobrancaLabel(inv.cobranca.tipoCobranca)}{inv.cobranca.titulos > 1 && <span className="ml-1 text-xs text-muted-foreground">({inv.cobranca.titulos}x)</span>}</>
                            : <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell>{pagStatusBadge(inv.cobranca)}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {inv.cobranca?.primeiroVencimento
                            ? <>{formatDate(inv.cobranca.primeiroVencimento)}{inv.cobranca.ultimoVencimento && inv.cobranca.ultimoVencimento !== inv.cobranca.primeiroVencimento && <span className="text-muted-foreground"> … {formatDate(inv.cobranca.ultimoVencimento)}</span>}</>
                            : <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {inv.cobranca?.dataPagamento ? formatDate(inv.cobranca.dataPagamento) : <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell className="text-sm">
                          {inv.cobranca?.conta || <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {inv.cobranca?.responsavelBaixa || <span className="text-muted-foreground">-</span>}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-1" onClick={e => e.stopPropagation()}>
                            <Button variant="ghost" size="icon" title="Ver detalhes" onClick={() => openDetail(inv.id)}>
                              <Eye className="h-4 w-4" />
                            </Button>
                            {(inv.status === 'draft' || inv.status === 'rejected') && (
                              <Button variant="ghost" size="icon" title="Emitir NF-e" onClick={() => emitMutation.mutate(inv.id)} disabled={emitMutation.isPending}>
                                <Send className="h-4 w-4 text-blue-600" />
                              </Button>
                            )}
                            {inv.status === 'authorized' && (
                              <Button variant="ghost" size="icon" title="Gerar DANFE" onClick={async () => {
                                try {
                                  const res = await fetch(`/api/fiscal-invoices/${inv.id}`, { credentials: 'include' });
                                  const fullInvoice = await res.json();
                                  generateDanfePdf(fullInvoice);
                                } catch { toast({ title: 'Erro', description: 'Não foi possível gerar o DANFE', variant: 'destructive' }); }
                              }}>
                                <Printer className="h-4 w-4 text-green-600" />
                              </Button>
                            )}
                            {inv.status === 'authorized' && (
                              <Button variant="ghost" size="icon" title="Baixar XML da NF-e" onClick={() => downloadXml(inv.id)}>
                                <Download className="h-4 w-4 text-slate-600" />
                              </Button>
                            )}
                            {inv.status === 'authorized' && isWithin24h(inv) && (
                              <Button variant="ghost" size="icon" title="Cancelar NF-e (dentro de 24h)" onClick={() => openCancel(inv.id)}>
                                <XCircle className="h-4 w-4 text-red-600" />
                              </Button>
                            )}
                            {inv.status === 'authorized' && !isWithin24h(inv) && (
                              <Button variant="ghost" size="icon" title="Devolver NF-e (prazo de cancelamento expirado)" onClick={() => openReturn(inv.id)}>
                                <RotateCcw className="h-4 w-4 text-orange-600" />
                              </Button>
                            )}
                            {inv.status !== 'authorized' && (
                              <Button variant="ghost" size="icon" title="Excluir NF-e" onClick={() => {
                                if (confirm('Tem certeza que deseja excluir esta NF-e?')) deleteMutation.mutate(inv.id);
                              }}>
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        {/* MOTIVO — so sai em devolucao, amostra, bonificacao e troca, e so
                            com texto escrito por gente (ver motivoFaturamento). */}
                        <TableCell className="max-w-[320px] text-sm" title={motivoFaturamento(inv) || undefined}>
                          <span className="line-clamp-2 whitespace-pre-wrap break-words">{motivoFaturamento(inv)}</span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab: Cenários Fiscais */}
        <TabsContent value="scenarios" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Cenários Fiscais (CFOP)</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {!scenarios?.length ? (
                <div className="text-center py-8 text-muted-foreground">Nenhum cenário fiscal cadastrado</div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nome</TableHead>
                      <TableHead>CFOP</TableHead>
                      <TableHead>Natureza da Operação</TableHead>
                      <TableHead>Regime Tributário</TableHead>
                      <TableHead>ICMS</TableHead>
                      <TableHead>PIS</TableHead>
                      <TableHead>COFINS</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {scenarios.map(sc => (
                      <TableRow key={sc.id}>
                        <TableCell className="font-medium">{sc.name}</TableCell>
                        <TableCell className="font-mono">{sc.cfop}</TableCell>
                        <TableCell>{sc.natureOfOperation}</TableCell>
                        <TableCell>{sc.taxRegime || '-'}</TableCell>
                        <TableCell>{sc.icmsRate ? `${sc.icmsRate}%` : '-'}</TableCell>
                        <TableCell>{sc.pisRate ? `${sc.pisRate}%` : '-'}</TableCell>
                        <TableCell>{sc.cofinsRate ? `${sc.cofinsRate}%` : '-'}</TableCell>
                        <TableCell>
                          <Badge variant={sc.isActive ? 'default' : 'secondary'} className={sc.isActive ? 'bg-green-100 text-green-800' : ''}>
                            {sc.isActive ? 'Ativo' : 'Inativo'}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab: Certificados Digitais */}
        <TabsContent value="certificates" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-lg flex items-center gap-2">
                <ShieldCheck className="h-5 w-5" />
                Certificados Digitais
              </CardTitle>
              <Button size="sm" onClick={() => setShowCertDialog(true)}>
                <Plus className="h-4 w-4 mr-1" /> Novo Certificado
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {!certificates?.length ? (
                <div className="text-center py-8 text-muted-foreground">
                  <p>Nenhum certificado digital cadastrado</p>
                  <Button variant="outline" size="sm" className="mt-4" onClick={() => setShowCertDialog(true)}>
                    <Plus className="h-4 w-4 mr-1" /> Cadastrar Certificado
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Empresa</TableHead>
                      <TableHead>CNPJ</TableHead>
                      <TableHead>Tipo</TableHead>
                      <TableHead>Emissor</TableHead>
                      <TableHead>Validade</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>NFC-e</TableHead>
                      <TableHead className="w-16">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {certificates.map(cert => (
                      <TableRow key={cert.id}>
                        <TableCell className="font-medium">{cert.companyName}</TableCell>
                        <TableCell className="font-mono text-sm">{cert.cnpj}</TableCell>
                        <TableCell>{cert.certificateType}</TableCell>
                        <TableCell>{cert.issuer || '-'}</TableCell>
                        <TableCell>
                          <div className="text-sm">
                            {cert.validFrom && <span>{formatDate(cert.validFrom)} - </span>}
                            {cert.validUntil && <span>{formatDate(cert.validUntil)}</span>}
                          </div>
                        </TableCell>
                        <TableCell>
                          {isCertificateExpired(cert.validUntil) ? (
                            <Badge variant="destructive">Expirado</Badge>
                          ) : isCertificateExpiringSoon(cert.validUntil) ? (
                            <Badge className="bg-orange-100 text-orange-800 border-orange-300">Expirando</Badge>
                          ) : cert.isActive ? (
                            <Badge className="bg-green-100 text-green-800 border-green-300">Ativo</Badge>
                          ) : (
                            <Badge variant="secondary">Inativo</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <CscCertificado certId={cert.id} cnpj={cert.cnpj} />
                        </TableCell>
                        <TableCell>
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => { if (confirm('Tem certeza que deseja excluir este certificado?')) deleteCertMutation.mutate(cert.id); }}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Create Invoice Dialog */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nova Nota Fiscal Eletrônica</DialogTitle>
            <DialogDescription>Preencha os dados da NF-e. Itens podem ser adicionados abaixo.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Empresa Emitente (Instância) *</Label>
              <Select value={newInvoice.omieInstanceId} onValueChange={handleInstanceSelect}>
                <SelectTrigger className={!newInvoice.omieInstanceId ? 'border-orange-300' : 'border-green-300'}>
                  <SelectValue placeholder="Selecione a empresa emitente..." />
                </SelectTrigger>
                <SelectContent>
                  {companyDataList?.map((company: any) => (
                    <SelectItem key={company.instanceId} value={company.instanceId}>
                      <div className="flex items-center gap-2">
                        <span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: company.tagColor || '#3B82F6' }} />
                        <span className="font-medium">{company.instanceName}</span>
                        <span className="text-xs text-muted-foreground">- {company.name}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {newInvoice.issuerCnpj && (
                <div className="text-xs text-muted-foreground bg-gray-50 rounded p-2 mt-1">
                  <strong>{newInvoice.issuerName}</strong> | CNPJ: {newInvoice.issuerCnpj} | IE: {newInvoice.issuerIe} | {newInvoice.issuerAddress}
                </div>
              )}
            </div>
            <div className="space-y-2">
              <Label>Cliente *</Label>
              <Popover open={customerSearchOpen} onOpenChange={setCustomerSearchOpen} modal={true}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" aria-expanded={customerSearchOpen} className="w-full justify-between font-normal h-auto min-h-[40px] text-left">
                    {newInvoice.customerName ? (
                      <div className="flex flex-col items-start gap-0.5">
                        <span className="text-sm">{newInvoice.customerName}</span>
                        {newInvoice.customerCnpjCpf && <span className="text-xs text-muted-foreground">{newInvoice.customerCnpjCpf}</span>}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">Buscar cliente por nome, razão social ou CNPJ/CPF...</span>
                    )}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[500px] p-0 z-[10000]" align="start" sideOffset={4} onOpenAutoFocus={(e) => e.preventDefault()}>
                  <Command shouldFilter={false}>
                    <CommandInput placeholder="Digite para buscar cliente..." value={customerSearch} onValueChange={setCustomerSearch} />
                    <CommandList>
                      <CommandEmpty>{loadingCustomers ? 'Carregando clientes...' : 'Nenhum cliente encontrado.'}</CommandEmpty>
                      <CommandGroup>
                        {filteredCustomers.map((customer: any) => {
                          const displayName = customer.companyName || customer.fantasyName || customer.name;
                          const doc = customer.cnpj || customer.cpf || '';
                          return (
                            <CommandItem
                              key={customer.id}
                              value={customer.id}
                              onSelect={() => {
                                const rawCity = customer.city || '';
                                const cleanCity = rawCity.replace(/\s*\([A-Z]{2}\)\s*$/, '').trim();
                                const rawPhone = customer.phone || customer.phoneMain || '';
                                const cleanPhone = rawPhone === '(00) 00000-0000' || rawPhone === '00000000000' ? '' : rawPhone;
                                setNewInvoice(p => ({
                                  ...p,
                                  customerName: displayName,
                                  customerCnpjCpf: doc,
                                  customerIe: customer.ie || customer.stateRegistration || '',
                                  customerAddress: customer.address || '',
                                  customerBairro: customer.neighborhood || customer.bairro || '',
                                  customerCep: customer.zipCode || customer.cep || '',
                                  customerCity: cleanCity,
                                  customerUf: customer.state || customer.uf || '',
                                  customerPhone: cleanPhone,
                                }));
                                setCustomerSearchOpen(false);
                                setCustomerSearch('');
                              }}
                            >
                              <Check className={`mr-2 h-4 w-4 ${newInvoice.customerName === displayName ? 'opacity-100' : 'opacity-0'}`} />
                              <div className="flex flex-col">
                                <span className="text-sm font-medium">{displayName}</span>
                                <span className="text-xs text-muted-foreground">
                                  {customer.fantasyName && customer.companyName ? `${customer.fantasyName} • ` : ''}
                                  {doc ? doc : 'Sem documento'}
                                  {customer.city ? ` • ${customer.city}/${customer.state || ''}` : ''}
                                </span>
                              </div>
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Nome/Razão Social</Label>
                <Input value={newInvoice.customerName} onChange={e => setNewInvoice(p => ({ ...p, customerName: e.target.value }))} placeholder="Preenchido ao selecionar cliente" />
              </div>
              <div>
                <Label>CPF/CNPJ</Label>
                <Input value={newInvoice.customerCnpjCpf} onChange={e => setNewInvoice(p => ({ ...p, customerCnpjCpf: e.target.value }))} placeholder="Preenchido ao selecionar cliente" />
              </div>
            </div>
            <div>
              <Label>Endereço (Logradouro)</Label>
              <Input value={newInvoice.customerAddress} onChange={e => setNewInvoice(p => ({ ...p, customerAddress: e.target.value }))} placeholder="Rua, Avenida..." />
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <Label>Bairro</Label>
                <Input value={newInvoice.customerBairro} onChange={e => setNewInvoice(p => ({ ...p, customerBairro: e.target.value }))} placeholder="Bairro" />
              </div>
              <div>
                <Label>CEP</Label>
                <Input value={newInvoice.customerCep} onChange={e => setNewInvoice(p => ({ ...p, customerCep: e.target.value }))} placeholder="00000000" />
              </div>
              <div>
                <Label>Município</Label>
                <Input value={newInvoice.customerCity} onChange={e => setNewInvoice(p => ({ ...p, customerCity: e.target.value }))} placeholder="Cidade" />
              </div>
              <div>
                <Label>UF</Label>
                <Input value={newInvoice.customerUf} onChange={e => setNewInvoice(p => ({ ...p, customerUf: e.target.value }))} placeholder="GO" />
              </div>
            </div>
            <div>
              <Label>Telefone</Label>
              <Input value={newInvoice.customerPhone} onChange={e => setNewInvoice(p => ({ ...p, customerPhone: e.target.value }))} placeholder="(00) 00000-0000" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Cenário Fiscal</Label>
                <Select value={newInvoice.fiscalScenarioId} onValueChange={handleScenarioSelect}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione..." />
                  </SelectTrigger>
                  <SelectContent>
                    {scenarios?.filter(s => s.isActive).map(s => (
                      <SelectItem key={s.id} value={s.id}>{s.name} ({s.cfop})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>CFOP</Label>
                <Input value={newInvoice.cfop} onChange={e => setNewInvoice(p => ({ ...p, cfop: e.target.value }))} placeholder="5101" />
              </div>
            </div>
            <div>
              <Label>Natureza da Operação</Label>
              <Input value={newInvoice.natureOfOperation} onChange={e => setNewInvoice(p => ({ ...p, natureOfOperation: e.target.value }))} placeholder="Venda de mercadoria" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Forma de Pagamento</Label>
                <Select value={newInvoice.paymentMethod} onValueChange={v => setNewInvoice(p => ({ ...p, paymentMethod: v }))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="a_vista">À Vista</SelectItem>
                    <SelectItem value="boleto">Boleto</SelectItem>
                    <SelectItem value="pix">PIX</SelectItem>
                    <SelectItem value="cartao_credito">Cartão de Crédito</SelectItem>
                    <SelectItem value="cartao_debito">Cartão de Débito</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Ambiente</Label>
                <Select value={newInvoice.environment} onValueChange={v => setNewInvoice(p => ({ ...p, environment: v }))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="homologacao">Homologação</SelectItem>
                    <SelectItem value="producao">Produção</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Observações</Label>
              <Textarea voice value={newInvoice.notes} onChange={e => setNewInvoice(p => ({ ...p, notes: e.target.value }))} placeholder="Observações adicionais..." rows={2} />
            </div>

            {/* Items section */}
            <div className="border rounded-lg p-4 space-y-3">
              <h4 className="font-medium text-sm">Itens da NF-e</h4>
              {newInvoice.items.length > 0 && (
                <div className="space-y-2">
                  {newInvoice.items.map((item, idx) => (
                    <div key={idx} className="flex items-center gap-2 text-sm bg-muted/50 rounded p-2">
                      <span className="flex-1">{item.productName}</span>
                      <span className="text-muted-foreground">Qtd: {item.quantity}</span>
                      <span className="font-medium">{formatCurrency(parseFloat(item.unitPrice) * parseFloat(item.quantity))}</span>
                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => handleRemoveItem(idx)}>
                        <Trash2 className="h-3 w-3 text-red-500" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <Popover open={productSearchOpen} onOpenChange={setProductSearchOpen} modal={true}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" role="combobox" aria-expanded={productSearchOpen} className="w-full justify-between font-normal h-auto min-h-[36px] text-left text-sm">
                      {newItem.productName ? (
                        <div className="flex items-center gap-2">
                          <span>{newItem.productName}</span>
                          {newItem.productCode && <span className="text-xs text-muted-foreground">({newItem.productCode})</span>}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">Buscar produto por nome ou código...</span>
                      )}
                      <ChevronsUpDown className="ml-2 h-3 w-3 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[450px] p-0 z-[10000]" align="start" sideOffset={4} onOpenAutoFocus={(e) => e.preventDefault()}>
                    <Command shouldFilter={false}>
                      <CommandInput placeholder="Digite para buscar produto..." value={productSearch} onValueChange={setProductSearch} />
                      <CommandList>
                        <CommandEmpty>{loadingProducts ? 'Carregando produtos...' : 'Nenhum produto encontrado.'}</CommandEmpty>
                        <CommandGroup>
                          {filteredProducts.map((product: any) => (
                            <CommandItem
                              key={product.id}
                              value={product.id}
                              onSelect={() => {
                                setNewItem(p => ({
                                  ...p,
                                  productName: product.name,
                                  productCode: product.omieCode || product.omieCodigo || product.omieCodigoProduto || '',
                                  unitPrice: product.price || '0',
                                  cfop: newInvoice.cfop || p.cfop,
                                }));
                                setProductSearchOpen(false);
                                setProductSearch('');
                              }}
                            >
                              <Check className={`mr-2 h-4 w-4 ${newItem.productName === product.name ? 'opacity-100' : 'opacity-0'}`} />
                              <div className="flex flex-col">
                                <span className="text-sm font-medium">{product.name}</span>
                                <span className="text-xs text-muted-foreground">
                                  {product.omieCode || product.omieCodigo || 'Sem código'} • {formatCurrency(product.price)} • Estoque: {product.stock ?? '-'}
                                </span>
                              </div>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
                <div className="grid grid-cols-4 gap-2">
                  <Input placeholder="Código" value={newItem.productCode} onChange={e => setNewItem(p => ({ ...p, productCode: e.target.value }))} className="text-sm" />
                  <Input placeholder="Qtd" type="number" value={newItem.quantity} onChange={e => setNewItem(p => ({ ...p, quantity: e.target.value }))} className="text-sm" />
                  <Input placeholder="Preço unit." type="number" step="0.01" value={newItem.unitPrice} onChange={e => setNewItem(p => ({ ...p, unitPrice: e.target.value }))} className="text-sm" />
                  <Button variant="outline" size="sm" onClick={handleAddItem}>
                    <Plus className="h-4 w-4 mr-1" /> Adicionar
                  </Button>
                </div>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateDialog(false)}>Cancelar</Button>
            <Button onClick={handleCreateInvoice} disabled={createMutation.isPending} className="bg-blue-600 hover:bg-blue-700">
              {createMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Criar NF-e
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Invoice Detail Dialog */}
      <Dialog open={showDetailDialog} onOpenChange={(open) => { setShowDetailDialog(open); if (!open) setSelectedInvoiceId(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setShowDetailDialog(false)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              Detalhes da NF-e {invoiceDetail?.invoiceNumber ? `#${invoiceDetail.invoiceNumber}` : ''}
            </DialogTitle>
          </DialogHeader>
          {loadingDetail ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : invoiceDetail ? (
            <div className="space-y-6">
              {/* Emitente info */}
              {invoiceDetail.issuerName && (
                <div className="bg-blue-50 rounded-lg p-3 border border-blue-200">
                  <p className="text-xs font-semibold text-blue-700 mb-1">EMITENTE</p>
                  <p className="font-medium text-sm">{invoiceDetail.issuerName}</p>
                  <p className="text-xs text-muted-foreground">CNPJ: {invoiceDetail.issuerCnpj} | IE: {invoiceDetail.issuerIe} | {invoiceDetail.issuerAddress}</p>
                </div>
              )}

              {/* Info grid */}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Status</p>
                  <div className="mt-1">{getStatusBadge(invoiceDetail.status)}</div>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Ambiente</p>
                  <Badge variant="outline" className={invoiceDetail.environment === 'producao' ? 'border-red-300 text-red-700' : 'border-blue-300 text-blue-700'}>
                    {invoiceDetail.environment === 'producao' ? 'Produção' : 'Homologação'}
                  </Badge>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Valor Total</p>
                  <p className="text-lg font-bold">{formatCurrency(invoiceDetail.totalInvoice || '0')}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Cliente</p>
                  <p className="font-medium">{invoiceDetail.customerName}</p>
                  <p className="text-xs text-muted-foreground">{invoiceDetail.customerCnpjCpf}</p>
                  {invoiceDetail.customerAddress && <p className="text-xs text-muted-foreground">{invoiceDetail.customerAddress}{invoiceDetail.customerBairro ? ` - ${invoiceDetail.customerBairro}` : ''}</p>}
                  {(invoiceDetail.customerCity || invoiceDetail.customerUf || invoiceDetail.customerCep) && (
                    <p className="text-xs text-muted-foreground">
                      {[invoiceDetail.customerCity, invoiceDetail.customerUf].filter(Boolean).join('/')}{invoiceDetail.customerCep ? ` - CEP: ${invoiceDetail.customerCep}` : ''}
                    </p>
                  )}
                  {invoiceDetail.customerPhone && <p className="text-xs text-muted-foreground">Tel: {invoiceDetail.customerPhone}</p>}
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">CFOP</p>
                  <p className="font-mono">{invoiceDetail.cfop || '-'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Natureza da Operação</p>
                  <p>{invoiceDetail.natureOfOperation || '-'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Pagamento</p>
                  <p>{invoiceDetail.paymentMethod || '-'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Data de Criação</p>
                  <p>{formatDateTime(invoiceDetail.createdAt)}</p>
                </div>
                {invoiceDetail.accessKey && (
                  <div className="col-span-full">
                    <p className="text-xs text-muted-foreground">Chave de Acesso</p>
                    <p className="font-mono text-xs break-all">{invoiceDetail.accessKey}</p>
                  </div>
                )}
                {(invoiceDetail as any).referencedAccessKey && (
                  <div className="col-span-full">
                    <p className="text-xs text-muted-foreground">NF-e Referenciada (Original)</p>
                    <p className="font-mono text-xs break-all">{(invoiceDetail as any).referencedAccessKey}</p>
                  </div>
                )}
                {(invoiceDetail as any).finNFe === '4' && (
                  <div>
                    <p className="text-xs text-muted-foreground">Finalidade</p>
                    <Badge className="bg-orange-100 text-orange-800 border-orange-300">Devolução (finNFe=4)</Badge>
                  </div>
                )}
                {invoiceDetail.protocolNumber && (
                  <div>
                    <p className="text-xs text-muted-foreground">Protocolo</p>
                    <p className="font-mono text-sm">{invoiceDetail.protocolNumber}</p>
                  </div>
                )}
              </div>

              {/* Items */}
              {invoiceDetail.items && invoiceDetail.items.length > 0 && (
                <div>
                  <h4 className="font-medium mb-2">Itens ({invoiceDetail.items.length})</h4>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>#</TableHead>
                        <TableHead>Produto</TableHead>
                        <TableHead>NCM</TableHead>
                        <TableHead>Qtd</TableHead>
                        <TableHead>Valor Unit.</TableHead>
                        <TableHead>Total</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {invoiceDetail.items.map(item => (
                        <TableRow key={item.id}>
                          <TableCell>{item.itemNumber}</TableCell>
                          <TableCell>
                            <p className="font-medium text-sm">{item.productName}</p>
                            {item.productCode && <p className="text-xs text-muted-foreground">{item.productCode}</p>}
                          </TableCell>
                          <TableCell className="font-mono text-sm">{item.ncm || '-'}</TableCell>
                          <TableCell>{item.quantity}</TableCell>
                          <TableCell>{formatCurrency(item.unitPrice)}</TableCell>
                          <TableCell className="font-medium">{formatCurrency(item.totalPrice)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}

              {/* Events Timeline */}
              {invoiceDetail.events && invoiceDetail.events.length > 0 && (
                <div>
                  <h4 className="font-medium mb-2">Histórico de Eventos</h4>
                  <div className="space-y-3">
                    {invoiceDetail.events.map(evt => (
                      <div key={evt.id} className="flex gap-3 items-start border-l-2 border-muted pl-4 pb-3">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <Badge variant={evt.status === 'success' ? 'default' : 'destructive'} className={evt.status === 'success' ? 'bg-green-100 text-green-800' : ''}>
                              {evt.eventType}
                            </Badge>
                            <span className="text-xs text-muted-foreground">{formatDateTime(evt.createdAt)}</span>
                          </div>
                          <p className="text-sm mt-1">{evt.description}</p>
                          {evt.sefazResponse && (
                            <pre className="text-xs bg-muted rounded p-2 mt-1 overflow-x-auto max-h-24">{evt.sefazResponse}</pre>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex gap-2 justify-end border-t pt-4">
                {invoiceDetail.status === 'authorized' && (
                  <Button variant="outline" onClick={() => generateDanfePdf(invoiceDetail)} className="border-green-300 text-green-700 hover:bg-green-50">
                    <Printer className="h-4 w-4 mr-2" /> Gerar DANFE
                  </Button>
                )}
                {invoiceDetail.status === 'authorized' && (
                  <Button variant="outline" onClick={() => downloadXml(invoiceDetail.id)} className="border-slate-300 text-slate-700 hover:bg-slate-50">
                    <Download className="h-4 w-4 mr-2" /> Baixar XML
                  </Button>
                )}
                {(invoiceDetail.status === 'draft' || invoiceDetail.status === 'rejected') && (
                  <Button onClick={() => emitMutation.mutate(invoiceDetail.id)} disabled={emitMutation.isPending} className="bg-blue-600 hover:bg-blue-700">
                    {emitMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                    Emitir NF-e
                  </Button>
                )}
                {invoiceDetail.status === 'authorized' && isWithin24h(invoiceDetail) && (
                  <Button variant="destructive" onClick={() => openCancel(invoiceDetail.id)}>
                    <XCircle className="h-4 w-4 mr-2" /> Cancelar NF-e
                  </Button>
                )}
                {invoiceDetail.status === 'authorized' && !isWithin24h(invoiceDetail) && (
                  <Button variant="outline" className="border-orange-300 text-orange-700 hover:bg-orange-50" onClick={() => openReturn(invoiceDetail.id)}>
                    <RotateCcw className="h-4 w-4 mr-2" /> Devolver NF-e
                  </Button>
                )}
                {invoiceDetail.status !== 'authorized' && (
                  <Button variant="outline" className="text-red-600 border-red-300" onClick={() => {
                    if (confirm('Tem certeza que deseja excluir esta NF-e?')) {
                      deleteMutation.mutate(invoiceDetail.id);
                      setShowDetailDialog(false);
                    }
                  }}>
                    <Trash2 className="h-4 w-4 mr-2" /> Excluir
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground">Nota fiscal não encontrada</div>
          )}
        </DialogContent>
      </Dialog>

      {/* Cancel Dialog */}
      <Dialog open={showCancelDialog} onOpenChange={(open) => { setShowCancelDialog(open); if (!open) setCancelJustification(''); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" /> Cancelar NF-e
            </DialogTitle>
            <DialogDescription>Esta ação é irreversível. A NF-e autorizada será cancelada junto à SEFAZ e as cobranças vinculadas serão automaticamente canceladas. O cancelamento só é permitido até 24 horas após a emissão.</DialogDescription>
          </DialogHeader>
          <div>
            <Label>Justificativa (mínimo 15 caracteres) *</Label>
            <Textarea
              value={cancelJustification}
              onChange={e => setCancelJustification(e.target.value)}
              placeholder="Informe o motivo do cancelamento..."
              rows={3}
            />
            <p className="text-xs text-muted-foreground mt-1">{cancelJustification.length}/15 caracteres mínimos</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCancelDialog(false)}>Voltar</Button>
            <Button
              variant="destructive"
              disabled={cancelJustification.length < 15 || cancelMutation.isPending}
              onClick={() => {
                if (selectedInvoiceId) {
                  cancelMutation.mutate({ id: selectedInvoiceId, justification: cancelJustification });
                }
              }}
            >
              {cancelMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Confirmar Cancelamento
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Return (Devolução) Dialog */}
      <Dialog open={showReturnDialog} onOpenChange={(open) => { setShowReturnDialog(open); if (!open) setReturnJustification(''); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-orange-600">
              <RotateCcw className="h-5 w-5" /> Devolução de NF-e
            </DialogTitle>
            <DialogDescription>
              O prazo de cancelamento (24h) desta NF-e já expirou. Será criada uma NF-e de devolução e as cobranças vinculadas à venda original serão automaticamente canceladas.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-800 rounded-lg p-3">
              <p className="text-sm text-orange-800 dark:text-orange-300 font-medium">O que acontecerá:</p>
              <ul className="text-sm text-orange-700 dark:text-orange-400 mt-1 space-y-1 list-disc list-inside">
                <li>Uma NF-e de devolução (entrada) será criada e transmitida à SEFAZ</li>
                <li>A NF-e de devolução referenciará a NF-e original (finNFe=4)</li>
                <li>As contas a receber vinculadas serão canceladas</li>
                <li>O estoque dos produtos será devolvido</li>
                <li>A NF-e original será marcada como "Devolvida"</li>
              </ul>
            </div>
            <div>
              <Label>Justificativa da devolução (mínimo 15 caracteres) *</Label>
              <Textarea
                value={returnJustification}
                onChange={e => setReturnJustification(e.target.value)}
                placeholder="Informe o motivo da devolução..."
                rows={3}
              />
              <p className="text-xs text-muted-foreground mt-1">{returnJustification.length}/15 caracteres mínimos</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowReturnDialog(false)}>Voltar</Button>
            <Button
              className="bg-orange-600 hover:bg-orange-700 text-white"
              disabled={returnJustification.length < 15 || returnMutation.isPending}
              onClick={() => {
                if (selectedInvoiceId) {
                  returnMutation.mutate({ id: selectedInvoiceId, justification: returnJustification });
                }
              }}
            >
              {returnMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Criar NF-e de Devolução
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Certificate Dialog */}
      <Dialog open={showCertDialog} onOpenChange={(open) => { setShowCertDialog(open); if (!open) { setCertFile(null); setCertPassword(''); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5" /> Importar Certificado Digital
            </DialogTitle>
            <DialogDescription>
              Importe o arquivo PFX/P12 do certificado digital A1. Os dados da empresa, CNPJ, validade e emissor serão extraídos automaticamente do certificado.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Arquivo do Certificado (PFX/P12) *</Label>
              <div className="mt-1">
                <Input
                  type="file"
                  accept=".pfx,.p12"
                  onChange={e => setCertFile(e.target.files?.[0] || null)}
                  className="cursor-pointer"
                />
              </div>
              {certFile && (
                <p className="text-xs text-muted-foreground mt-1">
                  Arquivo selecionado: {certFile.name} ({(certFile.size / 1024).toFixed(1)} KB)
                </p>
              )}
            </div>
            <div>
              <Label>Senha do Certificado *</Label>
              <Input
                type="password"
                value={certPassword}
                onChange={e => setCertPassword(e.target.value)}
                placeholder="Senha de acesso ao certificado"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCertDialog(false)}>Cancelar</Button>
            <Button onClick={handleCreateCert} disabled={createCertMutation.isPending || !certFile || !certPassword}>
              {createCertMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Importar Certificado
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
