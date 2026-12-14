import ContactPickerButton from "@/components/ContactPickerButton";
import { precoParaCliente } from "@/lib/precoCliente";
import { useDistribuidorCliente, mensagemBloqueioDistribuidor } from "@/hooks/useDistribuidorCliente";
import { analisarTelefoneBR } from "@shared/telefone";
import { useState, useEffect, useRef } from "react";
import { useMutation, useQueryClient, useQuery } from "@/lib/queryClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import PaymentLinkDialog from "./PaymentLinkDialog";
import { TrocaRecorrenciaCard } from "./TrocaRecorrencia";
import { prepararFotoSegura } from "@/lib/fotoSegura";
import TrocaPreviaDesconto from "./TrocaPreviaDesconto";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VoiceDictateButton } from "@/components/VoiceDictateButton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { useLocation } from "wouter";
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { writeLine, brl } from '@/lib/pdfLayout';
import honestLogo from '@/assets/honest-logo.png';
import { 
  Package, 
  Plus, 
  Trash2, 
  CreditCard, 
  CheckCircle, 
  XCircle,
  DollarSign,
  ShoppingCart,
  MapPin,
  Calendar,
  Route,
  Truck,
  Clock,
  Target,
  Phone,
  AlertTriangle,
  FileText,
  MessageCircle,
  LogOut,
  Mic,
  Camera,
  Upload
} from "lucide-react";
import type { SalesCardWithRelations } from "@shared/schema";
/** Troca: quantas fotos dos produtos o vendedor pode anexar no pedido. */
const TROCA_MAX_FOTOS = 3;
import { PAYMENT_METHOD_LABELS, OPERATION_TYPE_LABELS } from "@shared/schema";

interface SaleEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  card: SalesCardWithRelations | null;
}

interface ProductItem {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export default function SaleEditModal({ isOpen, onClose, card }: SaleEditModalProps) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { user, isLoading: userLoading } = useAuth();
  
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState('a_vista');
  const [operationType, setOperationType] = useState('venda');
  const [notes, setNotes] = useState('');
  // Troca/Amostra: gravacao de voz (transcricao pt-BR) para o campo Observacoes
  const [gravandoObs, setGravandoObs] = useState(false);
  const recObsRef = useRef<any>(null);
  const notesBaseRef = useRef<string>('');
  // Troca: fotos obrigatorias dos produtos (armazenadas, ficam no card bloqueado).
  // Ate TROCA_MAX_FOTOS imagens, vindas da camera OU da galeria/arquivos do PC.
  const [trocaPhotos, setTrocaPhotos] = useState<string[]>([]);
  const [uploadingTrocaPhoto, setUploadingTrocaPhoto] = useState(false);
  // Troca: motivo obrigatorio (politica de trocas 23/10/2026). Fermentado exige a
  // temperatura lida no display do refrigerador. Vencido = comercial, com desconto
  // da comissao sobre o valor trocado.
  const [trocaMotivo, setTrocaMotivo] = useState('');
  // Recorrência (30/10/2026): da 2ª troca do mesmo motivo em 60 dias, ação com o cliente obrigatória.
  const [trocaAcao, setTrocaAcao] = useState('');
  const [trocaExigeAcao, setTrocaExigeAcao] = useState(false);
  // Compensação da troca por DESCONTO EM BOLETO (05/11/2026): só marca o selo
  // "Troca - Desconto em Boleto" no pipeline; o financeiro aplica o desconto manualmente.
  const [trocaDescontoBoleto, setTrocaDescontoBoleto] = useState(false);
  // Popup "Preencher card com dados do pedido anterior"
  const [fillPopupOpen, setFillPopupOpen] = useState(false);
  const [prevOrderData, setPrevOrderData] = useState<any>(null);
  const [isFetchingPrev, setIsFetchingPrev] = useState(false);
  const [referralCode, setReferralCode] = useState('');
  const [routeDay, setRouteDay] = useState('');
  const [recurrenceType, setRecurrenceType] = useState('');
  const [deliveryWeekdays, setDeliveryWeekdays] = useState<string[]>(['Seg', 'Ter', 'Qua', 'Qui', 'Sex']);
  const [deliveryTimeSlots, setDeliveryTimeSlots] = useState<string[]>(['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00']);
  const [customerLatitude, setCustomerLatitude] = useState('');
  const [customerLongitude, setCustomerLongitude] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [customerWeekdays, setCustomerWeekdays] = useState<string[]>([]);
  const [customerVisitPeriodicity, setCustomerVisitPeriodicity] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  // 👤 Responsável pelo telefone (customers.contact) — obrigatório ao lado do telefone (nov/2026).
  const [customerContact, setCustomerContact] = useState('');
  const [isCapturingLocation, setIsCapturingLocation] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // DISTRIBUIDOR (19/nov/2026): cliente da carteira Amorix — so' gestor lanca pedido.
  const distCliente = useDistribuidorCliente((card as any)?.customerId || (card as any)?.customer?.id);
  // 09/set/2026: cobre TODO o "Finalizar e Enviar p/ Faturamento" (finalizar + espera +
  // envio ao faturamento). O isSubmitting e liberado no finally do handleFinalizeSale e
  // deixava uma janela em que o botao aceitava um 2o clique -> pedido duplicado no funil.
  const [enviando, setEnviando] = useState(false);
  const [boletoDays, setBoletoDays] = useState(7);
  // BOLETO PARCELADO (21/28, 28/35): uma NF com 2 boletos, um em cada prazo, valor dividido.
  // Quando escolhido, boletoDays = 1º prazo.
  const [boletoParcelas, setBoletoParcelas] = useState<string | null>(null);
  const prazoBoletoTxt = boletoParcelas ? `${boletoParcelas} dias (2 boletos)` : `${boletoDays} dias`;
  // Agendamento de pedido: quando marcado, o pedido entra na etapa "Agendado" do faturamento e migra
  // automaticamente para "Pedido" na data escolhida.
  const [isScheduledOrder, setIsScheduledOrder] = useState(false);
  const [scheduledOrderDate, setScheduledOrderDate] = useState('');
  // Aviso de possível duplicação (trava suave): quando o backend detecta um pedido
  // do mesmo cliente + mesmo valor + mesmos produtos nos últimos 15 dias, abre este
  // popup com os detalhes e exige justificativa para prosseguir (registrada no histórico).
  const [dupWarnOpen, setDupWarnOpen] = useState(false);
  const [dupMatch, setDupMatch] = useState<any>(null);
  const [dupJust, setDupJust] = useState('');
  // Ponto de entrega (Rede de Clientes): locais de entrega sem CNPJ vinculados à rede do
  // cliente. O escolhido vai no quadro LOCAL DE ENTREGA da NF-e; o destinatário continua
  // sendo o CNPJ do cliente do pedido. Vazio = entrega no endereço do cadastro.
  const [deliveryPointId, setDeliveryPointId] = useState<string>('');
  const { data: pontosRede } = useQuery<any>({
    queryKey: ['/api/carteira/redes/pontos-do-cliente', card?.customerId],
    enabled: !!card?.customerId && isOpen,
    staleTime: 60000,
    queryFn: async () => {
      const r = await fetch(`/api/carteira/redes/pontos-do-cliente/${card?.customerId}`, { credentials: 'include' });
      if (!r.ok) return { pontos: [] };
      return r.json();
    },
  });
  const pontosEntrega: any[] = pontosRede?.pontos || [];
  const todayISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  
  // Verificar se usuário pode editar recorrência e dia da rota
  // Permitir edição se: está carregando OU é admin/coordinator/administrative
  const canManageRouteAndRecurrence = userLoading || (user && ['admin', 'coordinator', 'administrative'].includes(user.role));

  // Buscar produtos disponíveis
  const { data: availableProducts, isLoading: isLoadingProducts, refetch: refetchProducts } = useQuery({
    queryKey: ['/api/products'],
    retry: 3,
    staleTime: 60000,
  });

  useEffect(() => {
    if (card) {
      // Card ja finalizado (completed/blocked) abre SEM os produtos do pedido antigo, para evitar
      // que o pedido concluido reapareca em tela e seja reenviado (duplicata de pedido).
      const _jaRegistrado = ((card as any).status === 'completed' || (card as any).status === 'blocked');
      setProducts(_jaRegistrado ? [] : (card.products || []));
      setPaymentMethod(card.paymentMethod || 'a_vista');
      setOperationType(card.operationType || 'venda');
      setNotes(card.notes || '');
      setTrocaPhotos([]);
      setTrocaMotivo('');
      setTrocaAcao('');
      setTrocaExigeAcao(false);
      setGravandoObs(false);
      setRouteDay(card.routeDay || '');
      setRecurrenceType(card.recurrenceType || '');
      setBoletoDays((card as any).boletoDays || 7);
      setBoletoParcelas(null);
      // Rascunho retomado com boleto parcelado: o parcelamento fica gravado no card.
      if ((card as any).id && (card as any).paymentMethod === 'boleto') {
        fetch(`/api/sales-cards/${(card as any).id}/boleto-parcelas`, { credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => { if (j?.boletoParcelas) setBoletoParcelas(String(j.boletoParcelas)); })
          .catch(() => {});
      }
      setIsScheduledOrder(false);
      setScheduledOrderDate('');
      setDeliveryPointId((card as any).deliveryPointId || '');

      // Se o card tem configurações de entrega, usa elas, senão usa os valores padrão
      const defaultWeekdays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'];
      const defaultTimeSlots = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];
      
      setDeliveryWeekdays((card as any).deliveryWeekdays?.length > 0 
        ? (card as any).deliveryWeekdays 
        : defaultWeekdays
      );
      setDeliveryTimeSlots((card as any).deliveryTimeSlots?.length > 0 
        ? (card as any).deliveryTimeSlots 
        : defaultTimeSlots
      );
      setCustomerLatitude((card as any).customerLatitude || '');
      setCustomerLongitude((card as any).customerLongitude || '');
      
      // Carregar weekdays, periodicidade, telefone e coordenadas do cliente
      if (card.customer) {
        try {
          const weekdaysData = card.customer.weekdays || '[]';
          const parsedWeekdays = typeof weekdaysData === 'string' 
            ? JSON.parse(weekdaysData) 
            : weekdaysData;
          setCustomerWeekdays(Array.isArray(parsedWeekdays) ? parsedWeekdays : []);
        } catch {
          setCustomerWeekdays([]);
        }
        setCustomerVisitPeriodicity((card.customer as any).visitPeriodicity || '');
        // O telefone só vem preenchido depois que o CONTATO confirmou o número pelo
        // link. Enquanto não confirmar, o campo abre VAZIO de propósito: o vendedor
        // tem de digitar de novo a cada pedido e pedir a confirmação ao contato.
        // (o efeito que zera está logo abaixo, quando o status chega do servidor)
        setCustomerPhone(card.customer.phone || '');
        setCustomerContact((card.customer as any).contact || '');
        setLatitude(card.customer.latitude || '');
        setLongitude(card.customer.longitude || '');
      }
    } else {
      // Valores padrão quando não há card
      setProducts([]);
      setPaymentMethod('a_vista');
      setOperationType('venda');
      setNotes('');
      setRouteDay('');
      setRecurrenceType('');
      setBoletoDays(7);
      setIsScheduledOrder(false);
      setScheduledOrderDate('');
      setDeliveryWeekdays(['Seg', 'Ter', 'Qua', 'Qui', 'Sex']);
      setDeliveryTimeSlots(['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00']);
      setCustomerLatitude('');
      setCustomerLongitude('');
      setCustomerWeekdays([]);
      setCustomerVisitPeriodicity('');
    }
  }, [card]);

  // Ajustar dias selecionados quando periodicidade mudar
  useEffect(() => {
    // Se a periodicidade não for semanal e houver mais de 1 dia selecionado, manter apenas o primeiro
    if (customerVisitPeriodicity && customerVisitPeriodicity !== 'semanal' && customerWeekdays.length > 1) {
      setCustomerWeekdays([customerWeekdays[0]]);
      toast({
        title: "Dias ajustados",
        description: `Para periodicidade ${customerVisitPeriodicity}, apenas 1 dia de visita é permitido. O primeiro dia foi mantido.`,
      });
    }
  }, [customerVisitPeriodicity]);

  // CARTAO: pedido cujo link de pagamento sera exibido apos finalizar.
  const [linkPedido, setLinkPedido] = useState<{ id: string; nome?: string | null } | null>(null);

  // Mutation para atualizar e FINALIZAR a venda (fecha modal)
  const updateCardMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      await apiRequest('PUT', `/api/sales-cards/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      // CARTAO -> disponibiliza o LINK de pagamento (regra de 25/ago/2026).
      const ehCartao = paymentMethod === 'card';
      if (ehCartao && (card as any)?.id) {
        setLinkPedido({
          id: String((card as any).id),
          nome: (card as any)?.customer?.name || (card as any)?.customerName || null,
        });
      }
      toast({
        title: "Sucesso",
        description: ehCartao
          ? "Venda finalizada. Gerando o link de pagamento no cartão..."
          : "Venda finalizada com sucesso!",
      });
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

  // Mutation dedicada para SALVAR produtos sem finalizar (mantém modal aberto)
  const saveProductsMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      return await apiRequest('PUT', `/api/sales-cards/${id}`, data);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      // NÃO fecha o modal - permite continuar editando
      console.log('✅ Produtos salvos (modal permanece aberto):', data);
    },
    onError: (error) => {
      console.error('❌ Erro ao salvar produtos:', error);
      // Error will be caught and handled in handleSaveProducts
    },
  });

  const updateCustomerMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      await apiRequest('PUT', `/api/customers/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      toast({
        title: "Sucesso",
        description: "Dados do cliente atualizados com sucesso!",
      });
    },
    onError: (error) => {
      toast({
        title: "Erro",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const sendToOmieMutation = useMutation({
    mutationFn: async (opts: string | { cardId: string; checkDuplicate?: boolean; dupJustificativa?: string }) => {
      const o = typeof opts === 'string' ? { cardId: opts } : opts;
      const scheduledBillingDate = (isScheduledOrder && scheduledOrderDate) ? scheduledOrderDate : undefined;
      await apiRequest('POST', `/api/sales-cards/${o.cardId}/send-to-billing`, {
        scheduledBillingDate,
        // Só na 1ª tentativa pedimos a checagem de duplicidade; ao prosseguir
        // enviamos a justificativa (que dispensa nova checagem no backend).
        checkDuplicate: (o as any).checkDuplicate || undefined,
        dupJustificativa: (o as any).dupJustificativa || undefined,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      queryClient.invalidateQueries({ queryKey: ['/api/billing-pipeline'] });
      // Fecha o aviso de duplicação (se estava aberto) e limpa a justificativa.
      setDupWarnOpen(false);
      setDupMatch(null);
      setDupJust('');
      if (isScheduledOrder && scheduledOrderDate) {
        const d = new Date(`${scheduledOrderDate}T12:00:00-03:00`);
        toast({
          title: "Pedido agendado",
          description: `Ficará em "Agendado" e migra para "Pedido" em ${d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`,
        });
      } else {
        toast({
          title: "Sucesso",
          description: "Pedido enviado para faturamento!",
        });
      }
    },
    onError: (error: any) => {
      // Trava suave: o backend respondeu 409 sinalizando possível duplicação.
      // Em vez de erro, abrimos o aviso com os detalhes e o campo de justificativa.
      if (error?.status === 409 && error?.duplicateWarning) {
        setDupMatch(error?.match || null);
        setDupJust('');
        setDupWarnOpen(true);
        return;
      }
      toast({
        title: "Erro ao Enviar",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Gerenciar seleção de produtos via checkbox
  const handleProductToggle = (productId: string, checked: boolean) => {
    if (checked) {
      if (!Array.isArray(availableProducts)) return;
      const selectedProduct = availableProducts.find((p: any) => p.id === productId);
      if (selectedProduct) {
        setProducts([...products, {
          id: selectedProduct.id,
          name: selectedProduct.name,
          quantity: 0,
          unitPrice: precoParaCliente(selectedProduct, (card as any)?.customer),
          totalPrice: 0
        }]);
      }
    } else {
      setProducts(products.filter(p => p.id !== productId));
    }
  };

  // Buscar o ultimo pedido do cliente e abrir o popup "Manter as mesmas quantidades?"
  const openFillFromPrevious = async () => {
    const cid = (card as any)?.customerId || (card as any)?.customer?.id;
    if (!cid) return;
    setIsFetchingPrev(true);
    try {
      // apiRequest JA devolve o JSON parseado (client/src/lib/queryClient.ts faz o
      // JSON.parse e retorna o objeto, nao um Response). Chamar .json() em cima dele
      // estourava "(intermediate value).json is not a function" e o botao nunca
      // chegava a abrir o popup.
      const data: any = await apiRequest('GET', `/api/customers/${cid}/last-order`);
      // O pipeline pode gravar `products` como texto JSON; normaliza antes de checar.
      if (data && typeof data.products === 'string') {
        try { data.products = JSON.parse(data.products); } catch { data.products = []; }
      }
      if (!data || !data.hasOrder || !Array.isArray(data.products) || data.products.length === 0) {
        toast({
          title: 'Sem pedido anterior',
          description: 'Este cliente nao possui um pedido anterior para copiar.',
          variant: 'destructive',
        });
        return;
      }
      setPrevOrderData(data);
      setFillPopupOpen(true);
    } catch (e: any) {
      toast({
        title: 'Erro ao buscar pedido anterior',
        description: e?.message || 'Tente novamente.',
        variant: 'destructive',
      });
    } finally {
      setIsFetchingPrev(false);
    }
  };

  // Aplicar o pedido anterior. keepQuantities=true copia exatamente (com quantidades);
  // false traz apenas os itens com as quantidades em branco para o vendedor preencher.
  const applyPreviousOrder = (keepQuantities: boolean) => {
    const data = prevOrderData;
    if (!data || !Array.isArray(data.products)) { setFillPopupOpen(false); return; }
    const mapped: ProductItem[] = data.products.map((p: any) => {
      const unit = Number(p.unitPrice ?? p.unit_price ?? p.price ?? 0) || 0;
      const qtyRaw = Number(p.quantity ?? p.qty ?? 0) || 0;
      const qty = keepQuantities ? qtyRaw : 0;
      return {
        id: String(p.id ?? p.productId ?? p.product_id ?? p.name),
        name: String(p.name ?? p.productName ?? p.product_name ?? ''),
        quantity: qty,
        unitPrice: unit,
        totalPrice: qty * unit,
      };
    });
    setProducts(mapped);
    // No modo "manter quantidades" tambem herdamos forma de pagamento e observacoes.
    if (keepQuantities) {
      if (data.payment_method) setPaymentMethod(data.payment_method);
      if (data.notes) setNotes(data.notes);
    }
    setFillPopupOpen(false);
    toast({
      title: 'Card preenchido',
      description: keepQuantities
        ? 'Produtos e quantidades do pedido anterior carregados.'
        : 'Produtos carregados — informe as quantidades.',
    });
  };

  // ── Troca/Amostra: transcricao por voz (pt-BR) para o campo Observacoes ──
  const toggleGravacaoObs = () => {
    const SR = (typeof window !== 'undefined') ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null;
    if (!SR) { toast({ title: 'Gravação de voz não suportada neste navegador', description: 'Abra pelo Chrome (celular) para ditar as observações.', variant: 'destructive' }); return; }
    if (gravandoObs && recObsRef.current) { try { recObsRef.current.stop(); } catch {} return; }
    try {
      const r = new SR();
      r.lang = 'pt-BR'; r.interimResults = true; r.continuous = true;
      notesBaseRef.current = notes ? notes.trim() + ' ' : '';
      r.onresult = (e: any) => { let t = ''; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; setNotes(notesBaseRef.current + t); };
      r.onerror = () => { setGravandoObs(false); recObsRef.current = null; };
      r.onend = () => { setGravandoObs(false); recObsRef.current = null; };
      recObsRef.current = r; r.start(); setGravandoObs(true);
    } catch { setGravandoObs(false); recObsRef.current = null; toast({ title: 'Não foi possível iniciar a gravação', variant: 'destructive' }); }
  };

  // Troca: capturar/selecionar as fotos dos produtos. Dois caminhos alimentam o
  // mesmo estado: o input com `capture="environment"` abre a camera no celular e o
  // input sem `capture` (com `multiple`) abre a galeria do celular ou o explorador
  // de arquivos do PC. Teto de TROCA_MAX_FOTOS imagens.
  const handleTrocaPhotoChange = async (e: any) => {
    const arquivos: File[] = Array.from(e?.target?.files || []);
    if (e?.target) e.target.value = ''; // permite reescolher o mesmo arquivo depois
    if (!arquivos.length) return;

    const espaco = TROCA_MAX_FOTOS - trocaPhotos.length;
    if (espaco <= 0) {
      toast({
        title: `Máximo de ${TROCA_MAX_FOTOS} fotos`,
        description: 'Remova uma das fotos anexadas para colocar outra no lugar.',
        variant: 'destructive',
      });
      return;
    }
    const aceitos = arquivos.filter((f) => String(f.type || '').startsWith('image/')).slice(0, espaco);
    if (!aceitos.length) {
      toast({ title: 'Arquivo inválido', description: 'Selecione imagens (JPG, PNG ou WEBP).', variant: 'destructive' });
      return;
    }
    if (arquivos.length > aceitos.length) {
      toast({
        title: `Só cabem ${TROCA_MAX_FOTOS} fotos`,
        description: `Foram anexadas as ${aceitos.length === 1 ? 'primeira' : `${aceitos.length} primeiras`} da seleção.`,
      });
    }
    try {
      const novas: string[] = [];
      // prepararFotoSegura: reduz a foto e confere se não saiu preta (falha de alguns celulares).
      for (const f of aceitos) novas.push(await prepararFotoSegura(f));
      setTrocaPhotos((atuais) => [...atuais, ...novas].slice(0, TROCA_MAX_FOTOS));
    } catch (err: any) {
      toast({ title: 'Não foi possível ler a imagem', description: err?.message || 'Tente novamente ou escolha outro arquivo.', variant: 'destructive' });
    }
  };

  const removerTrocaPhoto = (i: number) => setTrocaPhotos((atuais) => atuais.filter((_, k) => k !== i));

  // Envia as fotos da troca ao backend (armazenadas de forma duravel). Uma
  // requisicao por foto: o endpoint grava um registro de auditoria por imagem.
  const uploadTrocaPhotos = async (cardId: string, dataUrls: string[]): Promise<boolean> => {
    try {
      setUploadingTrocaPhoto(true);
      for (let i = 0; i < dataUrls.length; i++) {
        const blob = await (await fetch(dataUrls[i])).blob();
        const fd = new FormData();
        fd.append('photo', blob, `troca-${i + 1}.jpg`);
        const resp = await fetch(`/api/sales-cards/${cardId}/troca-photo`, { method: 'POST', credentials: 'include', body: fd });
        if (!resp.ok) throw new Error('upload falhou');
      }
      return true;
    } catch { return false; }
    finally { setUploadingTrocaPhoto(false); }
  };

  const updateProductQuantity = (productId: string, quantity: number) => {
    const updatedProducts = products.map(p => {
      if (p.id === productId) {
        const qty = Number.isFinite(quantity) ? quantity : 0;
        return { ...p, quantity: qty, totalPrice: qty * p.unitPrice };
      }
      return p;
    });
    setProducts(updatedProducts);
  };

  const updateProductPrice = (productId: string, price: number) => {
    const updatedProducts = products.map(p => {
      if (p.id === productId) {
        return { ...p, unitPrice: price, totalPrice: p.quantity * price };
      }
      return p;
    });
    setProducts(updatedProducts);
  };

  const calculateTotal = () => {
    return products.reduce((total, product) => total + product.totalPrice, 0);
  };

  // Status de confirmação do telefone do cliente (link do WhatsApp / isenção do admin).
  const phoneStatus = useQuery<any>({
    queryKey: ['/api/customers', card?.customerId, 'phone-status'],
    queryFn: async () => apiRequest('GET', `/api/customers/${card?.customerId}/phone-status`),
    enabled: !!card?.customerId && isOpen,
    staleTime: 0,
  });
  const telefoneConfirmado = phoneStatus.data?.confirmed === true;
  const telefoneIsento = phoneStatus.data?.exempt === true;

  // O telefone NÃO é mais apagado quando o contato ainda não confirmou.
  // O campo permanece pré-preenchido com o número do cadastro (linha ~150),
  // então o vendedor não precisa redigitar a cada pedido. Enquanto o contato
  // não confirmar pelo link, o card exibe a tag "aguardando confirmação".

  const handleFinalizeSale = async () => {
    if (products.length === 0) {
      const error = new Error("Adicione pelo menos um produto para finalizar a venda.");
      toast({
        title: "Erro",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }

    const totalValue = calculateTotal();
    const minValue = operationType === 'venda' ? 10 : 0;
    
    if (totalValue < minValue) {
      const error = new Error(`Valor mínimo para venda é R$ ${minValue.toFixed(2)}`);
      toast({
        title: "Erro",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }

    if (!card) {
      throw new Error("Card não encontrado");
    }

    setIsSubmitting(true);
    try {
      // A próxima data será calculada automaticamente pelo backend ao completar
      const nextScheduledDate = null;

      // Se o telefone foi alterado, atualizar no cliente.
      // Não bloqueia a venda se falhar: o backend grava o telefone do comprador ao finalizar (customerPhone vai no PUT do card).
      if ((customerPhone && customerPhone !== card.customer?.phone) || (customerContact.trim() && customerContact.trim() !== String((card.customer as any)?.contact || ''))) {
        try {
          await updateCustomerMutation.mutateAsync({
            id: card.customerId,
            data: { ...(customerPhone ? { phone: customerPhone } : {}), contact: customerContact.trim() }
          });
        } catch (_ePhone) {
          console.warn('Não foi possível atualizar o telefone do cliente antes de finalizar (seguindo; o backend grava no fechamento):', _ePhone);
        }
      }

      // Atualizar card com dados da venda e reagendar
      await updateCardMutation.mutateAsync({
        id: card.id,
        data: {
          status: 'completed',
          saleValue: totalValue.toFixed(2),
          customerPhone: (customerPhone || '').trim(),
          customerContact: (customerContact || '').trim(),
          referralCode: (referralCode || '').trim() || undefined,
          products: products,
          paymentMethod: paymentMethod,
          operationType: operationType,
          notes: notes,
          routeDay: routeDay,
          recurrenceType: recurrenceType,
          deliveryWeekdays: deliveryWeekdays,
          deliveryTimeSlots: deliveryTimeSlots,
          customerLatitude: customerLatitude || null,
          customerLongitude: customerLongitude || null,
          boletoDays: boletoDays,
          boletoParcelas: paymentMethod === 'boleto' && operationType === 'venda' ? boletoParcelas : null,
          scheduledDate: nextScheduledDate || undefined,
          // Ponto de entrega (rede de clientes) escolhido no box abaixo; vazio = endereço do cadastro.
          deliveryPointId: deliveryPointId || null,
          // Não enviar ao pipeline aqui: quem envia é o /send-to-omie logo em seguida
          // (emissor único, com a trava suave de duplicação e a regra de card-filho por pedido).
          deferPipeline: true,
        }
      });
    } catch (error) {
      setIsSubmitting(false);
      throw error; // Propagar erro para handleSendToFaturamento
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendToFaturamento = async () => {
    if (!distCliente.podeLancar) {
      toast({ title: "Pedido não permitido", description: mensagemBloqueioDistribuidor(distCliente.distribuidorNome), variant: "destructive" });
      return;
    }
    if (!card?.id) return;
    // Reentrancia: um 2o clique (ou toque duplo no celular) enquanto o 1o envio esta
    // em andamento criava um segundo pedido identico no funil.
    if (enviando || sendToOmieMutation.isPending) return;
    setEnviando(true);
    try {
      await _executarEnvioParaFaturamento();
    } finally {
      setEnviando(false);
    }
  };

  const _executarEnvioParaFaturamento = async () => {
    if (!card?.id) return;

    // 🔒 TRAVA Troca/Amostra: justificativa obrigatória no campo Observações (pode ditar por voz).
    if ((operationType === 'troca' || operationType === 'amostra') && !(notes || '').trim()) {
      toast({
        title: operationType === 'troca' ? 'Observação obrigatória na Troca' : 'Observação obrigatória na Amostra',
        description: 'Detalhe o motivo no campo Observações. Você pode ditar por voz no botão 🎤.',
        variant: 'destructive',
      });
      return;
    }
    // 🔒 TRAVA Troca: motivo obrigatório (Fermentado, Lacre, Tampa ou Vencido).
    if (operationType === 'troca' && !trocaMotivo) {
      toast({
        title: 'Motivo da troca obrigatório',
        description: 'Selecione o motivo da troca: Fermentado, Lacre, Tampa, Avaria/deformação/rótulo ou Vencido.',
        variant: 'destructive',
      });
      return;
    }
    // 🔒 TRAVA Troca: foto dos produtos obrigatória.
    if (operationType === 'troca' && trocaMotivo && trocaExigeAcao && !trocaAcao) {
      toast({
        title: 'Ação com o cliente obrigatória',
        description: 'Este cliente já teve troca pelo mesmo motivo nos últimos 60 dias. Selecione a ação feita com o cliente.',
        variant: 'destructive',
      });
      return;
    }
    if (operationType === 'troca' && trocaPhotos.length === 0) {
      toast({
        title: 'Foto obrigatória na Troca',
        description: `Tire ou anexe pelo menos uma foto dos produtos da troca (até ${TROCA_MAX_FOTOS}) antes de finalizar.`,
        variant: 'destructive',
      });
      return;
    }

    // Validação do agendamento: exige uma data (hoje ou futura) quando "Agendar pedido" está marcado.
    if (isScheduledOrder) {
      if (!scheduledOrderDate) {
        toast({
          title: "Selecione a data",
          description: "Marque a data para a qual o pedido será agendado.",
          variant: "destructive",
        });
        return;
      }
      if (scheduledOrderDate < todayISO) {
        toast({
          title: "Data inválida",
          description: "A data de agendamento não pode ser no passado.",
          variant: "destructive",
        });
        return;
      }
    }

    // 🔒 TRAVA: telefone do comprador obrigatório e válido para finalizar a venda
    const _phoneDigits = (customerPhone || '').replace(/\D/g, '');
    if (_phoneDigits.length < 10 || _phoneDigits.length > 13) {
      toast({
        title: "Telefone do comprador obrigatório",
        description: "Informe o telefone de contato do cliente (DDD + número) no campo \"Telefone do comprador\" para finalizar a venda.",
        variant: "destructive",
      });
      return;
    }
    // Anti-número-falso: repetidos, sequências óbvias, placeholder (00)00000-0000 e o próprio celular do vendedor
    const _sellerDigits = String((user as any)?.phone || '').replace(/\D/g, '');
    // Mesma regra do servidor. Só o placeholder é recusado — conter '00000' em
    // qualquer posição derrubava número real, como (62) 3000-0000.
    const _isFakePhone = /^(\d)\1+$/.test(_phoneDigits)
      || '01234567890123456789'.includes(_phoneDigits)
      || '98765432109876543210'.includes(_phoneDigits)
      || ['0000000000', '00000000000', '5500000000000'].includes(_phoneDigits)
      || /^(\d{2})?0{8,}$/.test(_phoneDigits)
      || (_sellerDigits.length >= 10 && _phoneDigits === _sellerDigits);
    if (_isFakePhone) {
      toast({
        title: "Telefone inválido",
        description: "Informe um número real do cliente. Números repetidos, sequências ou o telefone do próprio vendedor não são aceitos.",
        variant: "destructive",
      });
      return;
    }
    // 📞 nov/2026: número tem de estar no padrão (DDD válido; celular com 9 ou fixo).
    if (!analisarTelefoneBR(customerPhone).valido) {
      toast({
        title: "Telefone inválido",
        description: "Confira o DDD e o número. Celular: (DDD) 9XXXX-XXXX · Fixo: (DDD) XXXX-XXXX.",
        variant: "destructive",
      });
      return;
    }
    // 👤 Responsável pelo telefone obrigatório (nov/2026).
    {
      const _resp = String(customerContact || '').replace(/\s+/g, ' ').trim();
      if (_resp.length < 2 || !/[A-Za-zÀ-ÿ]/.test(_resp)) {
        toast({
          title: "Responsável obrigatório",
          description: "Informe o nome do responsável pelo telefone do comprador (campo ao lado do telefone).",
          variant: "destructive",
        });
        return;
      }
    }

    try {
      // Troca: enviar a foto dos produtos ANTES de finalizar (se falhar, aborta).
      if (operationType === 'troca' && trocaPhotos.length > 0) {
        const ok = await uploadTrocaPhotos(card.id, trocaPhotos);
        if (!ok) {
          toast({
            title: trocaPhotos.length > 1 ? 'Falha ao enviar as fotos' : 'Falha ao enviar a foto',
            description: 'Não foi possível enviar as fotos da troca. Verifique a conexão e tente novamente.',
            variant: 'destructive',
          });
          return;
        }
      }
      // Primeiro finalizar a venda
      await handleFinalizeSale();

      // Troca: registra o motivo (e, se vencido, o desconto de comissão). Não bloqueia o envio.
      if (operationType === 'troca' && trocaMotivo) {
        try {
          const _r = await fetch(`/api/sales-cards/${card.id}/troca-motivo`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ motivo: trocaMotivo, acaoCliente: trocaExigeAcao ? trocaAcao : undefined, descontoBoleto: trocaDescontoBoleto }),
          });
          if (!_r.ok) throw new Error((await _r.json().catch(() => ({})))?.message || 'Falha ao registrar o motivo');
          const _d = await _r.json();
          if (trocaMotivo === 'vencido' && Number(_d?.desconto) > 0) {
            toast({
              title: 'Troca por vencimento registrada',
              description: `Valor da troca R$ ${Number(_d.valorTroca).toFixed(2).replace('.', ',')} — desconto previsto de R$ ${Number(_d.desconto).toFixed(2).replace('.', ',')} (${Number(_d.pct).toFixed(2).replace('.', ',')}%), lançado quando a NF de troca for faturada.`,
            });
          }
        } catch (e: any) {
          toast({ title: 'Motivo da troca não registrado', description: e?.message || 'Tente novamente.', variant: 'destructive' });
        }
      }
      
      // Aguardar um pouco para garantir que a venda foi salva
      await new Promise(resolve => setTimeout(resolve, 500));
      
      // Depois enviar para faturamento (com checagem de duplicação na 1ª tentativa)
      sendToOmieMutation.mutate({ cardId: card.id, checkDuplicate: true });
    } catch (error: any) {
      console.error('Erro ao finalizar venda antes de enviar para faturamento:', error);
      toast({
        title: "Erro ao Finalizar",
        description: error.message || "Não foi possível finalizar a venda antes de enviar para o faturamento.",
        variant: "destructive",
      });
    }
  };

  const handleNoSale = () => {
    // Fechar este modal e abrir modal de não venda
    onClose();
    // TODO: Implementar abertura do modal de não venda
    toast({
      title: "Funcionalidade",
      description: "Modal de não venda será implementado.",
    });
  };

  const captureLocation = () => {
    setIsCapturingLocation(true);
    
    if (!navigator.geolocation) {
      toast({
        title: "Erro",
        description: "Geolocalização não é suportada pelo seu navegador.",
        variant: "destructive",
      });
      setIsCapturingLocation(false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatitude(position.coords.latitude.toString());
        setLongitude(position.coords.longitude.toString());
        toast({
          title: "Sucesso",
          description: "Localização capturada com sucesso!",
        });
        setIsCapturingLocation(false);
      },
      (error) => {
        toast({
          title: "Erro",
          description: `Não foi possível capturar a localização: ${error.message}`,
          variant: "destructive",
        });
        setIsCapturingLocation(false);
      }
    );
  };

  // Função para calcular próxima data de agendamento usando módulo compartilhado
  const calculateNextScheduledDate = () => {
    if (!card || !customerWeekdays || customerWeekdays.length === 0 || !customerVisitPeriodicity) {
      return null;
    }

    try {
      // Usar scheduledDate do card se disponível (é a data que está salva)
      if (card && card.scheduledDate) {
        return new Date(card.scheduledDate);
      }

      // Caso contrário, usar data atual como fallback
      return new Date();
    } catch (e) {
      console.error('Erro ao calcular próxima data:', e);
      return null;
    }
  };

  // Função para calcular data de entrega
  // 2 dias úteis se venda no dia agendado, 3 dias úteis se em outro dia
  const calculateDeliveryDate = (scheduledDate: Date | null) => {
    if (!scheduledDate) return null;

    // Comparar se hoje é o dia agendado (ignorando hora)
    const today = new Date();
    const scheduledDay = new Date(scheduledDate);
    
    const isSameDayAsSale = 
      today.getDate() === scheduledDay.getDate() &&
      today.getMonth() === scheduledDay.getMonth() &&
      today.getFullYear() === scheduledDay.getFullYear();

    // Definir número de dias úteis baseado na regra
    const workingDaysNeeded = isSameDayAsSale ? 2 : 3;

    const saturdayEnabled = deliveryWeekdays.includes('Sab');
    let workingDaysCount = 0;
    let currentDate = new Date(today); // Usar data atual como base

    while (workingDaysCount < workingDaysNeeded) {
      currentDate.setDate(currentDate.getDate() + 1);
      const dayOfWeek = currentDate.getDay();

      // Segunda a sexta sempre conta
      if (dayOfWeek >= 1 && dayOfWeek <= 5) {
        workingDaysCount++;
      }
      // Sábado conta se estiver habilitado
      else if (dayOfWeek === 6 && saturdayEnabled) {
        workingDaysCount++;
      }
    }

    return currentDate;
  };

  if (!card) return null;

  // Sempre calcular a próxima data baseada nos dias de visita do cliente
  const scheduledDate = calculateNextScheduledDate();
  const deliveryDate = calculateDeliveryDate(scheduledDate);

  // Dias da semana disponíveis
  const weekdays = [
    { value: 'Seg', label: 'Segunda-feira' },
    { value: 'Ter', label: 'Terça-feira' },
    { value: 'Qua', label: 'Quarta-feira' },
    { value: 'Qui', label: 'Quinta-feira' },
    { value: 'Sex', label: 'Sexta-feira' },
    { value: 'Sab', label: 'Sábado' },
    { value: 'Dom', label: 'Domingo' }
  ];

  // Horários disponíveis das 7h às 19h
  const timeSlots = [
    '07:00', '08:00', '09:00', '10:00', '11:00', '12:00',
    '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'
  ];

  // Função para gerenciar checkboxes de dias da semana
  const handleWeekdayChange = (weekday: string, checked: boolean) => {
    setDeliveryWeekdays(checked 
      ? [...deliveryWeekdays, weekday]
      : deliveryWeekdays.filter(w => w !== weekday)
    );
  };

  // Função para gerenciar weekdays do cliente (baseado na periodicidade)
  const handleCustomerWeekdayChange = (weekday: string, checked: boolean) => {
    if (checked) {
      // Se periodicidade é semanal, permitir 2 dias. Senão, apenas 1 dia.
      const maxDays = customerVisitPeriodicity === 'semanal' ? 2 : 1;
      
      if (customerWeekdays.length >= maxDays) {
        toast({
          title: "Limite atingido",
          description: customerVisitPeriodicity === 'semanal' 
            ? "Clientes com frequência semanal podem ter no máximo 2 dias de visita."
            : "Clientes com frequência quinzenal, mensal ou bimestral podem ter apenas 1 dia de visita.",
          variant: "destructive",
        });
        return;
      }
      setCustomerWeekdays([...customerWeekdays, weekday]);
    } else {
      setCustomerWeekdays(customerWeekdays.filter(w => w !== weekday));
    }
  };

  // Função para salvar dados do cliente
  const handleSaveCustomerInfo = async () => {
    if (!card?.customer?.id) return;
    
    // O campo do telefone abre VAZIO quando o número ainda não foi confirmado pelo
    // contato. Salvar '' aqui APAGARIA o telefone do cadastro — por isso só vai no
    // patch quando o vendedor realmente digitou algo.
    const _phonePatch: any = (customerPhone || '').trim() ? { phone: customerPhone } : {};
    if ((customerContact || '').trim()) _phonePatch.contact = customerContact.trim();
    await updateCustomerMutation.mutateAsync({
      id: card.customer.id,
      data: {
        weekdays: customerWeekdays,
        visitPeriodicity: customerVisitPeriodicity || null,
        ..._phonePatch,
        latitude: latitude || null,
        longitude: longitude || null
      }
    });
  };

  // Função para gerar PDF do pedido
  const generateOrderPDF = () => {
    if (products.length === 0) {
      toast({
        title: "Erro",
        description: "Adicione produtos antes de gerar o PDF.",
        variant: "destructive",
      });
      return;
    }

    const pdf = new jsPDF();
    
    // Adicionar logomarca
    try {
      pdf.addImage(honestLogo, 'PNG', 150, 10, 40, 40);
    } catch (error) {
      console.log('Erro ao carregar logomarca:', error);
    }
    
    // Título
    pdf.setFontSize(20);
    pdf.text('PEDIDO DE VENDA', 20, 30);
    
    // Cabecalho com cursor (antes eram posicoes fixas ate y=170, o que empurrava
    // a tabela para 190 e estourava a folha em pedidos com varios itens).
    let hy = 50;
    hy = writeLine(pdf, hy, ['Honest Sucos', 'Sucos Naturais e Saudáveis'], { size: 12, gap: 7 });
    
    // Informações do cliente
    if (card?.customer) {
      const dadosCliente = [`Cliente: ${card.customer.fantasyName || card.customer.name}`];
      if (card.customer.cnpj) dadosCliente.push(`CNPJ: ${card.customer.cnpj}`);
      else if (card.customer.cpf) dadosCliente.push(`CPF: ${card.customer.cpf}`);
      if (customerPhone) dadosCliente.push(`Telefone: ${customerPhone}`);
      if (card.customer.address) dadosCliente.push(`Endereço: ${card.customer.address}`);
      hy = writeLine(pdf, hy + 4, dadosCliente, { size: 12, gap: 7 });
    }
    
    // Informações do pedido
    const dadosPedido = [
      `Número do Pedido: HS-${Date.now()}`,
      `Data: ${new Date().toLocaleDateString('pt-BR')}`,
      `Forma de Pagamento: ${PAYMENT_METHOD_LABELS[paymentMethod as keyof typeof PAYMENT_METHOD_LABELS]}`,
    ];
    if (paymentMethod === 'boleto') dadosPedido.push(`Prazo do Boleto: ${prazoBoletoTxt}`);
    dadosPedido.push(`Tipo de Operação: ${OPERATION_TYPE_LABELS[operationType as keyof typeof OPERATION_TYPE_LABELS]}`);
    hy = writeLine(pdf, hy + 4, dadosPedido, { size: 12, gap: 7 });
    
    // Tabela de produtos. O total vai TAMBEM como rodape da tabela (`foot`):
    // assim o somatorio acompanha a quebra de pagina do autoTable e nunca
    // desaparece quando a lista de produtos e grande.
    const totalPedido = calculateTotal();
    const totalItens = products.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
    const tableColumn = ['Produto', 'Qtd', 'Preço Unit.', 'Total'];
    const tableRows = products.map(item => [
      item.name,
      item.quantity.toString(),
      brl(item.unitPrice),
      brl(item.totalPrice)
    ]);
    
    autoTable(pdf, {
      head: [tableColumn],
      body: tableRows,
      foot: [[`TOTAL (${products.length} itens / ${totalItens} un.)`, '', '', brl(totalPedido)]],
      showFoot: 'lastPage',
      startY: Math.max(hy + 6, 60),
      styles: {
        fontSize: 10,
        cellPadding: 3
      },
      headStyles: {
        fillColor: [41, 128, 185],
        textColor: 255
      },
      footStyles: {
        fillColor: [41, 128, 185],
        textColor: 255,
        fontStyle: 'bold'
      }
    });
    
    // Total da venda em destaque. `writeLine` quebra a pagina se nao couber —
    // antes isso era `finalY + 20` fixo e saia fora da folha A4.
    let y = ((pdf as any).lastAutoTable?.finalY || 250) + 10;
    y = writeLine(pdf, y, `TOTAL GERAL: ${brl(totalPedido)}`, { size: 14, gap: 10 });
    
    // Previsão de entrega
    if (deliveryDate) {
      y = writeLine(pdf, y + 2, `Previsão de Entrega: ${deliveryDate.toLocaleDateString('pt-BR', { 
        day: '2-digit', 
        month: 'long', 
        year: 'numeric',
        timeZone: 'America/Sao_Paulo'
      })}`, { size: 10 });
    }
    
    // Observações
    y = writeLine(pdf, y + 4, 'Observações:', { size: 10 });
    y = writeLine(pdf, y, '- Produtos naturais, sem conservantes.', { size: 10 });
    if (notes) {
      const notesLines = pdf.splitTextToSize(notes, 170) as string[];
      y = writeLine(pdf, y, notesLines, { size: 10 });
    }
    
    // Salvar PDF
    const fileName = `pedido-${card?.customer?.name || 'cliente'}-${Date.now()}.pdf`;
    pdf.save(fileName);
    
    toast({
      title: "PDF Gerado",
      description: "O pedido foi gerado e baixado com sucesso!",
    });
  };

  // Função para enviar PDF via WhatsApp
  const sendPDFToWhatsApp = async () => {
    if (!card?.customer?.phone && !customerPhone) {
      toast({
        title: "Erro",
        description: "Cliente não possui número de WhatsApp cadastrado.",
        variant: "destructive"
      });
      return;
    }

    if (products.length === 0) {
      toast({
        title: "Erro",
        description: "Adicione produtos antes de enviar.",
        variant: "destructive",
      });
      return;
    }

    // Gerar PDF primeiro
    generateOrderPDF();
    
    // Preparar mensagem para WhatsApp
    const phone = customerPhone || card?.customer?.phone || '';
    const cleanPhone = phone.replace(/\D/g, '');
    const customerName = card?.customer?.fantasyName || card?.customer?.name || 'Cliente';
    
    const message = `Olá ${customerName}! 📄

Segue o pedido da Honest Sucos:
• Total: R$ ${calculateTotal().toFixed(2)}
• Produtos: ${products.length} itens
• Pagamento: ${PAYMENT_METHOD_LABELS[paymentMethod as keyof typeof PAYMENT_METHOD_LABELS]}
${paymentMethod === 'boleto' ? `• Prazo: ${prazoBoletoTxt}` : ''}
${deliveryDate ? `• Previsão de Entrega: ${deliveryDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''}

🌿 Sucos naturais e saudáveis!

O PDF do pedido foi gerado. Por favor, anexe-o manualmente na conversa.`;

    // 💬 Criar conversa no Integra
    try {
      await apiRequest('/api/chat/conversations', 'POST', {
        customerPhone: card?.customer?.phone || phone,
        customerName: customerName
      });
      
      toast({
        title: "Sucesso",
        description: "Conversa criada! Redirecionando...",
      });
      
      setTimeout(() => {
        navigate('/telemarketing/atendimento');
      }, 500);
    } catch (error) {
      toast({
        title: "Erro",
        description: "Não foi possível criar a conversa",
        variant: "destructive",
      });
    }
  };

  // Função para salvar produtos sem finalizar a venda
  const handleSaveProducts = async () => {
    if (!card?.id) {
      console.error('handleSaveProducts: card ou card.id não está definido');
      return false;
    }

    // Validação: não permitir salvar lista vazia
    if (products.length === 0) {
      toast({
        title: "Nenhum Produto",
        description: "Adicione pelo menos um produto antes de salvar.",
        variant: "destructive"
      });
      return false;
    }

    // Validação: todos os produtos selecionados devem ter quantidade informada (>= 1)
    const semQuantidade = products.filter(p => !p.quantity || p.quantity < 1);
    if (semQuantidade.length > 0) {
      toast({
        title: "Quantidade não informada",
        description: "Informe a quantidade de todos os produtos selecionados antes de salvar.",
        variant: "destructive"
      });
      return false;
    }

    try {
      const totalValue = calculateTotal();
      
      console.log('🔄 Salvando produtos sem finalizar...', {
        cardId: card.id,
        productsCount: products.length,
        totalValue: totalValue.toFixed(2),
        products: products
      });
      
      // Usar mutation dedicada que não fecha o modal
      await saveProductsMutation.mutateAsync({
        id: card.id,
        data: {
          products: products,
          saleValue: totalValue.toFixed(2),
          paymentMethod: paymentMethod,
          operationType: operationType,
          notes: notes,
          deliveryWeekdays: deliveryWeekdays,
          deliveryTimeSlots: deliveryTimeSlots,
          customerLatitude: customerLatitude || null,
          customerLongitude: customerLongitude || null,
          boletoDays: boletoDays,
          boletoParcelas: paymentMethod === 'boleto' && operationType === 'venda' ? boletoParcelas : null,
          // "Salvar e Sair" grava o pedido como RASCUNHO para finalizar depois:
          // aparece no painel de Rascunhos (contador/selo/Retomar) na tela de Cartões.
          status: 'draft'
        }
      });

      console.log('✅ Produtos salvos com sucesso (modal permanece aberto)');
      
      // Mostrar feedback de sucesso ao usuário
      toast({
        title: "✅ Rascunho salvo!",
        description: `${products.length} produto(s) salvos como rascunho. O pedido fica em "Rascunhos" na tela de Cartões para você retomar depois.`,
        duration: 4000,
      });
      
      return true;
    } catch (error: any) {
      console.error('❌ Erro ao salvar produtos:', error);
      toast({
        title: "Erro ao Salvar Produtos",
        description: error.message,
        variant: "destructive"
      });
      return false;
    }
  };

  // Função para fazer check-out na visita
  const handleCheckOut = async () => {
    if (!card?.id) return;

    // Salvar produtos antes de fazer check-out
    if (products.length > 0) {
      const saved = await handleSaveProducts();
      if (!saved) return; // Se falhou ao salvar, não continuar com check-out
      // Toast de sucesso já foi mostrado no handleSaveProducts, não duplicar aqui
    } else {
      toast({
        title: "Atenção",
        description: "Nenhum produto foi adicionado. Fazendo apenas check-out.",
        duration: 3000,
      });
    }

    try {
      // Buscar visita relacionada ao card
      // visitStatus= (vazio) desliga o filtro padrao 'pending' no servidor, para
      // encontrar a visita mesmo apos o check-in (quando o status ja mudou).
      const visitResponse = await fetch(`/api/visit-agenda?salesCardId=${card.id}&visitStatus=`, {
        credentials: 'include'
      });

      if (!visitResponse.ok) {
        throw new Error('Erro ao buscar visita');
      }

      // A rota retorna { visits, pagination } (nao um array). Desempacotar com
      // fallback para array por seguranca, senao visits[0] fica undefined e
      // ler .actualCheckIn estoura ("Cannot read properties of undefined").
      const visitData = await visitResponse.json();
      const visits = Array.isArray(visitData) ? visitData : (visitData?.visits || []);

      if (!visits || visits.length === 0) {
        // Sem visita na agenda (ex.: atendimento virtual ou card sem visita gerada):
        // nao ha o que fazer check-out. O rascunho ja foi salvo acima, entao concluimos
        // normalmente em vez de mostrar um erro vermelho.
        toast({
          title: "Rascunho salvo",
          description: "Sem visita na agenda para check-out; o pedido ficou salvo em Rascunhos.",
        });
        onClose();
        return;
      }

      const visit = visits[0];

      // Verificar se já foi feito check-in
      if (!visit.actualCheckIn) {
        toast({
          title: "Erro",
          description: "É necessário fazer check-in antes do check-out.",
          variant: "destructive"
        });
        return;
      }

      // Verificar se já foi feito check-out
      if (visit.actualCheckOut) {
        toast({
          title: "Aviso",
          description: "Check-out já foi realizado para esta visita.",
        });
        return;
      }

      // Capturar localização atual (robusto: cache rápido → GPS → tolerante; funciona indoor/supermercado)
      const getPos = (opts: PositionOptions) => new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, opts);
      });
      let position: GeolocationPosition;
      try {
        position = await getPos({ enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
      } catch (e1) {
        try {
          position = await getPos({ enableHighAccuracy: true, timeout: 25000, maximumAge: 60000 });
        } catch (e2) {
          position = await getPos({ enableHighAccuracy: false, timeout: 30000, maximumAge: 600000 });
        }
      }

      // Fazer check-out
      const checkOutResponse = await fetch(`/api/visit-agenda/${visit.id}/check-out`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude
        })
      });

      if (!checkOutResponse.ok) {
        const error = await checkOutResponse.json();
        throw new Error(error.message || 'Erro ao fazer check-out');
      }

      const result = await checkOutResponse.json();

      toast({
        title: "Check-out Realizado!",
        description: result.message || "Check-out realizado com sucesso!",
      });

      queryClient.invalidateQueries({ queryKey: ['/api/visit-agenda'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      
      // Fechar o modal após sucesso
      onClose();
      
    } catch (error: any) {
      toast({
        title: "Erro no Check-out",
        description: error.message || "Não foi possível realizar o check-out.",
        variant: "destructive"
      });
    }
  };

  // Função para gerenciar checkboxes de horários
  const handleTimeSlotChange = (timeSlot: string, checked: boolean) => {
    setDeliveryTimeSlots(checked 
      ? [...deliveryTimeSlots, timeSlot]
      : deliveryTimeSlots.filter(t => t !== timeSlot)
    );
  };

  // Função para capturar localização atual
  const captureCurrentLocation = async () => {
    if (!navigator.geolocation) {
      toast({
        title: "Erro",
        description: "Geolocalização não é suportada pelo navegador.",
        variant: "destructive",
      });
      return;
    }

    setIsCapturingLocation(true);
    
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCustomerLatitude(position.coords.latitude.toString());
        setCustomerLongitude(position.coords.longitude.toString());
        toast({
          title: "Sucesso",
          description: "Localização capturada com sucesso!",
        });
        setIsCapturingLocation(false);
      },
      (error) => {
        let errorMessage = 'Erro desconhecido';
        switch(error.code) {
          case error.PERMISSION_DENIED:
            errorMessage = "Permissão negada. Permita acesso à localização.";
            break;
          case error.POSITION_UNAVAILABLE:
            errorMessage = "Localização indisponível.";
            break;
          case error.TIMEOUT:
            errorMessage = "Tempo esgotado para capturar localização.";
            break;
        }
        toast({
          title: "Erro de Localização",
          description: errorMessage,
          variant: "destructive",
        });
        setIsCapturingLocation(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000
      }
    );
  };

  return (
    <>
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            <ShoppingCart className="h-6 w-6 text-blue-600" />
            <span>EFETUAR VENDA - {card.customer.fantasyName || card.customer.name}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          {/* Informações do Cliente */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Cliente</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="font-semibold">{card.customer.fantasyName || card.customer.name}</p>
                  <p className="text-sm text-gray-600">{card.customer.phone}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Endereço:</p>
                  <p className="text-sm">{card.customer.address}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Produtos */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                <Package className="h-5 w-5 text-blue-600" />
                <span>Produtos</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Preencher card com dados do pedido anterior */}
              <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3">
                <p className="text-sm text-indigo-800 mb-2">
                  🔁 <strong>Pedido Anterior:</strong> Carrega os produtos do último pedido deste cliente.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={openFillFromPrevious}
                  disabled={isFetchingPrev}
                  className="w-full bg-indigo-100 hover:bg-indigo-200 border-indigo-300 text-indigo-800"
                  data-testid="button-fill-previous-order"
                >
                  {isFetchingPrev ? (
                    <div className="animate-spin h-4 w-4 border-2 border-indigo-800 border-t-transparent rounded-full mr-2" />
                  ) : (
                    <Package className="h-4 w-4 mr-2" />
                  )}
                  Preencher card com dados do pedido anterior
                </Button>
              </div>

              {/* Carregando produtos */}
              {isLoadingProducts && (
                <div className="flex items-center justify-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mr-2"></div>
                  <p className="text-gray-600">Carregando produtos...</p>
                </div>
              )}

              {/* Erro ao carregar produtos */}
              {!isLoadingProducts && (!Array.isArray(availableProducts) || availableProducts.length === 0) && (
                <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg space-y-2">
                  <p className="text-sm font-medium text-yellow-800">Nenhum produto disponível</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => refetchProducts()}
                    className="text-yellow-800 border-yellow-300 hover:bg-yellow-100"
                  >
                    Tentar Novamente
                  </Button>
                </div>
              )}

              {/* Lista de produtos ativos com checkbox */}
              {!isLoadingProducts && Array.isArray(availableProducts) && availableProducts.length > 0 && (
                <div className="space-y-3">
                  {availableProducts
                    .filter((p: any) => p.isActive === true)
                    .slice()
                    .sort((a: any, b: any) => {
                      const grp = (n: string) => { const t = (n || '').toLowerCase(); return t.includes('350ml') ? 0 : (t.includes('900ml') || t.includes('500ml')) ? 1 : 2; };
                      return grp(a.name) - grp(b.name) || String(a.name).localeCompare(String(b.name), 'pt-BR');
                    })
                    .map((product: any) => {
                      const selectedProduct = products.find(p => p.id === product.id);
                      const isSelected = !!selectedProduct;
                      // DISPONIBILIDADE (set/2026): item indisponivel nao pode ser ADICIONADO,
                      // mas se ja estiver no pedido continua editavel — pedido antigo e
                      // recorrencia nao sao alterados por esta regra.
                      const indisponivel = product?.availableForSale === false && (product as any)?.vendaLiberadaParaUsuario !== true && !isSelected;

                      return (
                        <div key={product.id} className="p-4 bg-gray-50 rounded-lg space-y-3">
                          <div className="flex items-center space-x-2">
                            <Checkbox
                              id={`product-${product.id}`}
                              checked={isSelected}
                              disabled={indisponivel}
                              onCheckedChange={(checked) => {
                                if (indisponivel) return;
                                handleProductToggle(product.id, checked as boolean);
                              }}
                              data-testid={`checkbox-product-${product.id}`}
                            />
                            <Label
                              htmlFor={`product-${product.id}`}
                              className={`text-sm font-medium cursor-pointer flex-1 ${indisponivel ? 'text-gray-400' : ''}`}
                            >
                              {product.name}
                              {indisponivel && (
                                <span className="ml-2 text-xs font-normal text-amber-700">(ainda não disponível)</span>
                              )}
                            </Label>
                          </div>
                          
                          {isSelected && (
                            <div className="grid grid-cols-3 gap-3 ml-6">
                              <div>
                                <Label className="text-xs">Quantidade</Label>
                                <Input
                                  type="number"
                                  min="1"
                                  placeholder="Qtd"
                                  value={selectedProduct.quantity || ''}
                                  onChange={(e) => updateProductQuantity(product.id, e.target.value === '' ? 0 : (parseInt(e.target.value) || 0))}
                                  data-testid={`input-quantity-${product.id}`}
                                />
                              </div>
                              <div>
                                <Label className="text-xs">Preço Unit. (R$)</Label>
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  value={selectedProduct.unitPrice}
                                  onChange={(e) => updateProductPrice(product.id, parseFloat(e.target.value) || 0)}
                                  data-testid={`input-price-${product.id}`}
                                />
                              </div>
                              <div>
                                <Label className="text-xs">Total (R$)</Label>
                                <Input
                                  value={selectedProduct.totalPrice.toFixed(2)}
                                  disabled
                                  className="bg-green-50 font-semibold"
                                  data-testid={`input-total-${product.id}`}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  }
                </div>
              )}
              
              {/* Total Geral */}
              {products.length > 0 && (
                <div className="border-t pt-4 mt-4">
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-semibold">Total Geral:</span>
                    <span className="text-2xl font-bold text-green-600">
                      {new Intl.NumberFormat('pt-BR', {
                        style: 'currency',
                        currency: 'BRL',
                      }).format(calculateTotal())}
                    </span>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Detalhes da Venda */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                <CreditCard className="h-5 w-5 text-purple-600" />
                <span>Detalhes da Venda</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* 🔒 Telefone do comprador — é obrigatório existir um número válido para
                  finalizar a venda, mas o campo já vem pré-preenchido com o número do
                  cadastro. Enquanto o contato não confirmar pelo link, mostramos a tag
                  "aguardando confirmação" (sem exigir redigitação a cada pedido). */}
              <div className={`border rounded-lg p-3 ${telefoneConfirmado ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-300'}`}>
                <Label className={`font-semibold ${telefoneConfirmado ? 'text-emerald-900' : 'text-amber-900'}`}>
                  Telefone do comprador *
                  {telefoneConfirmado && (
                    <span className="ml-2 text-xs font-normal px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                      {telefoneIsento ? 'confirmado (isento pelo admin)' : 'confirmado pelo contato'}
                    </span>
                  )}
                  {phoneStatus.data && !telefoneConfirmado && (
                    <span className="ml-2 text-xs font-normal px-2 py-0.5 rounded-full bg-amber-600 text-white">
                      aguardando confirmação
                    </span>
                  )}
                </Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
                  <Input
                    type="tel"
                    inputMode="numeric"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    onBlur={() => { const a = analisarTelefoneBR(customerPhone); if (a.situacao === 'corrigir') setCustomerPhone(a.novo); }}
                    placeholder="(DDD) 9XXXX-XXXX"
                    data-testid="input-customer-phone"
                  />
                  <Input
                    value={customerContact}
                    onChange={(e) => setCustomerContact(e.target.value)}
                    placeholder="Responsável (comprador) *"
                    title="Nome do responsável por este telefone (obrigatório)"
                    maxLength={120}
                    data-testid="input-customer-contact"
                  />
                </div>
                <div className="mt-1">
                  <ContactPickerButton onPick={({ nome, telefone }) => { if (telefone) setCustomerPhone(telefone); if (nome) setCustomerContact(nome); }} />
                </div>
                {telefoneConfirmado ? (
                  <p className="text-xs text-emerald-700 mt-1">
                    Número já confirmado. Só altere se o contato tiver mudado de telefone.
                  </p>
                ) : (
                  <p className="text-xs text-amber-800 mt-1">
                    O contato <strong>ainda não confirmou</strong> este número pelo link do WhatsApp.
                    O pedido segue <strong>normalmente</strong> — não é preciso redigitar o telefone a cada pedido.
                    <strong> Peça ao contato para clicar no link</strong> que ele recebeu; enquanto não confirmar,
                    o card fica com a tag <strong>"aguardando confirmação"</strong>.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>Método de Pagamento</Label>
                  <Select 
                    value={paymentMethod} 
                    onValueChange={setPaymentMethod}
                  >
                    <SelectTrigger data-testid="select-payment-method">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="a_vista">À Vista</SelectItem>
                      <SelectItem value="boleto">Boleto</SelectItem>
                      <SelectItem value="pix">PIX</SelectItem>
                      <SelectItem value="card">Cartão</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                
                <div>
                  <Label>Tipo de Operação</Label>
                  <Select value={operationType} onValueChange={setOperationType}>
                    <SelectTrigger data-testid="select-operation-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="venda">Venda</SelectItem>
                      <SelectItem value="troca">Troca</SelectItem>
                      <SelectItem value="amostra">Amostra</SelectItem>
                      <SelectItem value="transferencia">Transferência</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Prazo do Boleto (exibido apenas quando boleto for selecionado e operação for venda) */}
              {paymentMethod === 'boleto' && operationType === 'venda' && (
                <div>
                  <Label>Prazo do Boleto</Label>
                  <Select 
                    value={boletoParcelas || boletoDays.toString()} 
                    onValueChange={(value) => {
                      if (value.includes('/')) {
                        setBoletoParcelas(value);
                        setBoletoDays(parseInt(value.split('/')[0], 10));
                      } else {
                        setBoletoParcelas(null);
                        setBoletoDays(parseInt(value, 10));
                      }
                    }}
                  >
                    <SelectTrigger data-testid="select-boleto-days">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="7">7 dias</SelectItem>
                      <SelectItem value="14">14 dias</SelectItem>
                      <SelectItem value="21">21 dias</SelectItem>
                      <SelectItem value="28">28 dias</SelectItem>
                      <SelectItem value="32">32 dias</SelectItem>
                      <SelectItem value="35">35 dias</SelectItem>
                      <SelectItem value="21/28">21/28 dias (2 boletos)</SelectItem>
                      <SelectItem value="28/35">28/35 dias (2 boletos)</SelectItem>
                    </SelectContent>
                  </Select>
                  {boletoParcelas && (
                    <p className="text-xs text-muted-foreground mt-1" data-testid="texto-boleto-parcelado">
                      Uma nota fiscal com 2 boletos: metade do valor vence em {boletoParcelas.split('/')[0]} dias
                      e a outra metade em {boletoParcelas.split('/')[1]} dias após o faturamento.
                    </p>
                  )}
                </div>
              )}

              {/* Ponto de entrega (Rede de Clientes): só aparece quando o cliente tem locais de
                  entrega vinculados à rede. O escolhido vira o LOCAL DE ENTREGA da NF-e; o
                  destinatário continua sendo o CNPJ do cliente. Vazio = endereço do cadastro. */}
              {pontosEntrega.length > 0 && (
                <div className="space-y-2 border border-sky-200 bg-sky-50/60 rounded-lg p-3">
                  <Label className="text-sm flex items-center gap-2">
                    <MapPin className="h-4 w-4 text-sky-700" />
                    Ponto de entrega (rede{pontosRede?.redeNome ? `: ${pontosRede.redeNome}` : ''})
                  </Label>
                  <Select value={deliveryPointId || 'cadastro'} onValueChange={(v) => setDeliveryPointId(v === 'cadastro' ? '' : v)}>
                    <SelectTrigger className="w-full bg-white" data-testid="select-ponto-entrega">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cadastro">Endereço do cadastro (padrão)</SelectItem>
                      {pontosEntrega.map((p: any) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.nome} — {p.cidade}{p.uf ? `/${p.uf}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {deliveryPointId ? (() => {
                    const p = pontosEntrega.find((x: any) => x.id === deliveryPointId);
                    if (!p) return null;
                    return (
                      <div className="text-xs bg-white border border-sky-200 rounded p-2 space-y-0.5">
                        <p className="text-sky-900">
                          <b>Entrega em:</b> {[p.endereco, p.numero].filter(Boolean).join(', ')}
                          {p.complemento ? ` — ${p.complemento}` : ''}{p.bairro ? ` — ${p.bairro}` : ''}
                        </p>
                        {p.observacao ? <p className="text-sky-800">{p.observacao}</p> : null}
                        <p className="text-sky-700">A nota continua no CNPJ do cliente; este endereço vai no quadro LOCAL DE ENTREGA.</p>
                      </div>
                    );
                  })() : (
                    <p className="text-xs text-muted-foreground">Sem escolher, a entrega é no endereço do cadastro e a nota sai como sempre.</p>
                  )}
                </div>
              )}

              {/* Alerta quando prazo do boleto > 7 dias */}
              {paymentMethod === 'boleto' && operationType === 'venda' && boletoDays > 7 && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4" data-testid="alert-boleto-blocked">
                  <div className="flex items-start space-x-2">
                    <AlertTriangle className="h-5 w-5 text-yellow-600 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-yellow-900">Pedido Bloqueado</p>
                      <p className="text-sm text-yellow-700">
                        Pedidos com prazo de boleto acima de 7 dias vão para Bloqueados e precisam de aprovação
                        (exceto quando o prazo é exatamente o da condição de pagamento do cadastro do cliente).
                      </p>
                    </div>
                  </div>
                </div>
              )}
              
              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label>
                    Observações
                    {(operationType === 'troca' || operationType === 'amostra') && (
                      <span className="text-red-600"> * (obrigatório — detalhe o motivo)</span>
                    )}
                  </Label>
                  <VoiceDictateButton
                    onText={(t) => setNotes((p) => (p ? p.trim() + ' ' : '') + t)}
                    label="Ditar por voz"
                    className="h-8 shrink-0"
                    testId="button-mic-notes"
                  />
                </div>
                <Textarea voice
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={(operationType === 'troca' || operationType === 'amostra')
                    ? `Descreva o motivo da ${operationType === 'troca' ? 'troca' : 'amostra'}… (pode ditar por voz no botão acima)`
                    : 'Observações sobre a venda...'}
                  rows={3}
                  data-testid="textarea-notes"
                />
              </div>

              {/* Troca: motivo obrigatório (política de trocas). Vencido desconta comissão. */}
              {operationType === 'troca' && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2">
                  <div>
                    <Label>Motivo da troca <span className="text-red-600">*</span></Label>
                    <Select value={trocaMotivo} onValueChange={setTrocaMotivo}>
                      <SelectTrigger data-testid="select-troca-motivo">
                        <SelectValue placeholder="Selecione o motivo" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="fermentado">Fermentado</SelectItem>
                        <SelectItem value="lacre">Lacre</SelectItem>
                        <SelectItem value="tampa">Tampa</SelectItem>
                        <SelectItem value="avaria">Avaria / deformação / rótulo</SelectItem>
                        <SelectItem value="vencido">Vencido</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {trocaMotivo && (
                    <TrocaRecorrenciaCard
                      customerId={(card as any)?.customerId}
                      motivo={trocaMotivo}
                      valorTroca={calculateTotal()}
                      acao={trocaAcao}
                      onAcao={setTrocaAcao}
                      onExigeAcao={setTrocaExigeAcao}
                    />
                  )}
                  {/* Foto exigida por motivo (25/10/2026): a temperatura não é digitada —
                      no fermentado a prova é a foto do display do refrigerador. */}
                  {trocaMotivo && (
                    <div className="flex items-start gap-2 rounded-md border-2 border-red-500 bg-red-100 px-3 py-2 text-sm font-bold text-red-800" data-testid="aviso-foto-troca">
                      <Camera className="h-5 w-5 mt-0.5 shrink-0" />
                      <span>
                        {trocaMotivo === 'fermentado' && 'OBRIGATÓRIO: foto do DISPLAY DE TEMPERATURA do refrigerador do cliente.'}
                        {trocaMotivo === 'lacre' && 'OBRIGATÓRIO: foto nítida do LACRE com problema.'}
                        {trocaMotivo === 'tampa' && 'OBRIGATÓRIO: foto nítida da TAMPA com problema.'}
                        {trocaMotivo === 'avaria' && 'OBRIGATÓRIO: foto nítida do item com a AVARIA / DEFORMAÇÃO / RÓTULO com problema.'}
                        {trocaMotivo === 'vencido' && 'OBRIGATÓRIO: foto nítida da MARCAÇÃO DE VALIDADE.'}
                      </span>
                    </div>
                  )}
                  {trocaMotivo === 'vencido' && (
                    <TrocaPreviaDesconto cardId={card?.id} products={products} />
                  )}
                  {/* Compensação por desconto em boleto (05/11/2026): só o selo no pipeline. */}
                  <label htmlFor="troca-desconto-boleto" className="flex items-start gap-2 rounded-md border border-amber-300 bg-white px-3 py-2 text-sm cursor-pointer">
                    <Checkbox
                      id="troca-desconto-boleto"
                      checked={trocaDescontoBoleto}
                      onCheckedChange={(v) => setTrocaDescontoBoleto(v === true)}
                      className="mt-0.5"
                      data-testid="checkbox-troca-desconto-boleto"
                    />
                    <span>
                      <span className="font-medium">Desconto em boleto</span>
                      <span className="block text-xs text-gray-600">O cliente será compensado com desconto em um boleto, aplicado pelo financeiro. O card segue no pipeline como "Troca - Desconto em Boleto".</span>
                    </span>
                  </label>
                </div>
              )}

              {/* Troca: fotos obrigatórias dos produtos (câmera OU galeria/arquivos, até 3) */}
              {operationType === 'troca' && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-2">
                  <p className="text-sm font-medium text-red-800">
                    <Camera className="h-4 w-4 inline mr-1" />
                    Fotos dos produtos da troca <span className="font-bold">(obrigatória)</span>
                    <span className="font-normal text-red-700">
                      {' '}— {trocaPhotos.length} de {TROCA_MAX_FOTOS}
                    </span>
                  </p>

                  {trocaPhotos.length > 0 && (
                    <div className="grid grid-cols-3 gap-2">
                      {trocaPhotos.map((foto, i) => (
                        <div key={i} className="relative group">
                          <img
                            src={foto}
                            alt={`Foto ${i + 1} da troca`}
                            className="w-full h-24 object-cover rounded border bg-white"
                            data-testid={`img-troca-photo-${i}`}
                          />
                          <button
                            type="button"
                            onClick={() => removerTrocaPhoto(i)}
                            aria-label={`Remover foto ${i + 1}`}
                            title="Remover esta foto"
                            className="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full bg-red-600 text-white text-sm font-bold leading-none shadow flex items-center justify-center hover:bg-red-700"
                            data-testid={`button-remove-troca-photo-${i}`}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {trocaPhotos.length < TROCA_MAX_FOTOS ? (
                    <div className="grid grid-cols-2 gap-2">
                      {/* No celular abre a câmera; no PC cai no explorador de arquivos. */}
                      <label
                        className="flex items-center justify-center gap-2 cursor-pointer bg-red-100 hover:bg-red-200 border border-red-300 text-red-800 rounded-md py-2 text-sm font-medium"
                        data-testid="label-troca-photo"
                      >
                        <Camera className="h-4 w-4" />
                        Tirar foto
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={handleTrocaPhotoChange}
                          data-testid="input-troca-photo"
                        />
                      </label>
                      {/* Sem `capture`: galeria do celular ou Downloads do PC. Aceita várias de uma vez. */}
                      <label
                        className="flex items-center justify-center gap-2 cursor-pointer bg-white hover:bg-red-50 border border-red-300 text-red-800 rounded-md py-2 text-sm font-medium"
                        data-testid="label-troca-photo-galeria"
                      >
                        <Upload className="h-4 w-4" />
                        Galeria / arquivos
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={handleTrocaPhotoChange}
                          data-testid="input-troca-photo-galeria"
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="text-xs text-red-700">
                      Limite de {TROCA_MAX_FOTOS} fotos atingido. Remova uma para anexar outra.
                    </p>
                  )}

                  <p className="text-xs text-red-700">
                    Pelo menos uma foto é obrigatória. "Tirar foto" abre a câmera no celular;
                    "Galeria / arquivos" pega imagens já salvas no celular ou no computador.
                  </p>
                </div>
              )}

              <div>
                <Label>Cupom de desconto / código de indicação (opcional)</Label>
                <Input value={referralCode} onChange={(e) => setReferralCode(e.target.value.toUpperCase())} placeholder="Ex.: HONEST8" data-testid="input-referral-code" />
                <p className="text-xs text-gray-500 mt-1">O desconto é validado e aplicado pelo servidor ao finalizar a venda.</p>
              </div>

              {/* Agendamento de Pedido */}
              <div className="border border-cyan-200 bg-cyan-50 rounded-lg p-3 space-y-2">
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="agendar-pedido"
                    checked={isScheduledOrder}
                    onCheckedChange={(checked) => {
                      const val = checked === true;
                      setIsScheduledOrder(val);
                      if (!val) setScheduledOrderDate('');
                    }}
                    data-testid="checkbox-schedule-order"
                  />
                  <Label htmlFor="agendar-pedido" className="flex items-center gap-1.5 cursor-pointer text-cyan-900 font-medium">
                    <Calendar className="h-4 w-4" /> Agendar pedido
                  </Label>
                </div>
                {isScheduledOrder && (
                  <div>
                    <Label className="text-sm text-cyan-800">Data do agendamento</Label>
                    <Input
                      type="date"
                      value={scheduledOrderDate}
                      min={todayISO}
                      onChange={(e) => setScheduledOrderDate(e.target.value)}
                      className="mt-1"
                      data-testid="input-schedule-date"
                    />
                    <p className="text-xs text-cyan-700 mt-1">
                      O pedido ficará na etapa <strong>Agendado</strong> do faturamento e migrará para <strong>Pedido</strong> automaticamente nesta data.
                    </p>
                  </div>
                )}
              </div>

              {/* Previsão de Entrega */}
              {deliveryDate && (
                <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
                  <div className="flex items-center space-x-2 mb-2">
                    <Truck className="h-5 w-5 text-blue-600" />
                    <Label className="text-sm font-medium text-blue-900">Previsão de Entrega</Label>
                  </div>
                  <p className="text-sm text-blue-700">
                    Data prevista: <span className="font-bold" data-testid="text-delivery-date">
                      {deliveryDate.toLocaleDateString('pt-BR', { 
                        day: '2-digit', 
                        month: 'long', 
                        year: 'numeric',
                        timeZone: 'America/Sao_Paulo'
                      })}
                    </span>
                  </p>
                  <p className="text-xs text-blue-600 mt-1">
                    (2 dias úteis após o agendamento{deliveryWeekdays.includes('Sab') ? ', incluindo sábado' : ''})
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Botões de Ação */}
        <div className="space-y-3 pt-6 border-t">
          {/* Linha 1: Botões de PDF e Check-out */}
          <div className="flex justify-between space-x-3">
            <div className="flex space-x-2">
              <Button 
                variant="outline" 
                onClick={onClose}
                disabled={isSubmitting}
                data-testid="button-cancel"
              >
                Cancelar
              </Button>
              
              <Button 
                variant="outline" 
                onClick={handleNoSale}
                disabled={isSubmitting}
                className="text-red-600 hover:text-red-700 border-red-200 hover:border-red-300"
                data-testid="button-no-sale"
              >
                <XCircle className="h-4 w-4 mr-2" />
                Venda Não Realizada
              </Button>
            </div>
            
            <div className="flex space-x-2">
              <Button 
                variant="outline" 
                onClick={generateOrderPDF}
                disabled={products.length === 0}
                className="bg-blue-50 hover:bg-blue-100"
                data-testid="button-generate-pdf"
              >
                <FileText className="h-4 w-4 mr-2" />
                Gerar PDF
              </Button>
              
              <Button 
                variant="outline" 
                onClick={sendPDFToWhatsApp}
                disabled={products.length === 0}
                className="bg-green-50 hover:bg-green-100"
                data-testid="button-send-whatsapp"
              >
                <MessageCircle className="h-4 w-4 mr-2" />
                Enviar WhatsApp
              </Button>
            </div>
          </div>
          
          {/* Botões de Ação - Salvar e Finalizar */}
          <div className="border-t pt-4 space-y-3">
            {/* Botão Salvar e Sair (sem finalizar) */}
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
              <p className="text-sm text-yellow-800 mb-2">
                💡 <strong>Salvar e Sair:</strong> O pedido é salvo como <strong>rascunho</strong> para finalizar depois (aparece em "Rascunhos" na tela de Cartões). Você pode fazer check-out e voltar mais tarde.
              </p>
              <Button 
                variant="outline" 
                onClick={handleCheckOut}
                disabled={products.length === 0}
                className="w-full bg-yellow-100 hover:bg-yellow-200 border-yellow-300 text-yellow-800"
                data-testid="button-save-and-checkout"
              >
                <LogOut className="h-4 w-4 mr-2" />
                Salvar Produtos e Fazer Check-out
              </Button>
            </div>

            {/* Botão de Finalizar e Enviar para Faturamento (ou Agendar).
                09/set/2026: o disabled inclui `enviando` e `sendToOmieMutation.isPending` —
                sem eles o botão voltava a ficar clicável entre o fim do handleFinalizeSale
                e a resposta do /send-to-billing, e o 2º clique duplicava o pedido no funil. */}
            <div className={`${isScheduledOrder ? 'bg-cyan-50 border-cyan-200' : 'bg-orange-50 border-orange-200'} border rounded-lg p-3`}>
              <p className={`text-sm mb-2 ${isScheduledOrder ? 'text-cyan-800' : 'text-orange-800'}`}>
                {isScheduledOrder ? (
                  <>📅 <strong>Agendar Pedido:</strong> Marca como concluído e agenda o pedido no faturamento (etapa "Agendado").</>
                ) : (
                  <>✅ <strong>Finalizar Venda:</strong> Marca como concluído e envia para o faturamento.</>
                )}
              </p>
              {!distCliente.podeLancar && (
                <div className="rounded-md border border-red-300 bg-red-50 text-red-800 text-sm p-2 mb-2" data-testid="aviso-distribuidor">
                  <strong>Cliente atendido pela {distCliente.distribuidorNome || 'Amorix'}.</strong> Pedidos para esta carteira só pela administração (admin, administrativo ou coordenação).
                </div>
              )}
              <Button
                onClick={handleSendToFaturamento}
                disabled={isSubmitting || enviando || sendToOmieMutation.isPending || products.length === 0 || (isScheduledOrder && !scheduledOrderDate) || !distCliente.podeLancar}
                className={`w-full ${isScheduledOrder ? 'bg-cyan-600 hover:bg-cyan-700' : 'bg-orange-500 hover:bg-orange-600'}`}
                data-testid="button-finalize-billing"
              >
                {(isSubmitting || enviando || sendToOmieMutation.isPending) ? (
                  <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full mr-2" />
                ) : isScheduledOrder ? (
                  <Calendar className="h-4 w-4 mr-2" />
                ) : (
                  <DollarSign className="h-4 w-4 mr-2" />
                )}
                {isScheduledOrder ? 'Agendar Pedido' : 'Finalizar e Enviar p/ Faturamento'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* Popup: manter as mesmas quantidades do pedido anterior? */}
    <Dialog open={fillPopupOpen} onOpenChange={setFillPopupOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Manter as mesmas quantidades?</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            Deseja copiar exatamente o pedido anterior (com as mesmas quantidades) ou apenas
            trazer os itens com as quantidades em branco para você preencher?
          </p>
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => applyPreviousOrder(true)}
              className="w-full bg-green-600 hover:bg-green-700"
              data-testid="button-fill-keep-quantities"
            >
              Sim — manter as mesmas quantidades
            </Button>
            <Button
              variant="outline"
              onClick={() => applyPreviousOrder(false)}
              className="w-full"
              data-testid="button-fill-blank-quantities"
            >
              Não — apenas os itens (quantidades em branco)
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* Aviso de possível duplicação (trava suave) */}
    <Dialog open={dupWarnOpen} onOpenChange={(o) => { if (!o) { setDupWarnOpen(false); } }}>
      <DialogContent className="max-w-lg p-0 overflow-hidden">
        <div className="bg-amber-50 border-b border-amber-200 px-5 py-4 flex items-start gap-3">
          <div className="text-2xl leading-none mt-0.5">⚠️</div>
          <div>
            <DialogTitle className="text-amber-900 text-base font-bold">Possível pedido duplicado</DialogTitle>
            <p className="text-sm text-amber-800 mt-1">
              Já existe no pipeline um pedido com as <strong>mesmas condições</strong> deste cliente nos últimos 15 dias.
              Confira antes de incluir.
            </p>
          </div>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* Chips do que coincide */}
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">✓ Mesmo cliente</Badge>
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">✓ Mesmo valor</Badge>
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">✓ Mesmos produtos</Badge>
          </div>

          {/* Comparação lado a lado */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">Já no pipeline</div>
              <div className="text-sm font-medium text-gray-800">
                {dupMatch?.orderNumber || 'Pedido existente'}
              </div>
              <div className="text-xs text-gray-500 mt-0.5">{dupMatch?.origem || 'Pipeline'}{dupMatch?.stage ? ` · ${dupMatch.stage}` : ''}</div>
              <div className="text-sm font-semibold text-gray-800 mt-2">{brl(Number(dupMatch?.valor || 0))}</div>
              {dupMatch?.vendedor ? <div className="text-xs text-gray-500 mt-0.5">Vendedor: {dupMatch.vendedor}</div> : null}
              {dupMatch?.entrada ? (
                <div className="text-xs text-gray-500 mt-0.5">
                  Entrada: {new Date(dupMatch.entrada).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                </div>
              ) : null}
              {dupMatch?.nf ? <div className="text-xs text-gray-500 mt-0.5">NF: {dupMatch.nf}</div> : null}
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 mb-1">Nova inclusão</div>
              <div className="text-sm font-medium text-gray-800">
                {(card as any)?.customer?.name || (card as any)?.customerName || 'Este pedido'}
              </div>
              <div className="text-xs text-gray-500 mt-0.5">Enviando agora</div>
              <div className="text-sm font-semibold text-gray-800 mt-2">
                {brl(products.reduce((s, p) => s + (Number(p.totalPrice) || 0), 0))}
              </div>
              <div className="text-xs text-gray-500 mt-1">
                {products.length} {products.length === 1 ? 'produto' : 'produtos'}
              </div>
            </div>
          </div>

          {/* Justificativa obrigatória */}
          <div>
            <Label className="text-sm font-semibold text-gray-700">
              Justificativa <span className="text-red-500">*</span>
            </Label>
            <Textarea
              value={dupJust}
              onChange={(e) => setDupJust(e.target.value)}
              placeholder="Descreva o motivo de incluir este pedido mesmo havendo um semelhante no pipeline (ex.: segundo pedido do cliente na quinzena, reposição, pedido separado…)."
              className="mt-1 min-h-[84px] text-sm"
              data-testid="textarea-dup-justificativa"
            />
            <p className="text-xs text-gray-500 mt-1">
              {dupJust.trim().length < 10
                ? `Mínimo de 10 caracteres (${dupJust.trim().length}/10). `
                : ''}
              Ficará registrada no histórico do pedido.
            </p>
          </div>
        </div>

        <div className="border-t border-gray-200 px-5 py-3 flex justify-end gap-2 bg-gray-50">
          <Button
            variant="outline"
            onClick={() => { setDupWarnOpen(false); setDupMatch(null); setDupJust(''); }}
            data-testid="button-dup-cancelar"
          >
            Cancelar
          </Button>
          <Button
            className="bg-amber-600 hover:bg-amber-700 text-white"
            disabled={dupJust.trim().length < 10 || sendToOmieMutation.isPending}
            onClick={() => {
              if (dupJust.trim().length < 10 || !card?.id) return;
              sendToOmieMutation.mutate({ cardId: card.id, dupJustificativa: dupJust.trim() });
            }}
            data-testid="button-dup-prosseguir"
          >
            {sendToOmieMutation.isPending ? 'Incluindo…' : 'Prosseguir e incluir'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>

    <PaymentLinkDialog
      open={!!linkPedido}
      onOpenChange={(o) => { if (!o) setLinkPedido(null); }}
      salesCardId={linkPedido?.id}
      customerName={linkPedido?.nome}
      autoSendWhatsapp
    />
    </>
  );
}
