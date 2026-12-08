import ContactPickerButton from "@/components/ContactPickerButton";
import { analisarTelefoneBR } from "@shared/telefone";
import { useState, useMemo, useEffect, useRef } from "react";
import { hojeBR, agora, diaMaisBR, componentesBR, diaCalendario, diasEntre } from '@shared/tempo';
import { sortSellersByType } from "@/lib/sellerOrder";
import { useTableSort, SortableTh, exportToExcel as exportPadraoExcel } from "@/lib/tableTools";
import { useQuery, useMutation, useQueryClient } from "@/lib/queryClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VoiceDictateButton } from "@/components/VoiceDictateButton";
import HistoricoOcorrencias from "@/components/HistoricoOcorrencias";
import FotoPicker, { fotoParaDataUrl } from "@/components/FotoPicker";
import LeadAmostras from "@/components/LeadAmostras";
import { Users, Phone, MapPin, Plus, Edit, Trash2, Navigation, X, FileText, History, Download, CheckCircle, XCircle, Clock, ChevronsUpDown, Check, Camera, FlaskConical } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CIDADES_GO_DF } from "@/lib/cidadesGoDf";
import BackToDashboardButton from "@/components/BackToDashboardButton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type Lead } from "@shared/schema";
import { formatInTimeZone } from "date-fns-tz";
import { ptBR } from "date-fns/locale";
import VirtualServiceLogModal from "@/components/VirtualServiceLogModal";
import LeadVisitHistoryModal from "@/components/LeadVisitHistoryModal";
import CustomerModal from "@/components/CustomerModal";

export default function LeadsManagement() {
  const [isCreating, setIsCreating] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [selectedLeadForService, setSelectedLeadForService] = useState<Lead | null>(null);
  const [selectedLeadForVisitHistory, setSelectedLeadForVisitHistory] = useState<Lead | null>(null);
  // Menu de ações do lead (Registro, Converter, Não Convertido, Prorrogar) — usado por vendedor/telemarketing.
  const [acoesLead, setAcoesLead] = useState<Lead | null>(null);
  // 🧃 Amostras para degustação do lead
  const [amostraLead, setAmostraLead] = useState<Lead | null>(null);
  // 📷 Foto do lead direto pelo card (câmera ou galeria/arquivo) → PATCH leads.photo
  const [fotoLead, setFotoLead] = useState<Lead | null>(null);
  const [fotoNova, setFotoNova] = useState<string>("");
  const [fotoProcessando, setFotoProcessando] = useState(false);
  const [fotoAtual, setFotoAtual] = useState<string>("");
  const abrirFotoLead = (l: Lead) => {
    setFotoNova(""); setFotoAtual((l as any).photo || ""); setFotoLead(l);
    if (!(l as any).photo && (l as any).hasPhoto) {
      apiRequest('GET', `/api/leads/${l.id}`).then((full: any) => { if (full && full.photo) setFotoAtual(full.photo); }).catch(() => {});
    }
  };
  // Seleção em massa de leads (admin): alteração de vendedor, status, próximo contato e alocação de rota.
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkAssignedTo, setBulkAssignedTo] = useState("");
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkNextContact, setBulkNextContact] = useState("");
  const [bulkRouteType, setBulkRouteType] = useState("");
  const [bulkPeriodicity, setBulkPeriodicity] = useState("");
  const [bulkEnviarRota, setBulkEnviarRota] = useState(false);
  // Desfecho do lead (Converter / Não Convertido / Prorrogar)
  const [converterLead, setConverterLead] = useState<Lead | null>(null);
  const [cust, setCust] = useState<any>({});
  const [naoConverterLead, setNaoConverterLead] = useState<Lead | null>(null);
  const [motivoNao, setMotivoNao] = useState<string>("");
  const [obsNao, setObsNao] = useState<string>("");
  const [prorrogarLead, setProrrogarLead] = useState<Lead | null>(null);
  const [novaDataProrrogar, setNovaDataProrrogar] = useState<string>("");
  // Registro de Atendimento (texto livre + ditado por voz via Web Speech API)
  const [atendLead, setAtendLead] = useState<Lead | null>(null);
  const [atendTexto, setAtendTexto] = useState("");
  const [atendGravando, setAtendGravando] = useState(false);
  const atendRecRef = useRef<any>(null);
  // Ver justificativa de um lead não convertido (somente leitura)
  const [justificativaLead, setJustificativaLead] = useState<Lead | null>(null);
  const [formData, setFormData] = useState({
    fantasyName: "",
    city: "",
    neighborhood: "",
    latitude: "",
    longitude: "",
    contact: "",
    phone: "",
    observation: "",
    photo: "",
    status: "pending" as const,
    assignedTo: "",
    temperature: "" as "" | "cold" | "warm" | "hot" | "very_hot",
    nextContactDate: "",
    periodicity: "semanal",
  });
  // Pick-list de cidade (combobox pesquisável) no formulário de lead.
  const [cityOpen, setCityOpen] = useState(false);

  // Filtros
  const [filterName, setFilterName] = useState("");
  const [filterSellerId, setFilterSellerId] = useState("");
  const [filterCity, setFilterCity] = useState("");
  const [filterPeriodicity, setFilterPeriodicity] = useState("");
  // Filtro por alocação (Rota do Dia / Rota de Prospecção) — útil p/ achar os leads de prospecção.
  const [filterRouteType, setFilterRouteType] = useState("");
  const [filterNeighborhood, setFilterNeighborhood] = useState<string[]>([]);
  const [bairroOpen, setBairroOpen] = useState(false);
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterNextContactFrom, setFilterNextContactFrom] = useState("");
  const [filterNextContactTo, setFilterNextContactTo] = useState("");

  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: leads = [], isLoading, refetch, isError, error } = useQuery<Lead[]>({
    queryKey: ['/api/leads'],
  });

  // Debug: Log query state
  useEffect(() => {
    console.log('📋 [LeadsManagement] Query state:', { 
      isLoading, 
      isError, 
      error: error?.message,
      leadsCount: leads?.length 
    });
  }, [isLoading, isError, error, leads]);

  const { data: allUsers = [] } = useQuery<any[]>({
    queryKey: ['/api/users'],
  });

  const { data: currentUser } = useQuery<any>({
    queryKey: ['/api/auth/user'],
  });

  // Fetch last service logs for leads
  const { data: lastServiceLogs = {} } = useQuery<Record<string, { date: string; attendant: string; serviceType: string }>>({
    queryKey: ['/api/service-logs/last/lead'],
  });

  // Visitas do lead selecionado para ver a justificativa de não-conversão
  const { data: justVisits = [], isLoading: justLoading } = useQuery<any[]>({
    queryKey: ['/api/leads', justificativaLead?.id, 'visits'],
    enabled: !!justificativaLead,
  });

  // Filter vendors from users
  // Pick-list de "Vendedor Responsável": TODOS os vendedores ativos do Integra
  // (externos role='vendedor' + telemarketing), igual à definição da tela de Vendedores.
  const sellers = useMemo(() => {
    return sortSellersByType((allUsers || []).filter((u: any) => (u.role === 'vendedor' || u.role === 'telemarketing') && u.isActive));
  }, [allUsers]);

  // Nome do vendedor por id (para a coluna Vendedor)
  const sellerNameById = useMemo(() => {
    const m = new Map<string, string>();
    (allUsers || []).forEach((u: any) => m.set(u.id, `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || u.id));
    return (id: string | null | undefined) => (id ? (m.get(id) || '—') : '—');
  }, [allUsers]);

  // Vendedores do filtro: todos que possuem ao menos um lead atribuído
  // (inclui telemarketing/inativos, ex.: Honest 2), rotulados por nome.
  const filterSellers = useMemo(() => {
    const ids = new Set<string>();
    (leads || []).forEach((l: any) => { if (l.assignedTo) ids.add(l.assignedTo); });
    return Array.from(ids)
      .map((id) => ({ id, name: sellerNameById(id) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [leads, sellerNameById]);

  // Municípios do filtro: valores distintos de city entre os leads, ordenados.
  const filterCities = useMemo(() => {
    const set = new Set<string>();
    (leads || []).forEach((l: any) => { const c = String(l.city || '').trim(); if (c) set.add(c); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [leads]);

  // Bairros do filtro: valores distintos de neighborhood entre os leads, ordenados.
  const filterNeighborhoods = useMemo(() => {
    const set = new Set<string>();
    (leads || []).forEach((l: any) => { const b = String(l.neighborhood || '').trim(); if (b) set.add(b); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [leads]);

  // 🔎 Coleta da ficha básica do Google (Places) em lote, sob demanda
  const coletarGoogleMutation = useMutation({
    mutationFn: async () => {
      const res: any = await apiRequest('POST', '/api/admin/leads/preencher-google', { limite: 60, ids: selectedLeadIds.size > 0 ? Array.from(selectedLeadIds) : undefined });
      return (res && typeof res.json === 'function') ? await res.json() : res;
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      if (data && data.ok) {
        toast({ title: 'Ficha Google atualizada', description: `+${data.atualizados} nesta leva · faltam ${data.restantes}` });
      } else {
        toast({ title: 'Não foi possível coletar', description: (data && data.message) || 'Verifique a Places API no Google Cloud.', variant: 'destructive' });
      }
    },
    onError: (e: any) => toast({ title: 'Erro na coleta Google', description: String((e && e.message) || e), variant: 'destructive' }),
  });
  const leadsSemGoogle = useMemo(() => (leads || []).filter((l: any) => !l.googlePlace).length, [leads]);

  const createLeadMutation = useMutation({
    mutationFn: async (data: any) => {
      return await apiRequest('POST', '/api/leads', {
        ...data,
        createdBy: currentUser?.id || 'system',
        createdByName: currentUser?.firstName ? `${currentUser.firstName} ${currentUser.lastName || ''}`.trim() : currentUser?.email || 'Sistema',
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      await refetch();
      setIsCreating(false);
      resetForm();
      toast({
        title: "Sucesso",
        description: "Lead criado com sucesso!",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Erro",
        description: error.message || "Erro ao criar lead",
        variant: "destructive",
      });
    },
  });

  const updateLeadMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      return await apiRequest('PATCH', `/api/leads/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      setEditingLead(null);
      resetForm();
      toast({
        title: "Sucesso",
        description: "Lead atualizado com sucesso!",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Erro",
        description: error.message || "Erro ao atualizar lead",
        variant: "destructive",
      });
    },
  });

  // Alteração inline da data de próximo contato direto na tabela (admin).
  const nextContactInlineMut = useMutation({
    mutationFn: async ({ id, date }: { id: string; date: string }) => apiRequest('PATCH', `/api/leads/${id}`, { nextContactDate: date || null }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/leads'] }); },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Não foi possível alterar a data", variant: "destructive" }),
  });

  // Enviar o lead para a rota do vendedor obedecendo a data de próximo contato.
  const enviarRotaMutation = useMutation({
    mutationFn: async ({ id, date }: { id: string; date: string }) => {
      return await apiRequest('PATCH', `/api/leads/${id}`, { status: 'scheduled', nextContactDate: date });
    },
    onSuccess: (_res: any, vars: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      setEditingLead(null);
      resetForm();
      const [yy, mm, dd] = String(vars?.date || '').split('-');
      toast({
        title: "Enviado para a rota",
        description: (dd && mm && yy)
          ? `O lead entrará na rota do vendedor em ${dd}/${mm}/${yy}.`
          : "O lead entrará na rota do vendedor na data do próximo contato.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Erro",
        description: error.message || "Erro ao enviar o lead para a rota",
        variant: "destructive",
      });
    },
  });

  const deleteLeadMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest('DELETE', `/api/leads/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      toast({
        title: "Sucesso",
        description: "Lead deletado com sucesso!",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Erro",
        description: error.message || "Erro ao deletar lead",
        variant: "destructive",
      });
    },
  });

  // Alteração em massa dos leads selecionados (somente admin).
  const bulkUpdateMutation = useMutation({
    mutationFn: async () => {
      const ids = Array.from(selectedLeadIds);
      const fields: any = {};
      if (bulkAssignedTo) fields.assignedTo = bulkAssignedTo === '__none__' ? null : bulkAssignedTo;
      if (bulkStatus) fields.status = bulkStatus;
      if (bulkNextContact) fields.nextContactDate = bulkNextContact;
      if (bulkRouteType) fields.routeType = bulkRouteType;
      if (bulkPeriodicity) fields.periodicity = bulkPeriodicity;
      if (bulkEnviarRota) { fields.status = 'scheduled'; fields.routeType = 'dia'; }
      return await apiRequest('POST', '/api/leads/bulk-update', { ids, fields });
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      setShowBulkModal(false);
      setSelectedLeadIds(new Set());
      setBulkAssignedTo(""); setBulkStatus(""); setBulkNextContact(""); setBulkRouteType(""); setBulkPeriodicity(""); setBulkEnviarRota(false);
      toast({ title: "Leads atualizados", description: `${res?.updated ?? 0} lead(s) alterado(s) com sucesso.` });
    },
    onError: (error: any) => {
      toast({ title: "Erro", description: error.message || "Erro ao alterar os leads em massa", variant: "destructive" });
    },
  });

  // Exclusão em massa dos leads selecionados (somente admin).
  const bulkDeleteMutation = useMutation({
    mutationFn: async () => {
      const ids = Array.from(selectedLeadIds);
      return await apiRequest('POST', '/api/leads/bulk-delete', { ids });
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      setSelectedLeadIds(new Set());
      toast({ title: "Leads excluídos", description: `${res?.deleted ?? 0} lead(s) excluído(s) com sucesso.` });
    },
    onError: (error: any) => {
      toast({ title: "Erro", description: error.message || "Erro ao excluir os leads em massa", variant: "destructive" });
    },
  });

  const handleBulkDelete = () => {
    const n = selectedLeadIds.size;
    if (n === 0) return;
    if (window.confirm(`Excluir ${n} lead(s) selecionado(s)? Esta ação não pode ser desfeita.`)) {
      bulkDeleteMutation.mutate();
    }
  };

  // === Desfecho do lead ===
  const invalidateLeads = () => queryClient.invalidateQueries({ queryKey: ['/api/leads'] });

  const converterMut = useMutation({
    mutationFn: async () => { if (!analisarTelefoneBR(cust.phone).valido) throw new Error('Telefone inválido. Use celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX — números de preenchimento como 99999-9999 não são aceitos.'); return apiRequest('POST', `/api/leads/${converterLead!.id}/convert-to-customer`, {
      name: cust.name,
      customerType: cust.customerType || 'pessoa_juridica',
      cpf: cust.cpf || null,
      cnpj: cust.cnpj || null,
      companyName: cust.companyName || null,
      phone: cust.phone,
      email: cust.email || null,
      address: cust.address,
      city: cust.city || null,
      state: cust.state || null,
      zipCode: cust.zipCode || null,
      neighborhood: cust.neighborhood || null,
      sellerId: converterLead!.assignedTo || null,
      weekdays: cust.weekdays || ['Seg'],
      visitPeriodicity: cust.visitPeriodicity || 'semanal',
    }); },
    onSuccess: () => {
      toast({ title: "Lead convertido!", description: "Cliente ativo criado. Registre o primeiro pedido na Rota do Dia / Pedidos." });
      setConverterLead(null); setCust({});
      invalidateLeads();
    },
    onError: (e: any) => toast({ title: "Erro ao converter", description: e?.error || e?.message || "Verifique os dados", variant: "destructive" }),
  });

  const resgatarMut = useMutation({
    mutationFn: async (leadId: string) => apiRequest('POST', `/api/leads/${leadId}/desfecho`, { acao: 'resgatar' }),
    onSuccess: () => {
      toast({ title: "Lead resgatado", description: "Voltou para a lista como novo." });
      invalidateLeads();
    },
    onError: (e: any) => toast({ title: "Erro ao resgatar", description: e?.error || e?.message || "Erro", variant: "destructive" }),
  });

  const naoConverterMut = useMutation({
    mutationFn: async () => apiRequest('POST', `/api/leads/${naoConverterLead!.id}/desfecho`, { acao: 'nao_converter', motivo: motivoNao, observacao: obsNao }),
    onSuccess: () => {
      toast({ title: "Lead finalizado", description: "Registrado como NÃO CONVERTIDO." });
      setNaoConverterLead(null); setMotivoNao(""); setObsNao("");
      invalidateLeads();
    },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Falha ao finalizar", variant: "destructive" }),
  });

  const prorrogarMut = useMutation({
    mutationFn: async () => apiRequest('POST', `/api/leads/${prorrogarLead!.id}/desfecho`, { acao: 'prorrogar', data: novaDataProrrogar }),
    onSuccess: () => {
      toast({ title: "Retorno prorrogado", description: "Nova data de visita registrada." });
      setProrrogarLead(null); setNovaDataProrrogar("");
      invalidateLeads();
    },
    onError: (e: any) => toast({ title: "Não foi possível prorrogar", description: e?.message || "Erro", variant: "destructive" }),
  });

  // Marca o lead como convertido depois que o cliente é criado no formulário de Novo Cliente.
  const marcarConvertidoMut = useMutation({
    mutationFn: async (leadId: string) => apiRequest('PATCH', `/api/leads/${leadId}`, { status: 'converted' }),
    onSuccess: () => {
      toast({ title: "Lead convertido!", description: "Cliente cadastrado e lead marcado como convertido." });
      invalidateLeads();
    },
    onError: (e: any) => toast({ title: "Cliente criado", description: "Mas não foi possível marcar o lead como convertido: " + (e?.message || ''), variant: "destructive" }),
  });

  // 🧾 Dados fiscais do lead (CNPJ/Receita gravados pela amostra ou pela lupa) → pré-preenche o cadastro.
  const [converterFiscal, setConverterFiscal] = useState<any>(null);
  const openConverter = async (lead: Lead) => {
    setConverterFiscal(null);
    try {
      const d: any = await apiRequest('GET', `/api/leads/${lead.id}/fiscal`);
      if (d?.cnpj) setConverterFiscal({ cnpj: d.cnpj, companyName: d.fiscal?.razaoSocial || '', address: d.fiscal?.endereco || '', neighborhood: d.fiscal?.bairro || '', city: d.fiscal?.cidade || '', state: d.fiscal?.uf || '', zipCode: d.fiscal?.cep || '', stateRegistration: d.fiscal?.ie || '', email: d.fiscal?.email || '' });
    } catch { /* segue sem fiscal */ }
    setConverterLead(lead);
  };
  const openProrrogar = (lead: Lead) => {
    setNovaDataProrrogar(diaMaisBR(15));
    setProrrogarLead(lead);
  };
  // Limites do date picker de prorrogação: amanhã até hoje+15
  const prorrogarMin = diaMaisBR(1);
  const prorrogarMax = diaMaisBR(15);

  // === Registro de Atendimento ===
  const atendSpeechSupported = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const abrirAtendimento = (lead: Lead) => { setAtendLead(lead); setAtendTexto(""); setAtendGravando(false); };

  // Bloco reutilizável com as 4 ações do lead (Registro, Converter, Não Convertido, Prorrogar).
  // Usado dentro do "Editar" (admin) e no menu "Ações" (vendedor/telemarketing). onDone fecha o contêiner.
  const salvarFotoMut = useMutation({
    mutationFn: async ({ id, photo }: { id: string; photo: string }) => apiRequest('PATCH', `/api/leads/${id}`, { photo }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      toast({ title: "Foto salva", description: "A foto do lead foi atualizada." });
      setFotoLead(null); setFotoNova("");
    },
    onError: (e: any) => toast({ title: "Erro ao salvar foto", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const escolherFotoLead = async (f: File) => {
    setFotoProcessando(true);
    try { setFotoNova(await fotoParaDataUrl(f)); }
    catch (e: any) { toast({ title: "Foto inválida", description: e?.message || "Não foi possível ler a imagem.", variant: "destructive" }); }
    finally { setFotoProcessando(false); }
  };
  const renderAcoesLead = (lead: Lead, onDone: () => void) => {
    const run = (fn: (l: Lead) => void) => { onDone(); setTimeout(() => fn(lead), 60); };
    const pp = Number((lead as any).postponementCount || 0) >= 1;
    return (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className="border-blue-400 text-blue-700 flex-1 min-w-[46%]" onClick={() => run(abrirAtendimento)} data-testid={`acao-registro-${lead.id}`}>
          <FileText className="h-4 w-4 mr-1" /> Registro
        </Button>
        <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white flex-1 min-w-[46%]" onClick={() => run(openConverter)} data-testid={`acao-converter-${lead.id}`}>
          <CheckCircle className="h-4 w-4 mr-1" /> Converter
        </Button>
        <Button size="sm" variant="destructive" className="flex-1 min-w-[46%]" onClick={() => run((l) => { setNaoConverterLead(l); setMotivoNao(""); setObsNao(""); })} data-testid={`acao-naoconvertido-${lead.id}`}>
          <XCircle className="h-4 w-4 mr-1" /> Não Convertido
        </Button>
        <Button size="sm" variant="outline" className="border-amber-400 text-amber-700 flex-1 min-w-[46%]" disabled={pp && !isAdmin} onClick={() => run(openProrrogar)} data-testid={`acao-prorrogar-${lead.id}`}>
          <Clock className="h-4 w-4 mr-1" /> {pp ? "Prorrogado" : "Prorrogar"}
        </Button>
        <Button size="sm" variant="outline" className="border-slate-400 text-slate-700 dark:text-slate-200 flex-1 min-w-[46%]" onClick={() => run(abrirFotoLead)} data-testid={`acao-foto-${lead.id}`}>
          <Camera className="h-4 w-4 mr-1" /> Foto
        </Button>
        {!isVendedorExterno && (
        <Button size="sm" variant="outline" className="border-violet-400 text-violet-700 dark:text-violet-300 flex-1 min-w-[46%]" onClick={() => run((l) => setAmostraLead(l))} data-testid={`acao-amostra-${lead.id}`}>
          <FlaskConical className="h-4 w-4 mr-1" /> Amostra
        </Button>
        )}
      </div>
    );
  };
  const atendStartRec = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { toast({ title: "Ditado indisponível", description: "Use o Chrome no computador ou Android para gravar por voz.", variant: "destructive" }); return; }
    try {
      const rec = new SR();
      rec.lang = 'pt-BR'; rec.continuous = true; rec.interimResults = true;
      rec.onresult = (e: any) => {
        let add = '';
        for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) add += e.results[i][0].transcript; }
        if (add.trim()) setAtendTexto(prev => (prev ? prev.trim() + ' ' : '') + add.trim());
      };
      rec.onerror = () => setAtendGravando(false);
      rec.onend = () => setAtendGravando(false);
      atendRecRef.current = rec; setAtendGravando(true); rec.start();
    } catch (_e) { setAtendGravando(false); }
  };
  const atendStopRec = () => { try { atendRecRef.current && atendRecRef.current.stop(); } catch (_e) {} setAtendGravando(false); };
  const salvarAtendimentoMut = useMutation({
    mutationFn: async () => apiRequest('POST', `/api/leads/${atendLead!.id}/visits`, { observation: atendTexto.trim() }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
      queryClient.invalidateQueries({ queryKey: ['/api/service-logs/last/lead'] });
      toast({ title: "Atendimento registrado", description: "O registro foi salvo no histórico do lead." });
      atendStopRec(); setAtendLead(null); setAtendTexto("");
    },
    onError: (e: any) => toast({ title: "Erro ao registrar", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const atendDesfecho = (tipo: 'conv' | 'nao' | 'pro') => {
    const l = atendLead; if (!l) return;
    const txt = atendTexto.trim();
    atendStopRec(); setAtendLead(null); setAtendTexto("");
    if (tipo === 'nao') { setNaoConverterLead(l); setMotivoNao(""); setObsNao(txt); return; }
    if (txt) { try { apiRequest('POST', `/api/leads/${l.id}/visits`, { observation: txt }); } catch (_e) {} }
    if (tipo === 'conv') openConverter(l); else openProrrogar(l);
  };

  const resetForm = () => {
    setFormData({
      fantasyName: "",
      city: "",
      neighborhood: "",
      latitude: "",
      longitude: "",
      contact: "",
      phone: "",
      observation: "",
      photo: "",
      status: "pending",
      assignedTo: "",
      temperature: "",
      nextContactDate: "",
      periodicity: "semanal",
    });
  };

  const handleCaptureLocation = () => {
    if (!navigator.geolocation) {
      toast({
        title: "Erro",
        description: "Seu navegador não suporta geolocalização",
        variant: "destructive",
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const _lat = position.coords.latitude.toFixed(6);
        const _lng = position.coords.longitude.toFixed(6);
        setFormData((prev) => ({ ...prev, latitude: _lat, longitude: _lng }));
        toast({
          title: "Sucesso",
          description: "Localização capturada!",
        });
        // 🌍 Preenche Cidade e Bairro/Setor automaticamente a partir da coordenada (geocode reverso).
        try {
          const res = await fetch(`/api/geocode/city?lat=${_lat}&lng=${_lng}`, { credentials: "include" });
          if (res.ok) {
            const j = await res.json();
            setFormData((prev) => ({
              ...prev,
              ...(j?.city ? { city: String(j.city) } : {}),
              ...(j?.neighborhood ? { neighborhood: String(j.neighborhood) } : {}),
            }));
            const _det = [j?.city, j?.neighborhood].filter(Boolean).join(" · ");
            if (_det) toast({ title: "Localização detectada", description: _det });
          }
        } catch (_e) { /* cidade/bairro são complementares; segue sem travar */ }
      },
      () => {
        toast({
          title: "Erro",
          description: "Não foi possível capturar a localização",
          variant: "destructive",
        });
      }
    );
  };

  // 📷 Foto do lead: tira na câmera ou faz upload; redimensiona para ~1280px (JPEG) e guarda
  // como data URL em formData.photo (enviado no cadastro; leads.photo é a mesma coluna do check-in).
  const handlePhotoChange = (e: any) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const src = ev.target?.result as string;
      const img = new Image();
      img.onload = () => {
        try {
          const max = 1280;
          let w = img.width, h = img.height;
          if (w > max || h > max) { const sc = Math.min(max / w, max / h); w = Math.round(w * sc); h = Math.round(h * sc); }
          const canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (ctx) ctx.drawImage(img, 0, 0, w, h);
          setFormData((prev) => ({ ...prev, photo: canvas.toDataURL("image/jpeg", 0.8) }));
        } catch (_err) {
          setFormData((prev) => ({ ...prev, photo: src }));
        }
      };
      img.onerror = () => setFormData((prev) => ({ ...prev, photo: src }));
      img.src = src;
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = () => {
    if (!formData.fantasyName || !formData.latitude || !formData.longitude) {
      toast({
        title: "Erro",
        description: "Nome fantasia, latitude e longitude são obrigatórios",
        variant: "destructive",
      });
      return;
    }

    // 👤 Telefone exige o responsável ao lado (nov/2026).
    if (String((formData as any).phone || "").replace(/\D/g, "") && String((formData as any).contact || "").trim().length < 2) {
      toast({ title: "Erro", description: "Informe o contato (responsável) do telefone", variant: "destructive" });
      return;
    }
    const payload: any = { ...formData };
    if (!payload.nextContactDate) delete payload.nextContactDate;
    if (!payload.temperature) delete payload.temperature;
    if (!payload.photo) delete payload.photo;

    if (editingLead) {
      updateLeadMutation.mutate({
        id: editingLead.id,
        data: payload
      });
    } else {
      createLeadMutation.mutate(payload);
    }
  };

  const handleEnviarRota = () => {
    if (!editingLead) return;
    if (!formData.assignedTo) {
      toast({
        title: "Vendedor obrigatório",
        description: "Atribua um vendedor responsável antes de enviar o lead para a rota.",
        variant: "destructive",
      });
      return;
    }
    const date = formData.nextContactDate || hojeBR();
    enviarRotaMutation.mutate({ id: editingLead.id, date });
  };

  const handleEdit = (lead: Lead) => {
    setEditingLead(lead);
    setFormData({
      fantasyName: lead.fantasyName,
      city: (lead as any).city || "",
      neighborhood: (lead as any).neighborhood || "",
      latitude: lead.latitude.toString(),
      longitude: lead.longitude.toString(),
      contact: lead.contact || "",
      phone: lead.phone || "",
      observation: lead.observation || "",
      photo: (lead as any).photo || "",
      status: lead.status as any,
      assignedTo: lead.assignedTo || "",
      temperature: (lead.temperature || "") as "" | "cold" | "warm" | "hot" | "very_hot",
      nextContactDate: lead.nextContactDate ? diaCalendario(lead.nextContactDate as any) : "",
      periodicity: (lead as any).periodicity || "semanal",
    });
    // A lista não traz a foto (só hasPhoto) → busca o lead completo para mostrar a foto atual.
    if (!(lead as any).photo && (lead as any).hasPhoto) {
      apiRequest('GET', `/api/leads/${lead.id}`).then((full: any) => {
        if (full && full.photo) setFormData((prev) => (prev.photo ? prev : { ...prev, photo: full.photo }));
      }).catch(() => {});
    }
  };

  const handleDelete = (id: string) => {
    if (window.confirm("Tem certeza que deseja deletar este lead?")) {
      deleteLeadMutation.mutate(id);
    }
  };

  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'coordinator' || currentUser?.role === 'administrative';
  const isVendedor = currentUser?.role === 'vendedor';
  const isTelemarketing = currentUser?.role === 'telemarketing';
  // Pedido de amostra para lead: só time interno. Vendedor externo (CLT/PJ/canais) não vê o botão "Amostra".
  const isVendedorExterno = isVendedor && (currentUser as any)?.sellerType !== 'telemarketing';
  const canAct = isAdmin || isVendedor || isTelemarketing;

  const statusLabels: Record<string, string> = {
    pending: "Pendente",
    scheduled: "Agendado",
    visited: "Visitado",
    converted: "Convertido",
    discarded: "Descartado"
  };

  const statusColors: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
    scheduled: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
    visited: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
    converted: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
    discarded: "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200"
  };

  const exportToExcel = () => {
    const data = filteredLeads.map((lead) => ({
      "Nome": lead.fantasyName || "",
      "Contato": lead.contact || "",
      "Telefone": lead.phone || "",
      "Município": (lead as any).city || "",
      "Latitude": lead.latitude ? parseFloat(lead.latitude.toString()).toFixed(6) : "",
      "Longitude": lead.longitude ? parseFloat(lead.longitude.toString()).toFixed(6) : "",
      "Status": statusLabels[lead.status] || lead.status,
      "Observação": lead.observation || "",
      "Atribuído a": lead.assignedTo || "",
      "Criado por": lead.createdByName || "",
      "Próximo Contato": lead.nextContactDate ? formatInTimeZone(new Date(String(lead.nextContactDate)), "UTC", "dd/MM/yyyy", { locale: ptBR }) : "",
      "Criado em": lead.createdAt ? formatInTimeZone(new Date(String(lead.createdAt)), "America/Sao_Paulo", "dd/MM/yyyy HH:mm", { locale: ptBR }) : "",
    }));
    exportPadraoExcel(data, `leads_${hojeBR()}`, { aba: "Leads" });
    toast({ title: "Exportação concluída", description: `${data.length} leads exportados com sucesso.` });
  };

  // Base para estatísticas e lista: aplica TODOS os filtros (nome, vendedor,
  // datas de criação e de próximo contato), MAS mantém todos os status.
  // As caixas de "Desempenho por vendedor" usam esta base, então respeitam o
  // filtro por período (em branco = tudo, incluindo cadastros antigos).
  const statsBaseLeads = useMemo(() => {
    return (leads as any[]).filter(lead => {
      // Filtro por nome
      if (filterName && !lead.fantasyName.toLowerCase().includes(filterName.toLowerCase())) {
        return false;
      }

      // Filtro por vendedor
      if (filterSellerId && lead.assignedTo !== filterSellerId) {
        return false;
      }

      // Filtro por município
      if (filterCity && String(lead.city || '') !== filterCity) {
        return false;
      }

      // Filtro por bairro (múltipla escolha)
      if (filterNeighborhood.length > 0 && !filterNeighborhood.includes(String(lead.neighborhood || ''))) {
        return false;
      }

      // Filtro por periodicidade
      if (filterPeriodicity && String(lead.periodicity || 'semanal') !== filterPeriodicity) {
        return false;
      }

      // Filtro por alocação (Rota do Dia / Rota de Prospecção)
      if (filterRouteType && String((lead as any).routeType || 'dia') !== filterRouteType) {
        return false;
      }

      // Filtro por data de criação
      if (filterDateFrom || filterDateTo) {
        if (!lead.createdAt) return false;
        const createdDate = new Date(lead.createdAt);
        if (filterDateFrom) {
          const fromDate = new Date(filterDateFrom);
          if (createdDate < fromDate) return false;
        }
        if (filterDateTo) {
          const toDate = new Date(filterDateTo);
          toDate.setHours(23, 59, 59, 999);
          if (createdDate > toDate) return false;
        }
      }

      // Filtro por data do próximo contato
      if (filterNextContactFrom || filterNextContactTo) {
        if (!lead.nextContactDate) return false;
        const contactDate = new Date(String(lead.nextContactDate));
        if (filterNextContactFrom) {
          const fromDate = new Date(filterNextContactFrom);
          if (contactDate < fromDate) return false;
        }
        if (filterNextContactTo) {
          const toDate = new Date(filterNextContactTo);
          toDate.setHours(23, 59, 59, 999);
          if (contactDate > toDate) return false;
        }
      }

      return true;
    });
  }, [leads, filterName, filterSellerId, filterCity, filterNeighborhood, filterPeriodicity, filterRouteType, filterDateFrom, filterDateTo, filterNextContactFrom, filterNextContactTo]);

  // Lista da tabela: exclui convertidos (que saem da lista e contam apenas nas caixas)
  const filteredLeads = useMemo(() => {
    return statsBaseLeads.filter((lead: any) => lead.status !== 'converted');
  }, [statsBaseLeads]);

  const { sortKey, sortDir, toggleSort, sortRows } = useTableSort();
  const sortedLeads = sortRows(filteredLeads, (lead: any, key: string) => {
    switch (key) {
      case 'temp': return (!!(lead as any).lastCheckInAt || lead.status === 'visited' || !!lastServiceLogs[lead.id]) ? 1 : 0;
      case 'name': return lead.fantasyName || '';
      case 'contact': return lead.contact || '';
      case 'phone': return lead.phone || '';
      case 'coords': return lead.latitude != null ? Number(lead.latitude) : -Infinity;
      case 'status': return lead.status || '';
      case 'lastService': return lastServiceLogs[lead.id] && lastServiceLogs[lead.id].date ? new Date(lastServiceLogs[lead.id].date).getTime() : 0;
      case 'nextContact': return lead.nextContactDate ? new Date(lead.nextContactDate).getTime() : 0;
      case 'neighborhood': return lead.neighborhood || '';
      case 'created': return lead.createdAt ? new Date(lead.createdAt).getTime() : 0;
      default: return '';
    }
  });

  // Não convertidos (descartados) vão para o FINAL da lista, preservando a ordenação dentro de cada grupo
  const displayLeads = [...sortedLeads].sort((a: any, b: any) => (a.status === 'discarded' ? 1 : 0) - (b.status === 'discarded' ? 1 : 0));

  // Seleção em massa (admin): utilitários sobre os leads exibidos.
  const selectableLeadIds = displayLeads.filter((l: any) => l.status !== 'discarded').map((l: any) => l.id);
  const allLeadsSelected = selectableLeadIds.length > 0 && selectableLeadIds.every((id: string) => selectedLeadIds.has(id));
  const toggleLeadSel = (id: string) => setSelectedLeadIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleSelectAllLeads = () => setSelectedLeadIds(prev => (selectableLeadIds.length > 0 && selectableLeadIds.every((id: string) => prev.has(id))) ? new Set() : new Set(selectableLeadIds));

  const stats = {
    total: leads.length,
    pending: leads.filter(l => l.status === 'pending').length,
    scheduled: leads.filter(l => l.status === 'scheduled').length,
    visited: leads.filter(l => l.status === 'visited').length,
    converted: leads.filter(l => l.status === 'converted').length,
  };

  // Contagens por vendedor: Convertidos / Não Convertidos / Prorrogados
  const sellerStats = useMemo(() => {
    const nameById = new Map((allUsers || []).map((u: any) => [u.id, `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || u.id]));
    const byId: Record<string, { id: string; name: string; convertidos: number; naoConvertidos: number; prorrogados: number }> = {};
    for (const l of (statsBaseLeads as any[])) {
      const sid = l.assignedTo || 'sem_vendedor';
      if (!byId[sid]) byId[sid] = { id: sid, name: sid === 'sem_vendedor' ? 'Sem vendedor' : (nameById.get(sid) || 'Vendedor'), convertidos: 0, naoConvertidos: 0, prorrogados: 0 };
      if (l.status === 'converted') byId[sid].convertidos++;
      else if (l.status === 'discarded') byId[sid].naoConvertidos++;
      else if (Number(l.postponementCount || 0) >= 1) byId[sid].prorrogados++;
    }
    return Object.values(byId).sort((a, b) => a.name.localeCompare(b.name));
  }, [statsBaseLeads, allUsers]);

  if (isLoading) {
    return (
      <div className="container mx-auto p-6">
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-honest-blue"></div>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="container mx-auto p-6">
        <div className="flex flex-col items-center justify-center h-64 gap-4">
          <div className="text-red-500 text-lg font-semibold">Erro ao carregar leads</div>
          <div className="text-gray-500 text-sm">{(error as any)?.message || 'Erro desconhecido'}</div>
          <pre className="text-xs text-gray-400 max-w-xl overflow-auto bg-gray-100 p-2 rounded">
            {JSON.stringify({ name: (error as any)?.name, status: (error as any)?.status, stack: (error as any)?.stack?.split?.('\n')?.slice(0, 3) }, null, 2)}
          </pre>
          <Button onClick={() => refetch()} variant="outline">
            Tentar novamente
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">Gestão de Leads</h1>
          <p className="text-muted-foreground">
            Gerenciar leads de clientes em potencial
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BackToDashboardButton />
          <Button
            variant="outline"
            onClick={exportToExcel}
            disabled={filteredLeads.length === 0}
          >
            <Download className="h-4 w-4 mr-2" />
            Exportar Excel
          </Button>
          {(isAdmin || isVendedor || isTelemarketing) && (
            <Button
              className="bg-purple-600 hover:bg-purple-700 text-white"
              onClick={() => setIsCreating(true)}
              data-testid="button-create-lead"
            >
              <Plus className="h-4 w-4 mr-2" />
              Novo Lead
            </Button>
          )}
        </div>
      </div>

      {/* Contagens por vendedor: Convertidos / Não Convertidos / Prorrogados */}
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground mb-2">Desempenho por vendedor</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {sellerStats.length === 0 ? (
            <Card><CardContent className="py-6 text-sm text-muted-foreground">Nenhum lead atribuído.</CardContent></Card>
          ) : sellerStats.map((s) => (
            <Card key={s.id} data-testid={`seller-stats-${s.id}`}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2 truncate">
                  <Users className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="truncate" title={s.name}>{s.name}</span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-xl font-bold text-green-600">{s.convertidos}</div>
                    <div className="text-[11px] text-muted-foreground leading-tight">Convertidos</div>
                  </div>
                  <div>
                    <div className="text-xl font-bold text-red-600">{s.naoConvertidos}</div>
                    <div className="text-[11px] text-muted-foreground leading-tight">Não convert.</div>
                  </div>
                  <div>
                    <div className="text-xl font-bold text-amber-600">{s.prorrogados}</div>
                    <div className="text-[11px] text-muted-foreground leading-tight">Prorrogados</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Filtros */}
      <Card>
        <CardHeader>
          <CardTitle>Filtros</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <Label htmlFor="filter-name">Nome</Label>
              <Input
                id="filter-name"
                placeholder="Buscar por nome..."
                value={filterName}
                onChange={(e) => setFilterName(e.target.value)}
                data-testid="input-filter-name"
              />
            </div>

            <div>
              <Label htmlFor="filter-seller">Vendedor</Label>
              <Select value={filterSellerId || "all"} onValueChange={(val) => setFilterSellerId(val === "all" ? "" : val)}>
                <SelectTrigger data-testid="select-filter-seller">
                  <SelectValue placeholder="Todos" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  {filterSellers.map(seller => (
                    <SelectItem key={seller.id} value={seller.id}>
                      {seller.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="filter-city">Município</Label>
              <Select value={filterCity || "all"} onValueChange={(val) => setFilterCity(val === "all" ? "" : val)}>
                <SelectTrigger data-testid="select-filter-city">
                  <SelectValue placeholder="Todos" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  {filterCities.map(city => (
                    <SelectItem key={city} value={city}>
                      {city}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="filter-neighborhood">Bairro</Label>
              <Popover open={bairroOpen} onOpenChange={setBairroOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={bairroOpen}
                    className="w-full justify-between font-normal"
                    data-testid="select-filter-neighborhood"
                  >
                    <span className={cn("truncate", filterNeighborhood.length === 0 && "text-muted-foreground")}>
                      {filterNeighborhood.length === 0
                        ? "Todos"
                        : filterNeighborhood.length === 1
                          ? filterNeighborhood[0]
                          : `${filterNeighborhood.length} bairros selecionados`}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Buscar bairro..." />
                    <CommandList>
                      <CommandEmpty>Nenhum bairro encontrado.</CommandEmpty>
                      <CommandGroup>
                        {filterNeighborhood.length > 0 && (
                          <CommandItem
                            onSelect={() => setFilterNeighborhood([])}
                            className="text-muted-foreground"
                          >
                            <X className="mr-2 h-4 w-4" />
                            Limpar seleção
                          </CommandItem>
                        )}
                        {filterNeighborhoods.map((b) => {
                          const marcado = filterNeighborhood.includes(b);
                          return (
                            <CommandItem
                              key={b}
                              value={b}
                              onSelect={() => setFilterNeighborhood((prev) => prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b])}
                            >
                              <Check className={cn("mr-2 h-4 w-4", marcado ? "opacity-100" : "opacity-0")} />
                              {b}
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            <div>
              <Label htmlFor="filter-date-from">Data De</Label>
              <Input
                id="filter-date-from"
                type="date"
                value={filterDateFrom}
                onChange={(e) => setFilterDateFrom(e.target.value)}
                data-testid="input-filter-date-from"
              />
            </div>

            <div>
              <Label htmlFor="filter-date-to">Data Até</Label>
              <Input
                id="filter-date-to"
                type="date"
                value={filterDateTo}
                onChange={(e) => setFilterDateTo(e.target.value)}
                data-testid="input-filter-date-to"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-4">
            <div>
              <Label htmlFor="filter-next-contact-from">Próx. Contato De</Label>
              <Input
                id="filter-next-contact-from"
                type="date"
                value={filterNextContactFrom}
                onChange={(e) => setFilterNextContactFrom(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="filter-next-contact-to">Próx. Contato Até</Label>
              <Input
                id="filter-next-contact-to"
                type="date"
                value={filterNextContactTo}
                onChange={(e) => setFilterNextContactTo(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="filter-periodicity">Periodicidade</Label>
              <Select value={filterPeriodicity || "all"} onValueChange={(val) => setFilterPeriodicity(val === "all" ? "" : val)}>
                <SelectTrigger data-testid="select-filter-periodicity">
                  <SelectValue placeholder="Todas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem value="semanal">Semanal</SelectItem>
                  <SelectItem value="quinzenal">Quinzenal</SelectItem>
                  <SelectItem value="mensal">Mensal</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="filter-route-type">Alocação</Label>
              <Select value={filterRouteType || "all"} onValueChange={(val) => setFilterRouteType(val === "all" ? "" : val)}>
                <SelectTrigger data-testid="select-filter-route-type">
                  <SelectValue placeholder="Todas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem value="dia">Rota do Dia</SelectItem>
                  <SelectItem value="prospeccao">Rota de Prospecção</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {(filterName || filterSellerId || filterCity || filterNeighborhood.length || filterPeriodicity || filterRouteType || filterDateFrom || filterDateTo || filterNextContactFrom || filterNextContactTo) && (
            <Button
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => {
                setFilterName("");
                setFilterSellerId("");
                setFilterCity("");
                setFilterNeighborhood([]);
                setFilterPeriodicity("");
                setFilterRouteType("");
                setFilterDateFrom("");
                setFilterDateTo("");
                setFilterNextContactFrom("");
                setFilterNextContactTo("");
              }}
              data-testid="button-clear-filters"
            >
              <X className="h-4 w-4 mr-2" />
              Limpar Filtros
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Leads List Table */}
      <Card>
        <CardHeader>
          <CardTitle>Leads ({filteredLeads.filter((l: any) => l.status !== 'discarded').length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isAdmin && (
            <div className="mb-3 flex items-center gap-3 flex-wrap">
              <span className="text-sm text-gray-600 dark:text-gray-300">{selectedLeadIds.size} selecionado(s)</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => coletarGoogleMutation.mutate()}
                disabled={coletarGoogleMutation.isPending}
                data-testid="button-coletar-google"
              >
                <MapPin className="h-4 w-4 mr-1" />
                {coletarGoogleMutation.isPending ? 'Coletando…' : `Coletar ficha Google${selectedLeadIds.size > 0 ? ` (${selectedLeadIds.size} selec.)` : (leadsSemGoogle ? ` (${leadsSemGoogle})` : '')}`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={selectedLeadIds.size === 0}
                onClick={() => setShowBulkModal(true)}
                data-testid="button-bulk-edit-leads"
              >
                <Edit className="h-4 w-4 mr-1" /> Editar em massa
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={selectedLeadIds.size === 0 || bulkDeleteMutation.isPending}
                onClick={handleBulkDelete}
                data-testid="button-bulk-delete-leads"
              >
                <Trash2 className="h-4 w-4 mr-1" /> {bulkDeleteMutation.isPending ? 'Excluindo…' : `Excluir selecionados${selectedLeadIds.size > 0 ? ` (${selectedLeadIds.size})` : ''}`}
              </Button>
              {selectedLeadIds.size > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setSelectedLeadIds(new Set())} data-testid="button-bulk-clear">
                  Limpar seleção
                </Button>
              )}
            </div>
          )}
          <div className="hidden md:block overflow-auto max-h-[70vh] rounded-md border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  {isAdmin && (
                    <th className="py-3 px-4 sticky top-0 z-10 bg-white dark:bg-gray-950 w-8">
                      <Checkbox checked={allLeadsSelected} onCheckedChange={toggleSelectAllLeads} aria-label="Selecionar todos" />
                    </th>
                  )}
                  <SortableTh label="Estágio" colKey="temp" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Nome" colKey="name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Contato" colKey="contact" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Telefone" colKey="phone" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <th className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950">Vendedor</th>
                  <th className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950">Município</th>
                  <SortableTh label="Bairro" colKey="neighborhood" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Coordenadas" colKey="coords" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <th className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950">Google</th>
                  <SortableTh label="Criado em" colKey="created" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  <SortableTh label="Próximo Contato" colKey="nextContact" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left py-3 px-4 font-semibold sticky top-0 z-10 bg-white dark:bg-gray-950" />
                  {canAct && <th className="text-right py-3 px-4 font-semibold sticky top-0 right-0 z-20 bg-white dark:bg-gray-950">Ações</th>}
                </tr>
              </thead>
              <tbody>
                {displayLeads.length === 0 ? (
                  <tr>
                    <td colSpan={(canAct ? 12 : 11) + (isAdmin ? 1 : 0)} className="text-center py-8 text-gray-500">
                      Nenhum lead encontrado com os filtros aplicados
                    </td>
                  </tr>
                ) : (
                  displayLeads.map((lead) => {
                    const descartado = lead.status === 'discarded';
                    const atrasadoLead = !descartado && lead.status !== 'converted' && !!(lead as any).nextContactDate && diaCalendario((lead as any).nextContactDate) < hojeBR();
                    const temOcorrencias = Number((lead as any).ocorrenciasCount || 0) > 0;
                    // Verde quando ha registro (contato/visita) feito HOJE para o lead.
                    const temRegistroHoje = (((lead as any).registroCountToday) || 0) > 0;
                    return (
                    <tr
                      key={lead.id}
                      className={`border-b hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer ${descartado ? 'bg-gray-50/60 dark:bg-gray-900/40 text-gray-400 dark:text-gray-500' : temRegistroHoje ? 'bg-green-50 dark:bg-green-950/40' : ''}`}
                      data-testid={`lead-row-${lead.id}`}
                      onClick={() => descartado ? setJustificativaLead(lead) : setSelectedLeadForService(lead)}
                    >
                      {isAdmin && (
                        <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedLeadIds.has(lead.id)}
                            onCheckedChange={() => toggleLeadSel(lead.id)}
                            disabled={lead.status === 'discarded'}
                            aria-label="Selecionar lead"
                          />
                        </td>
                      )}
                      <td className="py-3 px-4">
                        {(() => {
                          const visitado = !!(lead as any).lastCheckInAt || lead.status === 'visited' || !!lastServiceLogs[lead.id];
                          const agendado = lead.status === 'scheduled';
                          const prorrogado = Number((lead as any).postponementCount || 0) >= 1 && lead.status !== 'discarded' && lead.status !== 'converted';
                          return (
                            <div
                              className={`w-4 h-4 rounded-full ${descartado ? 'bg-gray-300' : (visitado ? 'bg-green-500' : (prorrogado ? 'bg-blue-500' : (agendado ? 'bg-yellow-500' : 'bg-red-500')))}`}
                              title={descartado ? 'Descartado' : (visitado ? 'Visitado' : (prorrogado ? 'Prorrogado' : (agendado ? 'Agendado' : 'Pendente')))}
                            />
                          );
                        })()}
                      </td>
                      <td className={`py-3 px-4 font-medium ${descartado ? 'text-gray-400 dark:text-gray-500' : ''}`}>
                        <span className="inline-flex items-center gap-1.5">
                          {(temOcorrencias || atrasadoLead) && (
                            <HistoricoOcorrencias leadId={lead.id} nome={lead.fantasyName} atrasado={atrasadoLead} />
                          )}
                          <span>{lead.fantasyName}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4">{lead.contact || '—'}</td>
                      <td className="py-3 px-4">{lead.phone ? <a href={`tel:${lead.phone}`} className={descartado ? 'text-gray-400' : 'text-blue-600 hover:underline'} onClick={(e) => e.stopPropagation()}>{lead.phone}</a> : '—'}</td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">{sellerNameById(lead.assignedTo)}</td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">{(lead as any).city || '—'}</td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        {(lead as any).neighborhood ? (
                          <span className="font-medium" title="Bairro (reverse geocode das coordenadas)">{(lead as any).neighborhood}</span>
                        ) : '—'}
                      </td>
                      <td className="py-3 px-4 text-xs text-gray-500 dark:text-gray-400">
                        <div className="flex flex-col gap-1">
                          <div>Lat: {parseFloat(lead.latitude.toString()).toFixed(6)}</div>
                          <div>Lon: {parseFloat(lead.longitude.toString()).toFixed(6)}</div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-1 items-start">
                          <Badge className={statusColors[lead.status]}>
                            {statusLabels[lead.status]}
                          </Badge>
                          {Number((lead as any).postponementCount || 0) >= 1 && lead.status !== 'discarded' && lead.status !== 'converted' && (
                            <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200">Prorrogado</Badge>
                          )}
                          {descartado && (lead as any).nonConversionReason && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setJustificativaLead(lead); }}
                              title="Ver justificativa da não-conversão"
                              className="text-left"
                            >
                              <Badge className="bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 font-semibold cursor-pointer hover:bg-red-200 dark:hover:bg-red-800">Motivo: {(lead as any).nonConversionReason}</Badge>
                              <span className="block text-[10px] text-blue-600 dark:text-blue-400 underline mt-0.5">ver justificativa</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs" onClick={(e) => e.stopPropagation()}>
                        {lead.googlePlace ? (
                          <Popover>
                            <PopoverTrigger asChild>
                              <button type="button" className="text-left leading-tight hover:underline" data-testid="cell-google">
                                <div className="flex items-center gap-1 font-medium">
                                  <span>⭐ {lead.googlePlace.nota != null ? lead.googlePlace.nota : '—'}</span>
                                  <span className="text-muted-foreground">({lead.googlePlace.avaliacoes || 0})</span>
                                </div>
                                {typeof lead.googlePlace.score === 'number' && (
                                  <div className="text-[11px] text-muted-foreground">score {lead.googlePlace.score}</div>
                                )}
                              </button>
                            </PopoverTrigger>
                            <PopoverContent align="start" className="w-72 text-sm">
                              {(() => { const g = lead.googlePlace; return (
                                <div className="space-y-1">
                                  <div className="font-semibold">{g.nome || lead.fantasyName}</div>
                                  {g.categoria && <div className="text-muted-foreground">{g.categoria}</div>}
                                  <div>Nota: {g.nota != null ? g.nota : '—'} ({g.avaliacoes || 0} avaliações)</div>
                                  {typeof g.faixaPreco === 'number' && <div>Faixa de preço: {'$'.repeat(g.faixaPreco + 1)}</div>}
                                  {typeof g.score === 'number' && <div>Score de atratividade: {g.score}/100</div>}
                                  {g.businessStatus && <div>Situação: {g.businessStatus === 'OPERATIONAL' ? 'Em funcionamento' : g.businessStatus}</div>}
                                  {Array.isArray(g.horario) && g.horario.length > 0 && (
                                    <div className="pt-1">
                                      <div className="font-medium">Horário</div>
                                      {g.horario.map((h: string, i: number) => (<div key={i} className="text-xs text-muted-foreground">{h}</div>))}
                                    </div>
                                  )}
                                  {g.endereco && <div className="text-xs text-muted-foreground pt-1">{g.endereco}</div>}
                                  {g.placeId && <a className="text-xs text-blue-600 hover:underline" href={`https://www.google.com/maps/place/?q=place_id:${g.placeId}`} target="_blank" rel="noreferrer">Ver no Google Maps</a>}
                                </div>
                              ); })()}
                            </PopoverContent>
                          </Popover>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        {lead.createdAt ? formatInTimeZone(new Date(lead.createdAt), 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '—'}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {isAdmin ? (
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1">
                              <input
                                type="date"
                                value={(lead as any).nextContactDate ? diaCalendario((lead as any).nextContactDate) : ''}
                                onChange={(e) => nextContactInlineMut.mutate({ id: lead.id, date: e.target.value })}
                                className={`text-xs border rounded px-1.5 py-1 bg-transparent cursor-pointer ${descartado ? 'text-gray-400 border-gray-300' : ((lead as any).nextContactDate && diaCalendario((lead as any).nextContactDate) < hojeBR() ? 'text-red-600 border-red-300' : 'text-green-700 border-green-300')}`}
                                title="Alterar data do próximo contato"
                                data-testid={`input-next-contact-inline-${lead.id}`}
                              />
                              {(lead as any).nextContactLocked && (
                                <span title="Data travada manualmente — imune à reprogramação automática por coordenada neste ciclo (abre sozinho na próxima rodada)." className="text-amber-600 dark:text-amber-400 shrink-0" data-testid={`lock-next-contact-${lead.id}`}>🔒</span>
                              )}
                            </div>
                            {(lead as any).nextContactDate && (
                              <span className="text-[11px] text-muted-foreground capitalize">
                                {formatInTimeZone(new Date((lead as any).nextContactDate), 'UTC', 'EEE', { locale: ptBR }).replace('.', '')}
                              </span>
                            )}
                          </div>
                        ) : (lead as any).nextContactDate ? (
                          <div className="flex flex-col gap-0.5">
                            <span className={`font-medium flex items-center gap-1 ${descartado ? 'text-gray-400' : (diaCalendario((lead as any).nextContactDate) < hojeBR() ? 'text-red-600' : 'text-green-600')}`}>
                              {formatInTimeZone(new Date((lead as any).nextContactDate), 'UTC', 'dd/MM/yyyy', { locale: ptBR })}
                              {(lead as any).nextContactLocked && (
                                <span title="Data travada manualmente — imune à reprogramação automática por coordenada neste ciclo (abre sozinho na próxima rodada)." className="text-amber-600 dark:text-amber-400">🔒</span>
                              )}
                            </span>
                            <span className="text-[11px] text-muted-foreground capitalize">
                              {formatInTimeZone(new Date((lead as any).nextContactDate), 'UTC', 'EEE', { locale: ptBR }).replace('.', '')}
                            </span>
                          </div>
                        ) : '—'}
                      </td>
                      {canAct && (
                        <td className="py-3 px-4 sticky right-0 bg-white dark:bg-gray-950" onClick={(e) => e.stopPropagation()}>
                          <div className="flex flex-nowrap gap-2 items-center justify-end">
                            {descartado ? (
                              <Button
                                size="sm"
                                className="bg-blue-600 hover:bg-blue-700 text-white"
                                disabled={resgatarMut.isPending}
                                onClick={() => { if (confirm('Resgatar este lead? Ele volta para a lista como novo, com os mesmos dados.')) resgatarMut.mutate(lead.id); }}
                                title="Resgatar (volta para a lista como novo)"
                                data-testid={`button-resgatar-lead-${lead.id}`}
                              >
                                <History className="h-4 w-4 mr-1" /> Resgatar
                              </Button>
                            ) : (!isAdmin && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-emerald-400 text-emerald-700 whitespace-nowrap"
                                onClick={() => setAcoesLead(lead)}
                                title="Ações do lead (registro, converter, prorrogar…)"
                                data-testid={`button-acoes-lead-${lead.id}`}
                              >
                                <FileText className="h-4 w-4 mr-1" /> Ações
                              </Button>
                            ))}
                            {isAdmin && (
                              <>
                                <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={() => handleEdit(lead)} title="Editar lead (dados + ações)" data-testid={`button-edit-lead-${lead.id}`}>
                                  <Edit className="h-4 w-4 mr-1" /> Editar
                                </Button>
                              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => handleDelete(lead.id)} title="Excluir" data-testid={`button-delete-lead-${lead.id}`}>
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                      )}
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* ===== Mobile: cards (layout amigável no celular) ===== */}
          <div className="md:hidden space-y-3 max-h-[72vh] overflow-y-auto pr-0.5">
            {displayLeads.length === 0 ? (
              <div className="text-center py-8 text-gray-500 text-sm">Nenhum lead encontrado com os filtros aplicados</div>
            ) : (
              displayLeads.map((lead) => {
                const descartado = lead.status === 'discarded';
                const temRegistroHoje = (((lead as any).registroCountToday) || 0) > 0;
                const visitado = !!(lead as any).lastCheckInAt || lead.status === 'visited' || !!lastServiceLogs[lead.id];
                const agendado = lead.status === 'scheduled';
                const prorrogado = Number((lead as any).postponementCount || 0) >= 1 && lead.status !== 'discarded' && lead.status !== 'converted';
                const dotColor = descartado ? 'bg-gray-300' : (visitado ? 'bg-green-500' : (prorrogado ? 'bg-blue-500' : (agendado ? 'bg-yellow-500' : 'bg-red-500')));
                const venc = (lead as any).nextContactDate && diaCalendario((lead as any).nextContactDate) < hojeBR();
                const atrasadoLead = !!venc && !descartado && lead.status !== 'converted';
                const temOcorrencias = Number((lead as any).ocorrenciasCount || 0) > 0;
                return (
                  <div
                    key={lead.id}
                    className={`rounded-lg border p-3 ${descartado ? 'bg-gray-50/60 dark:bg-gray-900/40' : temRegistroHoje ? 'bg-green-50 dark:bg-green-950/40' : 'bg-white dark:bg-gray-950'}`}
                    data-testid={`lead-card-${lead.id}`}
                  >
                    {/* topo: seleção (admin) + nome + status + histórico */}
                    <div className="flex items-start gap-2">
                      {isAdmin && (
                        <Checkbox checked={selectedLeadIds.has(lead.id)} onCheckedChange={() => toggleLeadSel(lead.id)} disabled={descartado} aria-label="Selecionar lead" className="mt-1 shrink-0" />
                      )}
                      <button type="button" className="flex-1 min-w-0 text-left" onClick={() => descartado ? setJustificativaLead(lead) : setSelectedLeadForService(lead)}>
                        <div className="flex items-center gap-2">
                          <span className={`w-3 h-3 rounded-full shrink-0 ${dotColor}`} />
                          <span className={`font-semibold break-words leading-tight ${descartado ? 'text-gray-400' : ''}`}>{lead.fantasyName}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                          <Badge className={statusColors[lead.status]}>{statusLabels[lead.status]}</Badge>
                          {prorrogado && <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200">Prorrogado</Badge>}
                        </div>
                      </button>
                      {(temOcorrencias || atrasadoLead) && (
                        <div className="shrink-0 mt-0.5">
                          <HistoricoOcorrencias leadId={lead.id} nome={lead.fantasyName} atrasado={atrasadoLead} />
                        </div>
                      )}
                    </div>

                    {/* infos resumidas */}
                    <div className="mt-2 text-xs text-muted-foreground space-y-1 pl-0.5">
                      {lead.phone && <a href={`tel:${lead.phone}`} className="flex items-center gap-1.5 text-blue-600 w-fit" onClick={(e) => e.stopPropagation()}><Phone className="h-3.5 w-3.5" />{lead.phone}{lead.contact ? ` · ${lead.contact}` : ''}</a>}
                      {((lead as any).neighborhood || (lead as any).city) && <div className="flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 shrink-0" /><span className="break-words">{[(lead as any).neighborhood, (lead as any).city].filter(Boolean).join(' · ')}</span></div>}
                      <div>Vendedor: <span className="text-foreground font-medium">{sellerNameById(lead.assignedTo) || '—'}</span></div>
                      {lead.googlePlace && <div>⭐ {lead.googlePlace.nota != null ? lead.googlePlace.nota : '—'} ({lead.googlePlace.avaliacoes || 0}){typeof lead.googlePlace.score === 'number' ? ` · score ${lead.googlePlace.score}` : ''}</div>}
                    </div>

                    {/* próximo contato */}
                    <div className="mt-2 flex items-center gap-2 text-xs" onClick={(e) => e.stopPropagation()}>
                      <span className="text-muted-foreground">Próx. contato:</span>
                      {isAdmin ? (
                        <input
                          type="date"
                          value={(lead as any).nextContactDate ? diaCalendario((lead as any).nextContactDate) : ''}
                          onChange={(e) => nextContactInlineMut.mutate({ id: lead.id, date: e.target.value })}
                          className={`text-xs border rounded px-1.5 py-1 bg-transparent ${descartado ? 'text-gray-400 border-gray-300' : (venc ? 'text-red-600 border-red-300' : 'text-green-700 border-green-300')}`}
                          data-testid={`input-next-contact-m-${lead.id}`}
                        />
                      ) : (lead as any).nextContactDate ? (
                        <span className={`font-medium ${venc ? 'text-red-600' : 'text-green-600'}`}>{formatInTimeZone(new Date((lead as any).nextContactDate), 'UTC', 'dd/MM/yyyy', { locale: ptBR })}</span>
                      ) : <span>—</span>}
                      {(lead as any).nextContactLocked && <span className="text-amber-600 dark:text-amber-400" title="Data travada manualmente">🔒</span>}
                    </div>

                    {/* ações */}
                    {canAct && (
                      <div className="mt-3 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                        {descartado ? (
                          <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white flex-1" disabled={resgatarMut.isPending} onClick={() => { if (confirm('Resgatar este lead? Ele volta para a lista como novo, com os mesmos dados.')) resgatarMut.mutate(lead.id); }} data-testid={`button-resgatar-lead-m-${lead.id}`}>
                            <History className="h-4 w-4 mr-1" /> Resgatar
                          </Button>
                        ) : (!isAdmin && (
                          <Button size="sm" variant="outline" className="border-emerald-400 text-emerald-700 flex-1" onClick={() => setAcoesLead(lead)} data-testid={`button-acoes-lead-m-${lead.id}`}>
                            <FileText className="h-4 w-4 mr-1" /> Ações
                          </Button>
                        ))}
                        {isAdmin && (
                          <>
                            <Button size="sm" variant="outline" className="flex-1 min-w-[46%]" onClick={() => handleEdit(lead)} data-testid={`button-edit-lead-m-${lead.id}`}>
                              <Edit className="h-4 w-4 mr-1" /> Editar
                            </Button>
                            <Button size="sm" variant="ghost" className="text-red-600 flex-1 min-w-[46%]" onClick={() => handleDelete(lead.id)} data-testid={`button-delete-lead-m-${lead.id}`}>
                              <Trash2 className="h-4 w-4 mr-1" /> Excluir
                            </Button>
                            <Button size="sm" variant="outline" className="flex-1 min-w-[46%]" onClick={() => abrirFotoLead(lead)} data-testid={`button-foto-lead-m-${lead.id}`}>
                              <Camera className="h-4 w-4 mr-1" /> Foto
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </CardContent>
      </Card>

      {/* Create/Edit Dialog */}
      <Dialog open={isCreating || !!editingLead} onOpenChange={(open) => {
        if (!open) {
          setIsCreating(false);
          setEditingLead(null);
          resetForm();
        }
      }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingLead ? "Editar Lead" : "Novo Lead"}
            </DialogTitle>
          </DialogHeader>

          {editingLead && editingLead.status !== 'discarded' && (
            <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
              <div className="text-xs font-semibold text-muted-foreground">Ações do lead</div>
              {renderAcoesLead(editingLead, () => { setEditingLead(null); setIsCreating(false); resetForm(); })}
            </div>
          )}

          <div className="space-y-4">
            <div>
              <Label htmlFor="fantasyName">Nome Fantasia *</Label>
              <Input
                id="fantasyName"
                value={formData.fantasyName}
                onChange={(e) => setFormData({ ...formData, fantasyName: e.target.value })}
                placeholder="Nome do lead"
                data-testid="input-fantasy-name"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="latitude">Latitude *</Label>
                <Input
                  id="latitude"
                  type="number"
                  step="0.000001"
                  value={formData.latitude}
                  onChange={(e) => setFormData({ ...formData, latitude: e.target.value })}
                  onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setFormData({ ...formData, latitude: p[1], longitude: p[2] }); } }}
                  placeholder="-3.745678"
                  data-testid="input-latitude"
                />
              </div>

              <div>
                <Label htmlFor="longitude">Longitude *</Label>
                <Input
                  id="longitude"
                  type="number"
                  step="0.000001"
                  value={formData.longitude}
                  onChange={(e) => setFormData({ ...formData, longitude: e.target.value })}
                  onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setFormData({ ...formData, latitude: p[1], longitude: p[2] }); } }}
                  placeholder="-38.523456"
                  data-testid="input-longitude"
                />
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              onClick={handleCaptureLocation}
              className="w-full"
              data-testid="button-capture-location"
            >
              <Navigation className="h-4 w-4 mr-2" />
              Capturar Localização Atual
            </Button>

            <div>
              <Label htmlFor="city">Cidade</Label>
              <Popover open={cityOpen} onOpenChange={setCityOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={cityOpen}
                    className="w-full justify-between font-normal"
                    data-testid="button-city"
                  >
                    <span className={cn(!formData.city && "text-muted-foreground")}>
                      {formData.city || "Selecione o município..."}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Buscar município (GO + DF)..." />
                    <CommandList>
                      <CommandEmpty>Nenhum município encontrado.</CommandEmpty>
                      <CommandGroup>
                        {formData.city && (
                          <CommandItem
                            value="__limpar__"
                            onSelect={() => { setFormData({ ...formData, city: "" }); setCityOpen(false); }}
                            className="text-muted-foreground"
                          >
                            <X className="mr-2 h-4 w-4" />
                            Limpar seleção
                          </CommandItem>
                        )}
                        {CIDADES_GO_DF.map((cidade) => (
                          <CommandItem
                            key={cidade}
                            value={cidade}
                            onSelect={() => { setFormData({ ...formData, city: cidade }); setCityOpen(false); }}
                          >
                            <Check className={cn("mr-2 h-4 w-4", formData.city === cidade ? "opacity-100" : "opacity-0")} />
                            {cidade}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            <div>
              <Label htmlFor="neighborhood">Bairro / Setor</Label>
              <Input
                id="neighborhood"
                value={formData.neighborhood}
                onChange={(e) => setFormData({ ...formData, neighborhood: e.target.value })}
                placeholder="Preenchido pela captura de localização"
                data-testid="input-neighborhood"
              />
              <p className="text-xs text-muted-foreground mt-1">Preenchido automaticamente ao capturar a localização (pode editar).</p>
            </div>

            <div>
              <Label htmlFor="contact">Contato (responsável pelo telefone){String((formData as any).phone || "").replace(/\D/g, "") ? " *" : ""}</Label>
              <Input
                id="contact"
                value={formData.contact}
                onChange={(e) => setFormData({ ...formData, contact: e.target.value })}
                placeholder="Nome do contato"
                data-testid="input-contact"
              />
            </div>

            <div>
              <Label htmlFor="phone">Telefone</Label>
              <Input
                id="phone"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="(DDD) 9XXXX-XXXX"
                data-testid="input-phone"
              />
            </div>
            <div className="-mt-1">
              <ContactPickerButton onPick={({ nome, telefone }) => setFormData((prev: any) => ({ ...prev, ...(telefone ? { phone: telefone } : {}), ...(nome ? { contact: nome } : {}) }))} />
            </div>

            <div>
              <Label htmlFor="observation">Observação</Label>
              <Textarea voice
                id="observation"
                value={formData.observation}
                onChange={(e) => setFormData({ ...formData, observation: e.target.value })}
                placeholder="Observações sobre o lead"
                rows={3}
                data-testid="input-observation"
              />
            </div>

            <div>
              <Label>Foto (registro ou upload)</Label>
              {formData.photo ? (
                <div className="space-y-2">
                  <img src={formData.photo} alt="Foto do lead" className="w-full max-h-48 object-contain rounded border" />
                  <Button type="button" variant="outline" size="sm" onClick={() => setFormData({ ...formData, photo: "" })} data-testid="button-remove-photo">
                    Remover / trocar foto
                  </Button>
                </div>
              ) : (
                <FotoPicker testId="photo" onFile={(f) => handlePhotoChange({ target: { files: [f] } })} />
              )}
              <p className="text-xs text-muted-foreground mt-1">Tire a foto na hora (Câmera) ou envie da galeria/arquivo do celular.</p>
            </div>

            <div>
              <Label htmlFor="status">Status</Label>
              <Select
                value={formData.status}
                onValueChange={(value: any) => setFormData((prev) => ({
                  ...prev,
                  status: value,
                  // 📅 Ao marcar "Agendado", agenda automaticamente hoje + 7 dias (mesmo dia da
                  // semana). O campo "Data do Próximo Contato" aparece abaixo e continua editável.
                  nextContactDate: value === "scheduled" ? (prev.nextContactDate || diaMaisBR(7)) : prev.nextContactDate,
                }))}
              >
                <SelectTrigger data-testid="select-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">Pendente</SelectItem>
                  <SelectItem value="scheduled">Agendado</SelectItem>
                  <SelectItem value="visited">Visitado</SelectItem>
                  <SelectItem value="converted">Convertido</SelectItem>
                  <SelectItem value="discarded">Descartado</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="assignedTo">Vendedor Responsável</Label>
              <Select
                value={formData.assignedTo || "all"}
                onValueChange={(value) => setFormData({ ...formData, assignedTo: value === "all" ? "" : value })}
              >
                <SelectTrigger data-testid="select-seller">
                  <SelectValue placeholder="Selecione um vendedor" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Nenhum</SelectItem>
                  {sellers.map(seller => (
                    <SelectItem key={seller.id} value={seller.id} data-testid={`option-seller-${seller.id}`}>
                      {seller.firstName} {seller.lastName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {(formData.status === "scheduled" || (editingLead && isAdmin)) && (
              <div>
                <Label htmlFor="nextContactDate">Data do Próximo Contato</Label>
                <Input
                  id="nextContactDate"
                  type="date"
                  value={formData.nextContactDate}
                  onChange={(e) => setFormData({ ...formData, nextContactDate: e.target.value })}
                  data-testid="input-next-contact-date"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Preenchida automaticamente com hoje + 7 dias (mesmo dia da semana) quando o Status é "Agendado". Você pode editar — é a data em que o lead voltará a aparecer na rota do vendedor.
                </p>
              </div>
            )}

            <div className="flex justify-end gap-2">
              {editingLead && isAdmin && (
                <Button
                  type="button"
                  variant="outline"
                  className="mr-auto border-green-600 text-green-700 hover:bg-green-50"
                  onClick={handleEnviarRota}
                  disabled={enviarRotaMutation.isPending}
                  data-testid="button-enviar-rota"
                >
                  <Navigation className="h-4 w-4 mr-2" />
                  Enviar para Rota do dia
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => {
                  setIsCreating(false);
                  setEditingLead(null);
                  resetForm();
                }}
                data-testid="button-cancel"
              >
                Cancelar
              </Button>
              <Button
                onClick={handleSubmit}
                disabled={createLeadMutation.isPending || updateLeadMutation.isPending}
                data-testid="button-save-lead"
              >
                {editingLead ? "Atualizar" : "Criar Lead"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Menu de ações do lead (vendedor/telemarketing) */}
      <Dialog open={!!acoesLead} onOpenChange={(open) => { if (!open) setAcoesLead(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base truncate">{acoesLead?.fantasyName || 'Ações do lead'}</DialogTitle>
          </DialogHeader>
          {acoesLead && renderAcoesLead(acoesLead, () => setAcoesLead(null))}
        </DialogContent>
      </Dialog>

      {/* 🧃 Amostras para degustação do lead */}
      <Dialog open={!!amostraLead} onOpenChange={(open) => { if (!open) setAmostraLead(null); }}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base truncate">Amostras · {amostraLead?.fantasyName || 'Lead'}</DialogTitle>
          </DialogHeader>
          {amostraLead && <LeadAmostras leadId={amostraLead.id} leadName={amostraLead.fantasyName} leadContact={amostraLead.contact} leadPhone={amostraLead.phone} onChanged={() => queryClient.invalidateQueries({ queryKey: ['/api/leads'] })} />}
        </DialogContent>
      </Dialog>

      {/* 📷 Foto do lead (câmera ou galeria/arquivo) */}
      <Dialog open={!!fotoLead} onOpenChange={(open) => { if (!open) { setFotoLead(null); setFotoNova(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base truncate">Foto · {fotoLead?.fantasyName || 'Lead'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {(fotoNova || fotoAtual) ? (
              <img src={fotoNova || fotoAtual} alt="Foto do lead" className="w-full max-h-64 object-contain rounded border" data-testid="img-foto-lead" />
            ) : (
              <p className="text-sm text-muted-foreground text-center py-4 border rounded">{(fotoLead as any)?.hasPhoto ? "Carregando foto atual…" : "Este lead ainda não tem foto."}</p>
            )}
            {fotoNova && <p className="text-xs text-emerald-700 dark:text-emerald-400">Nova foto selecionada — toque em Salvar.</p>}
            <FotoPicker testId="foto-lead" disabled={fotoProcessando || salvarFotoMut.isPending} onFile={escolherFotoLead} />
            <p className="text-xs text-muted-foreground">Tire a foto na hora ou envie da galeria/arquivo do celular.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setFotoLead(null); setFotoNova(""); }}>Cancelar</Button>
            <Button className="bg-green-600 hover:bg-green-700 text-white" disabled={!fotoNova || salvarFotoMut.isPending} onClick={() => fotoLead && salvarFotoMut.mutate({ id: fotoLead.id, photo: fotoNova })} data-testid="button-salvar-foto-lead">
              {salvarFotoMut.isPending ? "Salvando..." : "Salvar foto"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Diálogo de alteração em massa (admin) */}
      <Dialog open={showBulkModal} onOpenChange={(open) => { if (!open) setShowBulkModal(false); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Alterar {selectedLeadIds.size} lead(s) em massa</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Preencha apenas os campos que deseja alterar. Os demais permanecem como estão.
            </p>

            <div>
              <Label>Vendedor</Label>
              <Select value={bulkAssignedTo} onValueChange={setBulkAssignedTo}>
                <SelectTrigger data-testid="select-bulk-seller"><SelectValue placeholder="Não alterar" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Nenhum (remover vendedor)</SelectItem>
                  {sellers.map(seller => (
                    <SelectItem key={seller.id} value={seller.id}>{seller.firstName} {seller.lastName || ''}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Status</Label>
              <Select value={bulkStatus} onValueChange={setBulkStatus}>
                <SelectTrigger data-testid="select-bulk-status"><SelectValue placeholder="Não alterar" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">Pendente</SelectItem>
                  <SelectItem value="scheduled">Agendado</SelectItem>
                  <SelectItem value="visited">Visitado</SelectItem>
                  <SelectItem value="converted">Convertido</SelectItem>
                  <SelectItem value="discarded">Descartado</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="bulk-next-contact">Próximo Contato</Label>
              <Input
                id="bulk-next-contact"
                type="date"
                value={bulkNextContact}
                onChange={(e) => setBulkNextContact(e.target.value)}
                data-testid="input-bulk-next-contact"
              />
            </div>

            <div>
              <Label>Alocação de Leads</Label>
              <Select value={bulkRouteType} onValueChange={setBulkRouteType}>
                <SelectTrigger data-testid="select-bulk-route-type"><SelectValue placeholder="Não alterar" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="dia">Rota do Dia</SelectItem>
                  <SelectItem value="prospeccao">Rota de Prospecção</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                Leads em "Rota de Prospecção" aparecem apenas na rota de prospecção do vendedor, no dia do próximo contato.
              </p>
            </div>

            <div>
              <Label>Periodicidade</Label>
              <Select value={bulkPeriodicity} onValueChange={setBulkPeriodicity}>
                <SelectTrigger data-testid="select-bulk-periodicity"><SelectValue placeholder="Não alterar" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="semanal">Semanal</SelectItem>
                  <SelectItem value="quinzenal">Quinzenal</SelectItem>
                  <SelectItem value="mensal">Mensal</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-start gap-2 pt-2 border-t mt-1">
              <Checkbox
                id="bulk-enviar-rota"
                checked={bulkEnviarRota}
                onCheckedChange={(v) => setBulkEnviarRota(!!v)}
                data-testid="checkbox-bulk-enviar-rota"
                className="mt-0.5"
              />
              <div>
                <Label htmlFor="bulk-enviar-rota" className="cursor-pointer">Enviar para a Rota do Dia</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  Agenda os leads selecionados (status Agendado) para entrarem na rota do vendedor na data do próximo contato. Requer preencher o Próximo Contato acima.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowBulkModal(false)} data-testid="button-bulk-cancel">Cancelar</Button>
              <Button
                onClick={() => {
                  if (!bulkAssignedTo && !bulkStatus && !bulkNextContact && !bulkRouteType && !bulkPeriodicity && !bulkEnviarRota) {
                    toast({ title: "Nada para alterar", description: "Selecione ao menos um campo.", variant: "destructive" });
                    return;
                  }
                  if (bulkEnviarRota && !bulkNextContact) {
                    toast({ title: "Data obrigatória", description: "Para enviar para a Rota do Dia, informe o Próximo Contato.", variant: "destructive" });
                    return;
                  }
                  bulkUpdateMutation.mutate();
                }}
                disabled={bulkUpdateMutation.isPending}
                data-testid="button-bulk-apply"
              >
                Aplicar
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {selectedLeadForService && (
        <VirtualServiceLogModal
          open={!!selectedLeadForService}
          onClose={() => setSelectedLeadForService(null)}
          customerId={selectedLeadForService.id}
          customerName={selectedLeadForService.fantasyName}
          defaultServiceType="prospecao"
          entityType="lead"
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ["/api/service-logs/last/lead"] });
          }}
        />
      )}

      {selectedLeadForVisitHistory && (
        <LeadVisitHistoryModal
          open={!!selectedLeadForVisitHistory}
          onClose={() => setSelectedLeadForVisitHistory(null)}
          leadId={selectedLeadForVisitHistory.id}
          leadName={selectedLeadForVisitHistory.fantasyName}
          currentTemperature={selectedLeadForVisitHistory.temperature as any}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['/api/leads'] });
          }}
        />
      )}

      {/* Dialog: Não Convertido (justificativa obrigatória) */}
      <Dialog open={!!naoConverterLead} onOpenChange={(o) => { if (!o) setNaoConverterLead(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Não convertido — justificativa</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{naoConverterLead?.fantasyName}</p>
            <div>
              <Label>Motivo da não-conversão *</Label>
              <Select value={motivoNao} onValueChange={setMotivoNao}>
                <SelectTrigger><SelectValue placeholder="Selecione o motivo" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="preco">Preço</SelectItem>
                  <SelectItem value="sem_interesse">Sem interesse</SelectItem>
                  <SelectItem value="ja_tem_fornecedor">Já tem fornecedor</SelectItem>
                  <SelectItem value="fechou">Fechou / encerrou</SelectItem>
                  <SelectItem value="sem_perfil">Sem perfil</SelectItem>
                  <SelectItem value="sem_contato">Sem contato</SelectItem>
                  <SelectItem value="outro">Outro</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Justificativa / observação *</Label>
              <Textarea voice value={obsNao} onChange={(e) => setObsNao(e.target.value)} placeholder="Descreva o que aconteceu na visita" rows={3} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setNaoConverterLead(null)}>Cancelar</Button>
            <Button variant="destructive" disabled={!motivoNao || !obsNao.trim() || naoConverterMut.isPending} onClick={() => naoConverterMut.mutate()}>
              Confirmar não-conversão
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog: Ver justificativa da não-conversão (somente leitura) */}
      <Dialog open={!!justificativaLead} onOpenChange={(o) => { if (!o) setJustificativaLead(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Justificativa da não-conversão</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{justificativaLead?.fantasyName}</p>
            <div>
              <Label>Motivo</Label>
              <div className="mt-1">
                <Badge className="bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 font-semibold">
                  {(justificativaLead as any)?.nonConversionReason || '—'}
                </Badge>
              </div>
            </div>
            <div>
              <Label>Justificativa / observação</Label>
              {justLoading ? (
                <p className="text-sm text-muted-foreground mt-1">Carregando…</p>
              ) : (() => {
                const nv = (justVisits as any[])
                  .filter((v: any) => typeof v?.observation === 'string' && v.observation.includes('NÃO CONVERTIDO'))
                  .sort((a: any, b: any) => new Date(b?.visitDate || b?.createdAt || 0).getTime() - new Date(a?.visitDate || a?.createdAt || 0).getTime());
                const last = nv[0];
                if (!last) {
                  return <p className="text-sm text-muted-foreground mt-1">Nenhuma justificativa registrada.</p>;
                }
                const obs = String(last.observation);
                const detail = obs.includes(' - ') ? obs.slice(obs.indexOf(' - ') + 3) : obs;
                const when = last.visitDate || last.createdAt;
                return (
                  <div className="mt-1 space-y-1">
                    <p className="text-sm whitespace-pre-wrap rounded-md border p-3 bg-gray-50 dark:bg-gray-900">{detail}</p>
                    <p className="text-xs text-muted-foreground">
                      Registrado por {last.userName || '—'}
                      {when ? ` em ${formatInTimeZone(new Date(when), 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm', { locale: ptBR })}` : ''}
                    </p>
                  </div>
                );
              })()}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setJustificativaLead(null)}>Fechar</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog: Prorrogar (revisita, máx. 15 dias) */}
      <Dialog open={!!prorrogarLead} onOpenChange={(o) => { if (!o) setProrrogarLead(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Prorrogar revisita</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{prorrogarLead?.fantasyName}</p>
            <div>
              <Label>Nova data da visita</Label>
              <Input type="date" value={novaDataProrrogar} onChange={(e) => setNovaDataProrrogar(e.target.value)} />
              <p className="text-[11px] text-muted-foreground mt-1">Escolha livremente a data da próxima visita.</p>
            </div>
            {Number((prorrogarLead as any)?.postponementCount || 0) >= 1 && (
              <p className="text-xs text-amber-700">Este lead já foi prorrogado uma vez. Reagendamento permitido apenas para admin.</p>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setProrrogarLead(null)}>Cancelar</Button>
            <Button className="bg-amber-600 hover:bg-amber-700 text-white" disabled={!novaDataProrrogar || prorrogarMut.isPending} onClick={() => prorrogarMut.mutate()}>
              Confirmar prorrogação
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog: Registro de Atendimento (texto livre + ditado por voz) */}
      <Dialog open={!!atendLead} onOpenChange={(o) => { if (!o) { atendStopRec(); setAtendLead(null); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Registro de Atendimento</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{atendLead?.fantasyName}</p>
            <div>
              <div className="flex items-center justify-between mb-1">
                <Label htmlFor="atend-texto">Descrição do atendimento</Label>
                <VoiceDictateButton onText={(t) => setAtendTexto((prev) => (prev ? prev.trim() + ' ' : '') + t)} testId="button-atend-record" />
              </div>
              <Textarea id="atend-texto" rows={6} value={atendTexto} onChange={(e) => setAtendTexto(e.target.value)} placeholder="Digite o registro do atendimento ou use o botão Gravar áudio para ditar..." data-testid="textarea-atend" />
              {atendGravando && <p className="text-[11px] text-red-600 mt-1 animate-pulse">● Gravando… fale e o texto aparece automaticamente.</p>}
            </div>
            <div className="flex justify-end">
              <Button onClick={() => { if (!atendTexto.trim()) { toast({ title: "Nada para salvar", description: "Escreva ou dite o atendimento.", variant: "destructive" }); return; } salvarAtendimentoMut.mutate(); }} disabled={salvarAtendimentoMut.isPending} data-testid="button-atend-save">
                Salvar registro
              </Button>
            </div>
            <div className="border-t pt-3">
              <p className="text-xs text-muted-foreground mb-2">Desfecho do lead</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" onClick={() => atendDesfecho('conv')} data-testid="button-atend-converter">
                  <CheckCircle className="h-4 w-4 mr-1" /> Converter
                </Button>
                <Button size="sm" variant="destructive" onClick={() => atendDesfecho('nao')} data-testid="button-atend-naoconverter">
                  <XCircle className="h-4 w-4 mr-1" /> Não Convertido
                </Button>
                <Button size="sm" variant="outline" className="border-amber-400 text-amber-700" onClick={() => atendDesfecho('pro')} data-testid="button-atend-prorrogar">
                  <Clock className="h-4 w-4 mr-1" /> Prorrogar
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Conversão: abre o formulário COMPLETO de Novo Cliente, prefilled com os dados do lead.
          Ao criar o cliente, o lead é marcado como convertido (sai da lista). */}
      {converterLead && (
        <CustomerModal
          isOpen={!!converterLead}
          onClose={() => setConverterLead(null)}
          initialData={{
            name: converterFiscal?.companyName || converterLead.fantasyName,
            fantasyName: converterLead.fantasyName,
            phone: converterLead.phone || '',
            contact: (converterLead as any).contact || '',
            customerType: 'pessoa_juridica',
            sellerId: converterLead.assignedTo || '',
            latitude: (converterLead as any).latitude,
            longitude: (converterLead as any).longitude,
            ...(converterFiscal || {}),
          }}
          onCreated={() => { const lid = converterLead.id; marcarConvertidoMut.mutate(lid); }}
        />
      )}
    </div>
  );
}
