import ContactPickerButton from "@/components/ContactPickerButton";
import { useActiveSellers, MultiSelect, multiMatch } from "@/lib/tableTools";
import { cidadeCanonica } from "@/lib/cidadePadrao";
import { hojeBR, agora, diaMaisBR, componentesBR, diaCalendario, diasEntre } from '@shared/tempo';
import { useState, useRef, useEffect, Fragment, useMemo, useDeferredValue } from "react";
import { getBrazilDateISO } from '@/lib/brazilTimezone';
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useDelegacaoMarks, TagDelegacao } from "@/components/SobDelegacaoBadge";
import { QuarentenaTag } from "@/components/QuarentenaTag";
import CopyButton from "@/components/CopyButton";
import { usePermissions } from "@/lib/permissions";

const CARD_ATIVOS = "Clientes Ativos";
import { safeParseWeekdays, formatWeekdays } from "@/lib/weekdayParser";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { ScrollArea } from "@/components/ui/scroll-area";
import SalesCardDetailsModal from "@/components/SalesCardDetailsModal";
import SaleEditModal from "@/components/SaleEditModal";
import NoSaleModal from "@/components/NoSaleModal";
import CustomerEditModal from "@/components/CustomerEditModal";
import GeocodeAllButton from "@/components/GeocodeAllButton";
import CustomerHistoryBox from "@/components/CustomerHistoryBox";
import VirtualServiceLogModal from "@/components/VirtualServiceLogModal";
import ActionHistoryModal from "@/components/ActionHistoryModal";
import ClienteDossieModal from "@/components/ClienteDossieModal";
import type { SalesCardWithRelations, Customer } from "@shared/schema";
import { AJUDA_SEMANA_ATENDIMENTO, ROTULO_SEMANA, normalizarSemana } from "@shared/visitSchedule";
import OmieInstanceBadge from "@/components/OmieInstanceBadge";
import { 
  Upload, 
  Download, 
  Search, 
  Users, 
  FileSpreadsheet,
  CheckCircle2,
  XCircle,
  Clock,
  AlertCircle,
  History,
  Calendar,
  ArrowLeft,
  Filter,
  X,
  Zap,
  Pencil,
  Plus,
  Phone,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  FileText,
  UserX,
  ShoppingCart,
  Loader2,
  MessageCircle,
  Send,
  RefreshCw,
  History,
  Info,
  BookUser
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { analisarTelefoneBR } from "@shared/telefone";

// 📞 nov/2026: situação do telefone para o selo e o filtro "Telefone".
//   valido = celular no padrão · fixo = fixo no padrão · invalido = vazio, inválido ou fora do padrão.
type SituacaoTel = { grupo: 'valido' | 'fixo' | 'invalido'; selo: string; dica: string };
function situacaoTelefone(phone: any): SituacaoTel {
  const a = analisarTelefoneBR(phone);
  if (a.situacao === 'manter') {
    return a.tipo === 'fixo'
      ? { grupo: 'fixo', selo: 'FIXO', dica: 'Telefone fixo — normalmente não tem WhatsApp. Se possível, cadastre o celular do responsável.' }
      : { grupo: 'valido', selo: '', dica: '' };
  }
  if (a.situacao === 'vazio') return { grupo: 'invalido', selo: 'SEM TELEFONE', dica: 'Cadastro sem telefone — preencha telefone e responsável (o próximo pedido exige).' };
  if (a.situacao === 'corrigir') return { grupo: 'invalido', selo: 'FORA DO PADRÃO', dica: `Número fora do padrão (${a.motivo}). Correto: ${a.novo}` };
  return { grupo: 'invalido', selo: 'TELEFONE INVÁLIDO', dica: `Telefone inválido (${a.motivo}) — corrija no cadastro.` };
}
const SEM_PERIODICIDADE = 'Sem periodicidade';
function rotuloPeriodicidade(p: any): string {
  const v = String(p || '').trim();
  if (!v) return SEM_PERIODICIDADE;
  return v === 'semanal' ? 'Semanal' : v === 'quinzenal' ? 'Quinzenal' : v === 'mensal' ? 'Mensal' : v.charAt(0).toUpperCase() + v.slice(1);
}
const TEL_INVALIDO = 'Inválido';
const TEL_SEM = 'Sem telefone';
const TEL_SEM_CONFIRMACAO = 'Sem confirmação';
const TEL_CONFIRMADO = 'Confirmado';
const TEL_FIXO = 'Fixo';
const TEL_CELULAR = 'Celular válido';
const TEL_SEM_NOTIF = 'Não recebe notificações';
const TEL_OPCOES = [TEL_INVALIDO, TEL_SEM, TEL_SEM_CONFIRMACAO, TEL_CONFIRMADO, TEL_FIXO, TEL_CELULAR, TEL_SEM_NOTIF];
import { useAuth } from "@/hooks/useAuth";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useMotivoInativacao } from "@/components/useMotivoInativacao";
import { format, differenceInDays } from "date-fns";
import { ptBR } from "date-fns/locale";

/**
 * ⓘ ao lado do título da coluna (nov/2026): substitui a antiga "Legenda das marcações".
 * Cada coluna explica o que mostra, as regras e as cores. Abre no clique (funciona no celular)
 * e não dispara a ordenação da coluna.
 */
function InfoColuna({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center justify-center h-4 w-4 rounded-full text-muted-foreground hover:text-primary align-middle shrink-0"
          aria-label={`Sobre a coluna ${titulo}`}
          title={`Sobre a coluna ${titulo}`}
          data-testid={`info-coluna-${titulo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-')}`}
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 text-xs font-normal normal-case leading-relaxed space-y-2 text-left" align="start" onClick={(e) => e.stopPropagation()}>
        <div className="text-sm font-semibold text-foreground">{titulo}</div>
        {children}
      </PopoverContent>
    </Popover>
  );
}

const LinhaInfo = ({ marca, children }: { marca?: React.ReactNode; children: React.ReactNode }) => (
  <div className="flex items-start gap-2">
    {marca ? <span className="shrink-0 mt-0.5">{marca}</span> : null}
    <span className="text-muted-foreground">{children}</span>
  </div>
);

const CORES_RECENCIA = (
  <LinhaInfo marca={
    <span className="flex gap-0.5">
      <span className="inline-block h-3.5 w-3.5 rounded bg-green-100 border" />
      <span className="inline-block h-3.5 w-3.5 rounded bg-yellow-100 border" />
      <span className="inline-block h-3.5 w-3.5 rounded bg-orange-100 border" />
      <span className="inline-block h-3.5 w-3.5 rounded bg-red-100 border" />
    </span>
  }>
    Cor pela distância até hoje: <b className="text-foreground">verde</b> até 7 dias · <b className="text-foreground">amarelo</b> até 15 · <b className="text-foreground">laranja</b> até 30 · <b className="text-foreground">vermelho</b> mais de 30 dias.
  </LinhaInfo>
);

function getDateRecencyClass(dateString: string | null | undefined): string {
  if (!dateString) return '';
  
  try {
    // Recencia por DIA DE CALENDARIO. differenceInDays(nowBrazil(), date) misturava um
    // instante falso com um instante real e a faixa de cor pulava +/- 1 dia na borda.
    const daysDiff = diasEntre(hojeBR(), diaCalendario(dateString));
    
    if (daysDiff <= 7) {
      return 'bg-green-100 dark:bg-green-900/30';
    } else if (daysDiff <= 15) {
      return 'bg-yellow-100 dark:bg-yellow-900/30';
    } else if (daysDiff <= 30) {
      return 'bg-orange-100 dark:bg-orange-900/30';
    } else {
      return 'bg-red-100 dark:bg-red-900/30';
    }
  } catch {
    return '';
  }
}
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// 📅 SEMANA DO MÊS (semanaAtendimento): rótulo curto para a coluna; o completo vai no title.
const SEMANA_CURTA: Record<string, string> = { toda: "Toda", impar: "1ª e 3ª", par: "2ª e 4ª", "1": "1ª", "2": "2ª", "3": "3ª", "4": "4ª", ultima: "Última" };
const semanaCurta = (v: any) => SEMANA_CURTA[normalizarSemana(v)] || "Toda";
const semanaLonga = (v: any) => ROTULO_SEMANA[normalizarSemana(v)] || "Toda semana";

// ── BUSCA de Clientes Ativos: razão social, nome fantasia, CNPJ/CPF, inscrição estadual,
// e-mail ou telefone. Sem acento/maiúscula; vários termos = todos precisam casar (em qualquer
// campo); termo numérico casa só pelos dígitos (aceita CNPJ/IE/telefone com ou sem pontuação,
// e telefone com ou sem o 55 do país).
const semAcento = (v: any) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const soDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");
type IndiceBusca = { texto: string; digitos: string };
function indiceBuscaCliente(ac: any): IndiceBusca {
  const c = ac?.customer || {};
  const texto = [c.companyName, c.name, c.fantasyName, ac?.fantasyNameImported, c.email, c.stateRegistration]
    .filter(Boolean).map(semAcento).join(" | ");
  const digitos = [c.cnpj, c.cpf, ac?.document, c.stateRegistration, c.phone]
    .map(soDigitos).filter(Boolean).join("|");
  return { texto, digitos };
}
function termosDaBusca(q: string): Array<{ t: string; d: string }> {
  return semAcento(q).trim().split(/\s+/).filter(Boolean).map((t) => ({ t, d: soDigitos(t) }));
}
function casaBusca(idx: IndiceBusca | undefined, termos: Array<{ t: string; d: string }>): boolean {
  if (termos.length === 0) return true;
  if (!idx) return false;
  return termos.every(({ t, d }) => {
    if (idx.texto.includes(t)) return true;
    // termo numérico (só dígitos e pontuação, ex.: 12.345.678/0001-90, (62) 99999-1234)
    if (d.length >= 2 && /^[\d.\-\/()+]+$/.test(t)) {
      if (idx.digitos.includes(d)) return true;
      if (d.startsWith("55") && d.length >= 12 && idx.digitos.includes(d.slice(2))) return true;
    }
    return false;
  });
}

interface ActiveCustomerWithVisits {
  id: string;
  document: string;
  documentType: string;
  fantasyNameImported: string | null;
  customerId: string | null;
  uploadId: string;
  matchStatus: string;
  isActive: boolean;
  activatedAt: string | null;
  deactivatedAt: string | null;
  customer?: {
    id: string;
    name: string;
    fantasyName: string | null;
    companyName?: string | null;
    cnpj?: string | null;
    cpf?: string | null;
    stateRegistration?: string | null;
    email?: string | null;
    phone: string;
    contact: string | null;
    address: string;
    city: string | null;
    neighborhood: string | null;
    // Campos de endereço/coordenada já vinham da API (o endpoint faz select *),
    // só não estavam declarados aqui. Declarados para a exportação de contatos.
    state?: string | null;
    zipCode?: string | null;
    latitude?: string | null;
    longitude?: string | null;
    sellerId: string;
    sellerName?: string;
    virtualService: boolean;
    weekdays?: string;
    visitPeriodicity?: string;
    isPositivatedThisMonth?: boolean | null;
    emQuarentena?: boolean;
    lastActivityDate?: string | null;
  };
  lastTwoVisits: Array<{ date: string; status: string }>;
  nextThreeVisits: Array<{ date: string; status: string }>;
  previousMonthTotal?: number;
  currentMonthTotal?: number;
}

// Função ROBUSTA para parsear weekdays - NUNCA quebra
// Suporta: arrays, PostgreSQL {}, JSON [], strings separadas por vírgula/semicolon/slash
function parseWeekdaysArray(input: any): string[] {
  const VALID_WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab', 'Dom'];
  
  if (!input) return [];
  
  let values: string[] = [];
  
  // Se é array, converte todos elementos para string
  if (Array.isArray(input)) {
    values = input.map(v => String(v || '').trim()).filter(v => v);
  }
  // Se é string
  else {
    const str = String(input || '').trim();
    if (!str) return [];
    
    // Se é PostgreSQL array: {Seg,Ter} ou {"Seg","Ter"}
    if (str.startsWith('{') && str.endsWith('}')) {
      const inner = str.slice(1, -1);
      values = inner.split(',').map(v => v.trim().replace(/^"|"$/g, '')).filter(v => v);
    }
    // Se é JSON array: ["Seg","Ter"] - SÓ tenta parse se for válido
    else if (str.startsWith('[') && str.endsWith(']') && str.includes('"')) {
      try {
        const parsed = JSON.parse(str);
        values = (Array.isArray(parsed) ? parsed : []).map(v => String(v || '').trim()).filter(v => v);
      } catch {
        // Falha silenciosa - não fazer nada
        values = [];
      }
    }
    // Se tem separadores: vírgula, semicolon, slash, ou " e "
    else if (str.includes(',') || str.includes(';') || str.includes('/') || str.includes(' e ')) {
      values = str.split(/[,;/]|\s+e\s+/).map(v => v.trim()).filter(v => v);
    }
    // Caso contrário: valor único
    else {
      values = [str];
    }
  }
  
  // Retorna APENAS valores válidos (Seg, Ter, Qua, etc)
  return values.filter(v => VALID_WEEKDAYS.includes(v));
}

export default function ActiveCustomers() {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'coordinator' || user?.role === 'administrative';
  // 🔒 Inativar cliente é EXCLUSIVO do Admin (o isAdmin acima é o grupo gestor e governa outros botões).
  const isStrictAdmin = user?.role === 'admin';
  const delegMarks = useDelegacaoMarks();
  const perms = usePermissions(); // gating de ações (admin bypass / só configurados)
  const [searchTerm, setSearchTerm] = useState("");
  const [activeTab, setActiveTab] = useState("list");
  const [selectedSeller, setSelectedSeller] = useState<string>("");
  const { sellerOptions, resolveSeller } = useActiveSellers();
  const [sellerMulti, setSellerMulti] = useState<string[]>([]);
  const [dayMulti, setDayMulti] = useState<string[]>([]);
  // Período (periodicidade) com múltipla escolha (nov/2026).
  const [periodMulti, setPeriodMulti] = useState<string[]>([]);
  const [selectedSemana, setSelectedSemana] = useState<string>("");
  // nov/2026: filtro de data = PERÍODO (de/até) da ÚLTIMA COMPRA do cliente.
  const [compraDe, setCompraDe] = useState<string>("");
  const [compraAte, setCompraAte] = useState<string>("");
  const [selectedVirtualType, setSelectedVirtualType] = useState<string>("");
  const [selectedPositivation, setSelectedPositivation] = useState<string>("");
  const [selectedCoords, setSelectedCoords] = useState<string>(""); // "", "com", "sem"
  // 📞 Filtro Telefone (múltipla escolha; casa se o cliente estiver em QUALQUER opção marcada).
  const [telMulti, setTelMulti] = useState<string[]>([]);
  const [cityMulti, setCityMulti] = useState<string[]>([]);
  const [neighborhoodMulti, setNeighborhoodMulti] = useState<string[]>([]);
  const [sortColumn, setSortColumn] = useState<'previousMonth' | 'currentMonth' | 'variation' | 'name' | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [showCardModal, setShowCardModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showNoSaleModal, setShowNoSaleModal] = useState(false);
  const [showCustomerEditModal, setShowCustomerEditModal] = useState(false);
  const [showPhoneEditModal, setShowPhoneEditModal] = useState(false);
  const [isLeadMode, setIsLeadMode] = useState(false);
  const [selectedCard, setSelectedCard] = useState<SalesCardWithRelations | null>(null);
  const [selectedCustomerForEdit, setSelectedCustomerForEdit] = useState<Customer | null>(null);
  const [phoneEditData, setPhoneEditData] = useState<{customerId: string; customerName: string; currentPhone: string; newPhone: string; currentContact: string; newContact: string}>({
    customerId: '', customerName: '', currentPhone: '', newPhone: '', currentContact: '', newContact: ''
  });
  const [showServiceLogModal, setShowServiceLogModal] = useState(false);
  const [serviceLogCustomer, setServiceLogCustomer] = useState<{id: string; name: string} | null>(null);
  const [showVirtualActionModal, setShowVirtualActionModal] = useState(false);
  const [virtualActionCustomer, setVirtualActionCustomer] = useState<{id: string; name: string} | null>(null);
  const [showActionHistoryModal, setShowActionHistoryModal] = useState(false);
  const [dossieCustomer, setDossieCustomer] = useState<{ id: string; name: string } | null>(null);
  const [actionHistoryCustomer, setActionHistoryCustomer] = useState<{id: string; name: string} | null>(null);
  const [showInactivateDialog, setShowInactivateDialog] = useState(false);
  const [customerToInactivate, setCustomerToInactivate] = useState<{id: string; name: string; activeCustomerId: string} | null>(null);
  const [motivoInativacao, setMotivoInativacao] = useState("");
  const [showLastOrderModal, setShowLastOrderModal] = useState(false);
  const [lastOrderCustomerId, setLastOrderCustomerId] = useState<string | null>(null);
  const [lastOrderData, setLastOrderData] = useState<any>(null);
  const [lastOrderLoading, setLastOrderLoading] = useState(false);
  const [selectedPersonType, setSelectedPersonType] = useState<string>("");
  const [segmentMulti, setSegmentMulti] = useState<string[]>([]);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<string>>(new Set());
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [bulkSeller, setBulkSeller] = useState("");
  const [bulkPeriodicity, setBulkPeriodicity] = useState("");
  const [bulkVirtualType, setBulkVirtualType] = useState("");
  const [bulkWeekdays, setBulkWeekdays] = useState<string[]>([]);
  const [bulkStartDate, setBulkStartDate] = useState("");
  const [bulkSemana, setBulkSemana] = useState("");
  const [bulkHolidayRule, setBulkHolidayRule] = useState("");
  const [bulkGeocode, setBulkGeocode] = useState(false);
  // 📞 Flags do telefone em massa (SOMENTE ADMIN — nov/2026).
  const [bulkNotif, setBulkNotif] = useState(""); // "", "bloquear", "liberar"
  const [bulkNotifMotivo, setBulkNotifMotivo] = useState("");
  const [bulkDispensa, setBulkDispensa] = useState(""); // "", "dispensar", "remover"
  const SEMANA_OPCOES: [string, string][] = [["toda","Toda semana"],["impar","1ª e 3ª do mês"],["par","2ª e 4ª do mês"],["1","1ª do mês"],["2","2ª do mês"],["3","3ª do mês"],["4","4ª do mês"],["ultima","Última do mês"]];
  const { toast } = useToast();
  const { pedirMotivo, MotivoModal } = useMotivoInativacao();

  const updatePhoneMutation = useMutation({
    mutationFn: async ({ customerId, phone, contact }: { customerId: string; phone: string; contact: string }) => {
      const response = await fetch(`/api/customers/${customerId}/phone`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ phone, contact })
      });
      if (!response.ok) throw new Error('Falha ao atualizar dados');
      return response.json();
    },
    onSuccess: () => {
      toast({ title: "Dados atualizados!", description: "O telefone e contato do cliente foram atualizados com sucesso." });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      setShowPhoneEditModal(false);
    },
    onError: (error: any) => {
      toast({ variant: "destructive", title: "Erro", description: error.message || "Falha ao atualizar dados" });
    }
  });

  const inactivateMutation = useMutation({
    // UNIFICADO: todo botão "Inativar" usa a MESMA ação (bulk-inactivate) — marca isActive=false
    // (E2-C: is_active é a única regra de ativo), tira o cliente da lista de Clientes Ativos E muda a situação para
    // "Inativo" na Gestão de Clientes. Antes este caminho usava /inactivate (exigia cardId) e só
    // atualizava a lista de ativos, deixando a Gestão desatualizada (mostrando "Ativo").
    mutationFn: async ({ customerId, motivo }: { customerId: string; activeCustomerId?: string; motivo: string }) => {
      const r: any = await apiRequest('POST', '/api/customers/bulk-inactivate', { ids: [customerId], motivo });
      return (r ?? {});
    },
    onSuccess: (data: any) => {
      toast({
        title: "Cliente inativado!",
        description: "Removido da lista de Clientes Ativos e marcado como Inativo na Gestão de Clientes.",
      });
      // Atualiza AS DUAS telas: Clientes Ativos (active-customers) e Gestão de Clientes (customers)
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      setShowInactivateDialog(false);
      setCustomerToInactivate(null);
    },
    onError: (error: any) => {
      toast({ variant: "destructive", title: "Erro", description: error.message || "Falha ao inativar cliente" });
    }
  });

  const handleInactivateCustomer = (e: React.MouseEvent, customerId: string, customerName: string, activeCustomerId: string) => {
    e.stopPropagation();
    setCustomerToInactivate({ id: customerId, name: customerName, activeCustomerId });
    setMotivoInativacao("");
    setShowInactivateDialog(true);
  };

  const handleViewLastOrder = async (e: React.MouseEvent, customerId: string) => {
    e.stopPropagation();
    console.log('[LastOrder] Opening modal for customer:', customerId);
    setLastOrderCustomerId(customerId);
    setLastOrderLoading(true);
    setShowLastOrderModal(true);
    setLastOrderData(null);
    
    try {
      console.log('[LastOrder] Fetching from:', `/api/customers/${customerId}/last-order`);
      const response = await fetch(`/api/customers/${customerId}/last-order`, {
        credentials: 'include'
      });
      
      console.log('[LastOrder] Response status:', response.status);
      
      if (!response.ok) {
        throw new Error('Falha ao buscar pedido');
      }
      
      const data = await response.json();
      console.log('[LastOrder] Data received:', data);
      
      if (!data.hasOrder) {
        setLastOrderData(null);
      } else {
        setLastOrderData(data);
      }
    } catch (error) {
      console.error('[LastOrder] Erro ao buscar último pedido:', error);
      toast({ 
        variant: "destructive", 
        title: "Erro", 
        description: "Não foi possível carregar o último pedido." 
      });
      setShowLastOrderModal(false);
    } finally {
      setLastOrderLoading(false);
    }
  };

  const confirmInactivate = () => {
    if (customerToInactivate) {
      if (motivoInativacao.trim().length < 5) {
        toast({ variant: "destructive", title: "Motivo obrigatório", description: "Informe ao menos 5 caracteres." });
        return;
      }
      inactivateMutation.mutate({
        customerId: customerToInactivate.id,
        activeCustomerId: customerToInactivate.activeCustomerId,
        motivo: motivoInativacao.trim(),
      });
    }
  };

  const handleEditPhone = (e: React.MouseEvent, customerId: string, customerName: string, currentPhone: string, currentContact: string) => {
    e.stopPropagation();
    setPhoneEditData({ customerId, customerName, currentPhone, newPhone: currentPhone, currentContact: currentContact || '', newContact: currentContact || '' });
    setShowPhoneEditModal(true);
  };

  const handleSavePhone = () => {
    if (!phoneEditData.newPhone.trim()) {
      toast({ variant: "destructive", title: "Erro", description: "Digite um telefone válido" });
      return;
    }
    if (!analisarTelefoneBR(phoneEditData.newPhone).valido) {
      toast({ variant: "destructive", title: "Telefone inválido", description: "Telefone inválido. Use celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX — números de preenchimento como 99999-9999 não são aceitos." });
      return;
    }
    // 👤 Responsável pelo telefone: obrigatório (nov/2026) — dez/2026: só para vendedor/telemarketing/motorista.
    {
      const resp = String(phoneEditData.newContact || '').replace(/\s+/g, ' ').trim();
      const exigeResp = ['vendedor', 'telemarketing', 'motorista'].includes((user as any)?.role || '');
      if (exigeResp && (resp.length < 2 || !/[A-Za-zÀ-ÿ]/.test(resp))) {
        toast({ variant: "destructive", title: "Responsável obrigatório", description: "Informe o nome do responsável pelo telefone." });
        return;
      }
    }
    updatePhoneMutation.mutate({ customerId: phoneEditData.customerId, phone: analisarTelefoneBR(phoneEditData.newPhone).novo || phoneEditData.newPhone, contact: phoneEditData.newContact });
  };

  const handleRowClick = async (customerId: string) => {
    try {
      const dateToUse = getBrazilDateISO();
      console.log('🔍 Abrindo card para customer:', customerId, 'data:', dateToUse);
      
      const response = await fetch(`/api/customers/${customerId}/sales-card/${dateToUse}`, {
        credentials: 'include'
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ Erro na resposta:', response.status, errorText);
        throw new Error(`Falha ao buscar card de vendas: ${response.status}`);
      }
      
      const card = await response.json();
      console.log('✅ Card carregado:', card);
      setSelectedCard(card);
      setShowCardModal(true);
    } catch (error) {
      console.error('❌ Erro ao abrir card de vendas:', error);
      toast({
        variant: "destructive",
        title: "Erro ao abrir card",
        description: error instanceof Error ? error.message : "Não foi possível carregar o card de vendas do cliente."
      });
    }
  };

  const handleActionClick = (e: React.MouseEvent, ac: ActiveCustomerWithVisits) => {
    e.stopPropagation();
    if (ac.customer?.id) {
      setVirtualActionCustomer({
        id: ac.customer.id,
        name: ac.customer.fantasyName || ac.customer.name
      });
      setShowVirtualActionModal(true);
    } else {
      // Cliente presente na lista mas SEM cadastro vinculado (customer nulo):
      // as ações de atendimento/pedido dependem do id do cadastro, então avisamos
      // em vez de o clique não fazer nada.
      toast({
        variant: "destructive",
        title: "Cliente sem cadastro vinculado",
        description: `${ac.fantasyNameImported || ac.document || 'Este cliente'} está na lista, mas ainda não possui um cadastro completo no sistema. Clique em "Atualizar Cadastros (SEFAZ)" para criar o cadastro e então será possível abrir o atendimento e efetuar pedidos.`,
      });
    }
  };

  const handleEditSale = (card: SalesCardWithRelations) => {
    setSelectedCard(card);
    setShowCardModal(false);
    setShowEditModal(true);
  };

  const handleNoSale = (card: SalesCardWithRelations) => {
    setSelectedCard(card);
    setShowCardModal(false);
    setShowNoSaleModal(true);
  };

  const closeModals = () => {
    setShowCardModal(false);
    setShowEditModal(false);
    setShowNoSaleModal(false);
    setShowCustomerEditModal(false);
    setSelectedCard(null);
    setSelectedCustomerForEdit(null);
  };

  const handleOpenServiceLog = (e: React.MouseEvent, customerId: string, customerName: string) => {
    e.stopPropagation();
    setServiceLogCustomer({ id: customerId, name: customerName });
    setShowServiceLogModal(true);
  };

  const handleEditCustomer = async (e: React.MouseEvent, customerId: string) => {
    e.stopPropagation();
    try {
      const response = await fetch(`/api/customers/${customerId}`, {
        credentials: 'include'
      });
      if (!response.ok) throw new Error('Falha ao carregar cliente');
      const customer = await response.json();
      setSelectedCustomerForEdit(customer);
      setShowCustomerEditModal(true);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Erro ao carregar cliente",
        description: "Não foi possível carregar os dados do cliente."
      });
    }
  };

  const handleCustomerEditClose = () => {
    setShowCustomerEditModal(false);
    setSelectedCustomerForEdit(null);
    setIsLeadMode(false);
    queryClient.invalidateQueries({ queryKey: ["/api/active-customers"] });
  };

  const handleNewLead = () => {
    setSelectedCustomerForEdit(null);
    setIsLeadMode(true);
    setShowCustomerEditModal(true);
  };

  const handleNewCustomer = () => {
    setSelectedCustomerForEdit(null);
    setIsLeadMode(false);
    setShowCustomerEditModal(true);
  };

  // Deep-link vindo da caixa "Ações do Cliente" de outras telas (Gestão de
  // Carteiras, Agenda, Mapa, Inbox): /clientes-ativos?acaoCliente=pedido|ultimo&clienteId=ID
  // Abre aqui o fluxo completo (card de vendas / último pedido) pelo id do cliente.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const acao = p.get("acaoCliente");
    const cid = p.get("clienteId");
    if (!acao || !cid) return;
    // Remove os parâmetros da URL para não repetir a ação ao atualizar a página.
    const url = new URL(window.location.href);
    url.searchParams.delete("acaoCliente");
    url.searchParams.delete("clienteId");
    window.history.replaceState({}, "", url.pathname + url.search);
    const fakeEvt = { stopPropagation: () => {} } as any;
    if (acao === "pedido") handleRowClick(cid);
    else if (acao === "ultimo") handleViewLastOrder(fakeEvt, cid);
  }, []);


  const { 
    data: activeCustomers = [], 
    isLoading: isLoadingCustomers,
    isError: isErrorCustomers,
    error: customerError
  } = useQuery<ActiveCustomerWithVisits[]>({
    queryKey: ["/api/active-customers"],
    retry: 2,
    // dez/2026 (lentidão no celular): era a cada 30s com staleTime 0 — a lista inteira (~2,4 MB)
    // era baixada e a tela toda redesenhada a cada meio minuto, travando o celular. Agora 2 min;
    // ao salvar algo (atendimento, cadastro) a lista continua sendo atualizada na hora.
    refetchInterval: 120000,
    staleTime: 20000,
  });

  // 📲 Status de confirmação de telefone por cliente (destacar em vermelho quem não confirmou em 24h)
  // 🔕 nov/2026: clientes marcados pelo admin para não receber notificações.
  const { data: _semNotif } = useQuery<{ ids: string[] }>({ queryKey: ["/api/notificacoes-bloqueadas"], queryFn: () => fetch('/api/notificacoes-bloqueadas', { credentials: 'include' }).then(r => r.ok ? r.json() : { ids: [] }), staleTime: 60_000 });
  const semNotificacao = useMemo(() => new Set((_semNotif?.ids || []).map(String)), [_semNotif]);
  const { data: phoneVerif = {} } = useQuery<Record<string, { status: string; over24h: boolean }>>({
    queryKey: ['/api/customers/phone-verification-status'],
    queryFn: () => fetch('/api/customers/phone-verification-status', { credentials: 'include' }).then(r => r.ok ? r.json() : {}),
    refetchInterval: 300000,
    staleTime: 60000,
  });

  // ── Atualização de cadastro via Receita/SEFAZ (job em background) ──
  // O botão dispara o job no servidor; a barra acompanha por polling (2s).
  const { data: receitaSync } = useQuery<any>({
    queryKey: ['/api/admin/cadastro-receita-sync/status'],
    queryFn: () => fetch('/api/admin/cadastro-receita-sync/status', { credentials: 'include' }).then(r => r.json()),
    refetchInterval: (query: any) => (query?.state?.data?.status === 'running' ? 2000 : false),
  });
  const startReceitaSyncMutation = useMutation({
    mutationFn: async () => apiRequest('POST', '/api/admin/cadastro-receita-sync/start'),
    onSuccess: () => {
      toast({ title: 'Atualização iniciada', description: 'Buscando dados oficiais (Receita/SEFAZ) em segundo plano. Contatos não serão alterados.' });
      queryClient.invalidateQueries({ queryKey: ['/api/admin/cadastro-receita-sync/status'] });
    },
    onError: (error: any) => {
      toast({ title: 'Não foi possível iniciar', description: error?.message || 'Erro ao iniciar atualização', variant: 'destructive' });
    },
  });
  const cancelReceitaSyncMutation = useMutation({
    mutationFn: async () => apiRequest('POST', '/api/admin/cadastro-receita-sync/cancel'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['/api/admin/cadastro-receita-sync/status'] }),
  });
  // Ao concluir, recarrega a lista p/ refletir os cadastros atualizados
  const receitaSyncStatus = receitaSync?.status;
  useEffect(() => {
    if (receitaSyncStatus === 'done' && !receitaSync?.fromSnapshot) {
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
    }
  }, [receitaSyncStatus]);

  // Query para estatísticas de atendimentos virtuais
  const { data: serviceLogsStats } = useQuery<{
    total: number;
    today: number;
    month: number;
    byAttendant: Array<{ attendant_name: string; count: string }>;
  }>({
    queryKey: ["/api/service-logs/stats"],
    retry: 1,
  });

  // nov/2026: ÚLTIMO ATENDIMENTO de qualquer tipo (virtual, presencial, pedido, não venda) e quem fez.
  const { data: ultimoAtend = {} } = useQuery<Record<string, { data: string; tipo: string; quem: string }>>({
    queryKey: ["/api/clientes/ultimo-atendimento"],
    queryFn: () => fetch('/api/clientes/ultimo-atendimento', { credentials: 'include' }).then(r => r.ok ? r.json() : {}),
    staleTime: 60000,
  });

  // Query para vendedores ativos (filtro) - endpoint dedicado server-side
  const { data: activeSellers = [] } = useQuery<Array<{ id: string; name: string; allIds?: string[] }>>({
    queryKey: ["/api/sellers/active"],
    staleTime: 30000,
  });

  const generateVisitsMutation = useMutation({
    mutationFn: async () => {
      // Motor unificado: regera pela Agenda da Carteira (honra semana do mês fixa + âncora na Data de Início do Fornecimento / último dia de visita).
      const response = await fetch("/api/admin/visits/generate-from-1-0", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ apply: true, count: 4, replaceFuture: true })
      });
      if (!response.ok) {
        const error = await response.text();
        throw new Error(error || "Erro ao gerar agendamentos");
      }
      return response.json();
    },
    onSuccess: (data: any) => {
      console.log('✅ Geração de agendamentos iniciada:', data);
      toast({ 
        title: "✅ Gerando agendamentos!", 
        description: `Ancorado na Data de Início do Fornecimento (ou, em branco, no último dia de visita conforme periodicidade e dia de rota) — ${data?.comAncora ?? 0} cliente(s) com âncora. As próximas visitas estão sendo criadas em segundo plano.`
      });
      setTimeout(() => queryClient.invalidateQueries({ queryKey: ["/api/active-customers"] }), 8000);
    },
    onError: (error: any) => {
      console.error('❌ Erro ao regenerar agendamentos:', error);
      const message = error.message || "Erro ao gerar agendamentos";
      toast({ title: "❌ Erro", description: message, variant: "destructive" });
    }
  });

  const handleDownloadTemplate = () => {
    window.location.href = "/api/active-customers/template";
  };

  const handleExportContacts = () => {
    const dataToExport = filteredCustomers.map((ac) => {
      const prev = ac.previousMonthTotal || 0;
      const curr = ac.currentMonthTotal || 0;
      let variacao = '-';
      if (prev === 0 && curr > 0) variacao = '+100%';
      else if (prev > 0) variacao = `${(((curr - prev) / prev) * 100).toFixed(0)}%`;

      const lastLog = ac.customer?.id ? (ultimoAtend as any)[ac.customer.id] : null;

      return {
        'Status': ac.matchStatus === 'matched' ? 'Encontrado' : 'Não encontrado',
        'CPF/CNPJ': ac.document || '',
        'Nome': ac.customer?.fantasyName || ac.customer?.name || ac.fantasyNameImported || '',
        // Bloco de endereço: sem ele a planilha lista os nomes mas não mostra o
        // que falta corrigir em cada cadastro. Ordenar por "Endereço" joga os
        // vazios para o topo — é a lista de trabalho de quem corrige cadastro.
        'Endereço': ac.customer?.address || '',
        'Bairro': ac.customer?.neighborhood || '',
        'CEP': ac.customer?.zipCode || '',
        'Cidade': ac.customer?.city || '',
        'UF': ac.customer?.state || '',
        'Coordenada': (ac.customer?.latitude && ac.customer?.longitude) ? 'SIM' : 'NÃO',
        'Coordenadas (Lat,Long)': (() => {
          const la = (ac.customer as any)?.latitude;
          const lo = (ac.customer as any)?.longitude;
          if (la == null || la === '' || lo == null || lo === '') return '';
          const nla = Number(la), nlo = Number(lo);
          return (isNaN(nla) || isNaN(nlo)) ? `${la},${lo}` : `${nla.toFixed(6)},${nlo.toFixed(6)}`;
        })(),
        'Telefone': ac.customer?.phone || '',
        'Situação do Telefone': (() => { const st = situacaoTelefone(ac.customer?.phone); return st.grupo === 'valido' ? 'Válido' : st.grupo === 'fixo' ? 'Fixo' : st.selo; })(),
        'Vendedor': ac.customer?.sellerName || '',
        'Segmento': (ac.customer as any)?.segmentoPrincipal || '',
        'Tipo': ac.customer?.virtualService ? 'Virtual' : 'Presencial',
        'Dia da Rota': ac.customer?.weekdays ? formatWeekdays(ac.customer.weekdays) : '',
        'Periodicidade': ac.customer?.visitPeriodicity === 'semanal' ? 'Semanal' : ac.customer?.visitPeriodicity === 'quinzenal' ? 'Quinzenal' : ac.customer?.visitPeriodicity === 'mensal' ? 'Mensal' : ac.customer?.visitPeriodicity || '',
        'Semana do mês': ac.customer ? semanaLonga((ac.customer as any)?.semanaAtendimento) : '',
        'Positivado': ac.customer?.isPositivatedThisMonth === true ? 'SIM' : 'NÃO',
        'Mês Anterior': prev > 0 ? prev.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '0,00',
        'Mês Atual': curr > 0 ? curr.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '0,00',
        'Variação': variacao,
        'Última Compra': ac.customer?.lastActivityDate ? format(new Date(ac.customer.lastActivityDate), 'dd/MM/yyyy', { locale: ptBR }) : '',
        'Último Atendimento': lastLog ? format(new Date(lastLog.data), 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '',
        'Tipo do Atendimento': lastLog?.tipo || '',
        'Atendido por': lastLog?.quem || '',
        'Próximas Visitas': ac.nextThreeVisits.length > 0 ? ac.nextThreeVisits.sort((a, b) => a.date.localeCompare(b.date)).map(v => { try { const [y, m, d] = v.date.split('-'); return `${d}/${m}`; } catch { return ''; } }).filter(Boolean).join(', ') : '',
      };
    });

    if (dataToExport.length === 0) {
      toast({
        title: 'Nenhum cliente para exportar',
        description: 'Aplique filtros ou verifique se há clientes na lista',
        variant: 'destructive'
      });
      return;
    }

    const headers = ['Status', 'CPF/CNPJ', 'Nome', 'Endereço', 'Bairro', 'CEP', 'Cidade', 'UF', 'Coordenada', 'Coordenadas (Lat,Long)', 'Telefone', 'Situação do Telefone', 'Vendedor', 'Segmento', 'Tipo', 'Dia da Rota', 'Periodicidade', 'Semana do mês', 'Positivado', 'Mês Anterior', 'Mês Atual', 'Variação', 'Última Compra', 'Último Atendimento', 'Tipo do Atendimento', 'Atendido por', 'Próximas Visitas'];
    const csvContent = [
      headers.join(';'),
      ...dataToExport.map(row =>
        headers.map(h => `"${(String((row as any)[h]) || '').replace(/"/g, '""')}"`).join(';')
      )
    ].join('\n');

    const BOM = '\uFEFF';
    const blob = new Blob([BOM + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `contatos_clientes_${hojeBR()}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);

    toast({
      title: 'Contatos exportados',
      description: `${dataToExport.length} clientes exportados com sucesso`
    });
  };

  // Lista de vendedores ativos (filtrado no servidor)
  const sellers = activeSellers;

  // Obter lista única de dias de rota
  const daysOfRoute = Array.from(
    new Set(
      activeCustomers
        .filter(ac => ac.customer?.weekdays)
        .flatMap(ac => parseWeekdaysArray(ac.customer?.weekdays))
    )
  ).sort();
  // Opção especial no filtro de Dia: clientes SEM dia de rota cadastrado (weekdays vazio).
  const SEM_DIA_ROTA = "Sem dia de rota";
  const dayFilterOptions = [SEM_DIA_ROTA, ...daysOfRoute];

  // Obter lista única de periodicidades
  const periodicities = Array.from(
    new Set(
      activeCustomers
        .filter(ac => ac.customer?.visitPeriodicity)
        .map(ac => ac.customer?.visitPeriodicity)
        .filter(Boolean) as string[]
    )
  ).sort();

  const periodOptions = [
    ...['Semanal', 'Quinzenal', 'Mensal'].filter((r) => periodicities.some((p) => rotuloPeriodicidade(p) === r)),
    ...periodicities.map(rotuloPeriodicidade).filter((r) => !['Semanal', 'Quinzenal', 'Mensal', SEM_PERIODICIDADE].includes(r)),
    ...(activeCustomers.some((ac) => ac.customer && !ac.customer.visitPeriodicity) ? [SEM_PERIODICIDADE] : []),
  ];

  // Padroniza nomes de cidade: agrupa variações (acento, caixa, sufixo " (UF)")
  // sob um único rótulo, escolhendo a melhor grafia existente entre as variações.
  // Cidade PADRONIZADA (nomenclatura unica em todo o Integra): mapeia p/ o nome oficial GO/DF.
  const cityLabelOf = (c?: string | null) => cidadeCanonica(c);
  const cities = Array.from(new Set(activeCustomers.map(ac => cidadeCanonica(ac.customer?.city)).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const neighborhoods = Array.from(
    new Set(
      activeCustomers
        .filter(ac => cityMulti.length === 0 || cityMulti.includes(cityLabelOf(ac.customer?.city)))
        .map(ac => ac.customer?.neighborhood?.trim())
        .filter(Boolean) as string[]
    )
  ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const segmentOptions = Array.from(
    new Set(
      activeCustomers
        .map(ac => ac.customer?.segmentoPrincipal)
        .filter(Boolean) as string[]
    )
  ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const SEM_SEGMENTO = "(Sem segmento)";
  const segmentFilterOptions = [
    ...segmentOptions,
    ...(activeCustomers.some(ac => !ac.customer?.segmentoPrincipal) ? [SEM_SEGMENTO] : []),
  ];

  // Função para calcular variação percentual
  const calcVariation = (prev: number, curr: number): number => {
    if (prev === 0 && curr === 0) return -Infinity; // Sem atividade = último na ordenação
    if (prev === 0 && curr > 0) return Infinity; // Novo cliente = primeiro na ordenação
    return ((curr - prev) / prev) * 100;
  };

  // Função para alternar ordenação
  const handleSort = (column: 'previousMonth' | 'currentMonth' | 'variation' | 'name') => {
    if (sortColumn === column) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(column);
      setSortDirection(column === 'name' ? 'asc' : 'desc');
    }
  };

  // Índice de busca pré-calculado (1x por carga da lista) + termo adiado: digitar não trava a tela.
  const indiceBusca = useMemo(() => {
    const m = new Map<string, IndiceBusca>();
    for (const ac of activeCustomers) m.set(ac.id, indiceBuscaCliente(ac));
    return m;
  }, [activeCustomers]);
  const buscaAdiada = useDeferredValue(searchTerm);
  const termosBusca = useMemo(() => termosDaBusca(buscaAdiada), [buscaAdiada]);

  const filteredCustomers = activeCustomers
    .filter((ac) => {
      // Filtro de busca: razão social, fantasia, CNPJ/CPF, IE, e-mail ou telefone
      const matchesSearch = casaBusca(indiceBusca.get(ac.id), termosBusca);
      
      // Filtro de vendedor (verifica todos os IDs equivalentes entre instâncias)
      let matchesSeller = !selectedSeller;
      if (selectedSeller && ac.customer?.sellerId) {
        const sellerEntry = activeSellers.find(s => s.id === selectedSeller);
        const sellerIds = sellerEntry?.allIds || [selectedSeller];
        matchesSeller = sellerIds.includes(ac.customer.sellerId);
      }
      
      // Filtro de dia de rota (múltipla escolha): casa se QUALQUER dia selecionado
      // estiver entre os dias de rota do cliente.
      const custDays = ac.customer?.weekdays ? parseWeekdaysArray(ac.customer.weekdays) : [];
      const matchesDayOfRoute = dayMulti.length === 0
        || (dayMulti.includes(SEM_DIA_ROTA) && custDays.length === 0)
        || custDays.some((d) => dayMulti.includes(d));
      
      // Filtro de periodicidade
      const matchesPeriodicity = multiMatch(periodMulti, rotuloPeriodicidade(ac.customer?.visitPeriodicity));
      const matchesSemana = !selectedSemana || (String((ac.customer as any)?.semanaAtendimento || 'toda') === selectedSemana);
      
      // Filtro de tipo (virtual/presencial)
      const matchesVirtualType = !selectedVirtualType || 
        (selectedVirtualType === "virtual" ? ac.customer?.virtualService === true : ac.customer?.virtualService === false);
      
      // Filtro de período (de/até) pela DATA DA ÚLTIMA COMPRA — mesmo dia mostrado na coluna "Última Compra".
      let matchesDate = true;
      if (compraDe || compraAte) {
        const lc = ac.customer?.lastActivityDate;
        const dt = lc ? new Date(lc) : null;
        if (!dt || isNaN(dt.getTime())) matchesDate = false;
        else {
          const dia = format(dt, 'yyyy-MM-dd');
          const [ini, fim] = compraDe && compraAte && compraDe > compraAte ? [compraAte, compraDe] : [compraDe, compraAte];
          matchesDate = (!ini || dia >= ini) && (!fim || dia <= fim);
        }
      }
      
      // Filtro de positivação
      const matchesPositivation = !selectedPositivation || 
        (selectedPositivation === "sim" ? ac.customer?.isPositivatedThisMonth === true : ac.customer?.isPositivatedThisMonth !== true);
      
      const matchesCity = cityMulti.length === 0 || cityMulti.includes(cityLabelOf(ac.customer?.city));
      const matchesNeighborhood = multiMatch(neighborhoodMulti, ac.customer?.neighborhood?.trim() || '');
      
      const matchesSellerMulti = multiMatch(sellerMulti, resolveSeller(ac.customer?.sellerName || ac.customer?.sellerId));
      const ptDigits = (ac.document || '').replace(/\D/g, '');
      const personType = (ac.customer as any)?.customerType || (ptDigits.length === 14 ? 'pessoa_juridica' : ptDigits.length === 11 ? 'pessoa_fisica' : '');
      const matchesPersonType = !selectedPersonType || personType === selectedPersonType;
      const matchesSegment = multiMatch(segmentMulti, ac.customer?.segmentoPrincipal || SEM_SEGMENTO);
      // Filtro de coordenadas (com/sem lat-long no cadastro)
      const hasCoords = !!((ac.customer as any)?.latitude && (ac.customer as any)?.longitude);
      const matchesCoords = !selectedCoords || (selectedCoords === 'com' ? hasCoords : !hasCoords);
      // Filtro de telefone: válido (celular no padrão) / inválido (vazio, inválido ou fora do padrão) / fixo
      let matchesTelefone = true;
      if (telMulti.length) {
        const a = analisarTelefoneBR(ac.customer?.phone);
        const pv = ac.customer?.id ? (phoneVerif as any)[ac.customer.id] : null;
        const confirmado = !!(pv && pv.status === 'confirmed');
        const tags = new Set<string>();
        if (a.situacao === 'vazio') tags.add(TEL_SEM);
        else if (a.situacao !== 'manter') tags.add(TEL_INVALIDO);
        else {
          tags.add(a.tipo === 'fixo' ? TEL_FIXO : TEL_CELULAR);
          tags.add(confirmado ? TEL_CONFIRMADO : TEL_SEM_CONFIRMACAO);
        }
        if (ac.customer?.id && semNotificacao.has(String(ac.customer.id))) tags.add(TEL_SEM_NOTIF);
        matchesTelefone = telMulti.some((o) => tags.has(o));
      }
      return matchesSearch && matchesSeller && matchesSellerMulti && matchesDayOfRoute && matchesPeriodicity && matchesSemana && matchesVirtualType && matchesDate && matchesPositivation && matchesCity && matchesNeighborhood && matchesPersonType && matchesSegment && matchesCoords && matchesTelefone;
    })
    .sort((a, b) => {
      if (!sortColumn) return 0;

      if (sortColumn === 'name') {
        const an = String(a.customer?.fantasyName || a.customer?.name || a.fantasyNameImported || '');
        const bn = String(b.customer?.fantasyName || b.customer?.name || b.fantasyNameImported || '');
        const cmp = an.localeCompare(bn, 'pt-BR', { sensitivity: 'base' });
        return sortDirection === 'asc' ? cmp : -cmp;
      }

      let aValue: number, bValue: number;

      if (sortColumn === 'previousMonth') {
        aValue = a.previousMonthTotal || 0;
        bValue = b.previousMonthTotal || 0;
      } else if (sortColumn === 'currentMonth') {
        aValue = a.currentMonthTotal || 0;
        bValue = b.currentMonthTotal || 0;
      } else {
        aValue = calcVariation(a.previousMonthTotal || 0, a.currentMonthTotal || 0);
        bValue = calcVariation(b.previousMonthTotal || 0, b.currentMonthTotal || 0);
      }
      
      if (sortDirection === 'asc') {
        return aValue - bValue;
      }
      return bValue - aValue;
    });

  // nov/2026: soma de Mês Anterior / Mês Atual dos clientes VISÍVEIS (obedece busca e filtros).
  const somaMesAnterior = filteredCustomers.reduce((t, ac) => t + (Number(ac.previousMonthTotal) || 0), 0);
  const somaMesAtual = filteredCustomers.reduce((t, ac) => t + (Number(ac.currentMonthTotal) || 0), 0);
  // dez/2026 (lentidão no celular): desenhar as ~950 linhas de uma vez criava ~50 mil elementos
  // na tela, e cada clique/abertura de janela redesenhava tudo. Agora desenha um lote e vai
  // carregando mais ao rolar (ou no botão "Mostrar mais"). Busca, filtros, somas, seleção e
  // exportação continuam valendo para a lista INTEIRA.
  const LOTE_LINHAS = typeof window !== 'undefined' && window.innerWidth < 768 ? 40 : 120;
  const [limiteLinhas, setLimiteLinhas] = useState(LOTE_LINHAS);
  useEffect(() => { setLimiteLinhas(LOTE_LINHAS); }, [filteredCustomers.length, sortColumn, sortDirection]); // eslint-disable-line react-hooks/exhaustive-deps
  const sentinelaLinhasRef = useRef<HTMLTableRowElement | null>(null);
  const temMaisLinhas = filteredCustomers.length > limiteLinhas;
  useEffect(() => {
    const el = sentinelaLinhasRef.current;
    if (!el || !temMaisLinhas || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((ents) => {
      if (ents.some((e) => e.isIntersecting)) setLimiteLinhas((n) => n + LOTE_LINHAS);
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [temMaisLinhas, limiteLinhas]); // eslint-disable-line react-hooks/exhaustive-deps
  const fmtSoma = (v: number) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const selectableIds = filteredCustomers.map((ac: any) => ac.customer?.id).filter(Boolean) as string[];
  const allCustomersSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedCustomerIds.has(id));
  const toggleCustomer = (id?: string) => { if (!id) return; setSelectedCustomerIds((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  const toggleSelectAllCustomers = () => { setSelectedCustomerIds((prev) => { if (selectableIds.length > 0 && selectableIds.every((id) => prev.has(id))) return new Set(); return new Set(selectableIds); }); };
  const bulkUpdateMutation = useMutation({
    mutationFn: async () => {
      const ids = Array.from(selectedCustomerIds);
      const fields: any = {};
      if (bulkSeller) fields.sellerId = bulkSeller;
      if (bulkPeriodicity) fields.visitPeriodicity = bulkPeriodicity;
      if (bulkSemana) fields.semanaAtendimento = bulkSemana;
      if (bulkWeekdays.length) fields.weekdays = bulkWeekdays;
      if (bulkStartDate) fields.serviceStartDate = bulkStartDate;
      if (bulkVirtualType) fields.virtualService = bulkVirtualType === 'virtual';
      if (bulkHolidayRule) fields.holidayRule = bulkHolidayRule;
      let updated = 0; let agendaRegen = 0;
      if (Object.keys(fields).length > 0) {
        const r: any = await apiRequest('POST', '/api/customers/bulk-update', { ids, fields });
        const j = (r ?? {});
        updated = j.updated ?? 0;
        agendaRegen = j.agendaRegenerada ?? 0;
      }
      // Flag "Atualizar coordenadas": geocodifica SOMENTE os clientes selecionados (segundo plano).
      let geocodeCount = 0;
      if (bulkGeocode && ids.length > 0) {
        const g: any = await apiRequest('POST', '/api/admin/customers/geocode-all', { apply: true, recalc: true, customerIds: ids });
        const gj = (g ?? {});
        geocodeCount = gj.candidates ?? ids.length;
      }
      // Flags do telefone (só admin): notificações e dispensa de confirmação.
      let flags: any = null;
      if (isStrictAdmin && ids.length > 0 && (bulkNotif || bulkDispensa)) {
        flags = await apiRequest('POST', '/api/admin/customers/bulk-flags-telefone', {
          ids,
          ...(bulkNotif ? { notificacoes: bulkNotif, motivo: bulkNotifMotivo } : {}),
          ...(bulkDispensa ? { dispensaConfirmacao: bulkDispensa } : {}),
        });
      }
      return { updated, agendaRegen, geocoded: bulkGeocode, geocodeCount, hadFields: Object.keys(fields).length > 0, flags };
    },
    onSuccess: (res: any) => {
      const parts: string[] = [];
      if (res.hadFields) parts.push(`${res.updated ?? 0} de ${selectedCustomerIds.size} cliente(s) alterado(s)`);
      if (res.agendaRegen > 0) parts.push(`agenda de ${res.agendaRegen} cliente(s) regenerada a partir da nova Data de Início`);
      if (res.geocoded) parts.push(`coordenadas de ${res.geocodeCount} cliente(s) sendo buscadas em segundo plano`);
      if (res.flags) {
        if (bulkNotif) parts.push(`notificações ${bulkNotif === 'bloquear' ? 'bloqueadas' : 'liberadas'} em ${res.flags.notificacoes ?? 0} cliente(s)`);
        if (bulkDispensa) parts.push(`confirmação ${bulkDispensa === 'dispensar' ? 'dispensada' : 'voltou a ser exigida'} em ${res.flags.dispensas ?? 0} cliente(s)`);
        if (res.flags.semTelefone) parts.push(`${res.flags.semTelefone} sem telefone válido (dispensa não aplicada)`);
        queryClient.invalidateQueries({ queryKey: ['/api/notificacoes-bloqueadas'] });
        queryClient.invalidateQueries({ queryKey: ['/api/customers/phone-verification-status'] });
      }
      toast({ title: "Concluído", description: parts.join(' · ') || 'Nada para alterar.' });
      setShowBulkModal(false); setSelectedCustomerIds(new Set()); setBulkSeller(""); setBulkPeriodicity(""); setBulkSemana(""); setBulkWeekdays([]); setBulkStartDate(""); setBulkVirtualType(""); setBulkGeocode(false); setBulkNotif(""); setBulkNotifMotivo(""); setBulkDispensa("");
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
    },
    onError: (e: any) => { toast({ title: "Erro na edição em massa", description: e?.message || String(e), variant: "destructive" }); },
  });

  const bulkInactivateMutation = useMutation({
    mutationFn: async (motivo: string) => {
      const ids = Array.from(selectedCustomerIds);
      const r: any = await apiRequest('POST', '/api/customers/bulk-inactivate', { ids, motivo });
      return (r ?? {});
    },
    onSuccess: (res: any) => {
      const extra: string[] = [];
      if (res.alreadyInactive) extra.push(`${res.alreadyInactive} já estavam inativos`);
      if (res.deletedCards) extra.push(`${res.deletedCards} agendamento(s) futuro(s) removido(s)`);
      toast({ title: "Inativação em massa concluída", description: `${res.inactivated ?? 0} cliente(s) inativado(s)${extra.length ? ' · ' + extra.join(' · ') : ''}.` });
      setSelectedCustomerIds(new Set());
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
    },
    onError: (e: any) => { toast({ title: "Erro na inativação em massa", description: e?.message || String(e), variant: "destructive" }); },
  });

  const formatDocument = (doc: string, type: string) => {
    if (type === "cpf" && doc.length === 11) {
      return `${doc.slice(0, 3)}.${doc.slice(3, 6)}.${doc.slice(6, 9)}-${doc.slice(9)}`;
    }
    if (type === "cnpj" && doc.length === 14) {
      return `${doc.slice(0, 2)}.${doc.slice(2, 5)}.${doc.slice(5, 8)}/${doc.slice(8, 12)}-${doc.slice(12)}`;
    }
    return doc;
  };

  const getVisitStatusBadge = (status: string) => {
    switch (status) {
      case "completed":
        return <Badge variant="default" className="bg-green-500">Realizada</Badge>;
      case "missed":
        return <Badge variant="destructive">Perdida</Badge>;
      case "scheduled":
        return <Badge variant="secondary">Agendada</Badge>;
      case "cancelled":
        return <Badge variant="outline">Cancelada</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const stats = {
    total: activeCustomers.length,
    matched: activeCustomers.filter(ac => ac.matchStatus === "matched").length,
    unmatched: activeCustomers.filter(ac => ac.matchStatus === "unmatched").length,
    virtual: activeCustomers.filter(ac => ac.customer?.virtualService).length,
  };

  // Mostrar erro se houver
  if (isErrorCustomers) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-green-50 to-orange-50 p-6 flex items-center justify-center">
        <div className="max-w-md bg-white rounded-lg shadow-lg p-8 text-center">
          <div className="text-4xl mb-4">⚠️</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">Erro ao carregar clientes</h2>
          <p className="text-gray-600 mb-6">{customerError?.message || "Não foi possível carregar a lista de clientes ativos"}</p>
          <button
            onClick={() => window.location.reload()}
            className="px-6 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
            data-testid="button-reload"
          >
            Recarregar Página
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4 space-y-6">
      {MotivoModal}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("/")}
              className="hover:bg-gray-100"
              data-testid="button-back-dashboard"
            >
              <ArrowLeft className="h-4 w-4 mr-1" />
              Dashboard
            </Button>
          </div>
          <h1 className="text-2xl font-bold flex items-center gap-2" data-testid="page-title">
            <Users className="h-6 w-6" />
            Clientes Ativos
          </h1>
          <p className="text-muted-foreground">
            Gerencie a lista de clientes ativos para rotas e visitas
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <GeocodeAllButton />
          {isAdmin && (
            <Button
              className="bg-blue-600 hover:bg-blue-700 text-white"
              onClick={() => startReceitaSyncMutation.mutate()}
              disabled={receitaSync?.status === 'running' || startReceitaSyncMutation.isPending}
              title="Atualiza cadastro (razão social, endereço, cidade, UF, CEP e inscrição estadual) dos clientes ativos com dados faltantes, usando os dados oficiais do CNPJ (Receita/SEFAZ/CNPJ.ws). Contatos não são alterados."
              data-testid="button-receita-sync"
            >
              {receitaSync?.status === 'running' ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-2" />
              )}
              Atualizar Cadastros (SEFAZ)
            </Button>
          )}
          <Button
            className="bg-blue-600 hover:bg-blue-700 text-white"
            onClick={handleNewCustomer}
            data-testid="button-new-customer"
          >
            <Plus className="h-4 w-4 mr-2" />
            Novo Cliente
          </Button>
          <Button
            className="bg-purple-600 hover:bg-purple-700 text-white"
            onClick={handleNewLead}
            data-testid="button-new-lead"
          >
            <Plus className="h-4 w-4 mr-2" />
            Novo Lead
          </Button>
          <Button
            className="bg-slate-600 hover:bg-slate-700 text-white"
            onClick={handleDownloadTemplate}
            data-testid="button-download-template"
          >
            <Download className="h-4 w-4 mr-2" />
            Template
          </Button>
          <Button
            className="bg-green-600 hover:bg-green-700 text-white"
            onClick={handleExportContacts}
            data-testid="button-export-contacts"
          >
            <FileSpreadsheet className="h-4 w-4 mr-2" />
            Exportar Contatos
          </Button>
          <Button
            onClick={() => generateVisitsMutation.mutate()}
            disabled={generateVisitsMutation.isPending}
            className="bg-blue-600 hover:bg-blue-700"
            data-testid="button-generate-visits"
          >
            <Zap className="h-4 w-4 mr-2" />
            {generateVisitsMutation.isPending ? "Gerando..." : "Gerar Agendamentos"}
          </Button>
        </div>
      </div>

      {receitaSync && receitaSync.status && receitaSync.status !== 'idle' && (
        <Card className="border-blue-300 bg-blue-50/60 dark:bg-blue-900/10" data-testid="card-receita-sync-progress">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-medium">
                {receitaSync.status === 'running' && <Loader2 className="h-4 w-4 animate-spin text-blue-600" />}
                <span>
                  Atualização de cadastro (Receita/SEFAZ)
                  {receitaSync.status === 'running' && receitaSync.current ? ` — consultando: ${receitaSync.current}` : ''}
                  {receitaSync.status === 'done' ? ' — concluída' : ''}
                  {receitaSync.status === 'cancelled' ? ' — cancelada' : ''}
                  {receitaSync.status === 'error' ? ' — erro' : ''}
                  {receitaSync.fromSnapshot ? ' (última execução)' : ''}
                </span>
              </div>
              {receitaSync.status === 'running' && (
                <Button size="sm" variant="outline" className="border-red-300 text-red-600 hover:bg-red-50" onClick={() => cancelReceitaSyncMutation.mutate()} data-testid="button-receita-sync-cancel">
                  <X className="h-4 w-4 mr-1" /> Cancelar
                </Button>
              )}
            </div>
            <Progress value={receitaSync.total > 0 ? Math.round((receitaSync.done / receitaSync.total) * 100) : 0} className="h-3" />
            <p className="text-xs text-muted-foreground">
              {receitaSync.done} de {receitaSync.total} clientes — {receitaSync.updated} atualizados · {receitaSync.skipped} sem mudança · {receitaSync.failed} falhas
              {receitaSync.lastErrors && receitaSync.lastErrors.length > 0 ? ` · último erro: ${receitaSync.lastErrors[receitaSync.lastErrors.length - 1].name}` : ''}
            </p>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card data-testid="card-stat-total">
          <CardHeader className="pb-2">
            <CardDescription>Total na Lista</CardDescription>
            <CardTitle className="text-2xl">{stats.total}</CardTitle>
          </CardHeader>
        </Card>
        <Card data-testid="card-stat-matched">
          <CardHeader className="pb-2">
            <CardDescription>Encontrados no Sistema</CardDescription>
            <CardTitle className="text-2xl text-green-600">{stats.matched}</CardTitle>
          </CardHeader>
        </Card>
        <Card data-testid="card-stat-unmatched">
          <CardHeader className="pb-2">
            <CardDescription>Não Encontrados</CardDescription>
            <CardTitle className="text-2xl text-orange-600">{stats.unmatched}</CardTitle>
          </CardHeader>
        </Card>
        <Card data-testid="card-stat-virtual">
          <CardHeader className="pb-2">
            <CardDescription>Virtuais</CardDescription>
            <CardTitle className="text-2xl text-blue-600">{stats.virtual}</CardTitle>
          </CardHeader>
        </Card>
        <Card data-testid="card-stat-virtual-attendance">
          <CardHeader className="pb-2">
            <CardDescription>Atendimentos Virtuais</CardDescription>
            <CardTitle className="text-2xl text-purple-600">
              {serviceLogsStats?.month || 0}
              <span className="text-xs font-normal text-muted-foreground ml-1">/ mês</span>
            </CardTitle>
            {serviceLogsStats?.today ? (
              <span className="text-xs text-green-600">+{serviceLogsStats.today} hoje</span>
            ) : null}
          </CardHeader>
        </Card>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="list" data-testid="tab-list">
            <Users className="h-4 w-4 mr-2" />
            Lista de Clientes
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="space-y-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-row items-center gap-1 flex-wrap">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Razão social, fantasia, CNPJ, IE, e-mail ou telefone"
                  title="Busca por razão social, nome fantasia, CNPJ/CPF, inscrição estadual, e-mail ou telefone (com ou sem pontuação)"
                  value={searchTerm}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchTerm(e.target.value)}
                  className="pl-10 pr-8 h-9 w-72 sm:w-[22rem]"
                  data-testid="input-search"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm("")}
                    title="Limpar busca"
                    aria-label="Limpar busca"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    data-testid="button-clear-search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              
              <Filter className="h-4 w-4 text-muted-foreground" />
              
              <MultiSelect label="Vendedor" options={sellerOptions} selected={sellerMulti} onChange={setSellerMulti} testId="filter-seller-active" />

              <MultiSelect label="Dia" options={dayFilterOptions} selected={dayMulti} onChange={setDayMulti} testId="filter-day-active" />
              
              <Select value={selectedVirtualType} onValueChange={setSelectedVirtualType}>
                <SelectTrigger className="w-[100px] h-9" data-testid="select-virtual-filter">
                  <SelectValue placeholder="Tipo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="presencial">Presencial</SelectItem>
                  <SelectItem value="virtual">Virtual</SelectItem>
                </SelectContent>
              </Select>
              
              <MultiSelect label="Período" options={periodOptions} selected={periodMulti} onChange={setPeriodMulti} testId="filter-periodicity-active" labelTudo="Mostrar tudo" />

              <Select value={selectedSemana} onValueChange={setSelectedSemana}>
                <SelectTrigger className="w-[130px] h-9" data-testid="select-semana-filter">
                  <SelectValue placeholder="Semana do mês" />
                </SelectTrigger>
                <SelectContent>
                  {SEMANA_OPCOES.map(([v, l]) => (
                    <SelectItem key={v} value={v}>{l}</SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={selectedPersonType} onValueChange={setSelectedPersonType}>
                <SelectTrigger className="w-[120px] h-9" data-testid="select-persontype-filter">
                  <SelectValue placeholder="PJ / PF" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pessoa_juridica">Pessoa Jurídica</SelectItem>
                  <SelectItem value="pessoa_fisica">Pessoa Física</SelectItem>
                </SelectContent>
              </Select>

              <MultiSelect label="Segmento" options={segmentFilterOptions} selected={segmentMulti} onChange={setSegmentMulti} testId="filter-segment-active" />

              <Select value={selectedPositivation} onValueChange={setSelectedPositivation}>
                <SelectTrigger className="w-[120px] h-9" data-testid="select-positivation-filter">
                  <SelectValue placeholder="Positivação" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sim">Positivado</SelectItem>
                  <SelectItem value="nao">Não Positivado</SelectItem>
                </SelectContent>
              </Select>

              <Select value={selectedCoords} onValueChange={setSelectedCoords}>
                <SelectTrigger className="w-[140px] h-9" data-testid="select-coords-filter">
                  <SelectValue placeholder="Coordenadas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="com">Com coordenada</SelectItem>
                  <SelectItem value="sem">Sem coordenada</SelectItem>
                </SelectContent>
              </Select>

              <MultiSelect label="Telefone" options={TEL_OPCOES} selected={telMulti} onChange={setTelMulti} testId="filter-telefone-active" labelTudo="Mostrar tudo" />

              <MultiSelect label="Cidade" options={cities} selected={cityMulti} onChange={(v) => { setCityMulti(v); setNeighborhoodMulti([]); }} testId="filter-city-active" />

              <MultiSelect label="Bairro" options={neighborhoods} selected={neighborhoodMulti} onChange={setNeighborhoodMulti} testId="filter-neighborhood-active" />

              <div className="flex items-center gap-1" title="Filtra pela data da ÚLTIMA COMPRA do cliente">
                <span className="text-xs text-muted-foreground whitespace-nowrap">Última compra:</span>
                <Input
                  type="date"
                  value={compraDe}
                  max={compraAte || undefined}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCompraDe(e.target.value)}
                  className="w-[135px] h-9"
                  aria-label="Última compra — de"
                  data-testid="input-ultima-compra-de"
                />
                <span className="text-xs text-muted-foreground">até</span>
                <Input
                  type="date"
                  value={compraAte}
                  min={compraDe || undefined}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCompraAte(e.target.value)}
                  className="w-[135px] h-9"
                  aria-label="Última compra — até"
                  data-testid="input-ultima-compra-ate"
                />
              </div>
              
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchTerm("");
                  setSelectedSeller("");
                  setDayMulti([]);
                  setSelectedVirtualType("");
                  setPeriodMulti([]);
                  setSelectedSemana("");
                  setCompraDe("");
                  setCompraAte("");
                  setSelectedPositivation("");
                  setTelMulti([]);
                  setCityMulti([]);
                  setNeighborhoodMulti([]);
                  setSelectedPersonType("");
                  setSelectedCustomerIds(new Set());
                }}
                className="h-9"
                data-testid="button-clear-all-filters"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-base px-3 py-1" data-testid="badge-customer-count">
                📊 {filteredCustomers.length} cliente{filteredCustomers.length !== 1 ? 's' : ''}
              </Badge>
              {selectedCustomerIds.size > 0 && perms.can(CARD_ATIVOS, "editar") && (
                <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white h-9" onClick={() => setShowBulkModal(true)} data-testid="button-bulk-edit">
                  ✏️ Editar em massa ({selectedCustomerIds.size})
                </Button>
              )}
              {selectedCustomerIds.size > 0 && isStrictAdmin && perms.can(CARD_ATIVOS, "excluir") && (
                <Button
                  size="sm"
                  className="bg-red-600 hover:bg-red-700 text-white h-9"
                  onClick={async () => { const m = await pedirMotivo({ titulo: `Inativar ${selectedCustomerIds.size} cliente(s)`, descricao: "Eles sairão da lista de Clientes Ativos e seus agendamentos futuros pendentes serão removidos. Informe o motivo (mín. 5 caracteres) — ele aparece na coluna Motivo." }); if (m) bulkInactivateMutation.mutate(m); }}
                  disabled={bulkInactivateMutation.isPending}
                  data-testid="button-bulk-inactivate"
                >
                  🚫 {bulkInactivateMutation.isPending ? "Inativando…" : `Inativar selecionados (${selectedCustomerIds.size})`}
                </Button>
              )}
              {(searchTerm || selectedSeller || dayMulti.length > 0 || periodMulti.length > 0 || telMulti.length > 0 || selectedSemana || selectedVirtualType || selectedPositivation || cityMulti.length > 0 || neighborhoodMulti.length > 0) && (
                <span className="text-xs text-muted-foreground">
                  {activeCustomers.length} total
                </span>
              )}
            </div>
          </div>


          <Card>
            <CardContent className="p-0 relative">
              {isLoadingCustomers ? (
                <div className="p-4 space-y-4">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-16 w-full" />
                  ))}
                </div>
              ) : (
                <>
                {/* Barra de rolagem horizontal no topo */}
                <div
                  ref={(el) => {
                    if (el) {
                      const tableContainer = el.nextElementSibling as HTMLDivElement;
                      if (tableContainer) {
                        const inner = el.querySelector('div') as HTMLDivElement;
                        const syncFromTop = () => { tableContainer.scrollLeft = el.scrollLeft; };
                        const syncFromTable = () => { el.scrollLeft = tableContainer.scrollLeft; };
                        el.addEventListener('scroll', syncFromTop);
                        tableContainer.addEventListener('scroll', syncFromTable);
                        const updateWidth = () => {
                          if (inner) inner.style.width = `${tableContainer.scrollWidth}px`;
                        };
                        updateWidth();
                        const observer = new ResizeObserver(updateWidth);
                        observer.observe(tableContainer);
                      }
                    }
                  }}
                  className="overflow-x-auto"
                  style={{ overflowY: 'hidden', height: '16px' }}
                >
                  <div style={{ height: '1px' }}></div>
                </div>
                <div 
                  className="overflow-x-auto" 
                  style={{ 
                    maxHeight: 'calc(100vh - 300px)',
                    overflowY: 'auto',
                  }}
                >
                  <Table className="min-w-[1800px]">
                    <TableHeader className="sticky top-0 bg-background z-10" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
                      <TableRow>
                        <TableHead className="w-8"><Checkbox checked={allCustomersSelected} onCheckedChange={toggleSelectAllCustomers} aria-label="Selecionar todos" /></TableHead>
                        <TableHead className="min-w-[60px]">
                          <span className="inline-flex items-center gap-1">Status
                            <InfoColuna titulo="Status">
                              <LinhaInfo marca={<CheckCircle2 className="h-4 w-4 text-green-500" />}><b className="text-foreground">Encontrado</b>: o CPF/CNPJ da lista existe no cadastro do Integra.</LinhaInfo>
                              <LinhaInfo marca={<AlertCircle className="h-4 w-4 text-orange-500" />}><b className="text-foreground">Não encontrado</b>: o documento da lista não tem cadastro — verifique ou cadastre o cliente.</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead className="min-w-[120px]">CPF/CNPJ</TableHead>
                        <TableHead className="min-w-[180px]">
                          <div className="flex items-center gap-1">
                          <button
                            onClick={() => handleSort('name')}
                            className="flex items-center gap-1 hover:text-primary transition-colors"
                            data-testid="sort-name"
                          >
                            Nome Fantasia
                            {sortColumn === 'name' ? (
                              sortDirection === 'desc' ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />
                            ) : (
                              <ArrowUpDown className="h-4 w-4 opacity-50" />
                            )}
                          </button>
                          <InfoColuna titulo="Nome Fantasia">
                            <LinhaInfo>Nome fantasia; embaixo, a razão social e o bairro. Clique no título para ordenar A–Z / Z–A.</LinhaInfo>
                            <LinhaInfo marca={<span className="bg-green-100 text-green-800 px-1.5 py-0.5 rounded font-medium">Nome</span>}>Fundo verde: <b className="text-foreground">Cliente Consumidor</b>.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-[10px] font-semibold text-red-700 border border-red-300 bg-red-50 px-1 py-0.5 rounded">SEM COORDENADA</span>}>Linha com <b className="text-foreground">texto vermelho</b>: cadastro sem coordenadas — <b className="text-foreground">não entra na rota do dia</b> até corrigir o endereço/coordenada.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-[10px] text-amber-600 inline-flex items-center gap-0.5"><Clock className="h-3 w-3" />Atend. a partir de</span>}><b className="text-foreground">Quarentena</b>: o fornecimento começa na data indicada; até lá o cliente fica fora do % de positivação.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-[10px] font-semibold text-amber-700 border border-amber-300 bg-amber-50 px-1 py-0.5 rounded-full">DELEG →</span>}>Carteira <b className="text-foreground">delegada temporariamente</b> ao vendedor indicado; volta ao titular no fim da delegação.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1 py-0.5 rounded">GYN</span>}>Empresa/unidade de faturamento do cliente (ex.: GYN, BSB).</LinhaInfo>
                            <LinhaInfo marca={<span className="text-[10px] italic text-slate-400">colaborador</span>}>Colaborador da Honest — não entra em rota nem agenda de visitas.</LinhaInfo>
                            <LinhaInfo marca={<History className="h-4 w-4" />}>Abre o <b className="text-foreground">histórico de alterações</b> do cadastro (quem mudou, quando e o quê). O botão ao lado copia o nome.</LinhaInfo>
                          </InfoColuna>
                          </div>
                        </TableHead>
                        <TableHead className="min-w-[120px]">
                          <span className="inline-flex items-center gap-1">Telefone
                            <InfoColuna titulo="Telefone">
                              <LinhaInfo marca={<span className="font-mono">(62) … ✓</span>}><b className="text-foreground">Confirmado</b> pelo cliente no WhatsApp (ou isento pelo admin).</LinhaInfo>
                              <LinhaInfo marca={<span className="font-mono text-red-600 font-semibold">(62) …</span>}><b className="text-foreground">Não confirmado</b>: a confirmação foi enviada há mais de 24h e o cliente não respondeu.</LinhaInfo>
                              <LinhaInfo marca={<span className="font-mono">(62) …</span>}>Sem cor: confirmação ainda não enviada ou enviada há menos de 24h.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-muted-foreground">Nome</span>}>Embaixo do número: o <b className="text-foreground">contato (responsável)</b> por esse telefone.</LinhaInfo>
                              <LinhaInfo marca={<span className="font-mono">-</span>}><b className="text-foreground">Sem telefone</b>: o próximo pedido só é implantado depois de preencher telefone e responsável.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold text-red-700 border border-red-300 bg-red-50 px-1 py-0.5 rounded">TELEFONE INVÁLIDO</span>}>Número que não é telefone válido (DDD inexistente, tamanho errado, número de preenchimento). <b className="text-foreground">SEM TELEFONE</b> = campo vazio. <b className="text-foreground">FORA DO PADRÃO</b> = número aproveitável mas escrito errado (passe o mouse para ver o correto). Corrija no cadastro.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold text-slate-600 border border-slate-300 bg-slate-50 px-1 py-0.5 rounded">FIXO</span>}>Telefone fixo — normalmente sem WhatsApp; se possível, cadastre o celular do responsável.</LinhaInfo>
                              <LinhaInfo marca={<span>🔕</span>}><b className="text-foreground">Não recebe notificações</b>: o admin marcou o número para não receber mensagens automáticas (respostas a conversas iniciadas pelo cliente continuam).</LinhaInfo>
                              <LinhaInfo>Filtro <b className="text-foreground">Telefone</b> (pode marcar mais de um): <b className="text-foreground">Inválido</b> (número que não serve ou fora do padrão) · <b className="text-foreground">Sem telefone</b> · <b className="text-foreground">Sem confirmação</b> (número válido que o cliente ainda não confirmou no WhatsApp) · <b className="text-foreground">Confirmado</b> · <b className="text-foreground">Fixo</b> · <b className="text-foreground">Celular válido</b>.</LinhaInfo>
                              <LinhaInfo>Padrão: celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX, sem +55. O nome do <b className="text-foreground">responsável</b> é obrigatório ao lado do telefone.</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead>Vendedor</TableHead>
                        <TableHead>
                          <span className="inline-flex items-center gap-1">Tipo
                            <InfoColuna titulo="Tipo">
                              <LinhaInfo marca={<Badge variant="outline" className="text-[10px]">Presencial</Badge>}>O vendedor visita o cliente na rota.</LinhaInfo>
                              <LinhaInfo marca={<Badge variant="secondary" className="text-[10px]">Virtual</Badge>}>Atendido pelo atendimento virtual (WhatsApp/telefone), com <b className="text-foreground">visita presencial do ciclo</b>: semanal — 1 vez por mês; quinzenal — 1 vez a cada 2 meses; mensal — 1 mês virtual, o seguinte presencial. Essa visita aparece na Rota do Dia e no reporte de não visita com o selo "Virtual – Ciclo presencial".</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead>
                          <span className="inline-flex items-center gap-1">Dia da Rota
                            <InfoColuna titulo="Dia da Rota">
                              <LinhaInfo>Dia(s) da semana em que o cliente entra na rota/atendimento. "-" = sem dia definido (use o filtro Dia → "Sem dia de rota" para achar esses cadastros).</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead>
                          <span className="inline-flex items-center gap-1">Periodicidade
                            <InfoColuna titulo="Periodicidade">
                              <LinhaInfo>De quanto em quanto tempo o cliente é atendido: <b className="text-foreground">Semanal</b>, <b className="text-foreground">Quinzenal</b> ou <b className="text-foreground">Mensal</b>. Junto com o Dia da Rota e a Semana do mês, gera a agenda (Próximas 3 Visitas).</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">Semana do mês
                            <InfoColuna titulo="Semana do mês">
                              <LinhaInfo>Em quais semanas do mês a visita acontece: Toda · 1ª e 3ª · 2ª e 4ª · 1ª, 2ª, 3ª ou 4ª · Última. Passe o mouse no valor para ver por extenso.</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead>
                          <span className="inline-flex items-center gap-1">Positivado
                            <InfoColuna titulo="Positivado">
                              <LinhaInfo marca={<span className="text-green-600 font-semibold">SIM</span>}>O cliente <b className="text-foreground">comprou no mês atual</b>.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-red-500 font-semibold">NÃO</span>}>Ainda <b className="text-foreground">não comprou</b> no mês.</LinhaInfo>
                              <LinhaInfo>Cliente em quarentena (início de fornecimento futuro) também mostra SIM/NÃO, mas fica fora do % de positivação até a data de início.</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead className="text-right">
                          <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => handleSort('previousMonth')}
                            className="flex items-center gap-1 ml-auto hover:text-primary transition-colors"
                            data-testid="sort-previous-month"
                          >
                            Mês Anterior
                            {sortColumn === 'previousMonth' ? (
                              sortDirection === 'desc' ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />
                            ) : (
                              <ArrowUpDown className="h-4 w-4 opacity-50" />
                            )}
                          </button>
                          <InfoColuna titulo="Mês Anterior">
                            <LinhaInfo>Soma dos pedidos implantados (enviados ao Pipeline de Faturamento) do cliente no <b className="text-foreground">mês passado</b>. Clique no título para ordenar.</LinhaInfo>
                          </InfoColuna>
                          </div>
                          <div className="text-[11px] font-normal text-muted-foreground text-right whitespace-nowrap" title="Soma dos clientes listados (obedece a busca e os filtros)" data-testid="soma-mes-anterior">
                            Σ {fmtSoma(somaMesAnterior)}
                          </div>
                        </TableHead>
                        <TableHead className="text-right">
                          <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => handleSort('currentMonth')}
                            className="flex items-center gap-1 ml-auto hover:text-primary transition-colors"
                            data-testid="sort-current-month"
                          >
                            Mês Atual
                            {sortColumn === 'currentMonth' ? (
                              sortDirection === 'desc' ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />
                            ) : (
                              <ArrowUpDown className="h-4 w-4 opacity-50" />
                            )}
                          </button>
                          <InfoColuna titulo="Mês Atual">
                            <LinhaInfo>Soma dos pedidos implantados (enviados ao Pipeline de Faturamento) do cliente <b className="text-foreground">neste mês</b>, até hoje. Clique no título para ordenar.</LinhaInfo>
                          </InfoColuna>
                          </div>
                          <div className="text-[11px] font-normal text-muted-foreground text-right whitespace-nowrap" title="Soma dos clientes listados (obedece a busca e os filtros)" data-testid="soma-mes-atual">
                            Σ {fmtSoma(somaMesAtual)}
                          </div>
                        </TableHead>
                        <TableHead className="text-right">
                          <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => handleSort('variation')}
                            className="flex items-center gap-1 ml-auto hover:text-primary transition-colors"
                            data-testid="sort-variation"
                          >
                            Variação
                            {sortColumn === 'variation' ? (
                              sortDirection === 'desc' ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />
                            ) : (
                              <ArrowUpDown className="h-4 w-4 opacity-50" />
                            )}
                          </button>
                          <InfoColuna titulo="Variação">
                            <LinhaInfo>(Mês Atual − Mês Anterior) ÷ Mês Anterior. Clique no título para ordenar.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-green-600 font-semibold">+%</span>}>Igual ou acima do mês anterior. <b className="text-foreground">+100%</b> = não comprou no mês passado e comprou neste.</LinhaInfo>
                            <LinhaInfo marca={<span className="text-red-500 font-semibold">-%</span>}>Abaixo do mês anterior (−100% = ainda não comprou neste mês).</LinhaInfo>
                            <LinhaInfo marca={<span className="text-gray-400">-</span>}>Sem compras nos dois meses.</LinhaInfo>
                          </InfoColuna>
                          </div>
                        </TableHead>
                        <TableHead className="min-w-[80px]">
                          <span className="inline-flex items-center gap-1">Última Compra
                            <InfoColuna titulo="Última Compra">
                              <LinhaInfo>Data da última compra faturada do cliente. "Nunca" = sem compra registrada.</LinhaInfo>
                              {CORES_RECENCIA}
                              <LinhaInfo>Use o filtro <b className="text-foreground">Última compra: de … até …</b> para listar quem comprou num período.</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead className="min-w-[100px]">
                          <span className="inline-flex items-center gap-1">Último atendimento
                            <InfoColuna titulo="Último atendimento">
                              <LinhaInfo>Data/hora do atendimento <b className="text-foreground">mais recente, de qualquer tipo</b>, e <b className="text-foreground">quem fez</b>:</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold px-1 rounded bg-violet-100 text-violet-800">Virtual</span>}>registro de atendimento virtual (WhatsApp/telefone). O contato automático da repescagem por IA não conta.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold px-1 rounded bg-sky-100 text-sky-800">Presencial</span>}>check-in na Rota do Dia.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold px-1 rounded bg-emerald-100 text-emerald-800">Pedido</span>}>pedido implantado (também Troca/Amostra) — mostra quem implantou.</LinhaInfo>
                              <LinhaInfo marca={<span className="text-[10px] font-semibold px-1 rounded bg-rose-100 text-rose-800">Não venda</span>}>atendimento registrado sem venda.</LinhaInfo>
                              <LinhaInfo>"—" = nenhum atendimento registrado.</LinhaInfo>
                              {CORES_RECENCIA}
                            </InfoColuna>
                          </span>
                        </TableHead>
                        <TableHead className="min-w-[140px]">
                          <span className="inline-flex items-center gap-1">Próximas 3 Visitas
                            <InfoColuna titulo="Próximas 3 Visitas">
                              <LinhaInfo>As 3 próximas datas (dia/mês) da agenda do cliente, geradas pelo Dia da Rota, Periodicidade e Semana do mês.</LinhaInfo>
                              <LinhaInfo marca={<span className="inline-block h-3.5 w-6 rounded bg-red-100 border border-red-200" />}><b className="text-foreground">Linha inteira vermelha</b> = cliente <b className="text-foreground">sem agendamento</b> (nenhuma visita futura). Confira dia da rota e periodicidade ou use "Gerar Agendamentos".</LinhaInfo>
                            </InfoColuna>
                          </span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredCustomers.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={17} className="text-center py-8 text-muted-foreground">
                            {searchTerm || selectedSeller || dayMulti.length > 0 || cityMulti.length > 0 || neighborhoodMulti.length > 0 ? "Nenhum cliente encontrado com os filtros aplicados" : "Nenhum cliente ativo na lista. Faça upload de uma planilha."}
                          </TableCell>
                        </TableRow>
                      ) : (
                        filteredCustomers.slice(0, limiteLinhas).map((ac) => (
                          <Fragment key={ac.id}>
                          <TableRow
                            data-testid={`row-customer-${ac.id}`}
                            onClick={(e) => handleActionClick(e, ac)}
                            className={`cursor-pointer transition-colors ${((ac.nextThreeVisits?.length ?? 0) === 0) ? 'bg-red-100 hover:bg-red-200' : 'hover:bg-muted/50'}${(ac.customer && (!(ac.customer as any).latitude || !(ac.customer as any).longitude)) ? ' text-red-600' : ''}`}
                          >
                            <TableCell onClick={(e) => e.stopPropagation()} className="w-8">
                              <Checkbox checked={selectedCustomerIds.has(ac.customer?.id || '')} onCheckedChange={() => toggleCustomer(ac.customer?.id)} disabled={!ac.customer?.id} aria-label="Selecionar cliente" />
                            </TableCell>
                            <TableCell>
                              {ac.matchStatus === "matched" ? (
                                <span title="Encontrado no sistema">
                                  <CheckCircle2 className="h-5 w-5 text-green-500" />
                                </span>
                              ) : (
                                <span title="Não encontrado no sistema">
                                  <AlertCircle className="h-5 w-5 text-orange-500" />
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="font-mono text-sm">
                              {formatDocument(ac.document, ac.documentType)}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); setHistoryOpenId(historyOpenId === ac.id ? null : ac.id); }}
                                  title="Histórico de alterações"
                                  className={`shrink-0 transition-colors ${historyOpenId === ac.id ? 'text-primary' : 'text-muted-foreground hover:text-primary'}`}
                                  data-testid={`button-history-${ac.id}`}
                                >
                                  <History className="h-4 w-4" />
                                </button>
                                <div className={`font-medium ${(ac.customer as any)?.isConsumerClient ? 'bg-green-100 text-green-800 px-2 py-1 rounded-md inline-block' : ''}`}>
                                  <TagDelegacao customerId={((ac.customer as any)?.id ?? ac.customerId) as string} marks={delegMarks} />
                                  {ac.customer?.fantasyName || ac.customer?.name || ac.fantasyNameImported || "-"}
                                  {/* dez/2026: sem data de início não há quarentena — e assim a linha não baixa a lista inteira de clientes (/api/customers) só para conferir */}
                                  {(ac.customer as any)?.serviceStartDate && <QuarentenaTag customerId={ac.customer?.id} date={(ac.customer as any)?.serviceStartDate} />}
                                </div>
                                <CopyButton text={ac.customer?.fantasyName || ac.customer?.name || ac.fantasyNameImported || ""} />
                                {(ac.customer as any)?.isColaborador && (
                                  <span className="text-[10px] font-normal italic text-slate-400 whitespace-nowrap" title="Colaborador — não entra em rota/agenda de visitas">colaborador</span>
                                )}
                                <OmieInstanceBadge instanceId={(ac.customer as any)?.omieInstanceId} />
                                {ac.customer && (!(ac.customer as any).latitude || !(ac.customer as any).longitude) && (
                                  <span className="text-[10px] font-semibold text-red-700 border border-red-300 bg-red-50 px-1.5 py-0.5 rounded whitespace-nowrap" title="Sem coordenadas no cadastro - nao entra na rota do dia">SEM COORDENADA</span>
                                )}
                              </div>
                              {(ac.customer as any)?.companyName && (
                                <div className="text-xs text-muted-foreground truncate max-w-[220px]" title={(ac.customer as any).companyName}>
                                  {(ac.customer as any).companyName}
                                </div>
                              )}
                              {ac.customer?.neighborhood && (
                                <div className="text-xs text-muted-foreground truncate max-w-[220px]">
                                  {ac.customer.neighborhood}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="font-mono text-sm">
                              {(() => {
                                const _pv = ac.customer?.id ? (phoneVerif as any)[ac.customer.id] : null;
                                const _unconfirmed = !!(_pv && _pv.over24h);
                                const _confirmed = !!(_pv && _pv.status === 'confirmed');
                                return (
                                  <span
                                    className={_unconfirmed ? "text-red-600 font-semibold" : ""}
                                    title={_unconfirmed ? "Telefone não confirmado pelo cliente em 24h" : (_confirmed ? "Telefone confirmado pelo cliente" : "")}
                                  >
                                    {ac.customer?.phone || "-"}
                                    {_confirmed ? " ✓" : ""}
                                    {ac.customer?.id && semNotificacao.has(String(ac.customer.id)) ? (
                                      <span className="ml-1 font-sans" title="Não recebe notificações (bloqueado pelo admin)" data-testid={`sem-notificacao-${ac.id}`}>🔕</span>
                                    ) : null}
                                  </span>
                                );
                              })()}
                              {/* 👤 nov/2026: nome do contato (responsável) como subtítulo discreto do telefone. */}
                              {String((ac.customer as any)?.contact || '').trim() ? (
                                <div
                                  className="font-sans text-xs text-muted-foreground truncate max-w-[180px]"
                                  title={`Contato: ${String((ac.customer as any).contact).trim()}`}
                                  data-testid={`contato-telefone-${ac.id}`}
                                >
                                  {String((ac.customer as any).contact).trim()}
                                </div>
                              ) : null}
                              {(() => {
                                if (!ac.customer) return null;
                                const st = situacaoTelefone(ac.customer.phone);
                                if (st.grupo === 'valido') return null;
                                return (
                                  <div className="mt-0.5">
                                    <span
                                      className={st.grupo === 'fixo'
                                        ? "font-sans text-[10px] font-semibold text-slate-600 border border-slate-300 bg-slate-50 px-1.5 py-0.5 rounded whitespace-nowrap"
                                        : "font-sans text-[10px] font-semibold text-red-700 border border-red-300 bg-red-50 px-1.5 py-0.5 rounded whitespace-nowrap"}
                                      title={st.dica}
                                      data-testid={`selo-telefone-${ac.id}`}
                                    >
                                      {st.selo}
                                    </span>
                                  </div>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              <div className="text-sm">
                                {ac.customer?.sellerName || `Vendedor ${ac.customer?.sellerId?.slice(0, 4)}` || "-"}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant={ac.customer?.virtualService ? "secondary" : "outline"}>
                                {ac.customer?.virtualService ? "Virtual" : "Presencial"}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div className="text-sm">
                                {ac.customer?.weekdays ? formatWeekdays(ac.customer.weekdays) : "-"}
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="text-sm">
                                {ac.customer?.visitPeriodicity ? (
                                  ac.customer.visitPeriodicity === 'semanal' ? 'Semanal' :
                                  ac.customer.visitPeriodicity === 'quinzenal' ? 'Quinzenal' :
                                  ac.customer.visitPeriodicity === 'mensal' ? 'Mensal' :
                                  ac.customer.visitPeriodicity
                                ) : "-"}
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="text-sm whitespace-nowrap" title={semanaLonga((ac.customer as any)?.semanaAtendimento)} data-testid={`semana-${ac.id}`}>
                                {ac.customer ? semanaCurta((ac.customer as any)?.semanaAtendimento) : "-"}
                              </div>
                            </TableCell>
                            <TableCell>
                              {/* nov/2026: cliente com início de fornecimento futuro (quarentena) mostra SIM/NÃO normalmente — a marca de quarentena fica só ao lado do nome. */}
                              <span className={`font-semibold ${ac.customer?.isPositivatedThisMonth === true ? 'text-green-600' : 'text-red-500'}`}>
                                {ac.customer?.isPositivatedThisMonth === true ? 'SIM' : 'NÃO'}
                              </span>
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm">
                              {ac.previousMonthTotal 
                                ? `R$ ${ac.previousMonthTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                                : 'R$ 0,00'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm">
                              {ac.currentMonthTotal 
                                ? `R$ ${ac.currentMonthTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
                                : 'R$ 0,00'}
                            </TableCell>
                            <TableCell className="text-right">
                              {(() => {
                                const prev = ac.previousMonthTotal || 0;
                                const curr = ac.currentMonthTotal || 0;
                                if (prev === 0 && curr === 0) return <span className="text-gray-400">-</span>;
                                if (prev === 0 && curr > 0) return <span className="text-green-600 font-semibold">+100%</span>;
                                const variation = ((curr - prev) / prev) * 100;
                                const isPositive = variation >= 0;
                                return (
                                  <span className={`font-semibold ${isPositive ? 'text-green-600' : 'text-red-500'}`}>
                                    {isPositive ? '+' : ''}{variation.toFixed(0)}%
                                  </span>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              <span className={`text-sm px-2 py-1 rounded ${ac.customer?.lastActivityDate ? getDateRecencyClass(ac.customer.lastActivityDate) : ''}`}>
                                {ac.customer?.lastActivityDate 
                                  ? format(new Date(ac.customer.lastActivityDate), 'dd/MM/yyyy', { locale: ptBR })
                                  : <span className="text-muted-foreground">Nunca</span>}
                              </span>
                            </TableCell>
                            <TableCell>
                              {(() => {
                                const ua = ac.customer?.id ? (ultimoAtend as any)[ac.customer.id] : null;
                                if (!ua) return <span className="text-xs text-muted-foreground">—</span>;
                                const corTipo = /^Virtual/.test(ua.tipo) ? 'bg-violet-100 text-violet-800'
                                  : ua.tipo === 'Presencial' ? 'bg-sky-100 text-sky-800'
                                  : ua.tipo === 'Não venda' || /não venda/.test(ua.tipo) ? 'bg-rose-100 text-rose-800'
                                  : 'bg-emerald-100 text-emerald-800';
                                return (
                                  <div className={`flex flex-col gap-0.5 text-xs px-2 py-1 rounded ${getDateRecencyClass(ua.data)}`} data-testid={`ultimo-atendimento-${ac.id}`}>
                                    <span className="font-medium whitespace-nowrap">
                                      {format(new Date(ua.data), 'dd/MM/yyyy HH:mm', { locale: ptBR })}
                                    </span>
                                    <span className={`self-start text-[10px] font-semibold px-1 rounded ${corTipo}`}>{ua.tipo}</span>
                                    <span className="text-muted-foreground truncate max-w-[120px]" title={`Feito por ${ua.quem || '—'}`}>
                                      por {ua.quem || '—'}
                                    </span>
                                  </div>
                                );
                              })()}
                            </TableCell>
                            <TableCell>
                              <div className="flex gap-2">
                                {ac.nextThreeVisits.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">Sem agendamento</span>
                                ) : (
                                  ac.nextThreeVisits
                                    .sort((a, b) => a.date.localeCompare(b.date))
                                    .map((v, i) => {
                                      try {
                                        if (!v.date || v.date.length === 0) return null;
                                        // Formato: YYYY-MM-DD -> DD/MM
                                        const [year, month, day] = v.date.split('-');
                                        return (
                                          <Badge key={i} variant="secondary" className="text-xs">
                                            {day}/{month}
                                          </Badge>
                                        );
                                      } catch {
                                        return null;
                                      }
                                    })
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                          {historyOpenId === ac.id && (
                            <TableRow className="bg-muted/20 hover:bg-muted/20">
                              <TableCell colSpan={17} className="py-1">
                                <CustomerHistoryBox customerId={ac.customer?.id} />
                              </TableCell>
                            </TableRow>
                          )}
                          </Fragment>
                        ))
                      )}
                      {temMaisLinhas && (
                        <TableRow ref={sentinelaLinhasRef} data-testid="row-mostrar-mais">
                          <TableCell colSpan={17} className="text-center py-3">
                            <Button variant="outline" size="sm" onClick={() => setLimiteLinhas((n) => n + LOTE_LINHAS)} data-testid="button-mostrar-mais">
                              Mostrar mais ({Math.min(limiteLinhas, filteredCustomers.length)} de {filteredCustomers.length})
                            </Button>
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Modais de card de vendas */}
        {showCardModal && selectedCard && (
          <SalesCardDetailsModal
            isOpen={showCardModal}
            onClose={closeModals}
            card={selectedCard}
            onStartSale={handleEditSale}
            onStartNoSale={handleNoSale}
          />
        )}

        {showEditModal && selectedCard && (
          <SaleEditModal
            isOpen={showEditModal}
            onClose={closeModals}
            card={selectedCard}
          />
        )}

        {showNoSaleModal && selectedCard && (
          <NoSaleModal
            isOpen={showNoSaleModal}
            onClose={closeModals}
            card={selectedCard}
          />
        )}

        {/* Modal de Edição de Cliente / Novo Lead */}
        {showBulkModal && (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-lg shadow-xl w-full max-w-md max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
              <div className="px-5 py-3 border-b flex items-center justify-between">
                <div className="font-bold text-gray-800">Editar em massa · {selectedCustomerIds.size} cliente(s)</div>
                <button onClick={() => setShowBulkModal(false)} title="Fechar" aria-label="Fechar" className="text-gray-400 hover:text-gray-700 text-xl leading-none">×</button>
              </div>
              <div className="px-5 py-4 space-y-4 text-sm">
                <p className="text-xs text-gray-500">Preencha só os campos que quer alterar; os demais ficam como estão.</p>
                <div>
                  <label className="block text-xs font-medium mb-1">Vendedor</label>
                  <select value={bulkSeller} onChange={(e) => setBulkSeller(e.target.value)} className="w-full border rounded px-2 py-1.5">
                    <option value="">— não alterar —</option>
                    {activeSellers.map((sv: any) => (<option key={sv.id} value={sv.id}>{sv.name}</option>))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Periodicidade de Visita</label>
                  <select value={bulkPeriodicity} onChange={(e) => setBulkPeriodicity(e.target.value)} className="w-full border rounded px-2 py-1.5">
                    <option value="">— não alterar —</option>
                    <option value="semanal">Semanal</option>
                    <option value="quinzenal">Quinzenal</option>
                    <option value="mensal">Mensal</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Semana do Mês
                    <span title={AJUDA_SEMANA_ATENDIMENTO} aria-label="O que cada opção faz" className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
                  </label>
                  <select value={bulkSemana} onChange={(e) => setBulkSemana(e.target.value)} className="w-full border rounded px-2 py-1.5" data-testid="bulk-semana">
                    <option value="">— não alterar —</option>
                    {SEMANA_OPCOES.map(([v, l]) => (<option key={v} value={v}>{l}</option>))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Tipo (Atendimento)</label>
                  <select value={bulkVirtualType} onChange={(e) => setBulkVirtualType(e.target.value)} className="w-full border rounded px-2 py-1.5" data-testid="bulk-virtual-type">
                    <option value="">— não alterar —</option>
                    <option value="virtual">Virtual</option>
                    <option value="presencial">Presencial</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Regra de feriado
                    <span title="Exceção da regra de deslocamento por feriado para estes clientes. 'Padrão' volta a seguir a regra da periodicidade (Administração › Feriados)." className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
                  </label>
                  <select value={bulkHolidayRule} onChange={(e) => setBulkHolidayRule(e.target.value)} className="w-full border rounded px-2 py-1.5" data-testid="bulk-holiday-rule">
                    <option value="">— não alterar —</option>
                    <option value="padrao">Padrão (regra da periodicidade)</option>
                    <option value="post">Postergar (próximo dia útil)</option>
                    <option value="ant">Antecipar (dia útil anterior)</option>
                    <option value="none">Não deslocar</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Dias de Visita <span className="text-gray-400">(marque para alterar)</span></label>
                  <div className="flex flex-wrap gap-2">
                    {[['Seg', 'Segunda'], ['Ter', 'Terça'], ['Qua', 'Quarta'], ['Qui', 'Quinta'], ['Sex', 'Sexta'], ['Sab', 'Sábado'], ['Dom', 'Domingo']].map(([v, l]) => (
                      <label key={v} className={`px-2 py-1 rounded border cursor-pointer text-xs ${bulkWeekdays.includes(v) ? 'bg-blue-600 text-white border-blue-600' : 'bg-white'}`}>
                        <input type="checkbox" className="hidden" checked={bulkWeekdays.includes(v)} onChange={() => setBulkWeekdays((prev) => prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v])} />
                        {l}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Data de Início do Fornecimento</label>
                  <input type="date" value={bulkStartDate} onChange={(e) => setBulkStartDate(e.target.value)} className="w-full border rounded px-2 py-1.5" />
                </div>
                <div className="pt-1 border-t">
                  <label className="flex items-center gap-2 cursor-pointer mt-2">
                    <input type="checkbox" checked={bulkGeocode} onChange={(e) => setBulkGeocode(e.target.checked)} data-testid="bulk-geocode-flag" />
                    <span className="text-xs font-medium">Atualizar coordenadas dos clientes selecionados</span>
                  </label>
                  <p className="text-[11px] text-gray-400 mt-1">Ao aplicar, busca/recalcula latitude e longitude apenas dos {selectedCustomerIds.size} cliente(s) marcado(s), em segundo plano.</p>
                </div>
                {isStrictAdmin && (
                  <div className="pt-2 border-t space-y-3" data-testid="bulk-flags-telefone">
                    <div className="text-xs font-semibold text-gray-700">Telefone <span className="font-normal text-gray-400">(somente admin)</span></div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Confirmação do telefone
                        <span title="Dispensar: o número atual de cada cliente entra como confirmado, sem o contato precisar clicar no link. Vale para o número atual — se o telefone mudar, volta a exigir. Clientes sem telefone válido são pulados." className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
                      </label>
                      <select value={bulkDispensa} onChange={(e) => setBulkDispensa(e.target.value)} className="w-full border rounded px-2 py-1.5" data-testid="bulk-dispensa-confirmacao">
                        <option value="">— não alterar —</option>
                        <option value="dispensar">Dispensar confirmação deste número</option>
                        <option value="remover">Voltar a exigir confirmação</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Notificações
                        <span title="Bloquear: o número não recebe mensagens automáticas do Integra (campanhas, confirmações, avisos de pedido/entrega, cobranças, recompra, IA proativa). Respostas a conversas iniciadas pelo cliente continuam por 24h. Telefones da equipe não são afetados." className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
                      </label>
                      <select value={bulkNotif} onChange={(e) => setBulkNotif(e.target.value)} className="w-full border rounded px-2 py-1.5" data-testid="bulk-notificacoes">
                        <option value="">— não alterar —</option>
                        <option value="bloquear">Não enviar notificações para estes números</option>
                        <option value="liberar">Voltar a enviar notificações</option>
                      </select>
                      {bulkNotif === 'bloquear' && (
                        <input value={bulkNotifMotivo} onChange={(e) => setBulkNotifMotivo(e.target.value)} maxLength={300}
                          placeholder="Motivo (ex.: pediram para não receber mensagens)"
                          className="w-full border rounded px-2 py-1.5 mt-1 text-xs" data-testid="bulk-notificacoes-motivo" />
                      )}
                    </div>
                  </div>
                )}
              </div>
              <div className="px-5 py-3 border-t flex justify-end gap-2">
                <button onClick={() => setShowBulkModal(false)} className="px-3 py-1.5 rounded border text-sm">Cancelar</button>
                <button
                  onClick={() => { if (!bulkSeller && !bulkPeriodicity && !bulkSemana && !bulkWeekdays.length && !bulkStartDate && !bulkVirtualType && !bulkHolidayRule && !bulkGeocode && !(isStrictAdmin && (bulkNotif || bulkDispensa))) { toast({ title: 'Nada para alterar', description: 'Preencha ao menos um campo ou marque atualizar coordenadas.', variant: 'destructive' }); return; } if (window.confirm(`Aplicar a ${selectedCustomerIds.size} cliente(s)?`)) bulkUpdateMutation.mutate(); }}
                  disabled={bulkUpdateMutation.isPending}
                  className="px-4 py-1.5 rounded bg-green-600 text-white text-sm font-medium disabled:opacity-50"
                >{bulkUpdateMutation.isPending ? 'Aplicando…' : 'Aplicar'}</button>
              </div>
            </div>
          </div>
        )}
        <CustomerEditModal
          isOpen={showCustomerEditModal}
          onClose={handleCustomerEditClose}
          customer={selectedCustomerForEdit}
          isLead={isLeadMode}
          onOpenExisting={(c: any) => { setIsLeadMode(false); setSelectedCustomerForEdit(c); }}
        />

        {/* Modal de Edição Rápida de Telefone e Contato */}
        <Dialog open={showPhoneEditModal} onOpenChange={setShowPhoneEditModal}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Editar Telefone e Contato</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="text-sm text-muted-foreground">
                Cliente: <span className="font-medium text-foreground">{phoneEditData.customerName}</span>
              </div>
              <div className="space-y-2">
                <Label htmlFor="contact">Responsável pelo telefone (comprador) *</Label>
                <Input
                  id="contact"
                  value={phoneEditData.newContact}
                  onChange={(e) => setPhoneEditData(prev => ({ ...prev, newContact: e.target.value }))}
                  placeholder="Nome de quem atende neste telefone"
                  data-testid="input-edit-contact"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Telefone</Label>
                <Input
                  id="phone"
                  value={phoneEditData.newPhone}
                  onChange={(e) => setPhoneEditData(prev => ({ ...prev, newPhone: e.target.value }))}
                  placeholder="(00) 00000-0000"
                  data-testid="input-edit-phone"
                />
              </div>
              <ContactPickerButton onPick={({ nome, telefone }) => setPhoneEditData(prev => ({ ...prev, ...(telefone ? { newPhone: telefone } : {}), ...(nome ? { newContact: nome } : {}) }))} />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowPhoneEditModal(false)}>
                Cancelar
              </Button>
              <Button 
                onClick={handleSavePhone} 
                disabled={updatePhoneMutation.isPending}
                data-testid="button-save-phone"
              >
                {updatePhoneMutation.isPending ? "Salvando..." : "Salvar"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Modal de Ações Virtuais / Presenciais */}
        <Dialog open={showVirtualActionModal} onOpenChange={setShowVirtualActionModal}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Ações do Cliente</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-1 gap-4 py-4">
              <div className="text-center mb-4">
                <p className="font-semibold text-lg">{virtualActionCustomer?.name}</p>
                <p className="text-sm text-muted-foreground">Selecione a ação desejada para este cliente</p>
              </div>

              {/* Botão de WhatsApp / Chat Center */}
              {(() => {
                const customer = activeCustomers.find(ac => ac.customer?.id === virtualActionCustomer?.id)?.customer;
                if (!customer?.phone) return null;
                return (
                  <Button 
                    variant="outline" 
                    className="w-full justify-start h-12 text-green-600 hover:text-green-700 hover:bg-green-50"
                    onClick={() => {
                      const phone = customer.phone!.replace(/\D/g, '');
                      const normalizedPhone = phone.startsWith('55') ? phone : `55${phone}`;
                      window.location.href = `/telemarketing/atendimento?phone=${normalizedPhone}`;
                    }}
                  >
                    <MessageCircle className="h-5 w-5 mr-3" />
                    Abrir no Chat Center (WhatsApp)
                  </Button>
                );
              })()}

              {/* Botão Registrar Atendimento */}
              <Button 
                variant="outline" 
                className="w-full justify-start h-12 text-honest-blue hover:bg-blue-50"
                onClick={() => {
                  if (virtualActionCustomer) {
                    handleOpenServiceLog({ stopPropagation: () => {} } as any, virtualActionCustomer.id, virtualActionCustomer.name);
                    setShowVirtualActionModal(false);
                  }
                }}
              >
                <FileText className="h-5 w-5 mr-3" />
                Registrar Atendimento (Virtual/Presencial)
              </Button>

              {/* Botão Efetuar Pedido / Abrir Card */}
              <Button 
                variant="outline" 
                className="w-full justify-start h-12 text-orange-600 hover:bg-orange-50"
                onClick={() => {
                  if (virtualActionCustomer) {
                    handleRowClick(virtualActionCustomer.id);
                    setShowVirtualActionModal(false);
                  }
                }}
              >
                <ShoppingCart className="h-5 w-5 mr-3" />
                Efetuar Pedido / Abrir Card de Vendas
              </Button>

              {/* Botão Ver Último Pedido */}
              <Button 
                variant="outline" 
                className="w-full justify-start h-12 text-purple-600 hover:bg-purple-50"
                onClick={(e) => {
                  if (virtualActionCustomer) {
                    handleViewLastOrder(e as any, virtualActionCustomer.id);
                    setShowVirtualActionModal(false);
                  }
                }}
              >
                <ShoppingCart className="h-5 w-5 mr-3" />
                Ver Histórico do Último Pedido
              </Button>

              {/* Botão Histórico de Ações do Cliente (registros do Inbox) */}
              <Button
                variant="outline"
                className="w-full justify-start h-12 text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                onClick={() => {
                  if (virtualActionCustomer) {
                    setActionHistoryCustomer({ id: virtualActionCustomer.id, name: virtualActionCustomer.name });
                    setShowActionHistoryModal(true);
                    setShowVirtualActionModal(false);
                  }
                }}
              >
                <History className="h-5 w-5 mr-3" />
                Histórico de Ações do Cliente
              </Button>

              {/* Botão Dossiê do Cliente (conquista, vendedores e relato) */}
              <Button
                variant="outline"
                className="w-full justify-start h-12 text-teal-700 hover:bg-teal-50"
                onClick={() => {
                  if (virtualActionCustomer) {
                    setDossieCustomer({ id: virtualActionCustomer.id, name: virtualActionCustomer.name });
                    setShowVirtualActionModal(false);
                  }
                }}
                data-testid="action-dossie-cliente"
              >
                <BookUser className="h-5 w-5 mr-3" />
                Dossiê do Cliente
              </Button>

              <div className="grid grid-cols-1 gap-2 mt-2">
                {/* Botão Editar Cliente (edição de telefone é feita aqui dentro) */}
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start"
                  onClick={(e) => {
                    if (virtualActionCustomer) {
                      handleEditCustomer(e as any, virtualActionCustomer.id);
                      setShowVirtualActionModal(false);
                    }
                  }}
                >
                  <Pencil className="h-4 w-4 mr-2" />
                  Editar Cliente
                </Button>

                {/* Botão Inativar (EXCLUSIVO do Admin) */}
                {isStrictAdmin && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-red-500 justify-start"
                    onClick={(e) => {
                      const ac = activeCustomers.find(ac => ac.customer?.id === virtualActionCustomer?.id);
                      if (ac?.customer) {
                        handleInactivateCustomer(e as any, ac.customer.id, ac.customer.fantasyName || ac.customer.name, ac.id);
                        setShowVirtualActionModal(false);
                      }
                    }}
                  >
                    <UserX className="h-4 w-4 mr-2" />
                    Inativar Cliente
                  </Button>
                )}
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Dossiê do Cliente */}
        <ClienteDossieModal
          open={!!dossieCustomer}
          onClose={() => setDossieCustomer(null)}
          customerId={dossieCustomer?.id || null}
          customerName={dossieCustomer?.name || null}
        />

        {/* Histórico de Ações do Cliente (registros do Inbox) */}
        <ActionHistoryModal
          open={showActionHistoryModal}
          onClose={() => { setShowActionHistoryModal(false); setActionHistoryCustomer(null); }}
          customerId={actionHistoryCustomer?.id || null}
          customerName={actionHistoryCustomer?.name || null}
        />

        {/* Modal de Registro de Atendimento Virtual */}
        {serviceLogCustomer && (
          <VirtualServiceLogModal
            open={showServiceLogModal}
            onClose={() => {
              setShowServiceLogModal(false);
              setServiceLogCustomer(null);
            }}
            customerId={serviceLogCustomer.id}
            customerName={serviceLogCustomer.name}
            onSuccess={() => {
              queryClient.invalidateQueries({ queryKey: ["/api/service-logs/last/customer"] });
              queryClient.invalidateQueries({ queryKey: ["/api/clientes/ultimo-atendimento"] });
              queryClient.invalidateQueries({ queryKey: ["/api/service-logs/stats"] });
            }}
          />
        )}

        {/* Modal de Último Pedido */}
        <Dialog open={showLastOrderModal} onOpenChange={setShowLastOrderModal}>
          <DialogContent className="sm:max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ShoppingCart className="h-5 w-5 text-purple-600" />
                Último Pedido
              </DialogTitle>
            </DialogHeader>
            
            {lastOrderLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
                <span className="ml-2">Carregando...</span>
              </div>
            ) : lastOrderData ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4 p-4 bg-muted/50 rounded-lg">
                  <div>
                    <p className="text-sm text-muted-foreground">Cliente</p>
                    <p className="font-semibold">{lastOrderData.customer_fantasy_name || lastOrderData.customer_name}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Data do Pedido</p>
                    <p className="font-semibold">
                      {lastOrderData.order_date 
                        ? format(new Date(lastOrderData.order_date), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })
                        : '-'}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Valor Total</p>
                    <p className="font-semibold text-green-600 text-lg">
                      R$ {Number(lastOrderData.total_value || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Método de Pagamento</p>
                    <p className="font-semibold">{lastOrderData.payment_method || 'Não informado'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Tipo de Pedido</p>
                    <Badge variant={lastOrderData.order_type === 'venda' ? 'default' : lastOrderData.order_type === 'troca' ? 'secondary' : 'outline'}>
                      {lastOrderData.order_type === 'venda' ? 'Venda' : 
                       lastOrderData.order_type === 'troca' ? 'Troca' :
                       lastOrderData.order_type === 'amostra' ? 'Amostra' : 
                       lastOrderData.order_type || 'Não informado'}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Prazo de Pagamento</p>
                    <p className="font-semibold">
                      {lastOrderData.payment_due_date 
                        ? format(new Date(lastOrderData.payment_due_date), "dd/MM/yyyy", { locale: ptBR })
                        : 'Não informado'}
                    </p>
                  </div>
                  {lastOrderData.payment_condition && (
                    <div>
                      <p className="text-sm text-muted-foreground">Condição de Pagamento</p>
                      <p className="font-semibold">{lastOrderData.payment_condition}</p>
                    </div>
                  )}
                  <div>
                    <p className="text-sm text-muted-foreground">Status</p>
                    <Badge variant={lastOrderData.status === 'completed' || lastOrderData.status === 'delivered' ? 'default' : 'secondary'}>
                      {lastOrderData.status === 'completed' ? 'Concluído' : 
                       lastOrderData.status === 'delivered' ? 'Entregue' :
                       lastOrderData.status === 'pending' ? 'Pendente' :
                       lastOrderData.status === 'cancelled' ? 'Cancelado' : lastOrderData.status}
                    </Badge>
                  </div>
                </div>

                <div>
                  <h4 className="font-semibold mb-2 flex items-center gap-2">
                    <ShoppingCart className="h-4 w-4" />
                    Itens do Pedido
                  </h4>
                  <div className="border rounded-lg overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Produto</TableHead>
                          <TableHead className="text-center">Qtd</TableHead>
                          <TableHead className="text-right">Preço Unit.</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {(lastOrderData.products || []).map((item: any, index: number) => (
                          <TableRow key={index}>
                            <TableCell className="font-medium">{item.name || item.description || 'Produto'}</TableCell>
                            <TableCell className="text-center">{item.quantity}</TableCell>
                            <TableCell className="text-right">
                              R$ {Number(item.unitPrice || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </TableCell>
                            <TableCell className="text-right font-semibold">
                              R$ {Number(item.totalPrice || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                {lastOrderData.notes && (
                  <div>
                    <h4 className="font-semibold mb-2">Observações</h4>
                    <p className="text-sm text-muted-foreground bg-muted/50 p-3 rounded-lg">{lastOrderData.notes}</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-8 text-muted-foreground">
                <ShoppingCart className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Nenhum pedido encontrado para este cliente.</p>
              </div>
            )}

            <DialogFooter className="flex gap-2">
              <Button variant="outline" onClick={() => setShowLastOrderModal(false)}>
                Fechar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </Tabs>

      {/* Dialog de Confirmação para Inativar Cliente */}
      <AlertDialog open={showInactivateDialog} onOpenChange={setShowInactivateDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Inativar Cliente</AlertDialogTitle>
            <AlertDialogDescription>
              Tem certeza que deseja inativar o cliente <strong>{customerToInactivate?.name}</strong>?
              <br /><br />
              Esta ação remove o cliente da lista de Clientes Ativos e o marca como Inativo na Gestão de Clientes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <label className="text-sm font-medium">Motivo da inativação <span className="text-red-600">*</span></label>
            <textarea
              value={motivoInativacao}
              onChange={(e) => setMotivoInativacao(e.target.value)}
              rows={3}
              placeholder="Informe o motivo (mín. 5 caracteres) — aparece na coluna Motivo da Gestão de Clientes"
              className="w-full rounded-md border px-2.5 py-1.5 text-sm bg-background"
              data-testid="input-motivo-inativacao"
            />
            {motivoInativacao.trim().length < 5 && <p className="text-xs text-muted-foreground">Mínimo de 5 caracteres.</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setCustomerToInactivate(null)}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); confirmInactivate(); }}
              className="bg-red-600 hover:bg-red-700"
              disabled={inactivateMutation.isPending || motivoInativacao.trim().length < 5}
            >
              {inactivateMutation.isPending ? "Inativando..." : "Inativar Cliente"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}
