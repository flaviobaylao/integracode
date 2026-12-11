import ContactPickerButton from "@/components/ContactPickerButton";
import { analisarTelefoneBR } from "@shared/telefone";
import PeriodosRecebimento from "@/components/PeriodosRecebimento";
import { latitudeEmGrade } from "@shared/coordenadas-aproximadas";
import HorariosPreferenciaisCliente from "@/components/HorariosPreferenciaisCliente";
import { useState, useEffect, useRef } from "react";
import { CidadePicker } from "@/components/CidadePicker";
import ParticularidadesField from "@/components/ParticularidadesField";
import { sortSellersByType } from "@/lib/sellerOrder";
import { useMutation, useQuery } from "@/lib/queryClient";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Customer } from "@shared/schema";
import { AJUDA_SEMANA_ATENDIMENTO } from "@shared/visitSchedule";
import { Loader2, Plus, Search } from "lucide-react";
import { cidadeCanonica } from "@/lib/cidadePadrao";
import { SeloRedeDoCliente } from "@/pages/RedeClientes";

interface CustomerEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: Customer | null;
  isLead?: boolean;
  // Chamado quando o "Novo Cliente" esbarra num cadastro que JÁ EXISTE (CPF/CNPJ) e o
  // usuário escolhe abri-lo: a página troca o modal para edição desse cliente.
  onOpenExisting?: (customer: Customer) => void;
}

export default function CustomerEditModal({
  isOpen,
  onClose,
  customer,
  isLead = false,
  onOpenExisting,
}: CustomerEditModalProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  // dez/2026: telefone e responsável obrigatórios só para vendedor externo, interno (telemarketing) e motorista.
  const exigeContatoTelefone = ['vendedor', 'telemarketing', 'motorista'].includes((user as any)?.role || '');
  const [isInActiveList, setIsInActiveList] = useState(false);

  // 🔓 Dias/Periodicidade/Semana de visita: liberados para TODOS os usuários (02/12/2026).
  // A Data de Início do Fornecimento continua só com estes administradores (Cinthia e Flávio).
  const VISIT_ALTER_ADMINS = ['cinthiamarque90@gmail.com', 'flavio@bebahonest.com.br', 'flaviobaylao@gmail.com'];
  const canAlterVisitFields = VISIT_ALTER_ADMINS.includes(((user as any)?.email || '').toLowerCase().trim());
  const parseWeekdaysVal = (wd: any): string[] => {
    if (!wd) return [];
    if (Array.isArray(wd)) return wd.filter(Boolean);
    if (typeof wd === 'string') {
      try { const a = JSON.parse(wd); return Array.isArray(a) ? a.filter(Boolean) : []; }
      catch { return wd.split(/[,;\/]/).map((d: string) => d.trim()).filter(Boolean); }
    }
    return [];
  };
  const originalWeekdaysEmpty = !customer || parseWeekdaysVal((customer as any)?.weekdays).length === 0;
  const originalPeriodicityEmpty = !customer || !((customer as any)?.visitPeriodicity);
  // Liberado para todos — as variáveis de "vazio" ficam só como referência do valor original.
  void originalWeekdaysEmpty; void originalPeriodicityEmpty;
  const canManageWeekdays = true;
  const canManagePeriodicity = true;
  
  // Buscar usuários (vendedores)
  const { data: users = [] } = useQuery({
    queryKey: ['/api/users'],
  });

  // 📜 Histórico de alterações (por campo) — usado p/ mostrar "Última alteração: <usuário> — <data>"
  // em cada box de entrega/recebimento. Fonte: /api/customers/:id/change-history (já existente).
  const { data: changeHistory = [] } = useQuery<any[]>({
    queryKey: ['customer-change-history', (customer as any)?.id],
    queryFn: async () => (customer as any)?.id ? await apiRequest('GET', `/api/customers/${(customer as any).id}/change-history`) : [],
    enabled: !!(customer as any)?.id,
  });
  // Retorna a linha de última alteração para os campos de um box (o histórico vem em ordem DECRESCENTE).
  const ultimaAlteracaoBox = (campos: string[]): string | null => {
    const row = ((changeHistory as any[]) || []).find((h) => campos.includes(String(h?.field)));
    if (!row || !row.changed_by_name) return null;
    const d = row.created_at ? new Date(row.created_at) : null;
    const quando = d && !isNaN(d.getTime())
      ? d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '';
    return `Última alteração: ${row.changed_by_name}${quando ? ' — ' + quando : ''}`;
  };
  const AuditLine = ({ campos }: { campos: string[] }) => {
    const txt = ultimaAlteracaoBox(campos);
    return txt ? <p className="text-[11px] text-muted-foreground italic mt-1" data-testid="box-ultima-alteracao">{txt}</p> : null;
  };

  // Verificar se cliente está na lista de ativos (não verificar para leads)
  useEffect(() => {
    const checkActiveStatus = async () => {
      if (isLead || !customer?.id || !isOpen) {
        setIsInActiveList(false);
        return;
      }
      try {
        const response = await fetch(`/api/active-customers/check/${customer.id}`);
        if (!response.ok) {
          setIsInActiveList(false);
          return;
        }
        
        const data = await response.json();
        const isActive = data?.isActive === true;
        setIsInActiveList(isActive);
      } catch (error) {
        console.error('Erro ao verificar status ativo:', error);
        setIsInActiveList(false);
      }
    };
    checkActiveStatus();
  }, [customer?.id, isOpen, isLead]);

  const { data: instances = [] } = useQuery<any[]>({ queryKey: ["/api/companies/public"] });

  const [ieLoading, setIeLoading] = useState(false);
  const [cnpjLoading, setCnpjLoading] = useState(false);
  const [formData, setFormData] = useState({
    name: "",
    fantasyName: "",
    companyName: "",
    cpf: "",
    cnpj: "",
    stateRegistration: "",
    icmsCsosn: "102", // CSOSN da NF-e (Simples): 102 padrao, 101 com permissao de credito
    email: "",
    phone: "",
    contact: "",
    particularidades: "",
    address: "",
    city: "",
    state: "",
    zipCode: "",
    latitude: "",
    longitude: "",
    sellerId: "",
    weekdays: [] as string[],
    visitPeriodicity: "semanal" as "semanal" | "quinzenal" | "mensal" | "bimestral",
    // Em QUAL semana do mês o cliente é atendido. 'toda' = comportamento antigo.
    semanaAtendimento: "toda" as "toda" | "impar" | "par" | "1" | "2" | "3" | "4" | "ultima",
    exclusiveVehicle: false,
    vehicleTypes: [] as string[],
    receivingWeekdays: [] as string[], // Dias em que cliente aceita receber (configurado manualmente)
    deliveryTimeSlots: [] as string[],
    deliverySaturdayTimeSlots: [] as string[],
    isConsumerClient: false, // Cliente Consumidor - destaque verde
    virtualService: false, // Cliente Virtual (atendimento remoto) - so admins
    isSupplier: false, // FORNECEDOR: cadastro que nao e cliente - sai do mapa, das rotas e da agenda
    omieInstanceId: "",
    paymentMethod: "", // Condicao de pagamento do cliente (sobrepoe forma+prazo da venda)
    boletoDays: "" as any,
    collectionDiscount: "" as any,
    paymentInstallments: "" as any,
    installmentSchedule: "" as any, // Cronograma de parcelas (ex.: "7/14/21")
    installmentCustom: false as any, // UI: modo "Personalizado" ativo
    notificationEmail: "" as any, // Envio automático de documentos (replicado do 1.0)
    sendDanfeEmail: false as any,
    sendXmlEmail: false as any,
    sendBoletoPixEmail: false as any,
    sendPedidoEmail: false as any,
    // Envio automático por WhatsApp (22/ago/2026). Estes 5 campos NÃO vão no payload do
    // PATCH /api/customers: eles são salvos por uma rota própria (doc-delivery), porque
    // as colunas não estão no schema drizzle de `customers` de propósito.
    notificationWhatsapp: "" as any,
    sendDanfeWhatsapp: false as any,
    sendXmlWhatsapp: false as any,
    sendBoletoPixWhatsapp: false as any,
    sendPedidoWhatsapp: false as any,
    serviceStartDate: "", // Data de início do fornecimento (só admins alteram)
  });

  const createLeadMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      return await apiRequest("POST", `/api/customers`, { ...data, isLead: true });
    },
    onSuccess: () => {
      toast({
        title: "Lead cadastrado com sucesso!",
        description: "O novo lead foi criado e poderá ser incluído em rotas.",
      });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      onClose();
    },
    onError: (error: any) => {
      toast({
        title: "Erro ao criar lead",
        description: error.message || "Ocorreu um erro ao criar o lead",
        variant: "destructive",
      });
    },
  });

  // NOVO CLIENTE (botão "Novo Cliente" de Clientes Ativos). Antes o modal só sabia criar
  // LEAD; com customer=null e isLead=false o submit caía no PATCH e dava "Customer ID is
  // required". O servidor (POST /api/customers) já cria o card permanente e coloca o
  // cliente em Clientes Ativos; aqui só gravamos também o envio por WhatsApp (rota própria).
  // Cadastro que JÁ EXISTE com o CPF/CNPJ digitado (409 do POST /api/customers).
  const [dupCustomer, setDupCustomer] = useState<any>(null);
  useEffect(() => { if (!isOpen) setDupCustomer(null); }, [isOpen]);
  const reativarExistente = useMutation({
    mutationFn: async (dup: any) => {
      // 1) cadastro ativo de novo + linha da lista religada; 2) garante a linha em Clientes Ativos
      if (dup.isActive === false || dup.naLista === false) {
        await apiRequest("POST", `/api/customers/bulk-reactivate`, { ids: [dup.id] });
        try { await apiRequest("POST", `/api/active-customers/add/${dup.id}`, {}); } catch { /* sem documento: segue */ }
      }
      return await apiRequest("GET", `/api/customers/${dup.id}`);
    },
    onSuccess: (c: any, dup: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      const reativado = dup.isActive === false || dup.naLista === false;
      toast({
        title: reativado ? "Cliente reativado" : "Cadastro existente aberto",
        description: `${c?.fantasyName || c?.name || dup.name} ${reativado ? "voltou para Clientes Ativos. " : ""}Confira e atualize os dados.`,
      });
      setDupCustomer(null);
      if (onOpenExisting && c?.id) onOpenExisting(c);
      else onClose();
    },
    onError: (error: any) => toast({ title: "Não foi possível reativar", description: error?.message || "Erro", variant: "destructive" }),
  });

  const createCustomerMutation = useMutation({
    mutationFn: async (data: any) => {
      const created: any = await apiRequest("POST", `/api/customers`, { ...data, isLead: false });
      if (created?.id) {
        try {
          await apiRequest("PATCH", `/api/customers/${created.id}/doc-delivery`, {
            notificationWhatsapp: String((formData as any).notificationWhatsapp || "").trim(),
            sendDanfeWhatsapp: !!(formData as any).sendDanfeWhatsapp,
            sendXmlWhatsapp: !!(formData as any).sendXmlWhatsapp,
            sendBoletoPixWhatsapp: !!(formData as any).sendBoletoPixWhatsapp,
            sendPedidoWhatsapp: !!(formData as any).sendPedidoWhatsapp,
          });
        } catch { /* não bloqueia o cadastro */ }
      }
      return created;
    },
    onSuccess: (created: any) => {
      toast({
        title: "Cliente cadastrado com sucesso!",
        description: `${created?.fantasyName || created?.name || "O cliente"} foi criado e incluído em Clientes Ativos.`,
      });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'], refetchType: 'all' });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      onClose();
    },
    onError: (error: any) => {
      if (error?.status === 409 && error?.existingCustomer?.id) {
        setDupCustomer(error.existingCustomer);
        return;
      }
      toast({
        title: "Erro ao cadastrar cliente",
        description: error.message || "Ocorreu um erro ao cadastrar o cliente",
        variant: "destructive",
      });
    },
  });

  const updateCustomerMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      if (!customer?.id) throw new Error("Customer ID is required");
      return await apiRequest("PATCH", `/api/customers/${customer.id}`, data);
    },
    onSuccess: () => {
      toast({
        title: "Cliente atualizado com sucesso!",
        description: "As informações do cliente foram atualizadas.",
      });
      // Invalidate all sales-cards queries (including by-day queries with all parameters)
      queryClient.invalidateQueries({ 
        queryKey: ['/api/sales-cards'],
        refetchType: 'all'
      });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      onClose();
    },
    onError: (error: any) => {
      toast({
        title: "Erro ao atualizar cliente",
        description: error.message || "Ocorreu um erro ao atualizar o cliente",
        variant: "destructive",
      });
    },
  });

  const addToActiveMutation = useMutation({
    mutationFn: async () => {
      if (!customer?.id) throw new Error("Customer ID is required");
      return await apiRequest("POST", `/api/active-customers/add/${customer.id}`, {});
    },
    onSuccess: () => {
      setIsInActiveList(true);
      toast({
        title: "Sucesso!",
        description: "Cliente adicionado à lista de clientes ativos.",
      });
      queryClient.invalidateQueries({ queryKey: ['/api/customers', customer?.id, 'active-status'] });
    },
    onError: (error: any) => {
      toast({
        title: "Erro",
        description: error.message || "Erro ao adicionar cliente aos ativos",
        variant: "destructive",
      });
    },
  });

  // FIX 08/set/2026 — guarda o registro carregado para submeter so o diff.
  const loadedRef = useRef<any>(null);
  // Formulário VAZIO (estado inicial do useState acima). Ao abrir "Novo Cliente"/"Novo Lead"
  // (customer = null) o modal reaproveitava os dados do último cliente editado — e salvar
  // criaria uma cópia dele. Aqui o form volta ao vazio sempre que abre sem cliente.
  const emptyFormRef = useRef<any>(null);
  if (emptyFormRef.current === null) emptyFormRef.current = formData;
  useEffect(() => {
    if (isOpen && !customer) {
      setFormData(emptyFormRef.current);
      loadedRef.current = null;
    }
  }, [isOpen, customer]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // 📞 Telefone no padrão (nov/2026): preenchimento/formato inválido não é salvo.
    if (String((formData as any).phone || "").replace(/\D/g, "")) {
      const at = analisarTelefoneBR((formData as any).phone);
      if (!at.valido) { toast({ title: "Telefone inválido", description: "Telefone inválido. Use celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX — números de preenchimento como 99999-9999 não são aceitos.", variant: "destructive" }); return; }
      if (at.situacao === "corrigir") (formData as any).phone = at.novo;
    }
    // 👤 RESPONSÁVEL pelo telefone: obrigatório (nov/2026) — dez/2026: só para vendedor/telemarketing/motorista.
    {
      const resp = String((formData as any).contact || "").replace(/\s+/g, " ").trim();
      if (exigeContatoTelefone && (resp.length < 2 || !/[A-Za-zÀ-ÿ]/.test(resp))) {
        toast({ title: "Responsável obrigatório", description: "Informe o nome do responsável pelo telefone (ao lado do telefone).", variant: "destructive" });
        return;
      }
    }
    const payload: any = {
      ...formData,
      paymentMethod: (formData as any).paymentMethod || null,
      boletoDays: (formData as any).boletoDays === "" || (formData as any).boletoDays == null ? null : Number((formData as any).boletoDays),
      installmentSchedule: (() => { const n = String((formData as any).installmentSchedule || "").split(/[^0-9]+/).filter(Boolean).map((x: string) => parseInt(x, 10)).filter((x: number) => x > 0 && x <= 3650); return n.length ? n.join('/') : null; })(),
      paymentInstallments: (() => { const n = String((formData as any).installmentSchedule || "").split(/[^0-9]+/).filter(Boolean).map((x: string) => parseInt(x, 10)).filter((x: number) => x > 0 && x <= 3650); if (n.length) return n.length; return (formData as any).paymentInstallments === "" || (formData as any).paymentInstallments == null ? null : Number((formData as any).paymentInstallments); })(),
      collectionDiscount: (formData as any).collectionDiscount === "" || (formData as any).collectionDiscount == null ? null : String((formData as any).collectionDiscount),
      notificationEmail: String((formData as any).notificationEmail || "").trim() || null,
      sendDanfeEmail: !!(formData as any).sendDanfeEmail,
      sendXmlEmail: !!(formData as any).sendXmlEmail,
      sendBoletoPixEmail: !!(formData as any).sendBoletoPixEmail,
      sendPedidoEmail: !!(formData as any).sendPedidoEmail,
      omieInstanceId: (formData as any).omieInstanceId || null,
    };
    // FIX 08/set/2026 — nao mandar campo que a tela nao carregou. Se o valor e vazio e o
    // cadastro tinha algo, some do payload: quem nao carregou nao pode apagar.
    if (customer?.id && loadedRef.current) {
      for (const k of Object.keys(payload)) {
        const novo = (payload as any)[k];
        if (novo !== '' && novo !== null && novo !== undefined) continue;
        const tinha = (loadedRef.current as any)[k];
        if (tinha === null || tinha === undefined || tinha === '') continue;
        if (Array.isArray(tinha) && tinha.length === 0) continue;
        delete (payload as any)[k];
      }
    }
    // Os 5 campos de WhatsApp NÃO vão para /api/customers (as colunas não existem no
    // schema drizzle) — salvam pela rota dedicada, em paralelo e sem travar o submit.
    delete payload.notificationWhatsapp;
    delete payload.sendDanfeWhatsapp;
    delete payload.sendXmlWhatsapp;
    delete payload.sendBoletoPixWhatsapp;
    delete payload.sendPedidoWhatsapp;
    if (customer?.id) {
      apiRequest("PATCH", `/api/customers/${customer.id}/doc-delivery`, {
        notificationWhatsapp: String((formData as any).notificationWhatsapp || "").trim(),
        sendDanfeWhatsapp: !!(formData as any).sendDanfeWhatsapp,
        sendXmlWhatsapp: !!(formData as any).sendXmlWhatsapp,
        sendBoletoPixWhatsapp: !!(formData as any).sendBoletoPixWhatsapp,
        sendPedidoWhatsapp: !!(formData as any).sendPedidoWhatsapp,
      }).catch(() => { /* não bloqueia o salvamento do cadastro */ });
    }
    
    // Se é novo lead (isLead = true e customer = null), cria novo
    if (isLead && !customer?.id) {
      // Validar que sellerId foi selecionado
      if (!formData.sellerId) {
        toast({
          title: "Campo obrigatório",
          description: "Selecione um vendedor responsável",
          variant: "destructive",
        });
        return;
      }
      createLeadMutation.mutate(payload);
    } else if (!customer?.id) {
      // NOVO CLIENTE (não-lead)
      if (!String((formData as any).name || "").trim()) {
        toast({ title: "Campo obrigatório", description: "Informe o nome / razão social do cliente", variant: "destructive" });
        return;
      }
      if (!formData.sellerId) {
        toast({ title: "Campo obrigatório", description: "Selecione um vendedor responsável", variant: "destructive" });
        return;
      }
      createCustomerMutation.mutate(payload);
    } else {
      // Caso contrário atualiza existente.
      // 🔐 Papel com edição LIMITADA (ex.: entrega): o servidor só aceita nome fantasia,
      // telefone/contato e endereço — envia somente esses campos para não ser recusado. (nov/2026)
      const _role = String((user as any)?.role || '');
      const _editaTudo = ['admin', 'coordinator', 'administrative', 'vendedor', 'telemarketing'].includes(_role);
      if (!_editaTudo) {
        const BASICOS = ['fantasyName', 'phone', 'contact', 'address', 'neighborhood', 'city', 'state', 'zipCode', 'latitude', 'longitude'];
        const reduzido: any = {};
        for (const k of BASICOS) if (k in payload) reduzido[k] = payload[k];
        updateCustomerMutation.mutate(reduzido);
        return;
      }
      updateCustomerMutation.mutate(payload);
    }
  };

  // ── CONFIRMAÇÃO DO TELEFONE ────────────────────────────────────────────────
  // O contato confirma o próprio número clicando no link que recebe no WhatsApp.
  // Enquanto não confirmar, o vendedor é obrigado a redigitar o telefone a cada
  // pedido. Um ADMIN pode isentar o número atual deste cliente — aí ele já entra
  // como confirmado. A isenção vale para o NÚMERO: se o telefone mudar, cai.
  const isAdmin = (user as any)?.role === 'admin';
  const phoneStatus = useQuery<any>({
    queryKey: ['/api/customers', customer?.id, 'phone-status'],
    queryFn: async () => apiRequest('GET', `/api/customers/${customer?.id}/phone-status`),
    enabled: !!customer?.id && isOpen,
    staleTime: 0,
  });
  const [showPhoneHelp, setShowPhoneHelp] = useState(false);
  // 🔕 NÃO ENVIAR NOTIFICAÇÕES (nov/2026): flag só de admin; o selo aparece para todos.
  const notifStatus = useQuery<any>({
    queryKey: ['/api/customers', customer?.id, 'notificacoes'],
    queryFn: async () => apiRequest('GET', `/api/customers/${customer?.id}/notificacoes`),
    enabled: !!customer?.id && isOpen,
    staleTime: 0,
  });
  const [showNotifHelp, setShowNotifHelp] = useState(false);
  const [notifMotivoAberto, setNotifMotivoAberto] = useState(false);
  const [notifMotivo, setNotifMotivo] = useState('');
  const notifMutation = useMutation({
    mutationFn: async (v: { bloquear: boolean; motivo?: string }) => apiRequest('PUT', `/api/customers/${customer?.id}/notificacoes`, v),
    onSuccess: (_d: any, v: { bloquear: boolean }) => {
      notifStatus.refetch();
      setNotifMotivoAberto(false); setNotifMotivo('');
      queryClient.invalidateQueries({ queryKey: ['/api/notificacoes-bloqueadas'] });
      queryClient.invalidateQueries({ queryKey: ['/api/customers', customer?.id, 'change-history'] });
      toast({
        title: v.bloquear ? 'Notificações bloqueadas' : 'Notificações liberadas',
        description: v.bloquear
          ? 'Este número não recebe mais mensagens automáticas. Respostas a conversas iniciadas pelo cliente continuam.'
          : 'O número volta a receber as notificações normalmente.',
      });
    },
    onError: (e: any) => toast({ title: 'Não foi possível gravar', description: e?.message || 'Tente novamente.', variant: 'destructive' }),
  });
  const exemptMutation = useMutation({
    mutationFn: async (exempt: boolean) => apiRequest('POST', `/api/customers/${customer?.id}/phone-exempt`, { exempt }),
    onSuccess: (_d: any, exempt: boolean) => {
      phoneStatus.refetch();
      queryClient.invalidateQueries({ queryKey: ['/api/customers/phone-verification-status'] });
      toast({
        title: exempt ? 'Confirmação dispensada' : 'Isenção removida',
        description: exempt
          ? 'Este número entra como confirmado — o contato não precisará clicar no link.'
          : 'O número volta a depender da confirmação do contato pelo link.',
      });
    },
    onError: (e: any) => {
      toast({ title: 'Não foi possível gravar', description: e?.message || 'Tente novamente.', variant: 'destructive' });
    },
  });

  // Telefone do Comprador: aceita APENAS um número (fixo ≤10 díg. ou celular 11 díg.).
  // Remove barra "/" e qualquer segundo número — só o primeiro telefone é mantido.
  const formatPhone = (value: string) => {
    const phone = String(value || "").replace(/\D/g, "").slice(0, 11);
    if (phone.length <= 10) {
      return phone.replace(/(\d{2})(\d{4})(\d{4})/, "($1) $2-$3");
    }
    return phone.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3");
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  // 🔎 Lupa de busca do CNPJ (igual ao cadastro da Gestão de Clientes): consulta a Receita
  // Federal (/api/receita/cnpj), autopreenche Razão Social, Nome Fantasia, Endereço, Cidade,
  // UF, CEP, telefone/e-mail e a Inscrição Estadual (SEFAZ/CNPJ.ws). Antes avisa se o CNPJ já
  // está cadastrado (abre o aviso de cadastro existente, com opção de reativar/abrir).
  const buscarCNPJ = async () => {
    const digits = String(formData.cnpj || '').replace(/\D/g, '');
    if (digits.length !== 14) {
      toast({ title: 'CNPJ necessário', description: 'Preencha o CNPJ (14 dígitos) para buscar na Receita.', variant: 'destructive' });
      return;
    }
    setCnpjLoading(true);
    try {
      // 1) Duplicidade — avisa se o CNPJ já existe no sistema (não bloqueia a consulta da Receita).
      try {
        const exclude = (customer as any)?.id ? `&excludeId=${encodeURIComponent((customer as any).id)}` : '';
        const dupResp = await fetch(`/api/customers/cnpj-lookup?cnpj=${encodeURIComponent(digits)}${exclude}`, { credentials: 'same-origin' });
        if (dupResp.ok) {
          const dup = await dupResp.json();
          if (dup?.exists && Array.isArray(dup.matches) && dup.matches.length && !customer?.id) {
            const m = dup.matches[0];
            setDupCustomer({ id: m.id, name: m.nome || m.name, cnpj: digits, isActive: m.isActive, naLista: m.naLista, seller: m.vendedor || m.seller });
          }
        }
      } catch { /* não bloqueia */ }

      // 2) Receita Federal — dados cadastrais.
      const response = await fetch('/api/receita/cnpj', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cnpj: digits }),
        credentials: 'same-origin',
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.message || 'Erro ao consultar CNPJ');
      }
      const data: any = await response.json();

      // 3) Autopreenche (sem sobrescrever a IE se já estiver preenchida).
      let ieMsg = '';
      try {
        const ieResp = await fetch('/api/sintegra/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cnpj: digits }),
          credentials: 'same-origin',
        });
        if (ieResp.ok) {
          const ieData = await ieResp.json();
          if (ieData.success && ieData.ie) { data.__ie = ieData.ie; ieMsg = ` IE ${ieData.ie} preenchida (SEFAZ).`; }
          else if (ieData.success && !ieData.ie) { ieMsg = ' CNPJ sem IE ativa (não contribuinte).'; }
        }
      } catch { /* segue sem IE */ }

      setFormData((prev: any) => ({
        ...prev,
        customerType: 'pessoa_juridica',
        cpf: '',
        companyName: data.razaoSocial || prev.companyName,
        fantasyName: data.nomeFantasia || prev.fantasyName,
        name: prev.name || data.nomeFantasia || data.razaoSocial || '',
        address: data.endereco || prev.address,
        city: data.cidade ? cidadeCanonica(data.cidade) : prev.city,
        state: data.estado || prev.state,
        zipCode: data.cep || prev.zipCode,
        phone: prev.phone || data.telefone || '',
        email: prev.email || data.email || '',
        stateRegistration: (String(prev.stateRegistration || '').trim() || data.__ie || prev.stateRegistration),
      }));

      toast({ title: 'Dados do CNPJ carregados', description: `Cadastro preenchido pela Receita Federal.${ieMsg}` });
    } catch (e: any) {
      toast({ title: 'Erro na consulta de CNPJ', description: e?.message || 'Falha ao consultar', variant: 'destructive' });
    } finally {
      setCnpjLoading(false);
    }
  };

  const toggleWeekday = (day: string) => {
    setFormData((prev) => ({
      ...prev,
      weekdays: prev.weekdays.includes(day)
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day],
    }));
  };

  const handlePeriodicityChange = (value: string) => {
    setFormData((prev) => ({ 
      ...prev, 
      visitPeriodicity: value as "semanal" | "quinzenal" | "mensal" | "bimestral"
    }));
  };

  const toggleVehicleType = (type: string) => {
    setFormData((prev) => {
      const newTypes = prev.vehicleTypes.includes(type)
        ? prev.vehicleTypes.filter(v => v !== type)
        : [...prev.vehicleTypes, type];
      
      if (newTypes.length > 2) {
        toast({
          title: "Limite excedido",
          description: "Selecione no máximo 2 tipos de veículos",
          variant: "destructive",
        });
        return prev;
      }
      
      return { ...prev, vehicleTypes: newTypes };
    });
  };

  const toggleReceivingWeekday = (day: string) => {
    setFormData((prev) => ({
      ...prev,
      receivingWeekdays: prev.receivingWeekdays.includes(day)
        ? prev.receivingWeekdays.filter(d => d !== day)
        : [...prev.receivingWeekdays, day]
    }));
  };

  const toggleDeliveryTimeSlot = (slot: string) => {
    setFormData((prev) => ({
      ...prev,
      deliveryTimeSlots: prev.deliveryTimeSlots.includes(slot)
        ? prev.deliveryTimeSlots.filter(s => s !== slot)
        : [...prev.deliveryTimeSlots, slot]
    }));
  };

  const toggleSaturdayTimeSlot = (slot: string) => {
    setFormData((prev) => ({
      ...prev,
      deliverySaturdayTimeSlots: prev.deliverySaturdayTimeSlots.includes(slot)
        ? prev.deliverySaturdayTimeSlots.filter(s => s !== slot)
        : [...prev.deliverySaturdayTimeSlots, slot]
    }));
  };

  // Update form data when customer changes
  useEffect(() => {
    if (customer) {
      // Parse weekdays from JSON string
      let parsedWeekdays: string[] = [];
      try {
        if (typeof customer.weekdays === 'string') {
          const parsed = (() => { try { return JSON.parse(customer.weekdays); } catch { return []; } })();
          parsedWeekdays = Array.isArray(parsed) ? parsed : [];
        } else {
          parsedWeekdays = Array.isArray(customer.weekdays) ? customer.weekdays : [];
        }
      } catch (e) {
        console.error("Error parsing weekdays:", e);
        // Fallback: try to split by comma
        if (typeof customer.weekdays === 'string') {
          parsedWeekdays = customer.weekdays.split(/[,;\/]/).map(d => d.trim()).filter(d => d);
        }
      }

      loadedRef.current = customer;
      setFormData({
        name: customer.name || "",
        fantasyName: customer.fantasyName || "",
        companyName: customer.companyName || "",
        cpf: customer.cpf || "",
        cnpj: customer.cnpj || "",
        stateRegistration: (customer as any).stateRegistration || (customer as any).state_registration || "",
        icmsCsosn: (customer as any).icmsCsosn || (customer as any).icms_csosn || "102",
        email: customer.email || "",
        phone: formatPhone(customer.phone || ""),
        contact: (customer as any).contact || "",
        particularidades: (customer as any).particularidades || "",
        address: customer.address || "",
        city: customer.city || "",
        state: customer.state || "",
        zipCode: customer.zipCode || "",
        latitude: customer.latitude || "",
        longitude: customer.longitude || "",
        sellerId: customer.sellerId || "",
        weekdays: parsedWeekdays,
        visitPeriodicity: customer.visitPeriodicity || "semanal",
        semanaAtendimento: ((customer as any)?.semanaAtendimento || "toda") as any,
        exclusiveVehicle: customer.exclusiveVehicle || false,
        vehicleTypes: Array.isArray(customer.vehicleTypes) ? customer.vehicleTypes : [],
        receivingWeekdays: Array.isArray((customer as any).receivingWeekdays) ? (customer as any).receivingWeekdays : [],
        deliveryTimeSlots: Array.isArray(customer.deliveryTimeSlots) ? customer.deliveryTimeSlots : [],
        deliverySaturdayTimeSlots: Array.isArray(customer.deliverySaturdayTimeSlots) ? customer.deliverySaturdayTimeSlots : [],
        isConsumerClient: (customer as any).isConsumerClient || false,
        virtualService: (customer as any).virtualService || false,
        isSupplier: (customer as any).isSupplier || false,
        omieInstanceId: (customer as any).omieInstanceId || "",
        paymentMethod: (customer as any).paymentMethod || "",
        boletoDays: (customer as any).boletoDays ?? "",
        collectionDiscount: (customer as any).collectionDiscount ?? "",
        paymentInstallments: (customer as any).paymentInstallments ?? "",
        installmentSchedule: (customer as any).installmentSchedule || "",
        installmentCustom: (() => { const s = String((customer as any).installmentSchedule || ""); return (!!s && !["7/14","7/14/21","14/21","28/35","21/28/35"].includes(s)) as any; })(),
        notificationEmail: (customer as any).notificationEmail || "",
        sendDanfeEmail: !!(customer as any).sendDanfeEmail,
        sendXmlEmail: !!(customer as any).sendXmlEmail,
        sendBoletoPixEmail: !!(customer as any).sendBoletoPixEmail,
        sendPedidoEmail: !!(customer as any).sendPedidoEmail,
        notificationWhatsapp: "",
        sendDanfeWhatsapp: false,
        sendXmlWhatsapp: false,
        sendBoletoPixWhatsapp: false,
        sendPedidoWhatsapp: false,
        serviceStartDate: (customer as any).serviceStartDate ? new Date((customer as any).serviceStartDate).toISOString().split('T')[0] : "",
      });
      // As preferências de WhatsApp vêm da rota própria (não estão no objeto customer).
      const cid = (customer as any).id;
      if (cid) {
        apiRequest("GET", `/api/customers/${cid}/doc-delivery`)
          .then((p: any) => {
            if (!p) return;
            setFormData(prev => ({
              ...prev,
              notificationWhatsapp: p.notificationWhatsapp || "",
              sendDanfeWhatsapp: !!p.sendDanfeWhatsapp,
              sendXmlWhatsapp: !!p.sendXmlWhatsapp,
              sendBoletoPixWhatsapp: !!p.sendBoletoPixWhatsapp,
              sendPedidoWhatsapp: !!p.sendPedidoWhatsapp,
            } as any));
          })
          .catch(() => { /* sem preferências ainda: fica tudo desmarcado */ });
      }
    }
  }, [customer]);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{customer?.id ? "Editar Dados do Cliente" : isLead ? "Novo Lead" : "Novo Cliente"}</DialogTitle>
          <DialogDescription>
            {customer?.id ? "Atualize as informações cadastrais do cliente" : "Preencha os dados cadastrais do novo cliente"}
          </DialogDescription>
          {/* Marcação de REDE: só aparece quando o cliente faz parte de uma.
              Quem edita o cadastro precisa saber que o número dele é consolidado
              com o de outras filiais em Gestão de Carteiras. */}
          <SeloRedeDoCliente customerId={customer?.id} className="mt-1 self-start" />
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Nome e Nome Fantasia */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="name">Nome / Razão Social *</Label>
              <Input
                id="name"
                name="name"
                value={formData.name}
                onChange={handleChange}
                required
                data-testid="input-customer-name"
              />
            </div>
            <div>
              <Label htmlFor="fantasyName">Nome Fantasia</Label>
              <Input
                id="fantasyName"
                name="fantasyName"
                value={formData.fantasyName}
                onChange={handleChange}
                data-testid="input-customer-fantasy-name"
              />
            </div>
          </div>

          {/* CPF/CNPJ */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="cpf">CPF</Label>
              <Input
                id="cpf"
                name="cpf"
                value={formData.cpf}
                onChange={handleChange}
                data-testid="input-customer-cpf"
              />
            </div>
            <div>
              <Label htmlFor="cnpj">CNPJ</Label>
              <div className="flex gap-2">
                <Input
                  id="cnpj"
                  name="cnpj"
                  value={formData.cnpj}
                  onChange={handleChange}
                  data-testid="input-customer-cnpj"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 px-3"
                  onClick={buscarCNPJ}
                  disabled={cnpjLoading || String(formData.cnpj || '').replace(/\D/g, '').length !== 14}
                  title="Buscar dados do cliente pelo CNPJ (Receita Federal + IE)"
                  data-testid="button-buscar-cnpj"
                >
                  {cnpjLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                </Button>
              </div>
            </div>
          </div>

          {/* Inscrição Estadual — busca gratuita pelo CNPJ (SEFAZ/CNPJ.ws, igual ao 1.0) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="stateRegistration">Inscrição Estadual</Label>
              <div className="flex gap-2">
                <Input
                  id="stateRegistration"
                  name="stateRegistration"
                  value={(formData as any).stateRegistration}
                  onChange={handleChange}
                  placeholder="IE (ou ISENTO)"
                  data-testid="input-customer-ie"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  disabled={ieLoading}
                  title="Buscar a Inscrição Estadual pelo CNPJ (verificação gratuita SEFAZ/CNPJ.ws)"
                  data-testid="button-buscar-ie"
                  onClick={async () => {
                    const cnpjDigits = String(formData.cnpj || '').replace(/\D/g, '');
                    if (cnpjDigits.length !== 14) {
                      toast({ title: 'CNPJ necessário', description: 'Preencha o CNPJ (14 dígitos) para buscar a IE.', variant: 'destructive' });
                      return;
                    }
                    setIeLoading(true);
                    try {
                      const resp = await fetch('/api/sintegra/lookup', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cnpj: cnpjDigits }),
                        credentials: 'same-origin',
                      });
                      const j = await resp.json();
                      if (resp.ok && j.success && j.ie) {
                        setFormData((prev: any) => ({ ...prev, stateRegistration: j.ie }));
                        toast({ title: 'IE encontrada', description: `Inscrição Estadual ${j.ie} (SEFAZ/CNPJ.ws).` });
                      } else {
                        toast({ title: 'IE não encontrada', description: j.message || 'CNPJ sem IE ativa — preencha manualmente ou ISENTO.', variant: 'destructive' });
                      }
                    } catch (e: any) {
                      toast({ title: 'Erro na consulta de IE', description: e?.message || 'Falha ao consultar', variant: 'destructive' });
                    } finally {
                      setIeLoading(false);
                    }
                  }}
                >
                  {ieLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Buscar IE'}
                </Button>
              </div>
            </div>
            <div>
              <Label>CSOSN (NF-e / Simples Nacional)</Label>
              <Select
                value={(formData as any).icmsCsosn || "102"}
                onValueChange={(v) => setFormData(prev => ({ ...prev, icmsCsosn: v } as any))}
              >
                <SelectTrigger data-testid="select-icms-csosn">
                  <SelectValue placeholder="Selecione o CSOSN" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="102">102 - Sem permissão de crédito (padrão)</SelectItem>
                  <SelectItem value="101">101 - Com permissão de crédito de ICMS</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-gray-500 mt-1">Use 101 só para cliente contribuinte (com IE); para cliente sem IE a SEFAZ rejeita a nota. Aplica-se às notas da Indústria (Simples).</p>
            </div>
          </div>

          {/* Contato */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                value={formData.email}
                onChange={handleChange}
                data-testid="input-customer-email"
              />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <Label htmlFor="phone">Telefone do Comprador{exigeContatoTelefone ? " *" : ""}</Label>
                {phoneStatus.data && (
                  phoneStatus.data.confirmed ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                      {phoneStatus.data.exempt ? 'confirmado (isento)' : 'confirmado pelo contato'}
                    </span>
                  ) : (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500 text-white">
                      aguardando confirmação
                    </span>
                  )
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  id="phone"
                  name="phone"
                  value={formData.phone}
                  onChange={(e) => setFormData((prev) => ({ ...prev, phone: formatPhone(e.target.value) }))}
                  maxLength={15}
                  required={exigeContatoTelefone}
                  data-testid="input-customer-phone"
                />
                <div>
                  <Input
                    id="contact"
                    name="contact"
                    value={(formData as any).contact || ""}
                    onChange={(e) => setFormData((prev) => ({ ...prev, contact: e.target.value }))}
                    placeholder={exigeContatoTelefone ? "Responsável (comprador) *" : "Responsável (comprador)"}
                    title={exigeContatoTelefone ? "Nome do responsável por este telefone (obrigatório)" : "Nome do responsável por este telefone"}
                    maxLength={120}
                    required={exigeContatoTelefone}
                    data-testid="input-customer-contact"
                  />
                  <p className="text-[11px] text-muted-foreground mt-0.5">Responsável pelo telefone{exigeContatoTelefone ? " *" : ""}</p>
                </div>
              </div>
              <div className="mt-1">
                <ContactPickerButton onPick={({ nome, telefone }) => setFormData((prev) => ({
                  ...prev,
                  ...(telefone ? { phone: formatPhone(telefone) } : {}),
                  ...(nome ? { contact: nome } : {}),
                }))} />
              </div>
              {/* Flag SOMENTE PARA ADMIN: dispensa a confirmação do contato pelo link. */}
              {isAdmin && customer?.id && (
                <div className="mt-2 flex items-start gap-2">
                  <Checkbox
                    id="phone-exempt"
                    checked={phoneStatus.data?.exempt === true}
                    disabled={exemptMutation.isPending || phoneStatus.isLoading}
                    onCheckedChange={(v) => exemptMutation.mutate(v === true)}
                    data-testid="checkbox-phone-exempt"
                  />
                  <div className="text-xs leading-snug">
                    <label htmlFor="phone-exempt" className="font-medium cursor-pointer">
                      Dispensar confirmação deste número
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowPhoneHelp((v) => !v)}
                      title="O que essa marcação faz"
                      aria-label="O que essa marcação faz"
                      className="ml-1 inline-flex items-center justify-center w-4 h-4 rounded-full border border-blue-500 text-blue-600 text-[10px] font-bold align-middle"
                      data-testid="button-phone-exempt-info"
                    >
                      i
                    </button>
                    {showPhoneHelp && (
                      <div className="mt-1 p-2 rounded border border-blue-200 bg-blue-50 text-blue-900">
                        Por padrão, o contato precisa confirmar o próprio número clicando no link
                        que recebe no WhatsApp — e, enquanto não confirmar, o vendedor é obrigado a
                        digitar o telefone a cada pedido. Marcando esta caixa, <strong>este número
                        entra como confirmado</strong> e o contato não precisa clicar em nada.
                        A dispensa vale para o número atual: se o telefone for alterado, o novo
                        número volta a precisar de confirmação. Só administradores veem esta opção.
                      </div>
                    )}
                  </div>
                </div>
              )}
              {/* 🔕 Selo (todos veem) */}
              {notifStatus.data?.bloqueado === true && (
                <div
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 border border-slate-300 bg-slate-100 px-2 py-0.5 rounded-full"
                  title={`Bloqueado${notifStatus.data?.por ? ' por ' + notifStatus.data.por : ''}${notifStatus.data?.em ? ' em ' + new Date(notifStatus.data.em).toLocaleString('pt-BR') : ''}${notifStatus.data?.motivo ? ' — ' + notifStatus.data.motivo : ''}`}
                  data-testid="selo-sem-notificacoes"
                >
                  🔕 Não recebe notificações
                </div>
              )}
              {/* 🔕 Flag SOMENTE PARA ADMIN: telefone confirmado, mas o cliente não quer notificações. */}
              {isAdmin && customer?.id && (
                <div className="mt-2 flex items-start gap-2">
                  <Checkbox
                    id="phone-sem-notificacao"
                    checked={notifStatus.data?.bloqueado === true || notifMotivoAberto}
                    disabled={notifMutation.isPending || notifStatus.isLoading}
                    onCheckedChange={(v) => {
                      if (v === true) setNotifMotivoAberto(true);
                      else if (notifMotivoAberto && notifStatus.data?.bloqueado !== true) { setNotifMotivoAberto(false); setNotifMotivo(''); }
                      else notifMutation.mutate({ bloquear: false });
                    }}
                    data-testid="checkbox-sem-notificacao"
                  />
                  <div className="text-xs leading-snug flex-1">
                    <label htmlFor="phone-sem-notificacao" className="font-medium cursor-pointer">
                      Não enviar notificações para este número
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowNotifHelp((v) => !v)}
                      title="O que essa marcação faz"
                      aria-label="O que essa marcação faz"
                      className="ml-1 inline-flex items-center justify-center w-4 h-4 rounded-full border border-blue-500 text-blue-600 text-[10px] font-bold align-middle"
                      data-testid="button-sem-notificacao-info"
                    >
                      i
                    </button>
                    {showNotifHelp && (
                      <div className="mt-1 p-2 rounded border border-blue-200 bg-blue-50 text-blue-900">
                        Para cliente com telefone confirmado que <strong>não quer receber notificações</strong>.
                        Marcado, o número deixa de receber qualquer mensagem automática do Integra pelo WhatsApp
                        (campanhas, confirmações, avisos de pedido e entrega, cobranças, recompra, IA proativa).
                        Se o próprio cliente escrever, o atendimento responde normalmente por 24h — responder não é notificar.
                        Vale para o número: outros cadastros com o mesmo telefone também ficam protegidos
                        (telefones da equipe não são afetados). Fica registrado no histórico. Só administradores veem esta opção.
                      </div>
                    )}
                    {notifMotivoAberto && notifStatus.data?.bloqueado !== true && (
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <Input
                          value={notifMotivo}
                          onChange={(e) => setNotifMotivo(e.target.value)}
                          placeholder="Motivo (ex.: pediu para não receber mensagens)"
                          maxLength={300}
                          className="h-8 text-xs flex-1 min-w-[200px]"
                          data-testid="input-sem-notificacao-motivo"
                        />
                        <Button type="button" size="sm" className="h-8" disabled={notifMutation.isPending}
                          onClick={() => notifMutation.mutate({ bloquear: true, motivo: notifMotivo })}
                          data-testid="button-sem-notificacao-salvar">
                          Bloquear notificações
                        </Button>
                      </div>
                    )}
                    {notifStatus.data?.bloqueado === true && (notifStatus.data?.por || notifStatus.data?.motivo) && (
                      <div className="mt-0.5 text-muted-foreground">
                        {notifStatus.data?.por ? `Por ${notifStatus.data.por}` : ''}{notifStatus.data?.em ? ` em ${new Date(notifStatus.data.em).toLocaleDateString('pt-BR')}` : ''}{notifStatus.data?.motivo ? ` — ${notifStatus.data.motivo}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Endereço */}
          <div>
            <Label htmlFor="address">Endereço</Label>
            <Input
              id="address"
              name="address"
              value={formData.address}
              onChange={handleChange}
              data-testid="input-customer-address"
            />
          </div>

          {/* Cidade, Estado, CEP */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Label htmlFor="city">Cidade</Label>
              <CidadePicker
                value={formData.city}
                onChange={(c) => setFormData((prev: any) => ({ ...prev, city: c, state: c === 'Brasília' ? 'DF' : 'GO' }))}
                testId="input-customer-city"
              />
            </div>
            <div>
              <Label htmlFor="state">Estado</Label>
              <Input
                id="state"
                name="state"
                value={formData.state}
                onChange={handleChange}
                maxLength={2}
                data-testid="input-customer-state"
              />
            </div>
            <div>
              <Label htmlFor="zipCode">CEP</Label>
              <Input
                id="zipCode"
                name="zipCode"
                value={formData.zipCode}
                onChange={handleChange}
                data-testid="input-customer-zip-code"
              />
            </div>
          </div>

          {/* Coordenadas Geográficas */}
          {latitudeEmGrade(formData.latitude) && (
            <p className="text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1" data-testid="aviso-coordenada-aproximada">
              ⚠️ Coordenada aproximada (ponto do bairro, não do endereço). Ela atrapalha a divisão das rotas por região — confira endereço e CEP e corrija a localização.
            </p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="latitude">Latitude</Label>
              <Input
                id="latitude"
                name="latitude"
                value={formData.latitude}
                onChange={handleChange}
                onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setFormData((prev) => ({ ...prev, latitude: p[1], longitude: p[2] })); } }}
                placeholder="-23.550520"
                data-testid="input-customer-latitude"
              />
            </div>
            <div>
              <Label htmlFor="longitude">Longitude</Label>
              <Input
                id="longitude"
                name="longitude"
                value={formData.longitude}
                onChange={handleChange}
                onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setFormData((prev) => ({ ...prev, latitude: p[1], longitude: p[2] })); } }}
                placeholder="-46.633308"
                data-testid="input-customer-longitude"
              />
            </div>
          </div>

          {/* Dias da Semana de Visita */}
          <div>
            <Label className="mb-2 block">Dias da Semana de Visita *</Label>
            {!canManageWeekdays && (
              <p className="text-xs text-muted-foreground mb-2">Já definido. Apenas Cinthia e Flávio podem alterar os dias de visita.</p>
            )}
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {[
                { value: "Seg", label: "Segunda-feira" },
                { value: "Ter", label: "Terça-feira" },
                { value: "Qua", label: "Quarta-feira" },
                { value: "Qui", label: "Quinta-feira" },
                { value: "Sex", label: "Sexta-feira" },
                { value: "Sab", label: "Sábado" },
                { value: "Dom", label: "Domingo" },
              ].map((day) => (
                <div key={day.value} className="flex items-center space-x-2">
                  <Checkbox
                    id={`weekday-${day.value}`}
                    checked={formData.weekdays.includes(day.value)}
                    onCheckedChange={() => toggleWeekday(day.value)}
                    disabled={!canManageWeekdays}
                    data-testid={`checkbox-weekday-${day.value}`}
                  />
                  <label
                    htmlFor={`weekday-${day.value}`}
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                  >
                    {day.label}
                  </label>
                </div>
              ))}
            </div>
          </div>

          {/* Vendedor Responsável */}
          <div>
            <Label htmlFor="sellerId">Vendedor Responsável *</Label>
            <Select
              value={formData.sellerId}
              onValueChange={(value) => setFormData(prev => ({ ...prev, sellerId: value }))}
            >
              <SelectTrigger data-testid="select-seller">
                <SelectValue placeholder="Selecione um vendedor" />
              </SelectTrigger>
              <SelectContent>
                {users && Array.isArray(users) && sortSellersByType(users.filter((u: any) => u.isActive && (u.role === 'vendedor' || u.role === 'telemarketing'))).map((user: any) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.firstName} {user.lastName} ({user.email})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Instancia (Empresa Emissora) */}
          <div>
            <Label htmlFor="omieInstanceId">Instância (Empresa Emissora)</Label>
            <Select
              value={(formData as any).omieInstanceId || "__none__"}
              onValueChange={(value) => setFormData(prev => ({ ...prev, omieInstanceId: value === "__none__" ? "" : value } as any))}
            >
              <SelectTrigger data-testid="select-empresa">
                <SelectValue placeholder="Selecione a empresa/instância" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Não definida</SelectItem>
                {Array.isArray(instances) && (instances as any[]).filter((i: any) => i.isActive !== false).map((i: any) => (
                  <SelectItem key={i.id} value={i.id}>{i.displayName || i.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Periodicidade de Visita */}
          <div>
            <Label htmlFor="visitPeriodicity">Periodicidade de Visita *</Label>
            {!canManagePeriodicity && (
              <p className="text-xs text-muted-foreground mb-2">Já definido. Apenas Cinthia e Flávio podem alterar a periodicidade.</p>
            )}
            <Select
              value={formData.visitPeriodicity}
              onValueChange={handlePeriodicityChange}
              disabled={!canManagePeriodicity}
            >
              <SelectTrigger data-testid="select-visit-periodicity">
                <SelectValue placeholder="Selecione a periodicidade" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="semanal">Semanal</SelectItem>
                <SelectItem value="quinzenal">Quinzenal</SelectItem>
                <SelectItem value="mensal">Mensal</SelectItem>
                <SelectItem value="bimestral">Bimestral</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Semana de Atendimento */}
          <div>
            <Label htmlFor="semanaAtendimento">Semana do mês
              <span title={AJUDA_SEMANA_ATENDIMENTO} aria-label="O que cada opção faz" className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
            </Label>
            {!canManagePeriodicity && formData.semanaAtendimento !== "toda" && (
              <p className="text-xs text-muted-foreground mb-2">Já definida. Apenas Cinthia e Flávio podem alterar a semana.</p>
            )}
            <Select
              value={formData.semanaAtendimento}
              onValueChange={(v) => setFormData((prev) => ({ ...prev, semanaAtendimento: v as any }))}
              disabled={!canManagePeriodicity && formData.semanaAtendimento !== "toda"}
            >
              <SelectTrigger data-testid="select-semana-atendimento">
                <SelectValue placeholder="Selecione a semana" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="toda">Toda semana</SelectItem>
                <SelectItem value="impar">1ª e 3ª do mês</SelectItem>
                <SelectItem value="par">2ª e 4ª do mês</SelectItem>
                <SelectItem value="1">1ª do mês</SelectItem>
                <SelectItem value="2">2ª do mês</SelectItem>
                <SelectItem value="3">3ª do mês</SelectItem>
                <SelectItem value="4">4ª do mês</SelectItem>
                <SelectItem value="ultima">Última do mês</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              Em qual semana do mês este cliente é atendido, dentro do dia escolhido acima. A semana é contada pela
              segunda-feira. “Toda semana” mantém o comportamento de sempre.
            </p>
          </div>

          {/* Data de Início do Fornecimento */}
          <div>
            <Label htmlFor="serviceStartDate">Data de Início do Fornecimento</Label>
            {!canAlterVisitFields && (
              <p className="text-xs text-muted-foreground mb-2">Apenas Cinthia e Flávio podem alterar esta data.</p>
            )}
            <Input
              id="serviceStartDate"
              type="date"
              value={formData.serviceStartDate}
              onChange={(e) => setFormData(prev => ({ ...prev, serviceStartDate: e.target.value }))}
              disabled={!canAlterVisitFields}
              data-testid="input-service-start-date"
            />
            <p className="text-xs text-muted-foreground mt-1">Data a partir da qual as visitas/fornecimento serão iniciados.</p>
          </div>

          {/* Cliente Consumidor */}
          <div className="flex items-center space-x-3 p-4 border border-green-200 bg-green-50 rounded-lg">
            <Checkbox
              id="is-consumer-client"
              checked={formData.isConsumerClient}
              onCheckedChange={(checked) => {
                setFormData(prev => ({
                  ...prev,
                  isConsumerClient: checked as boolean
                }));
              }}
              data-testid="checkbox-consumer-client"
            />
            <div>
              <label htmlFor="is-consumer-client" className="text-sm font-medium cursor-pointer text-green-900">
                Cliente Consumidor
              </label>
              <p className="text-xs text-green-700">Marque esta opção para destacar o cliente com fundo verde na lista</p>
            </div>
          </div>

          {/* Cliente Virtual (somente administradores) */}
          {((user as any)?.role === 'admin') && (
            <div className="flex items-center space-x-3 p-4 border border-blue-200 bg-blue-50 rounded-lg">
              <Checkbox
                id="is-virtual-client"
                checked={formData.virtualService}
                onCheckedChange={(checked) => {
                  setFormData(prev => ({
                    ...prev,
                    virtualService: checked as boolean
                  }));
                }}
                data-testid="checkbox-virtual-client"
              />
              <div>
                <label htmlFor="is-virtual-client" className="text-sm font-medium cursor-pointer text-blue-900">
                  Cliente Virtual
                </label>
                <p className="text-xs text-blue-700">Cliente atendido de forma virtual (remota). Nao entra nas rotas de visita presencial.</p>
              </div>
            </div>
          )}

          {/* Fornecedor (somente administradores) */}
          {((user as any)?.role === 'admin') && (
            <div className="flex items-center space-x-3 p-4 border border-amber-200 bg-amber-50 rounded-lg">
              <Checkbox
                id="is-supplier"
                checked={(formData as any).isSupplier}
                onCheckedChange={(checked) => {
                  setFormData(prev => ({
                    ...prev,
                    isSupplier: checked as boolean
                  }));
                }}
                data-testid="checkbox-supplier"
              />
              <div>
                <label htmlFor="is-supplier" className="text-sm font-medium cursor-pointer text-amber-900">
                  Fornecedor
                </label>
                <p className="text-xs text-amber-700">
                  Cadastro de FORNECEDOR, não de cliente: existe apenas para COMPRA e DEVOLUÇÃO
                  de produtos. Ao marcar, ele sai do Mapa de Clientes, das rotas, da agenda de
                  visitas, das réguas de recompra e do Painel de Comunicação — e nenhuma
                  mensagem da Central é enviada para ele.
                </p>
              </div>
            </div>
          )}

          {/* Particularidades do cliente (texto livre + ditado por voz) */}
          <div className="border-t pt-4">
            <ParticularidadesField
              value={formData.particularidades}
              onChange={(v) => setFormData((prev) => ({ ...prev, particularidades: v }))}
            />
          </div>

          {/* Configurações de Recebimento */}
          <div className="space-y-4 border-t pt-4">
            <h3 className="font-semibold text-lg">Configurações de Recebimento</h3>

            {/* ⏱️ Tempo de entrega MEDIDO (cronômetro do entregador: Iniciar Entrega → comprovante) */}
            {(customer as any)?.entregasCronometradas > 0 && (customer as any)?.entregaTempoMedioSeg != null && (
              <div className="border border-sky-200 bg-sky-50 p-4 rounded-lg space-y-1" data-testid="bloco-tempo-entrega">
                <Label className="text-sm font-medium text-sky-900 flex items-center gap-2">
                  <i className="fas fa-stopwatch text-sky-700"></i>
                  Tempo de entrega (medido nas entregas)
                </Label>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm text-sky-900">
                  <div><span className="block text-xs text-sky-700">Tempo médio</span><b>{Math.round(((customer as any).entregaTempoMedioSeg || 0) / 60)} min</b></div>
                  <div><span className="block text-xs text-sky-700">Última entrega</span><b>{(customer as any).entregaTempoUltimoSeg != null ? Math.round(((customer as any).entregaTempoUltimoSeg || 0) / 60) + ' min' : '—'}</b></div>
                  <div><span className="block text-xs text-sky-700">Entregas cronometradas</span><b>{(customer as any).entregasCronometradas}</b></div>
                  <div><span className="block text-xs text-sky-700">Última entrega em</span><b>{(customer as any).entregaUltimaEm ? new Date((customer as any).entregaUltimaEm).toLocaleDateString('pt-BR') : '—'}</b></div>
                </div>
                <p className="text-xs text-sky-700">Cronometrado pelo entregador (Iniciar Entrega → foto do comprovante). Somente leitura — será usado na montagem das rotas de entrega.</p>
              </div>
            )}
            {/* 🕘 Horários preferenciais (calculados das entregas efetuadas) */}
            <HorariosPreferenciaisCliente
              customerId={(customer as any)?.id}
              onUsarSemana={(slots) => setFormData((prev) => ({ ...prev, deliveryTimeSlots: slots }))}
              onUsarSabado={(slots) => setFormData((prev) => ({ ...prev, deliverySaturdayTimeSlots: slots }))}
            />

            {/* Dados de Pagamento Padrão (condição de pagamento do cliente) */}
            <div className="space-y-3 border border-emerald-200 bg-emerald-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-emerald-900 flex items-center gap-2">
                <i className="fas fa-hand-holding-usd text-emerald-700"></i>
                Dados de Pagamento Padrão
              </Label>
              <p className="text-xs text-emerald-700">Condição de pagamento do cliente. Quando a Forma está definida aqui, ela SOBREPÕE a forma e o prazo da venda ao gerar a cobrança. Deixe "Usar forma da venda" para não sobrepor.</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label className="text-sm">Forma de Pagamento</Label>
                  <Select
                    value={(formData as any).paymentMethod || "__none__"}
                    onValueChange={(v) => setFormData(prev => ({ ...prev, paymentMethod: v === "__none__" ? "" : v } as any))}
                  >
                    <SelectTrigger data-testid="select-payment-method">
                      <SelectValue placeholder="Usar forma da venda" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Usar forma da venda (padrão)</SelectItem>
                      <SelectItem value="a_vista">À vista</SelectItem>
                      <SelectItem value="boleto">Boleto</SelectItem>
                      <SelectItem value="pix">PIX</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-gray-500 mt-1">Quando definida, sobrepõe a forma E o prazo da venda.</p>
                </div>
                <div>
                  <Label className="text-sm">Prazo (dias)</Label>
                  <Input
                    type="number"
                    min={0}
                    value={(formData as any).boletoDays}
                    onChange={(e) => setFormData(prev => ({ ...prev, boletoDays: e.target.value } as any))}
                    placeholder="Ex.: 7 (boleto) / 5 (PIX)"
                    data-testid="input-boleto-days"
                  />
                  <p className="text-xs text-gray-500 mt-1">Dias até o vencimento. Vazio usa o padrão (boleto 7, PIX 5).</p>
                </div>
                <div>
                  <Label className="text-sm">Parcelamento</Label>
                  <Select
                    value={(() => { const s = String((formData as any).installmentSchedule || ""); const P = ["7/14","7/14/21","14/21","28/35","21/28/35"]; if ((formData as any).installmentCustom) return "__custom__"; if (!s) return "__none__"; return P.includes(s) ? s : "__custom__"; })()}
                    onValueChange={(v) => setFormData(prev => {
                      if (v === "__none__") return { ...prev, installmentSchedule: "", installmentCustom: false } as any;
                      if (v === "__custom__") return { ...prev, installmentCustom: true } as any;
                      return { ...prev, installmentSchedule: v, installmentCustom: false } as any;
                    })}
                  >
                    <SelectTrigger data-testid="select-installment-schedule">
                      <SelectValue placeholder="À vista / 1x" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">À vista / 1x (sem parcelamento)</SelectItem>
                      <SelectItem value="7/14">7-14 dias (2x)</SelectItem>
                      <SelectItem value="7/14/21">7-14-21 dias (3x)</SelectItem>
                      <SelectItem value="14/21">14-21 dias (2x)</SelectItem>
                      <SelectItem value="28/35">28-35 dias (2x)</SelectItem>
                      <SelectItem value="21/28/35">21-28-35 dias (3x)</SelectItem>
                      <SelectItem value="__custom__">Personalizado…</SelectItem>
                    </SelectContent>
                  </Select>
                  {((formData as any).installmentCustom || (() => { const s = String((formData as any).installmentSchedule || ""); const P = ["7/14","7/14/21","14/21","28/35","21/28/35"]; return !!s && !P.includes(s); })()) && (
                    <Input
                      className="mt-2"
                      value={(formData as any).installmentSchedule}
                      onChange={(e) => setFormData(prev => ({ ...prev, installmentSchedule: e.target.value, installmentCustom: true } as any))}
                      placeholder="Ex.: 7/14/21 (dias de cada parcela)"
                      data-testid="input-installment-schedule-custom"
                    />
                  )}
                  <p className="text-xs text-gray-500 mt-1">Cada número = dias até o vencimento de cada parcela; o valor é dividido igualmente. Quando definido, o "Prazo (dias)" acima é ignorado.</p>
                </div>
                <div>
                  <Label className="text-sm">Desconto de Cobrança (%)</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={(formData as any).collectionDiscount}
                    onChange={(e) => setFormData(prev => ({ ...prev, collectionDiscount: e.target.value } as any))}
                    placeholder="0"
                    data-testid="input-collection-discount"
                  />
                </div>
              </div>
            </div>

            
            {/* Envio automático de documentos por e-mail (replicado do Integra 1.0) */}
            <div className="space-y-3 border border-sky-200 bg-sky-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-sky-900">Envio Automático de Documentos por E-mail</Label>
              <AuditLine campos={['notificationEmail', 'sendDanfeEmail', 'sendXmlEmail', 'sendBoletoPixEmail', 'sendPedidoEmail']} />
              <div>
                <Label className="text-sm">E-mail para envio</Label>
                <Input
                  type="email"
                  value={(formData as any).notificationEmail}
                  onChange={(e) => setFormData(prev => ({ ...prev, notificationEmail: e.target.value } as any))}
                  placeholder="email@cliente.com.br"
                  data-testid="input-notification-email"
                />
                <p className="text-xs text-gray-500 mt-1">Se vazio, nada é enviado mesmo com as opções marcadas.</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {([['sendDanfeEmail','DANFE (PDF)'],['sendXmlEmail','XML da NF-e'],['sendBoletoPixEmail','Boleto / PIX'],['sendPedidoEmail','Pedido']] as [string,string][]).map(([k,lbl]) => (
                  <div key={k} className="flex items-center space-x-2">
                    <Checkbox
                      id={'docsend-'+k}
                      checked={!!(formData as any)[k]}
                      onCheckedChange={(checked) => setFormData(prev => ({ ...prev, [k]: checked === true } as any))}
                      data-testid={'checkbox-'+k}
                    />
                    <label htmlFor={'docsend-'+k} className="text-sm cursor-pointer">{lbl}</label>
                  </div>
                ))}
              </div>
            </div>

            {/* Envio automático de documentos por WhatsApp (22/ago/2026).
                Mesmos documentos do bloco de e-mail, entregues como ARQUIVO no WhatsApp.
                Os dois blocos são independentes: dá para usar só um, ou os dois. */}
            <div className="space-y-3 border border-emerald-200 bg-emerald-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-emerald-900">Envio Automático de Documentos por WhatsApp</Label>
              <AuditLine campos={['notificationWhatsapp', 'sendDanfeWhatsapp', 'sendXmlWhatsapp', 'sendBoletoPixWhatsapp', 'sendPedidoWhatsapp']} />
              <div>
                <Label className="text-sm">WhatsApp para envio</Label>
                <Input
                  type="tel"
                  value={(formData as any).notificationWhatsapp}
                  onChange={(e) => setFormData(prev => ({ ...prev, notificationWhatsapp: e.target.value } as any))}
                  placeholder="(62) 99999-9999"
                  data-testid="input-notification-whatsapp"
                />
                <p className="text-xs text-gray-500 mt-1">Se vazio, usa o telefone do cadastro. Sem nenhum dos dois, nada é enviado.</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {([['sendDanfeWhatsapp','DANFE (PDF)'],['sendXmlWhatsapp','XML da NF-e'],['sendBoletoPixWhatsapp','Boleto / PIX'],['sendPedidoWhatsapp','Pedido']] as [string,string][]).map(([k,lbl]) => (
                  <div key={k} className="flex items-center space-x-2">
                    <Checkbox
                      id={'docsend-'+k}
                      checked={!!(formData as any)[k]}
                      onCheckedChange={(checked) => setFormData(prev => ({ ...prev, [k]: checked === true } as any))}
                      data-testid={'checkbox-'+k}
                    />
                    <label htmlFor={'docsend-'+k} className="text-sm cursor-pointer">{lbl}</label>
                  </div>
                ))}
              </div>
            </div>

            {/* Veículo Exclusivo */}
            <div className="space-y-3 border border-orange-200 bg-orange-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-orange-900">Veículo Exclusivo</Label>
              <AuditLine campos={['exclusiveVehicle', 'vehicleTypes']} />
              
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="exclusive-vehicle-customer"
                  checked={formData.exclusiveVehicle}
                  onCheckedChange={(checked) => {
                    setFormData(prev => ({
                      ...prev,
                      exclusiveVehicle: checked as boolean,
                      vehicleTypes: checked ? prev.vehicleTypes : []
                    }));
                  }}
                  data-testid="checkbox-exclusive-vehicle-customer"
                />
                <label htmlFor="exclusive-vehicle-customer" className="text-sm cursor-pointer">
                  Entrega em veículo exclusivo?
                </label>
              </div>

              {formData.exclusiveVehicle && (
                <div className="ml-6 space-y-2">
                  <Label className="text-sm font-medium">Tipos de Veículos (máximo 2)</Label>
                  <div className="grid grid-cols-3 gap-3">
                    {[
                      { value: 'caminhao', label: '🚛 Caminhão' },
                      { value: 'carro', label: '🚗 Carro' },
                      { value: 'moto', label: '🏍️ Moto' }
                    ].map((vehicle) => (
                      <div key={vehicle.value} className="flex items-center space-x-2">
                        <Checkbox
                          id={`vehicle-customer-${vehicle.value}`}
                          checked={formData.vehicleTypes.includes(vehicle.value)}
                          onCheckedChange={() => toggleVehicleType(vehicle.value)}
                          data-testid={`checkbox-vehicle-customer-${vehicle.value}`}
                        />
                        <label htmlFor={`vehicle-customer-${vehicle.value}`} className="text-sm cursor-pointer">
                          {vehicle.label}
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Dias de Recebimento */}
            <div className="space-y-3 border border-blue-200 bg-blue-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-blue-900">Dias da Semana para Recebimento</Label>
              <AuditLine campos={['receivingWeekdays']} />
              
              <div className="grid grid-cols-4 gap-3">
                {[
                  { value: 'Seg', label: 'Seg' },
                  { value: 'Ter', label: 'Ter' },
                  { value: 'Qua', label: 'Qua' },
                  { value: 'Qui', label: 'Qui' },
                  { value: 'Sex', label: 'Sex' },
                  { value: 'Sab', label: 'Sáb' },
                  { value: 'Dom', label: 'Dom' },
                ].map((day) => (
                  <div key={day.value} className="flex items-center space-x-2">
                    <Checkbox
                      id={`receiving-weekday-customer-${day.value}`}
                      checked={formData.receivingWeekdays.includes(day.value)}
                      onCheckedChange={() => toggleReceivingWeekday(day.value)}
                      data-testid={`checkbox-receiving-weekday-customer-${day.value}`}
                    />
                    <label htmlFor={`receiving-weekday-customer-${day.value}`} className="text-sm cursor-pointer">
                      {day.label}
                    </label>
                  </div>
                ))}
              </div>
            </div>

            {/* Horários de Recebimento (Seg-Sex) */}
            <div className="space-y-3 border border-green-200 bg-green-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-green-900">Horário de Recebimento (Seg-Sex)</Label>
              <AuditLine campos={['deliveryTimeSlots']} />
              
              <PeriodosRecebimento
                idPrefix="horario-semana-cliente"
                value={formData.deliveryTimeSlots}
                onChange={(slots) => setFormData((prev) => ({ ...prev, deliveryTimeSlots: slots }))}
              />
            </div>

            {/* Horários de Recebimento aos Sábados */}
            <div className="space-y-3 border border-purple-200 bg-purple-50 p-4 rounded-lg">
              <Label className="text-sm font-medium text-purple-900">Horário de Recebimento aos Sábados</Label>
              <AuditLine campos={['deliverySaturdayTimeSlots']} />
              
              <PeriodosRecebimento
                sabado
                idPrefix="horario-sabado-cliente"
                value={formData.deliverySaturdayTimeSlots}
                onChange={(slots) => setFormData((prev) => ({ ...prev, deliverySaturdayTimeSlots: slots }))}
              />
            </div>
          </div>

          {/* CPF/CNPJ JÁ CADASTRADO (Novo Cliente): mostra quem é e oferece reativar/abrir. */}
          {dupCustomer && !customer?.id && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="box-cliente-existente">
              <p className="font-semibold">Este {dupCustomer.cnpj ? "CNPJ" : "CPF"} já está cadastrado: {dupCustomer.name}</p>
              <p className="text-xs mt-1">
                {dupCustomer.isActive === false
                  ? "O cadastro está INATIVO — por isso não aparece em Clientes Ativos."
                  : dupCustomer.naLista === false
                    ? "O cadastro está ativo, mas fora da lista de Clientes Ativos."
                    : "O cadastro já está ativo em Clientes Ativos (confira os filtros da lista)."}
                {dupCustomer.seller ? ` Vendedor: ${dupCustomer.seller}.` : ""}
                {dupCustomer.isLead ? " (cadastrado como LEAD)" : ""}
              </p>
              <div className="flex gap-2 mt-2">
                <Button type="button" size="sm" className="bg-amber-600 hover:bg-amber-700 text-white"
                  disabled={reativarExistente.isPending}
                  onClick={() => reativarExistente.mutate(dupCustomer)} data-testid="button-reativar-existente">
                  {reativarExistente.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {dupCustomer.isActive === false || dupCustomer.naLista === false ? "Reativar e abrir o cadastro" : "Abrir o cadastro"}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setDupCustomer(null)}>Fechar aviso</Button>
              </div>
            </div>
          )}

          {/* Botões */}
          <div className="flex justify-between">
            <div>
              {!isInActiveList && !!customer?.id && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => addToActiveMutation.mutate()}
                  disabled={addToActiveMutation.isPending}
                  className="border-green-600 text-green-600 hover:bg-green-50"
                  data-testid="button-add-to-active"
                >
                  {addToActiveMutation.isPending && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  <Plus className="mr-2 h-4 w-4" />
                  Adicionar aos Clientes Ativos
                </Button>
              )}
            </div>
            <div className="flex space-x-2">
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={updateCustomerMutation.isPending || addToActiveMutation.isPending}
                data-testid="button-cancel-edit"
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={updateCustomerMutation.isPending || addToActiveMutation.isPending || createCustomerMutation.isPending || createLeadMutation.isPending}
                data-testid="button-save-customer"
              >
                {(updateCustomerMutation.isPending || createCustomerMutation.isPending || createLeadMutation.isPending) && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {customer?.id ? "Salvar Alterações" : isLead ? "Cadastrar Lead" : "Cadastrar Cliente"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
