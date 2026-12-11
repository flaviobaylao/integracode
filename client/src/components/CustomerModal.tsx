import PeriodosRecebimento from "@/components/PeriodosRecebimento";
import { analisarTelefoneBR } from "@shared/telefone";
import { latitudeEmGrade } from "@shared/coordenadas-aproximadas";
import HorariosPreferenciaisCliente from "@/components/HorariosPreferenciaisCliente";
import { useState, useEffect } from "react";
import { CidadePicker } from "@/components/CidadePicker";
import { cidadeCanonica } from "@/lib/cidadePadrao";
import ParticularidadesField from "@/components/ParticularidadesField";
import { sortSellersByType } from "@/lib/sellerOrder";
import { safeParseWeekdays } from '@/lib/weekdayParser';
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient, useQuery } from "@/lib/queryClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { insertCustomerSchema, type InsertCustomer, type Customer, type User } from "@shared/schema";
import ContactPickerButton from "@/components/ContactPickerButton";
import { AJUDA_SEMANA_ATENDIMENTO } from "@shared/visitSchedule";
import { Search, Building2, User as UserIcon, MapPin, Phone, Mail, Calendar, Navigation, Target, Lock, Unlock, Clock, XCircle } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";

// Cronogramas de parcelamento prontos (dias de cada parcela) — mesmo conjunto do CustomerEditModal
const INSTALLMENT_PRESETS = ["7/14", "7/14/21", "14/21", "28/35", "21/28/35"];

interface CustomerModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer?: Customer | null;
  // Prefill ao abrir para NOVO cadastro (ex.: conversão de lead).
  initialData?: any;
  // Chamado após criar um cliente NOVO com sucesso (recebe o cliente criado).
  onCreated?: (created: any) => void;
}

interface CNPJData {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  endereco: string;
  cidade: string;
  estado: string;
  cep: string;
  telefone: string;
  email: string;
  situacao: string;
}

const weekdayOptions = [
  { value: 'Seg', label: 'Segunda-feira' },
  { value: 'Ter', label: 'Terça-feira' },
  { value: 'Qua', label: 'Quarta-feira' },
  { value: 'Qui', label: 'Quinta-feira' },
  { value: 'Sex', label: 'Sexta-feira' },
  { value: 'Sab', label: 'Sábado' },
  { value: 'Dom', label: 'Domingo' },
];

// Função para normalizar dias da semana de qualquer formato para o padrão abreviado
function normalizeWeekdays(weekdays: string | string[]): string[] {
  const weekdayMap: Record<string, string> = {
    // Formato abreviado (padrão) - minúsculo e maiúsculo, com e sem acento
    'seg': 'Seg', 'ter': 'Ter', 'qua': 'Qua', 'qui': 'Qui', 'sex': 'Sex', 'sab': 'Sab', 'dom': 'Dom',
    'SEG': 'Seg', 'TER': 'Ter', 'QUA': 'Qua', 'QUI': 'Qui', 'SEX': 'Sex', 'SAB': 'Sab', 'DOM': 'Dom',
    'sáb': 'Sab', 'SÁB': 'Sab', 'sáb.': 'Sab', 'SÁB.': 'Sab',
    // Formato completo português - minúsculo
    'segunda': 'Seg', 'terca': 'Ter', 'quarta': 'Qua', 'quinta': 'Qui', 'sexta': 'Sex', 'sabado': 'Sab', 'domingo': 'Dom',
    // Formato completo português - com acento
    'terça': 'Ter', 'sábado': 'Sab',
    // Formato completo português - maiúsculo
    'SEGUNDA': 'Seg', 'TERCA': 'Ter', 'TERÇA': 'Ter', 'QUARTA': 'Qua', 'QUINTA': 'Qui', 
    'SEXTA': 'Sex', 'SABADO': 'Sab', 'SÁBADO': 'Sab', 'DOMINGO': 'Dom',
    // Formato com "-feira" - minúsculo
    'segunda-feira': 'Seg', 'terca-feira': 'Ter', 'terça-feira': 'Ter',
    'quarta-feira': 'Qua', 'quinta-feira': 'Qui', 'sexta-feira': 'Sex',
    'sabado-feira': 'Sab', 'sábado-feira': 'Sab', 'domingo-feira': 'Dom',
    // Formato em inglês (legacy)
    'monday': 'Seg', 'tuesday': 'Ter', 'wednesday': 'Qua', 'thursday': 'Qui',
    'friday': 'Sex', 'saturday': 'Sab', 'sunday': 'Dom',
    'MONDAY': 'Seg', 'TUESDAY': 'Ter', 'WEDNESDAY': 'Qua', 'THURSDAY': 'Qui',
    'FRIDAY': 'Sex', 'SATURDAY': 'Sab', 'SUNDAY': 'Dom',
  };

  let weekdaysArray: string[] = [];
  
  // Se for string JSON, parsear
  if (typeof weekdays === 'string') {
    try {
      weekdaysArray = JSON.parse(weekdays);
    } catch {
      // ✅ FIX: Se não for JSON válido, split por vírgula/ponto-e-vírgula (dados legados)
      // Exemplo: "segunda,terca,quarta,quinta,sexta, Qua" → ["segunda","terca","quarta","quinta","sexta","Qua"]
      weekdaysArray = weekdays
        .split(/[,;\/]/)      // Split por vírgula, ponto-e-vírgula ou barra
        .map(d => d.trim())    // Remove espaços
        .filter(d => d);       // Remove strings vazias
    }
  } else {
    weekdaysArray = weekdays || [];
  }

  // Normalizar cada dia e remover duplicatas
  const normalized = weekdaysArray
    .map(day => {
      const normalized = weekdayMap[day.toLowerCase().trim()];
      return normalized || day; // Se não encontrar no mapa, retorna original
    })
    .filter(day => day); // Remove valores vazios
  
  // Remove duplicatas preservando ordem (usando Array.from para compatibilidade TS)
  return Array.from(new Set(normalized));
}

export default function CustomerModal({ isOpen, onClose, customer, initialData, onCreated }: CustomerModalProps) {
  const [cnpjLoading, setCnpjLoading] = useState(false);
  const [cnpjData, setCnpjData] = useState<CNPJData | null>(null);
  const [cnpjDuplicate, setCnpjDuplicate] = useState<{ id: string; nome: string; vendedor: string; isActive: boolean } | null>(null);
  const [reactivating, setReactivating] = useState(false);
  // Parcelamento: modo "Personalizado" ativo no seletor de cronograma
  const [installmentCustom, setInstallmentCustom] = useState(false);
  const [isCapturingLocation, setIsCapturingLocation] = useState(false);
  const [showInactivateDialog, setShowInactivateDialog] = useState(false);
  const [motivoInativacao, setMotivoInativacao] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  
  // Vendedores não podem alterar atendimento virtual
  const canManageVirtualService = user?.role !== 'vendedor';

  // Inativação é ação de gestor. Telemarketing e Vendedor editam o cadastro, mas NÃO inativam clientes.
  const canInactivateCustomer = (user?.role === 'admin'); // Inativar é exclusivo do Admin

  // 🏢 VISITA PRESENCIAL MENSAL (cliente virtual híbrido): o toggle é de gestor; o DIA fixo é do Admin.
  const canManagePresentialMonthly = ['admin', 'coordinator', 'administrative'].includes(user?.role || '');
  const isAdminUser = user?.role === 'admin';
  // dez/2026: telefone e responsável obrigatórios só para vendedor externo, interno (telemarketing) e motorista.
  const exigeContatoTelefone = ['vendedor', 'telemarketing', 'motorista'].includes(user?.role || '');
  const [pmEnabled, setPmEnabled] = useState<boolean>(false);
  const [pmWeekday, setPmWeekday] = useState<string>(''); // '' = automático pela região; 'Seg'..'Sex' = fixo

  // 🔓 Dias/Periodicidade/Semana de visita: liberados para TODOS os usuários (02/12/2026).
  const VISIT_ALTER_ADMINS = ['cinthiamarque90@gmail.com', 'flavio@bebahonest.com.br', 'flaviobaylao@gmail.com'];
  const canAlterVisitFields = VISIT_ALTER_ADMINS.includes((user?.email || '').toLowerCase().trim());
  const originalWeekdaysEmpty = !customer || normalizeWeekdays((customer as any)?.weekdays || '[]').length === 0;
  const originalPeriodicityEmpty = !customer || !((customer as any)?.visitPeriodicity);
  // Liberado para todos os usuários (a trava antiga era: admin permitido OU campo vazio na abertura).
  void canAlterVisitFields; void originalWeekdaysEmpty; void originalPeriodicityEmpty;
  const canManageWeekdays = true;
  const canManagePeriodicity = true;

  const { data: users } = useQuery({
    queryKey: ['/api/users'],
    retry: false,
  });

  const { data: instances } = useQuery({
    queryKey: ['/api/companies/public'],
    retry: false,
  });

  // 📜 Histórico de alterações (por campo) — mostra "Última alteração: <usuário> — <data>"
  // em cada box de entrega/recebimento. Fonte: /api/customers/:id/change-history (já existente).
  const { data: changeHistory = [] } = useQuery<any[]>({
    queryKey: ['customer-change-history', (customer as any)?.id],
    queryFn: async () => (customer as any)?.id ? await apiRequest('GET', `/api/customers/${(customer as any).id}/change-history`) : [],
    enabled: !!(customer as any)?.id,
    retry: false,
  });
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

  const form = useForm<InsertCustomer>({
    resolver: zodResolver(insertCustomerSchema),
    defaultValues: {
      customerType: 'pessoa_fisica',
      name: '',
      cpf: '',
      cnpj: '',
      stateRegistration: '',
      companyName: '',
      fantasyName: '',
      phone: '',
      contact: '',
      email: '',
      particularidades: '',
      address: '',
      city: '',
      state: '',
      zipCode: '',
      route: '',
      sellerId: '',
      weekdays: '[]',
      visitPeriodicity: 'semanal',
      semanaAtendimento: 'toda',
      icmsCsosn: '102',
      omieInstanceId: '',
      isSupplier: false,
      isColaborador: false,
      paymentMethod: undefined,
      boletoDays: null,
      collectionDiscount: null,
      paymentInstallments: null,
      installmentSchedule: null,
      isActive: true,
      latitude: '',
      longitude: '',
      coordinatesLocked: false,
      virtualService: false,
      isDistribuidor: false,
      serviceStartDate: undefined,
      exclusiveVehicle: false,
      vehicleTypes: [],
      receivingWeekdays: [],
      deliveryTimeSlots: [],
      deliverySaturdayTimeSlots: [],
    },
  });

  const [customerType, setCustomerType] = useState<'pessoa_fisica' | 'pessoa_juridica'>('pessoa_fisica');
  const coordinatesLocked = form.watch('coordinatesLocked');
  const weekdays = form.watch('weekdays');

  useEffect(() => {
    if (customer) {
      const type = (customer as any).customerType || 'pessoa_fisica';
      setCustomerType(type);
      setPmEnabled((customer as any).presentialMonthly === true);
      setPmWeekday((customer as any).presentialMonthlyWeekday ? String((customer as any).presentialMonthlyWeekday) : '');
      
      // Normalizar weekdays para o formato padrão abreviado
      const normalizedWeekdays = normalizeWeekdays(customer.weekdays || '[]');
      const weekdaysJson = JSON.stringify(normalizedWeekdays);
      
      // Normalizar receivingWeekdays (dias em que cliente aceita receber - configurado manualmente)
      const normalizedReceivingWeekdays = normalizeWeekdays((customer as any).receivingWeekdays || []);
      
      form.reset({
        customerType: type,
        name: customer.name || '',
        cpf: (customer as any).cpf || '',
        cnpj: (customer as any).cnpj || '',
        stateRegistration: (customer as any).stateRegistration || (customer as any).state_registration || '',
        companyName: (customer as any).companyName || '',
        fantasyName: (customer as any).fantasyName || '',
        phone: formatPhone(customer.phone || ''),
        contact: (customer as any).contact || '',
        email: customer.email || '',
        particularidades: (customer as any).particularidades || '',
        address: customer.address || '',
        city: (customer as any).city || '',
        state: (customer as any).state || '',
        zipCode: (customer as any).zipCode || '',
        route: customer.route || '',
        sellerId: customer.sellerId || '',
        weekdays: weekdaysJson,
        visitPeriodicity: (customer as any).visitPeriodicity || 'semanal',
        semanaAtendimento: (customer as any).semanaAtendimento || 'toda',
        icmsCsosn: (customer as any).icmsCsosn || '102',
        omieInstanceId: (customer as any).omieInstanceId || '',
        isSupplier: (customer as any).isSupplier || false,
        isColaborador: (customer as any).isColaborador || false,
        paymentMethod: (customer as any).paymentMethod || undefined,
        boletoDays: (customer as any).boletoDays ?? null,
        collectionDiscount: (customer as any).collectionDiscount ?? null,
        paymentInstallments: (customer as any).paymentInstallments ?? null,
        installmentSchedule: (customer as any).installmentSchedule || null,
        isActive: customer.isActive !== undefined ? customer.isActive : true,
        latitude: (customer as any).latitude || '',
        longitude: (customer as any).longitude || '',
        coordinatesLocked: (customer as any).coordinatesLocked || false,
        virtualService: (customer as any).virtualService || false,
        isDistribuidor: (customer as any).isDistribuidor || false,
        serviceStartDate: (customer as any).serviceStartDate || undefined,
        exclusiveVehicle: (customer as any).exclusiveVehicle || false,
        vehicleTypes: Array.isArray((customer as any).vehicleTypes) ? (customer as any).vehicleTypes : [],
        receivingWeekdays: normalizedReceivingWeekdays,
        deliveryTimeSlots: Array.isArray((customer as any).deliveryTimeSlots) ? (customer as any).deliveryTimeSlots : [],
        deliverySaturdayTimeSlots: Array.isArray((customer as any).deliverySaturdayTimeSlots) ? (customer as any).deliverySaturdayTimeSlots : [],
      });
    } else {
      setCustomerType('pessoa_fisica');
      setPmEnabled(false);
      setPmWeekday('');
      form.reset({
        customerType: 'pessoa_fisica',
        name: '',
        cpf: '',
        cnpj: '',
        stateRegistration: '',
        companyName: '',
        fantasyName: '',
        phone: '',
        contact: '',
        email: '',
        particularidades: '',
        address: '',
        city: '',
        state: '',
        zipCode: '',
        route: '',
        sellerId: '',
        weekdays: '[]',
        visitPeriodicity: 'semanal',
      semanaAtendimento: 'toda',
      icmsCsosn: '102',
      omieInstanceId: '',
      isSupplier: false,
      isColaborador: false,
      paymentMethod: undefined,
      boletoDays: null,
      collectionDiscount: null,
      paymentInstallments: null,
      installmentSchedule: null,
        isActive: true,
        latitude: '',
        longitude: '',
        coordinatesLocked: false,
        virtualService: false,
        isDistribuidor: false,
        serviceStartDate: undefined,
        exclusiveVehicle: false,
        vehicleTypes: [],
        receivingWeekdays: [],
        deliveryTimeSlots: [],
        deliverySaturdayTimeSlots: [],
      });
      // Prefill para NOVO cadastro (ex.: conversão de lead): preenche o que já sabemos.
      if (initialData) {
        const _t = initialData.customerType || 'pessoa_fisica';
        setCustomerType(_t);
        form.setValue('customerType', _t);
        if (initialData.name) form.setValue('name', initialData.name);
        if (initialData.phone) form.setValue('phone', initialData.phone);
        if (initialData.contact) form.setValue('contact' as any, initialData.contact);
        if (initialData.sellerId) form.setValue('sellerId', initialData.sellerId);
        if (initialData.address) form.setValue('address', initialData.address);
        if (initialData.latitude != null && initialData.latitude !== '') form.setValue('latitude', String(initialData.latitude));
        if (initialData.longitude != null && initialData.longitude !== '') form.setValue('longitude', String(initialData.longitude));
        // 🧾 Dados fiscais já conhecidos do lead (CNPJ da amostra / lupa da Receita): reaproveita no cadastro.
        if (initialData.cnpj) form.setValue('cnpj', String(initialData.cnpj));
        if (initialData.companyName) form.setValue('companyName', String(initialData.companyName));
        if (initialData.fantasyName) form.setValue('fantasyName', String(initialData.fantasyName));
        if (initialData.neighborhood) form.setValue('neighborhood' as any, String(initialData.neighborhood));
        if (initialData.city) form.setValue('city', String(initialData.city));
        if (initialData.state) form.setValue('state', String(initialData.state));
        if (initialData.zipCode) form.setValue('zipCode', String(initialData.zipCode));
        if (initialData.email) form.setValue('email', String(initialData.email));
        if (initialData.stateRegistration) form.setValue('stateRegistration' as any, String(initialData.stateRegistration));
      }
    }
  }, [customer, form, initialData]);

  const captureLocation = () => {
    setIsCapturingLocation(true);
    
    if (!navigator.geolocation) {
      toast({
        title: "Geolocalização não suportada",
        description: "Seu navegador não suporta geolocalização.",
        variant: "destructive",
      });
      setIsCapturingLocation(false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const latitude = position.coords.latitude.toString();
        const longitude = position.coords.longitude.toString();
        
        form.setValue('latitude', latitude);
        form.setValue('longitude', longitude);
        
        toast({
          title: "Localização capturada!",
          description: `Latitude: ${latitude}, Longitude: ${longitude}`,
        });
        setIsCapturingLocation(false);
      },
      (error) => {
        console.error('Erro ao capturar localização:', error);
        toast({
          title: "Erro ao capturar localização",
          description: "Não foi possível obter sua localização. Verifique as permissões do navegador.",
          variant: "destructive",
        });
        setIsCapturingLocation(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 0,
      }
    );
  };

  // Aceita coordenadas no formato do Google Maps (ponto decimal). Se o usuário colar
  // o par "lat, lon" (ex.: "-16.691345, -49.278349") em qualquer um dos campos,
  // separa automaticamente preenchendo latitude e longitude.
  const handleCoordInput = (raw: string, onChange: (value: string) => void) => {
    const pair = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (pair) {
      form.setValue('latitude', pair[1], { shouldDirty: true, shouldValidate: true });
      form.setValue('longitude', pair[2], { shouldDirty: true, shouldValidate: true });
    } else {
      onChange(raw);
    }
  };

  const openWaze = () => {
    const latitude = form.watch('latitude');
    const longitude = form.watch('longitude');
    
    if (!latitude || !longitude) {
      toast({
        title: "Localização não disponível",
        description: "É necessário capturar ou inserir a latitude e longitude primeiro.",
        variant: "destructive",
      });
      return;
    }
    
    const wazeUrl = `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
    window.open(wazeUrl, '_blank');
  };

  const searchCNPJ = async (cnpj: string) => {
    if (!cnpj || cnpj.replace(/\D/g, '').length !== 14) {
      toast({
        title: "Erro",
        description: "CNPJ deve conter 14 dígitos",
        variant: "destructive",
      });
      return;
    }

    setCnpjLoading(true);
    try {
      // ⚠️ Checagem de duplicidade — avisa se o CNPJ já está cadastrado no sistema
      try {
        const _dig = cnpj.replace(/\D/g, '');
        const _exclude = (customer as any)?.id ? `&excludeId=${encodeURIComponent((customer as any).id)}` : '';
        const dupResp = await fetch(`/api/customers/cnpj-lookup?cnpj=${encodeURIComponent(_dig)}${_exclude}`, { credentials: 'same-origin' });
        if (dupResp.ok) {
          const dup = await dupResp.json();
          if (dup?.exists && Array.isArray(dup.matches) && dup.matches.length) {
            const m = dup.matches[0];
            setCnpjDuplicate({ id: m.id, nome: m.nome, vendedor: m.vendedor, isActive: !!m.isActive });
          }
        }
      } catch { /* não bloqueia a busca da Receita */ }

      const response = await fetch('/api/receita/cnpj', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cnpj }),
        credentials: 'same-origin',
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Erro ao consultar CNPJ');
      }

      const data: CNPJData = await response.json();
      setCnpjData(data);

      // Preencher automaticamente os campos
      form.setValue('companyName', data.razaoSocial);
      form.setValue('fantasyName', data.nomeFantasia);
      form.setValue('name', data.nomeFantasia || data.razaoSocial);
      form.setValue('address', data.endereco);
      form.setValue('city', cidadeCanonica(data.cidade));
      form.setValue('state', data.estado);
      form.setValue('zipCode', data.cep);
      
      if (data.telefone) {
        form.setValue('phone', data.telefone);
      }
      if (data.email) {
        form.setValue('email', data.email);
      }

      // Inscrição Estadual — verificação gratuita na CNPJ.ws (igual ao 1.0):
      // preenche automaticamente a IE ativa do CNPJ, se o campo estiver vazio.
      let ieMsg = '';
      try {
        const ieResp = await fetch('/api/sintegra/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cnpj }),
          credentials: 'same-origin',
        });
        if (ieResp.ok) {
          const ieData = await ieResp.json();
          if (ieData.success && ieData.ie && !String(form.getValues('stateRegistration' as any) || '').trim()) {
            form.setValue('stateRegistration' as any, ieData.ie);
            ieMsg = ` IE ${ieData.ie} preenchida (SEFAZ).`;
          } else if (ieData.success && !ieData.ie) {
            ieMsg = ' CNPJ sem IE ativa (não contribuinte).';
          }
        }
      } catch { /* segue sem IE — o salvar ainda valida */ }

      toast({
        title: "Sucesso",
        description: `Dados do CNPJ carregados com sucesso!${ieMsg}`,
      });
    } catch (error) {
      toast({
        title: "Erro",
        description: error instanceof Error ? error.message : "Erro ao consultar CNPJ",
        variant: "destructive",
      });
    } finally {
      setCnpjLoading(false);
    }
  };

  const customerMutation = useMutation({
    mutationFn: async (data: InsertCustomer) => {
      const method = customer ? 'PUT' : 'POST';
      const url = customer ? `/api/customers/${customer.id}` : '/api/customers';
      return await apiRequest(method, url, data);
    },
    onSuccess: (response: any) => {
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      
      // Mensagem principal de sucesso
      let description = customer ? "Cliente atualizado com sucesso!" : "Cliente criado com sucesso!";
      
      // Adicionar informações sobre o Sales Card (se disponíveis)
      const messages: string[] = [];
      if (response._salesCardMessage) {
        messages.push(response._salesCardMessage);
      }
      
      if (messages.length > 0) {
        description += "\n\n" + messages.join("\n");
      }
      
      toast({
        title: "Sucesso",
        description,
      });
      // Novo cliente criado a partir de um lead: avisa quem abriu (para marcar o lead convertido).
      if (!customer && onCreated) { try { onCreated(response); } catch (_e) {} }
      onClose();
    },
    onError: (error: any) => {
      // CPF/CNPJ de cadastro que JÁ EXISTE (409): abre o mesmo diálogo da lupa de CNPJ, que
      // mostra o cadastro e oferece "Reativar cliente" quando ele está inativo/fora da lista.
      const ex = error?.existingCustomer;
      if (!customer && error?.status === 409 && ex?.id) {
        setCnpjDuplicate({
          id: ex.id, nome: ex.name || '-', vendedor: ex.seller || '-',
          isActive: ex.isActive !== false && ex.naLista !== false,
          doc: ex.cnpj ? 'CNPJ' : 'CPF',
        } as any);
        return;
      }
      toast({
        title: "Erro",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const inactivateCustomerMutation = useMutation({
    mutationFn: async () => {
      if (!customer) throw new Error("Cliente não encontrado");
      // Inativação INTEGRA 2.0: marca isActive=false e remove de Clientes Ativos,
      // mantendo o cliente visível na Gestão com o selo "Inativo" (não some do sistema).
      // O MOTIVO (obrigatório, mín. 5 car.) vai para status_reason e aparece na coluna Motivo.
      return await apiRequest('POST', `/api/customers/bulk-inactivate`, { ids: [customer.id], motivo: motivoInativacao.trim() });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/active-customers'] });
      toast({
        title: "Cliente inativado",
        description: "Cliente inativado. Continua na Gestão de Clientes com o selo Inativo e não aparece mais nas rotas de visitas.",
      });
      setShowInactivateDialog(false);
      setMotivoInativacao("");
      onClose();
    },
    onError: (error) => {
      toast({
        title: "Erro",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleInactivate = () => {
    if (motivoInativacao.trim().length < 5) {
      toast({ title: "Motivo obrigatório", description: "Informe ao menos 5 caracteres.", variant: "destructive" });
      return;
    }
    inactivateCustomerMutation.mutate();
  };

  useEffect(() => {
    const s = String((customer as any)?.installmentSchedule || '');
    setInstallmentCustom(!!s && !INSTALLMENT_PRESETS.includes(s));
  }, [customer]);

  const onSubmit = async (data: InsertCustomer) => {
    // 📞 Telefone no padrão (nov/2026): preenchimento/formato inválido não é salvo.
    if (String((data as any).phone || '').replace(/\D/g, '')) {
      const at = analisarTelefoneBR((data as any).phone);
      if (!at.valido) {
        form.setError('phone' as any, { type: 'manual', message: 'Telefone inválido' });
        toast({ title: 'Telefone inválido', description: 'Telefone inválido. Use celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX — números de preenchimento como 99999-9999 não são aceitos.', variant: 'destructive' });
        return;
      }
      if (at.situacao === 'corrigir') (data as any).phone = at.novo;
    }
    // 📞 Telefone obrigatório só para vendedor/telemarketing/motorista (dez/2026).
    if (exigeContatoTelefone && !String((data as any).phone || '').replace(/\D/g, '')) {
      form.setError('phone' as any, { type: 'manual', message: 'Informe o telefone do comprador' });
      toast({ title: 'Telefone obrigatório', description: 'Informe o telefone do comprador.', variant: 'destructive' });
      return;
    }
    // 👤 RESPONSÁVEL pelo telefone: obrigatório (nov/2026) — dez/2026: só para vendedor/telemarketing/motorista.
    {
      const resp = String((data as any).contact || '').replace(/\s+/g, ' ').trim();
      if (exigeContatoTelefone && (resp.length < 2 || !/[A-Za-zÀ-ÿ]/.test(resp))) {
        form.setError('contact' as any, { type: 'manual', message: 'Informe o nome do responsável pelo telefone' });
        toast({ title: 'Responsável obrigatório', description: 'Informe o nome do responsável pelo telefone (ao lado do telefone).', variant: 'destructive' });
        return;
      }
      (data as any).contact = resp;
    }
    // Cronograma de parcelas: normaliza ("28 / 35" -> "28/35") e deriva o nº de parcelas
    {
      const n = String((data as any).installmentSchedule || '').split(/[^0-9]+/).filter(Boolean).map((x: string) => parseInt(x, 10)).filter((x: number) => x > 0 && x <= 3650);
      (data as any).installmentSchedule = n.length ? n.join('/') : null;
      if (n.length) (data as any).paymentInstallments = n.length;
    }
    // IE obrigatória no cadastro de NOVO cliente PJ (igual ao 1.0): antes de
    // salvar sem IE, tenta a verificação gratuita (CNPJ.ws/SEFAZ); se o CNPJ
    // tem IE ativa, preenche e segue; se não achar, bloqueia e pede IE ou
    // "ISENTO" explícito. Edição de cliente existente não é bloqueada.
    const cnpjDigits = String((data as any).cnpj || '').replace(/\D/g, '');
    const ieAtual = String((data as any).stateRegistration || '').trim();
    if (!customer && cnpjDigits.length === 14 && !ieAtual) {
      try {
        const resp = await fetch('/api/sintegra/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cnpj: cnpjDigits }),
          credentials: 'same-origin',
        });
        const j = resp.ok ? await resp.json() : null;
        if (j && j.success && j.ie) {
          form.setValue('stateRegistration' as any, j.ie);
          (data as any).stateRegistration = j.ie;
          toast({ title: 'Inscrição Estadual encontrada', description: `IE ${j.ie} preenchida automaticamente (SEFAZ/CNPJ.ws).` });
        } else {
          toast({
            title: 'Inscrição Estadual obrigatória',
            description: 'Não encontrei IE ativa para este CNPJ (SEFAZ/CNPJ.ws). Preencha a Inscrição Estadual ou digite ISENTO para salvar.',
            variant: 'destructive',
          });
          return;
        }
      } catch {
        toast({
          title: 'Inscrição Estadual obrigatória',
          description: 'Não foi possível verificar a IE agora. Preencha a Inscrição Estadual ou digite ISENTO para salvar.',
          variant: 'destructive',
        });
        return;
      }
    }
    // 🏢 VISITA PRESENCIAL MENSAL — campos fora do schema, injetados no payload só na EDIÇÃO
    // e apenas por quem tem permissão (o backend também valida). Evita 403 em perfis sem acesso.
    if (customer && canManagePresentialMonthly) {
      (data as any).presentialMonthly = pmEnabled;
      if (isAdminUser) (data as any).presentialMonthlyWeekday = pmWeekday || null;
    }
    customerMutation.mutate(data);
  };

  const handleWeekdayToggle = (weekday: string) => {
    const currentWeekdays = JSON.parse(weekdays || '[]');
    
    if (currentWeekdays.includes(weekday)) {
      // Remove o dia se já estiver selecionado
      const newWeekdays = currentWeekdays.filter((w: string) => w !== weekday);
      form.setValue('weekdays', JSON.stringify(newWeekdays));
    } else {
      // Adiciona o dia - permite múltiplos dias
      const newWeekdays = [...currentWeekdays, weekday];
      form.setValue('weekdays', JSON.stringify(newWeekdays));
    }
  };

  const formatCPF = (value: string) => {
    const cpf = value.replace(/\D/g, '');
    if (cpf.length <= 3) return cpf;
    if (cpf.length <= 6) return cpf.replace(/(\d{3})(\d{0,3})/, '$1.$2');
    if (cpf.length <= 9) return cpf.replace(/(\d{3})(\d{3})(\d{0,3})/, '$1.$2.$3');
    return cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{0,2})/, '$1.$2.$3-$4');
  };

  const formatCNPJ = (value: string) => {
    const cnpj = value.replace(/\D/g, '');
    if (cnpj.length <= 2) return cnpj;
    if (cnpj.length <= 5) return cnpj.replace(/(\d{2})(\d{0,3})/, '$1.$2');
    if (cnpj.length <= 8) return cnpj.replace(/(\d{2})(\d{3})(\d{0,3})/, '$1.$2.$3');
    if (cnpj.length <= 12) return cnpj.replace(/(\d{2})(\d{3})(\d{3})(\d{0,4})/, '$1.$2.$3/$4');
    return cnpj.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{0,2})/, '$1.$2.$3/$4-$5');
  };

  const formatPhone = (value: string) => {
    // Apenas UM número (fixo ≤10 díg. ou celular 11 díg.); descarta barra e 2º número.
    const phone = value.replace(/\D/g, '').slice(0, 11);
    if (phone.length <= 10) {
      return phone.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
    }
    return phone.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  };

  const reactivateExisting = async () => {
    if (!cnpjDuplicate?.id) return;
    setReactivating(true);
    try {
      const r = await fetch('/api/customers/bulk-reactivate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ids: [cnpjDuplicate.id] }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.message || 'Falha ao reativar');
      }
      // Garante que volta para a lista de Clientes Ativos
      try {
        await fetch(`/api/active-customers/add/${encodeURIComponent(cnpjDuplicate.id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({}),
        });
      } catch { /* best-effort */ }
      toast({ title: 'Cliente reativado', description: `"${cnpjDuplicate.nome}" foi reativado e voltou para Clientes Ativos.` });
      const nome = cnpjDuplicate.nome;
      setCnpjDuplicate(null);
      try { queryClient.invalidateQueries(['/api/customers']); } catch {}
      try { queryClient.invalidateQueries(['/api/active-customers']); } catch {}
      onClose();
    } catch (e: any) {
      toast({ title: 'Erro', description: e?.message || 'Não foi possível reativar', variant: 'destructive' });
    } finally {
      setReactivating(false);
    }
  };

  return (
    <>
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            <UserIcon className="h-5 w-5 text-honest-blue" />
            <span>{customer ? 'Editar Cliente' : 'Novo Cliente'}</span>
          </DialogTitle>
        </DialogHeader>

        {(customer as any)?.isSupplier && (
          <div className="rounded-md border border-orange-300 bg-orange-50 text-orange-900 px-3 py-2 text-sm flex items-start gap-2">
            <span className="font-bold">Fornecedor:</span>
            <span>
              Este cadastro é de um <strong>Fornecedor</strong> e deve ser gerenciado no módulo{" "}
              <a href="/fornecedores" className="underline font-medium text-orange-800 hover:text-orange-900">Fornecedores</a>.
              Evite usá-lo como cliente (rota, dia de visita, periodicidade).
            </span>
          </div>
        )}

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            {/* Tipo de Cliente */}
            <Card>
              <CardContent className="pt-6">
                <FormField
                  control={form.control}
                  name="customerType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tipo de Cliente</FormLabel>
                      <Select 
                        onValueChange={(value: 'pessoa_fisica' | 'pessoa_juridica') => {
                          field.onChange(value);
                          setCustomerType(value);
                          // Limpar campos específicos quando muda o tipo
                          if (value === 'pessoa_fisica') {
                            form.setValue('cnpj', '', { shouldValidate: false });
                            form.setValue('companyName', '', { shouldValidate: false });
                            form.setValue('fantasyName', '', { shouldValidate: false });
                          } else {
                            form.setValue('cpf', '', { shouldValidate: false });
                          }
                        }}
                        value={field.value}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Selecione o tipo" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="pessoa_fisica">
                            <div className="flex items-center space-x-2">
                              <UserIcon className="h-4 w-4" />
                              <span>Pessoa Física</span>
                            </div>
                          </SelectItem>
                          <SelectItem value="pessoa_juridica">
                            <div className="flex items-center space-x-2">
                              <Building2 className="h-4 w-4" />
                              <span>Pessoa Jurídica</span>
                            </div>
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            {/* Documentos */}
            <Card>
              <CardContent className="pt-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="cpf"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>CPF</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="input-cpf"
                            placeholder="000.000.000-00"
                            maxLength={14}
                            value={field.value || ''}
                            disabled={!!form.watch('cnpj')}
                            onChange={(e) => {
                              let value = e.target.value.replace(/\D/g, '');
                              let formatted = '';
                              if (value.length <= 3) formatted = value;
                              else if (value.length <= 6) formatted = value.replace(/(\d{3})(\d{0,3})/, '$1.$2');
                              else if (value.length <= 9) formatted = value.replace(/(\d{3})(\d{3})(\d{0,3})/, '$1.$2.$3');
                              else formatted = value.replace(/(\d{3})(\d{3})(\d{3})(\d{0,2})/, '$1.$2.$3-$4');
                              field.onChange(formatted);
                              if (formatted) {
                                form.setValue('cnpj', '');
                                form.setValue('customerType', 'pessoa_fisica');
                                setCustomerType('pessoa_fisica');
                              }
                            }}
                            onBlur={field.onBlur}
                            name={field.name}
                            ref={field.ref}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="cnpj"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>CNPJ</FormLabel>
                        <div className="flex space-x-2">
                          <FormControl>
                            <Input
                              data-testid="input-cnpj"
                              placeholder="00.000.000/0000-00"
                              maxLength={18}
                              value={field.value || ''}
                              disabled={!!form.watch('cpf')}
                              onChange={(e) => {
                                let value = e.target.value.replace(/\D/g, '');
                                let formatted = '';
                                if (value.length <= 2) formatted = value;
                                else if (value.length <= 5) formatted = value.replace(/(\d{2})(\d{0,3})/, '$1.$2');
                                else if (value.length <= 8) formatted = value.replace(/(\d{2})(\d{3})(\d{0,3})/, '$1.$2.$3');
                                else if (value.length <= 12) formatted = value.replace(/(\d{2})(\d{3})(\d{3})(\d{0,4})/, '$1.$2.$3/$4');
                                else formatted = value.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{0,2})/, '$1.$2.$3/$4-$5');
                                field.onChange(formatted);
                                if (formatted) {
                                  form.setValue('cpf', '');
                                  form.setValue('customerType', 'pessoa_juridica');
                                  setCustomerType('pessoa_juridica');
                                }
                              }}
                              onBlur={field.onBlur}
                              name={field.name}
                              ref={field.ref}
                            />
                          </FormControl>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => searchCNPJ(field.value || '')}
                            disabled={cnpjLoading || !field.value}
                            className="px-3"
                          >
                            {cnpjLoading ? (
                              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-honest-blue"></div>
                            ) : (
                              <Search className="h-4 w-4" />
                            )}
                          </Button>
                        </div>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name={"stateRegistration" as any}
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Inscrição Estadual</FormLabel>
                        <FormControl>
                          <Input
                            data-testid="input-state-registration"
                            placeholder="IE (ou ISENTO)"
                            value={(field.value as any) || ''}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            name={field.name}
                            ref={field.ref}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {cnpjData && (
                  <div className="mt-4">
                    <Card className="bg-green-50 border-green-200">
                      <CardContent className="pt-4">
                        <div className="flex items-center justify-between mb-2">
                          <Badge variant="secondary" className="bg-green-100 text-green-800">
                            Dados da Receita Federal
                          </Badge>
                          <Badge 
                            variant={cnpjData.situacao === 'ATIVA' ? 'default' : 'destructive'}
                            className={cnpjData.situacao === 'ATIVA' ? 'bg-green-600' : ''}
                          >
                            {cnpjData.situacao}
                          </Badge>
                        </div>
                        <div className="text-sm text-green-700">
                          <p><strong>Razão Social:</strong> {cnpjData.razaoSocial}</p>
                          {cnpjData.nomeFantasia && (
                            <p><strong>Nome Fantasia:</strong> {cnpjData.nomeFantasia}</p>
                          )}
                          <p><strong>Endereço:</strong> {cnpjData.endereco}</p>
                          <p><strong>Cidade:</strong> {cnpjData.cidade} - {cnpjData.estado}</p>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Dados Básicos */}
            <Card>
              <CardContent className="pt-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          {customerType === 'pessoa_juridica' ? 'Nome Fantasia / Razão Social *' : 'Nome Completo *'}
                        </FormLabel>
                        <FormControl>
                          <Input {...field} placeholder="Digite o nome" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {customerType === 'pessoa_juridica' && (
                    <>
                      <FormField
                        control={form.control}
                        name="companyName"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Razão Social</FormLabel>
                            <FormControl>
                              <Input {...field} value={field.value || ''} placeholder="Razão social da empresa" />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="fantasyName"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Nome Fantasia</FormLabel>
                            <FormControl>
                              <Input {...field} value={field.value || ''} placeholder="Nome fantasia da empresa" />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="phone"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="flex items-center space-x-1">
                            <Phone className="h-4 w-4" />
                            <span>Telefone do Comprador{exigeContatoTelefone ? ' *' : ''}</span>
                          </FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              placeholder="(11) 99999-9999"
                              maxLength={15}
                              onChange={(e) => {
                                const formatted = formatPhone(e.target.value);
                                field.onChange(formatted);
                              }}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={'contact' as any}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="flex items-center space-x-1">
                            <UserIcon className="h-4 w-4" />
                            <span>Responsável (comprador){exigeContatoTelefone ? ' *' : ''}</span>
                          </FormLabel>
                          <FormControl>
                            <Input {...field} value={(field.value as any) || ''} placeholder="Nome de quem atende neste telefone" maxLength={120} data-testid="input-customer-contact" />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="-mt-2">
                    <ContactPickerButton onPick={({ nome, telefone }) => {
                      if (telefone) form.setValue('phone', formatPhone(telefone), { shouldDirty: true });
                      if (nome) form.setValue('contact' as any, nome, { shouldDirty: true });
                    }} />
                  </div>

                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <Mail className="h-4 w-4" />
                          <span>E-mail</span>
                        </FormLabel>
                        <FormControl>
                          <Input {...field} value={field.value || ''} type="email" placeholder="email@exemplo.com" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Endereço */}
            <Card>
              <CardContent className="pt-6">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  <FormField
                    control={form.control}
                    name="address"
                    render={({ field }) => (
                      <FormItem className="md:col-span-2">
                        <FormLabel className="flex items-center space-x-1">
                          <MapPin className="h-4 w-4" />
                          <span>Endereço *</span>
                        </FormLabel>
                        <FormControl>
                          <Textarea {...field} placeholder="Rua, número, complemento" rows={2} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="zipCode"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>CEP</FormLabel>
                        <FormControl>
                          <Input {...field} value={field.value || ''} placeholder="00000-000" maxLength={9} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="city"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Cidade</FormLabel>
                        <FormControl>
                          <CidadePicker
                            value={field.value || ''}
                            onChange={(c) => {
                              field.onChange(c);
                              // Estado segue a cidade da base GO/DF (Brasília = DF; demais = GO).
                              form.setValue('state', c === 'Brasília' ? 'DF' : 'GO');
                            }}
                            testId="input-customer-city"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="state"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Estado</FormLabel>
                        <FormControl>
                          <Input {...field} value={field.value || ''} placeholder="UF" maxLength={2} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Geolocalização */}
            <Card>
              <CardContent className="pt-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <h3 className="text-lg font-medium">Localização GPS</h3>
                      {coordinatesLocked && (
                        <Badge variant="secondary" className="bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200">
                          <Lock className="h-3 w-3 mr-1" />
                          Travado
                        </Badge>
                      )}
                    </div>
                    <div className="flex space-x-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={captureLocation}
                        disabled={isCapturingLocation || coordinatesLocked}
                        className="text-blue-600 hover:text-blue-700 disabled:opacity-50"
                        data-testid="button-capture-location"
                      >
                        {isCapturingLocation ? (
                          <>
                            <div className="animate-spin h-4 w-4 border-2 border-blue-600 border-t-transparent rounded-full mr-2" />
                            Capturando...
                          </>
                        ) : (
                          <>
                            <Target className="h-4 w-4 mr-2" />
                            Capturar Local
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={openWaze}
                        className="text-blue-600 hover:text-blue-700"
                        data-testid="button-open-waze"
                      >
                        <Navigation className="h-4 w-4 mr-2" />
                        Google Maps
                      </Button>
                      <Button
                        type="button"
                        variant={coordinatesLocked ? "destructive" : "default"}
                        size="sm"
                        onClick={() => {
                          const newValue = !coordinatesLocked;
                          form.setValue('coordinatesLocked', newValue);
                        }}
                        data-testid="button-toggle-coordinates-lock"
                      >
                        {coordinatesLocked ? (
                          <>
                            <Unlock className="h-4 w-4 mr-2" />
                            Destravar
                          </>
                        ) : (
                          <>
                            <Lock className="h-4 w-4 mr-2" />
                            Travar
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                  
                  {latitudeEmGrade(form.watch('latitude' as any)) && (
                    <p className="text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1 mb-2" data-testid="aviso-coordenada-aproximada">
                      ⚠️ Coordenada aproximada (ponto do bairro, não do endereço). Ela atrapalha a divisão das rotas por região — confira endereço e CEP e corrija a localização.
                    </p>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="latitude"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Latitude</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              value={field.value || ''}
                              onChange={(e) => handleCoordInput(e.target.value, field.onChange)}
                              placeholder="-16.691345 (ou cole -16.691345, -49.278349)"
                              type="text"
                              inputMode="decimal"
                              disabled={coordinatesLocked}
                              className={coordinatesLocked ? "opacity-50 cursor-not-allowed" : ""}
                              data-testid="input-latitude"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="longitude"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Longitude</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              value={field.value || ''}
                              onChange={(e) => handleCoordInput(e.target.value, field.onChange)}
                              placeholder="-49.278349 (ou cole -16.691345, -49.278349)"
                              type="text"
                              inputMode="decimal"
                              disabled={coordinatesLocked}
                              className={coordinatesLocked ? "opacity-50 cursor-not-allowed" : ""}
                              data-testid="input-longitude"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Configurações de Venda */}
            <Card>
              <CardContent className="pt-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="route"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Rota *</FormLabel>
                        <FormControl>
                          <Input {...field} value={field.value || ''} placeholder="Ex: Centro, Zona Norte" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="sellerId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Vendedor Responsável *</FormLabel>
                        <Select onValueChange={field.onChange} defaultValue={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Selecione um vendedor" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {Array.isArray(users) && sortSellersByType(users.filter((user: User) => user.isActive && (user.role === 'vendedor' || user.role === 'telemarketing'))).map((user: User) => (
                              <SelectItem key={user.id} value={user.id}>
                                {user.firstName} {user.lastName} {user.route && `(${user.route})`}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="weekdays"
                    render={({ field }) => {
                      // Usar field.value em vez de form.watch para garantir sincronização
                      const currentWeekdays = field.value || '[]';
                      return (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <Calendar className="h-4 w-4" />
                          <span>Dias de Visita (selecione um ou mais)</span>
                        </FormLabel>
                        <FormDescription className="text-xs">
                          {canManageWeekdays
                            ? "Selecione os dias da semana em que o cliente pode receber visitas. Você pode selecionar múltiplos dias."
                            : "Já definido. Apenas Cinthia e Flávio podem alterar os dias de visita."}
                        </FormDescription>
                        <div className="flex flex-wrap gap-2 mt-2">
                          {weekdayOptions.map((option) => {
                            let parsedWeekdays: string[] = [];
                            try {
                              parsedWeekdays = JSON.parse(currentWeekdays);
                            } catch (e) {
                              console.error('Erro ao parsear weekdays:', currentWeekdays, e);
                            }
                            const isSelected = parsedWeekdays.includes(option.value);
                            
                            return (
                              <Button
                                key={option.value}
                                type="button"
                                variant={isSelected ? "default" : "outline"}
                                size="sm"
                                onClick={() => handleWeekdayToggle(option.value)}
                                disabled={!canManageWeekdays}
                                className={isSelected ? "bg-blue-600 hover:bg-blue-700 text-white" : ""}
                                data-testid={`button-weekday-${option.value}`}
                              >
                                {option.label}
                              </Button>
                            );
                          })}
                        </div>
                        <FormMessage />
                      </FormItem>
                      )
                    }}
                  />
                </div>

                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="visitPeriodicity"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <Clock className="h-4 w-4" />
                          <span>Periodicidade de Visita</span>
                        </FormLabel>
                        <Select 
                          value={field.value}
                          onValueChange={field.onChange}
                          disabled={!canManagePeriodicity}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="select-visit-periodicity">
                              <SelectValue placeholder="Selecione a periodicidade" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="semanal">Semanal</SelectItem>
                            <SelectItem value="quinzenal">Quinzenal</SelectItem>
                            <SelectItem value="mensal">Mensal</SelectItem>
                            <SelectItem value="bimestral">Bimestral</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormDescription className="text-xs">
                          {canManagePeriodicity
                            ? "Defina com que frequência o cliente deve ser visitado"
                            : "Já definido. Apenas Cinthia e Flávio podem alterar a periodicidade."}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* 📅 SEMANA DO MÊS: segundo eixo da rota, junto com o dia da semana. */}
                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="semanaAtendimento"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <Clock className="h-4 w-4" />
                          <span>Semana do mês
                            <span title={AJUDA_SEMANA_ATENDIMENTO} aria-label="O que cada opção faz" className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full border border-current opacity-60 cursor-help align-middle">i</span>
                          </span>
                        </FormLabel>
                        <Select
                          value={field.value || 'toda'}
                          onValueChange={field.onChange}
                          disabled={!canManagePeriodicity && !!field.value && field.value !== 'toda'}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="select-semana-atendimento">
                              <SelectValue placeholder="Selecione a semana" />
                            </SelectTrigger>
                          </FormControl>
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
                        <FormDescription className="text-xs">
                          Em qual semana do mês este cliente é atendido, dentro do dia escolhido acima. A semana é
                          contada pela segunda-feira. “Toda semana” mantém o comportamento de sempre.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="omieInstanceId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <span>Instância (Empresa Emissora)</span>
                        </FormLabel>
                        <Select value={field.value || '__none__'} onValueChange={(v) => field.onChange(v === '__none__' ? null : v)}>
                          <FormControl>
                            <SelectTrigger data-testid="select-empresa">
                              <SelectValue placeholder="Selecione a empresa/instância" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="__none__">Não definida</SelectItem>
                            {Array.isArray(instances) && (instances as any[]).filter((i: any) => i.isActive !== false).map((i: any) => (
                              <SelectItem key={i.id} value={i.id}>{i.displayName || i.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormDescription className="text-xs">
                          Empresa/CNPJ emissor de NF-e e cobranca para este cliente (GYN, BSB, IND, SERV).
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="icmsCsosn"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <span>CSOSN (NF-e / Simples Nacional)</span>
                        </FormLabel>
                        <Select
                          value={field.value || '102'}
                          onValueChange={field.onChange}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="select-icms-csosn">
                              <SelectValue placeholder="Selecione o CSOSN" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="102">102 - Sem permissão de crédito (padrão)</SelectItem>
                            <SelectItem value="101">101 - Com permissão de crédito de ICMS</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormDescription className="text-xs">
                          Código de ICMS na emissão de NF-e para este cliente (aplica-se às instâncias da Indústria/Simples). Padrão 102.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Data de Início do Fornecimento */}
                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="serviceStartDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center space-x-1">
                          <Calendar className="h-4 w-4" />
                          <span>Data de Início do Fornecimento</span>
                        </FormLabel>
                        <FormControl>
                          <Input 
                            {...field} 
                            type="date"
                            value={field.value ? new Date(field.value).toISOString().split('T')[0] : ''}
                            onChange={(e) => field.onChange(e.target.value ? new Date(e.target.value) : null)}
                            data-testid="input-service-start-date"
                          />
                        </FormControl>
                        <FormDescription>
                          Data a partir da qual as visitas serão iniciadas
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Atendimento Virtual - apenas para admin/coordinator/administrative */}
                {canManageVirtualService && (
                  <div className="mt-4">
                    <FormField
                      control={form.control}
                      name="virtualService"
                      render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                          <div className="space-y-0.5">
                            <FormLabel className="text-base flex items-center space-x-2">
                              <i className="fas fa-laptop text-blue-600"></i>
                              <span>Atendimento Virtual</span>
                            </FormLabel>
                            <FormDescription>
                              Cliente que receberá atendimento apenas de forma virtual/remota.
                              Não será incluído no cálculo de metas de atendimento presencial.
                            </FormDescription>
                          </div>
                          <FormControl>
                            <div className="flex items-center space-x-2">
                              <input
                                type="checkbox"
                                checked={field.value}
                                onChange={field.onChange}
                                className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                                data-testid="checkbox-virtual-service"
                              />
                            </div>
                          </FormControl>
                        </FormItem>
                      )}
                    />

                    {/* (19/nov/2026) Distribuidor: compra pela tabela "Preços Amorix" e revende. So' admin. */}
                    {user?.role === 'admin' && (
                      <FormField
                        control={form.control}
                        name={"isDistribuidor" as any}
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4 mt-4">
                            <div className="space-y-0.5">
                              <FormLabel className="text-base flex items-center space-x-2">
                                <i className="fas fa-truck-fast text-indigo-600"></i>
                                <span>Distribuidor</span>
                              </FormLabel>
                              <FormDescription>
                                Cliente que compra para revender (ex.: Amorix). Os pedidos dele usam a coluna
                                "Preços Amorix" de Preços de Venda. Vincule também um vendedor do tipo Distribuidor.
                              </FormDescription>
                            </div>
                            <FormControl>
                              <div className="flex items-center space-x-2">
                                <input
                                  type="checkbox"
                                  checked={!!field.value}
                                  onChange={field.onChange}
                                  className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                                  data-testid="checkbox-distribuidor"
                                />
                              </div>
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                )}

                {/* Visita Presencial por Ciclo — cliente virtual de vendedor externo */}
                {canManagePresentialMonthly && (
                  <div className="mt-4">
                    <div className="rounded-lg border p-4 space-y-3">
                      <div className="flex flex-row items-center justify-between">
                        <div className="space-y-0.5">
                          <div className="text-base flex items-center space-x-2 font-medium">
                            <i className="fas fa-store text-emerald-600"></i>
                            <span>Visita presencial do ciclo obrigatória</span>
                          </div>
                          <p className="text-sm text-muted-foreground">
                            Cliente virtual que recebe visita <strong>presencial</strong> dentro da própria rota:
                            semanal, 1 vez por mês; quinzenal, 1 vez a cada 2 meses; mensal, 1 mês virtual e o
                            seguinte presencial (contando da última visita presencial feita). Na Rota do Dia ela aparece com o selo "Virtual – Ciclo presencial".
                            Sem check-in, o cliente passa a presencial em toda a periodicidade e volta a virtual na
                            próxima visita com check-in.
                          </p>
                        </div>
                        <div className="flex items-center space-x-2">
                          <input
                            type="checkbox"
                            checked={pmEnabled}
                            onChange={(e) => setPmEnabled(e.target.checked)}
                            className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                            data-testid="checkbox-presential-monthly"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Fornecedor - não entra em rota/agenda de visitas */}
                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="isSupplier"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                        <div className="space-y-0.5">
                          <FormLabel className="text-base flex items-center space-x-2">
                            <i className="fas fa-truck text-amber-600"></i>
                            <span>Fornecedor</span>
                          </FormLabel>
                          <FormDescription>
                            Marque se este cadastro é um FORNECEDOR (não é cliente).
                            Fornecedores permanecem no cadastro, mas NÃO entram em rota nem em agenda de visitas.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <div className="flex items-center space-x-2">
                            <input
                              type="checkbox"
                              checked={field.value}
                              onChange={field.onChange}
                              className="rounded border-gray-300 text-amber-600 focus:ring-amber-600"
                              data-testid="checkbox-is-supplier"
                            />
                          </div>
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>

                {/* Colaborador - não entra em rota/agenda de visitas, mas fica em Clientes Ativos */}
                <div className="mt-4">
                  <FormField
                    control={form.control}
                    name="isColaborador"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                        <div className="space-y-0.5">
                          <FormLabel className="text-base flex items-center space-x-2">
                            <i className="fas fa-user-tie text-slate-500"></i>
                            <span>Colaborador</span>
                          </FormLabel>
                          <FormDescription>
                            Marque se este cadastro é um COLABORADOR (não é cliente).
                            Colaboradores permanecem no cadastro e continuam em Clientes Ativos com a tag "colaborador",
                            mas NÃO entram em rota nem em agenda de visitas.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <div className="flex items-center space-x-2">
                            <input
                              type="checkbox"
                              checked={field.value}
                              onChange={field.onChange}
                              className="rounded border-gray-300 text-slate-600 focus:ring-slate-600"
                              data-testid="checkbox-is-colaborador"
                            />
                          </div>
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Particularidades do cliente (texto livre + ditado por voz) */}
            <Card>
              <CardContent className="pt-6">
                <FormField
                  control={form.control}
                  name={"particularidades" as any}
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <ParticularidadesField value={(field.value as any) || ""} onChange={field.onChange} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            {/* Configurações de Recebimento */}
            <Card>
              <CardContent className="pt-6">
                <h3 className="font-semibold text-lg mb-4">Configurações de Recebimento</h3>
            {/* ⏱️ Tempo de entrega MEDIDO (cronômetro do entregador: Iniciar Entrega → comprovante) */}
            {(customer as any)?.entregasCronometradas > 0 && (customer as any)?.entregaTempoMedioSeg != null && (
              <div className="border border-sky-200 bg-sky-50 p-4 rounded-lg space-y-1" data-testid="bloco-tempo-entrega">
                <div className="text-sm font-medium text-sky-900 flex items-center gap-2">
                  <i className="fas fa-stopwatch text-sky-700"></i>
                  Tempo de entrega (medido nas entregas)
                </div>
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
              onUsarSemana={(slots) => form.setValue('deliveryTimeSlots' as any, slots as any, { shouldDirty: true })}
              onUsarSabado={(slots) => form.setValue('deliverySaturdayTimeSlots' as any, slots as any, { shouldDirty: true })}
            />


                {/* Dados de Pagamento Padrão (condição de pagamento do cliente) */}
                <div className="space-y-3 border border-emerald-200 bg-emerald-50 p-4 rounded-lg mb-4">
                  <FormLabel className="text-sm font-medium text-emerald-900 flex items-center space-x-2">
                    <i className="fas fa-hand-holding-usd text-emerald-700"></i>
                    <span>Dados de Pagamento Padrão</span>
                  </FormLabel>
                  <FormDescription className="text-xs">
                    Condição de pagamento do cliente. Quando a Forma está definida aqui, ela SOBREPÕE a forma e o prazo da venda ao gerar a cobrança. Deixe "Usar forma da venda" para não sobrepor.
                  </FormDescription>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="paymentMethod"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Forma de Pagamento</FormLabel>
                          <Select
                            value={(field.value as any) || '__none__'}
                            onValueChange={(v) => field.onChange(v === '__none__' ? undefined : v)}
                          >
                            <FormControl>
                              <SelectTrigger data-testid="select-payment-method">
                                <SelectValue placeholder="Usar forma da venda" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="__none__">Usar forma da venda (padrão)</SelectItem>
                              <SelectItem value="a_vista">À vista</SelectItem>
                              <SelectItem value="boleto">Boleto</SelectItem>
                              <SelectItem value="pix">PIX</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormDescription className="text-xs">
                            Quando definida, sobrepõe a forma E o prazo da venda.
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="boletoDays"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Prazo (dias)</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              min={0}
                              value={field.value ?? ''}
                              onChange={(e) => field.onChange(e.target.value === '' ? null : Number(e.target.value))}
                              placeholder="Ex.: 7 (boleto) / 5 (PIX)"
                              data-testid="input-boleto-days"
                            />
                          </FormControl>
                          <FormDescription className="text-xs">
                            Dias até o vencimento. Vazio usa o padrão (boleto 7, PIX 5).
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={"installmentSchedule" as any}
                      render={({ field }) => {
                        const s = String((field.value as any) || '');
                        const sel = installmentCustom ? '__custom__' : (!s ? '__none__' : (INSTALLMENT_PRESETS.includes(s) ? s : '__custom__'));
                        return (
                          <FormItem>
                            <FormLabel className="text-sm">Parcelamento</FormLabel>
                            <Select
                              value={sel}
                              onValueChange={(v) => {
                                if (v === '__none__') { setInstallmentCustom(false); field.onChange(null); }
                                else if (v === '__custom__') { setInstallmentCustom(true); }
                                else { setInstallmentCustom(false); field.onChange(v); }
                              }}
                            >
                              <FormControl>
                                <SelectTrigger data-testid="select-installment-schedule">
                                  <SelectValue placeholder="À vista / 1x" />
                                </SelectTrigger>
                              </FormControl>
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
                            {sel === '__custom__' && (
                              <Input
                                className="mt-2"
                                value={s}
                                onChange={(e) => { setInstallmentCustom(true); field.onChange(e.target.value); }}
                                placeholder="Ex.: 28/35 (dias de cada parcela)"
                                data-testid="input-installment-schedule-custom"
                              />
                            )}
                            <FormDescription className="text-xs">
                              Cada número = dias até o vencimento de cada parcela; o valor é dividido igualmente. Quando definido, o "Prazo (dias)" é ignorado.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        );
                      }}
                    />
                    <FormField
                      control={form.control}
                      name="collectionDiscount"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm">Desconto de Cobrança (%)</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              min={0}
                              step="0.01"
                              value={(field.value as any) ?? ''}
                              onChange={(e) => field.onChange(e.target.value === '' ? null : e.target.value)}
                              placeholder="0"
                              data-testid="input-collection-discount"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </div>

                
                {/* Veículo Exclusivo */}
                <div className="space-y-3 border border-orange-200 bg-orange-50 p-4 rounded-lg mb-4">
                  <AuditLine campos={['exclusiveVehicle', 'vehicleTypes']} />
                  <FormField
                    control={form.control}
                    name="exclusiveVehicle"
                    render={({ field }) => (
                      <FormItem>
                        <div className="flex items-center space-x-2">
                          <FormControl>
                            <input
                              type="checkbox"
                              checked={field.value}
                              onChange={(e) => {
                                field.onChange(e.target.checked);
                                if (!e.target.checked) {
                                  form.setValue('vehicleTypes', []);
                                }
                              }}
                              className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                              data-testid="checkbox-exclusive-vehicle"
                            />
                          </FormControl>
                          <FormLabel className="text-sm font-medium text-orange-900 cursor-pointer">
                            Entrega em veículo exclusivo?
                          </FormLabel>
                        </div>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {form.watch('exclusiveVehicle') && (
                    <div className="ml-6 space-y-2">
                      <FormLabel className="text-sm font-medium">Tipos de Veículos (máximo 2)</FormLabel>
                      <FormField
                        control={form.control}
                        name="vehicleTypes"
                        render={({ field }) => (
                          <FormItem>
                            <div className="grid grid-cols-3 gap-3">
                              {[
                                { value: 'caminhao', label: '🚛 Caminhão' },
                                { value: 'carro', label: '🚗 Carro' },
                                { value: 'moto', label: '🏍️ Moto' }
                              ].map((vehicle) => (
                                <div key={vehicle.value} className="flex items-center space-x-2">
                                  <input
                                    type="checkbox"
                                    id={`vehicle-${vehicle.value}`}
                                    checked={field.value?.includes(vehicle.value) || false}
                                    onChange={(e) => {
                                      const currentTypes = field.value || [];
                                      if (e.target.checked) {
                                        if (currentTypes.length >= 2) {
                                          toast({
                                            title: "Limite excedido",
                                            description: "Selecione no máximo 2 tipos de veículos",
                                            variant: "destructive",
                                          });
                                          return;
                                        }
                                        field.onChange([...currentTypes, vehicle.value]);
                                      } else {
                                        field.onChange(currentTypes.filter(v => v !== vehicle.value));
                                      }
                                    }}
                                    className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                                    data-testid={`checkbox-vehicle-${vehicle.value}`}
                                  />
                                  <label htmlFor={`vehicle-${vehicle.value}`} className="text-sm cursor-pointer">
                                    {vehicle.label}
                                  </label>
                                </div>
                              ))}
                            </div>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  )}
                </div>

                {/* Dias de Recebimento */}
                <div className="space-y-3 border border-blue-200 bg-blue-50 p-4 rounded-lg mb-4">
                  <FormLabel className="text-sm font-medium text-blue-900">Dias da Semana para Recebimento</FormLabel>
                  <AuditLine campos={['receivingWeekdays']} />
                  <FormField
                    control={form.control}
                    name="receivingWeekdays"
                    render={({ field }) => (
                      <FormItem>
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
                              <input
                                type="checkbox"
                                id={`receiving-weekday-${day.value}`}
                                checked={field.value?.includes(day.value) || false}
                                onChange={(e) => {
                                  const currentDays = field.value || [];
                                  if (e.target.checked) {
                                    field.onChange([...currentDays, day.value]);
                                  } else {
                                    field.onChange(currentDays.filter(d => d !== day.value));
                                  }
                                }}
                                className="rounded border-gray-300 text-honest-blue focus:ring-honest-blue"
                                data-testid={`checkbox-receiving-weekday-${day.value}`}
                              />
                              <label htmlFor={`receiving-weekday-${day.value}`} className="text-sm cursor-pointer">
                                {day.label}
                              </label>
                            </div>
                          ))}
                        </div>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Horários de Recebimento (Seg-Sex) */}
                <div className="space-y-3 border border-green-200 bg-green-50 p-4 rounded-lg mb-4">
                  <FormLabel className="text-sm font-medium text-green-900">Horário de Recebimento (Seg-Sex)</FormLabel>
                  <AuditLine campos={['deliveryTimeSlots']} />
                  <FormField
                    control={form.control}
                    name="deliveryTimeSlots"
                    render={({ field }) => (
                      <FormItem>
                        <PeriodosRecebimento
                          idPrefix="horario-semana"
                          value={field.value}
                          onChange={(slots) => field.onChange(slots)}
                        />
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Horários de Recebimento aos Sábados */}
                <div className="space-y-3 border border-purple-200 bg-purple-50 p-4 rounded-lg">
                  <FormLabel className="text-sm font-medium text-purple-900">Horário de Recebimento aos Sábados</FormLabel>
                  <AuditLine campos={['deliverySaturdayTimeSlots']} />
                  <FormField
                    control={form.control}
                    name="deliverySaturdayTimeSlots"
                    render={({ field }) => (
                      <FormItem>
                        <PeriodosRecebimento
                          sabado
                          idPrefix="horario-sabado"
                          value={field.value}
                          onChange={(slots) => field.onChange(slots)}
                        />
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Botões */}
            <div className="flex justify-between items-center">
              {/* Botão de Inativação: só ao editar cliente ATIVO e apenas para gestores.
                  Telemarketing e Vendedor editam o cadastro, mas não inativam clientes. */}
              {customer && (customer as any).isActive !== false && canInactivateCustomer ? (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => { setMotivoInativacao(""); setShowInactivateDialog(true); }}
                  disabled={inactivateCustomerMutation.isPending}
                  data-testid="button-inactivate-customer"
                >
                  <XCircle className="h-4 w-4 mr-2" />
                  Inativar Cliente
                </Button>
              ) : (
                <div />
              )}
              
              <div className="flex space-x-2">
                <Button type="button" variant="outline" onClick={onClose}>
                  Cancelar
                </Button>
                <Button 
                  type="submit" 
                  disabled={customerMutation.isPending}
                  className="bg-blue-600 hover:bg-blue-700 text-white border border-blue-600"
                  data-testid="button-save-customer"
                >
                  {customerMutation.isPending ? 'Salvando...' : customer ? 'Atualizar' : 'Criar'}
                </Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>

      {/* Dialog de Confirmação de Inativação */}
      <AlertDialog open={showInactivateDialog} onOpenChange={setShowInactivateDialog}>
        <AlertDialogContent data-testid="dialog-confirm-inactivate">
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar Inativação de Cliente</AlertDialogTitle>
            <AlertDialogDescription>
              Tem certeza que deseja inativar este cliente? Ao inativá-lo ele não aparecerá mais nas rotas de visitas, não será considerado na carteira para positivação, e poderá ser reativado depois.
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
            <AlertDialogCancel data-testid="button-cancel-inactivate">Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleInactivate(); }}
              disabled={inactivateCustomerMutation.isPending || motivoInativacao.trim().length < 5}
              className="bg-red-600 hover:bg-red-700"
              data-testid="button-confirm-inactivate"
            >
              {inactivateCustomerMutation.isPending ? 'Inativando...' : 'Sim, Inativar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>

    <AlertDialog open={!!cnpjDuplicate} onOpenChange={(o) => { if (!o && !reactivating) setCnpjDuplicate(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {cnpjDuplicate?.isActive ? `⚠️ ${(cnpjDuplicate as any)?.doc || 'CNPJ'} já cadastrado` : `♻️ ${(cnpjDuplicate as any)?.doc || 'CNPJ'} cadastrado (inativo)`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {cnpjDuplicate?.isActive
              ? `Este ${(cnpjDuplicate as any)?.doc || 'CNPJ'} já está cadastrado e ATIVO no sistema. O cadastro duplicado é bloqueado ao salvar — procure o cliente na lista (filtro "Todos").`
              : `Este ${(cnpjDuplicate as any)?.doc || 'CNPJ'} já existe no sistema, mas o cadastro está INATIVO (por isso não aparece na lista de ativos). Deseja reativar o cliente existente?`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1 text-sm rounded-md border p-3 bg-muted/40">
          <p><strong>Nome Fantasia:</strong> {cnpjDuplicate?.nome}</p>
          <p><strong>Vendedor:</strong> {cnpjDuplicate?.vendedor}</p>
          <p><strong>Situação:</strong> {cnpjDuplicate?.isActive ? 'Ativo' : 'Inativo'}</p>
        </div>
        <AlertDialogFooter>
          {cnpjDuplicate?.isActive ? (
            <AlertDialogAction onClick={() => setCnpjDuplicate(null)}>Entendi</AlertDialogAction>
          ) : (
            <>
              <AlertDialogCancel disabled={reactivating} onClick={() => setCnpjDuplicate(null)}>Cancelar</AlertDialogCancel>
              <Button onClick={reactivateExisting} disabled={reactivating}>
                {reactivating ? 'Reativando...' : 'Reativar cliente'}
              </Button>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
