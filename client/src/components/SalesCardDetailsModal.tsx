import { useMutation, useQueryClient, useQuery } from "@/lib/queryClient";
import { agora, diaMaisBR, componentesBR, diaCalendario, diasEntre, fmtCalendarioBR } from '@shared/tempo';
import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
// Removed Separator import as it's not needed
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useLocation } from "wouter";
import WhatsAppButton from "./WhatsAppButton";
import EditablePhoneField from "./EditablePhoneField";
import { ChangeRequestControl } from "@/components/change-request/ChangeRequestControl";
import CustomerEditModal from "@/components/CustomerEditModal";
import { VirtualFotosPanel, FotoViewer } from "@/components/VirtualFotos";
import { getBrazilDateISO } from "@/lib/brazilTimezone";
import { usePermissions } from "@/lib/permissions";
import { 
  Calendar, 
  Clock, 
  Phone, 
  MapPin, 
  User, 
  CreditCard, 
  Tag, 
  DollarSign,
  MessageSquare,
  FileText,
  Send,
  CheckCircle,
  XCircle,
  AlertCircle,
  Package,
  ShoppingCart,
  Navigation,
  CircleDollarSign,
  Ban,
  LogIn,
  LogOut,
  Loader2,
  Monitor,
  Users,
  Truck,
  UserCog
} from "lucide-react";
import type { SalesCardWithRelations } from "@shared/schema";
import CheckInModal from "./CheckInModal";

interface SalesCardDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  card: SalesCardWithRelations | null;
  onStartSale?: (card: SalesCardWithRelations) => void;
  onStartNoSale?: (card: SalesCardWithRelations) => void;
  // RASCUNHO: abre a venda salva para revisar e finalizar (envia ao faturamento). Sem este
  // callback, cai em onStartSale.
  onResumeDraft?: (card: SalesCardWithRelations) => void;
  // Debito em aberto do cliente (repassado ao check-in para a caixa de explicacao).
  customerDebt?: number;
  // Cliente virtual cuja visita de HOJE é a PRESENCIAL do ciclo: faz check-in como presencial.
  cicloPresencial?: boolean;
  // Data da rota (YYYY-MM-DD) — fotos do cliente virtual ficam vinculadas a este dia (padrão: hoje).
  routeDate?: string;
}

export default function SalesCardDetailsModal({ isOpen, onClose, card, onStartSale, onStartNoSale, onResumeDraft, customerDebt = 0, cicloPresencial = false, routeDate }: SalesCardDetailsModalProps) {
  // Virtual "de verdade" para check-in: cliente virtual que NÃO está no dia presencial do ciclo.
  const virtualSemCheckin = !!card?.customer?.virtualService && !cicloPresencial;
  // ✏️ Editar cadastro do cliente direto do card (nov/2026). O que cada um pode alterar segue o
  // papel/acessos: o servidor valida (PUT /api/customers/:id) e o modal envia só o permitido.
  const perms = usePermissions();
  const podeEditarCadastro = perms.can("Clientes / Carteira", "editar");
  const [clienteEdicao, setClienteEdicao] = useState<any>(null);
  const [fotoCheckinView, setFotoCheckinView] = useState<string | null>(null);
  const [carregandoCadastro, setCarregandoCadastro] = useState(false);
  const abrirEdicaoCadastro = async (customerId: string) => {
    setCarregandoCadastro(true);
    try {
      const r = await fetch(`/api/customers/${customerId}`, { credentials: 'include' });
      if (!r.ok) throw new Error('Falha ao carregar o cadastro');
      setClienteEdicao(await r.json());
    } catch (e: any) {
      toast({ title: 'Erro', description: e?.message || 'Não foi possível abrir o cadastro.', variant: 'destructive' });
    } finally {
      setCarregandoCadastro(false);
    }
  };
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const [isCheckingIn, setIsCheckingIn] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [localVirtualService, setLocalVirtualService] = useState(false);
  const [showCheckInModal, setShowCheckInModal] = useState(false);
  
  // Buscar usuário atual para verificar permissões
  const { data: currentUser } = useQuery({
    queryKey: ['/api/auth/user'],
    retry: false,
  });

  // Buscar dados atualizados do card diretamente do backend
  const { data: freshCard } = useQuery({
    queryKey: ['/api/sales-cards', card?.id],
    queryFn: async () => {
      if (!card?.id) return null;
      const response = await fetch(`/api/sales-cards/${card.id}`);
      if (!response.ok) return card; // Fallback para card prop se falhar
      return response.json();
    },
    enabled: !!card?.id && isOpen,
    refetchInterval: false,
    staleTime: 0, // Sempre buscar dados frescos
  });

  // Usar freshCard se disponível, senão usar card da prop
  const displayCard = freshCard || card;

  // Check-in é considerado "do dia" só quando ocorreu HOJE (horário de Brasília).
  // Cards permanentes reaproveitados guardam o último check-in; sem esse recorte, um
  // check-in antigo aparecia como "Check-in Realizado" e bloqueava o check-in da nova rota.
  const isHojeBR = (t: any) => {
    if (!t) return false;
    try {
      const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });
      return f.format(new Date(t)) === f.format(new Date());
    } catch { return false; }
  };
  const checkedInToday = isHojeBR(displayCard?.checkInTime);
  const checkedOutToday = isHojeBR(displayCard?.checkOutTime);

  // Buscar histórico de pedidos do card
  const { data: orderHistory } = useQuery({
    queryKey: ['/api/sales-cards', card?.id, 'orders'],
    queryFn: async () => {
      if (!card?.id) return [];
      const response = await fetch(`/api/sales-cards/${card.id}/orders`);
      if (!response.ok) return [];
      return response.json();
    },
    enabled: !!card?.id && isOpen,
  });

  // Verificar se o usuário é administrativo
  const isAdministrative = ['admin', 'coordinator', 'administrative'].includes((currentUser as any)?.role);
  const isFlavio = (currentUser as any)?.email === 'flavio@bebahonest.com.br';
  
  // Sincronizar estado local com o card quando ele mudar
  useEffect(() => {
    if (displayCard?.customer) {
      setLocalVirtualService((displayCard.customer as any).virtualService || false);
    }
  }, [displayCard]);
  

  // Função para calcular distância entre duas coordenadas (fórmula de Haversine)
  const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const R = 6371000; // Raio da Terra em metros
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = 
      Math.sin(dLat/2) * Math.sin(dLat/2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
      Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c; // Distância em metros
  };

  // Função para capturar localização
  const getCurrentLocation = (): Promise<{latitude: number, longitude: number}> => {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Geolocalização não é suportada neste navegador'));
        return;
      }

      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude
          });
        },
        (error) => {
          reject(new Error('Erro ao obter localização: ' + error.message));
        },
        {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 60000
        }
      );
    });
  };

  // Check-in is now handled by CheckInModal with photo capture - no mutation needed here

  // Mutation para check-out
  const checkOutMutation = useMutation({
    mutationFn: async (data: { cardId: string, latitude: number, longitude: number }) => {
      await apiRequest('POST', `/api/sales-cards/${data.cardId}/check-out`, {
        latitude: data.latitude,
        longitude: data.longitude
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards/by-day'], exact: false });
      setIsCheckingOut(false);
      toast({
        title: "Check-out Realizado",
        description: "Check-out registrado com sucesso!",
      });
    },
    onError: (error) => {
      setIsCheckingOut(false);
      toast({
        title: "Erro no Check-out",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const sendToOmieMutation = useMutation({
    mutationFn: async (cardId: string) => {
      await apiRequest('POST', `/api/sales-cards/${cardId}/send-to-billing`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards/by-day'], exact: false });
      toast({
        title: "Sucesso",
        description: "Pedido enviado para faturamento com sucesso!",
      });
    },
    onError: (error) => {
      toast({
        title: "Erro ao enviar para faturamento",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Mutation para alternar tipo de atendimento
  const toggleServiceTypeMutation = useMutation({
    mutationFn: async ({ customerId, virtualService }: { customerId: string, virtualService: boolean }) => {
      await apiRequest('PUT', `/api/customers/${customerId}`, { virtualService });
    },
    onSuccess: (data, variables) => {
      // Atualizar estado local imediatamente
      setLocalVirtualService(variables.virtualService);
      
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards/by-day'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/customers'] });
      toast({
        title: "Sucesso",
        description: "Tipo de atendimento atualizado com sucesso!",
      });
    },
    onError: (error) => {
      toast({
        title: "Erro ao Atualizar",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleSendToOmie = () => {
    // 09/set/2026: sem esta guarda, um 2º clique durante o envio criava pedido duplicado no funil.
    if (sendToOmieMutation.isPending) return;
    if (!card?.saleValue || parseFloat(card.saleValue) === 0) {
      toast({
        title: "Aviso",
        description: "Este card não possui uma venda registrada para enviar ao faturamento.",
        variant: "destructive",
      });
      return;
    }
    sendToOmieMutation.mutate(card.id);
  };

  // Função para realizar check-in - abre o modal
  const handleCheckIn = () => {
    if (!card) return;
    
    // Verificar se é cliente virtual
    if (virtualSemCheckin) {
      toast({
        title: "Cliente Virtual",
        description: "Clientes virtuais não requerem check-in",
        variant: "destructive",
      });
      return;
    }
    
    setShowCheckInModal(true);
  };

  // Função para realizar check-out
  const handleCheckOut = async () => {
    if (!card) return;
    
    setIsCheckingOut(true);
    try {
      const location = await getCurrentLocation();
      
      checkOutMutation.mutate({
        cardId: card.id,
        latitude: location.latitude,
        longitude: location.longitude
      });
    } catch (error) {
      setIsCheckingOut(false);
      toast({
        title: "Erro na Localização",
        description: error instanceof Error ? error.message : "Erro ao capturar localização",
        variant: "destructive",
      });
    }
  };

  // 💬 Criar conversa no chat do Integra em vez de abrir WhatsApp
  const createChatConversationMutation = useMutation({
    mutationFn: async (data: { phone: string; customerName: string }) => {
      return apiRequest('/api/chat/conversations', 'POST', {
        customerPhone: data.phone,
        customerName: data.customerName
      });
    },
    onSuccess: (response: any) => {
      toast({
        title: "Sucesso",
        description: "Conversa criada! Redirecionando...",
      });
      // Redirecionar para página de chat
      setTimeout(() => {
        navigate('/telemarketing/atendimento');
      }, 500);
      onClose();
    },
    onError: () => {
      toast({
        title: "Erro",
        description: "Não foi possível criar a conversa",
        variant: "destructive",
      });
    }
  });

  const handleOpenWhatsApp = (phone: string, customerName: string) => {
    createChatConversationMutation.mutate({ phone, customerName });
  };

  const openWaze = (latitude: string, longitude: string) => {
    if (!latitude || !longitude) {
      toast({
        title: "Localização não disponível",
        description: "É necessário cadastrar a latitude e longitude do cliente para usar a navegação.",
        variant: "destructive",
      });
      return;
    }
    
    const wazeUrl = `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
    window.open(wazeUrl, '_blank');
  };

  const getStatusInfo = (status: string) => {
    switch (status) {
      case 'completed':
        return { 
          label: 'Finalizado', 
          color: 'bg-green-100 text-green-800', 
          icon: CheckCircle,
          iconColor: 'text-green-600'
        };
      case 'in_progress':
        return { 
          label: 'Em Atendimento', 
          color: 'bg-yellow-100 text-yellow-800', 
          icon: AlertCircle,
          iconColor: 'text-yellow-600'
        };
      case 'pending':
        return { 
          label: 'Pendente', 
          color: 'bg-blue-100 text-blue-800', 
          icon: Clock,
          iconColor: 'text-blue-600'
        };
      case 'no_sale':
        return { 
          label: 'Não Venda', 
          color: 'bg-red-100 text-red-800', 
          icon: XCircle,
          iconColor: 'text-red-600'
        };
      default:
        return { 
          label: status, 
          color: 'bg-gray-100 text-gray-800', 
          icon: AlertCircle,
          iconColor: 'text-gray-600'
        };
    }
  };

  const getPaymentMethodLabel = (method?: string) => {
    switch (method) {
      case 'a_vista': return 'À Vista';
      case 'boleto': return 'Boleto';
      case 'pix': return 'PIX';
      default: return 'À Vista';
    }
  };

  const getOperationTypeLabel = (type?: string) => {
    switch (type) {
      case 'venda': return 'Venda';
      case 'troca': return 'Troca';
      case 'amostra': return 'Amostra';
      default: return 'Venda';
    }
  };

  const getRecurrenceLabel = (type?: string) => {
    switch (type) {
      case 'semanal': return 'Semanal';
      case 'quinzenal': return 'Quinzenal';
      case 'mensal': return 'Mensal';
      default: return 'Semanal';
    }
  };

  if (!card) return null;

  const statusInfo = getStatusInfo(card.status);
  const StatusIcon = statusInfo.icon;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto z-[9999]">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-3">
            <StatusIcon className={`h-6 w-6 ${statusInfo.iconColor}`} />
            <span>Detalhes da Venda</span>
            <Badge className={statusInfo.color}>
              {statusInfo.label}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          {/* Informações do Cliente */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                <User className="h-5 w-5 text-blue-600" />
                <span>Informações do Cliente</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-gray-600">Nome</p>
                  <p className="font-semibold text-lg">{card.customer.fantasyName || card.customer.name}</p>
                  {card.customer.fantasyName && card.customer.companyName && (
                    <p className="text-xs text-gray-500 mt-1">Razão Social: {card.customer.companyName}</p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-gray-600">Vendedor</p>
                  <p className="font-medium">{card.seller?.firstName} {card.seller?.lastName}</p>
                </div>
              </div>
              
              <div className="flex items-center space-x-2 text-gray-700">
                <EditablePhoneField 
                  customerId={card.customer.id}
                  phone={card.customer.phone}
                  onUpdate={() => queryClient.invalidateQueries({ queryKey: ['/api/sales-cards', card.id] })}
                />
                <WhatsAppButton 
                  phone={card.customer.phone} 
                  customerName={card.customer.fantasyName || card.customer.name}
                />
              </div>
              
              {/* Botão de Tipo de Atendimento */}
              <div className="flex items-center space-x-2">
                <div className="text-sm text-gray-600">Tipo de Atendimento:</div>
                <Button
                  variant={localVirtualService ? "default" : "outline"}
                  size="sm"
                  onClick={() => {
                    if (!isAdministrative) {
                      toast({
                        title: "Acesso Negado",
                        description: "Apenas usuários administrativos podem alterar o tipo de atendimento.",
                        variant: "destructive",
                      });
                      return;
                    }
                    toggleServiceTypeMutation.mutate({
                      customerId: card.customer.id,
                      virtualService: !localVirtualService
                    });
                  }}
                  className={`${
                    localVirtualService 
                      ? "bg-blue-500 hover:bg-blue-600 text-white" 
                      : "bg-green-500 hover:bg-green-600 text-white border-green-500"
                  } ${!isAdministrative ? 'opacity-60 cursor-not-allowed' : ''}`}
                  disabled={toggleServiceTypeMutation.isPending || !isAdministrative}
                  data-testid="button-service-type"
                >
                  {localVirtualService ? (
                    <>
                      <Monitor className="h-4 w-4 mr-1" />
                      Virtual
                    </>
                  ) : (
                    <>
                      <Users className="h-4 w-4 mr-1" />
                      Presencial
                    </>
                  )}
                </Button>
              </div>
              
              <div className="flex items-start space-x-2 text-gray-700">
                <MapPin className="h-4 w-4 mt-1" />
                <span>{card.customer.address}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openWaze((card as any).customerLatitude, (card as any).customerLongitude)}
                  className="ml-2 text-blue-600 hover:text-blue-700"
                  data-testid="button-waze"
                >
                  <Navigation className="h-4 w-4 mr-1" />
                  Google Maps
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Informações do Agendamento */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                <Calendar className="h-5 w-5 text-purple-600" />
                <span>Agendamento</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <p className="text-sm text-gray-600">Data</p>
                  <p className="font-medium">
                    {fmtCalendarioBR(card.scheduledDate)}
                  </p>
                </div>
                
                <div>
                  <p className="text-sm text-gray-600">Recorrência</p>
                  <p className="font-medium">{getRecurrenceLabel(card.recurrenceType)}</p>
                </div>
              </div>
              
              <div>
                <p className="text-sm text-gray-600">Dia da Rota</p>
                <p className="font-medium capitalize">{card.routeDay || 'Não definido'}</p>
              </div>
            </CardContent>
          </Card>

          {/* Informações da Venda */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                <DollarSign className="h-5 w-5 text-green-600" />
                <span>Detalhes da Venda</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <p className="text-sm text-gray-600">Tipo de Operação</p>
                  <div className="flex items-center space-x-2">
                    <Tag className="h-4 w-4 text-purple-500" />
                    <span className="font-medium text-purple-600">
                      {getOperationTypeLabel(card.operationType)}
                    </span>
                  </div>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Método de Pagamento</p>
                  <div className="flex items-center space-x-2">
                    <CreditCard className="h-4 w-4 text-blue-500" />
                    <span className="font-medium text-blue-600">
                      {getPaymentMethodLabel(card.paymentMethod)}
                    </span>
                  </div>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Valor da Venda</p>
                  <p className="text-2xl font-bold text-green-600">
                    {card.saleValue ? 
                      new Intl.NumberFormat('pt-BR', {
                        style: 'currency',
                        currency: 'BRL',
                      }).format(parseFloat(card.saleValue))
                      : 'Não registrado'
                    }
                  </p>
                </div>
              </div>

              {card.completedDate && (
                <div>
                  <p className="text-sm text-gray-600">Data de Finalização</p>
                  <p className="font-medium">
                    {new Date(card.completedDate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} às{' '}
                    {new Date(card.completedDate).toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit',
                      timeZone: 'America/Sao_Paulo'
                    })}
                  </p>
                </div>
              )}

              {card.noSaleReason && (
                <div>
                  <p className="text-sm text-gray-600">Motivo da Não Venda</p>
                  <p className="font-medium text-red-600">{({ com_estoque: 'Cliente com Estoque', com_debito: 'Cliente com Débito', estab_fechado: 'Estabelecimento Fechado', sem_retorno: 'Sem retorno do cliente', outro_motivo: 'Outro Motivo' } as Record<string, string>)[String(card.noSaleReason)] || card.noSaleReason}</p>
                </div>
              )}

              {/* Veículo Exclusivo */}
              {(card as any).exclusiveVehicle && (
                <div className="border-t border-gray-200 pt-4 mt-4">
                  <div className="flex items-center space-x-2 mb-2">
                    <Truck className="h-5 w-5 text-orange-600" />
                    <p className="text-sm font-semibold text-gray-700">Veículo Exclusivo</p>
                  </div>
                  <div className="ml-7">
                    <p className="text-sm text-gray-600 mb-2">Tipos de veículos:</p>
                    <div className="flex flex-wrap gap-2">
                      {((card as any).vehicleTypes || []).map((vehicle: string) => (
                        <Badge key={vehicle} variant="outline" className="bg-orange-50 text-orange-700 border-orange-300">
                          {vehicle === 'caminhao' ? '🚛 Caminhão' : vehicle === 'carro' ? '🚗 Carro' : vehicle === 'baruc' ? '🚐 Baruc' : '🏍️ Moto'}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Produtos Vendidos */}
          {card.products && card.products.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center space-x-2">
                  <Package className="h-5 w-5 text-blue-600" />
                  <span>Produtos Vendidos</span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {card.products.map((product, index) => (
                    <div key={index} className="flex items-center justify-between p-4 bg-gray-50 rounded-lg">
                      <div className="flex items-center space-x-3">
                        <ShoppingCart className="h-5 w-5 text-blue-500" />
                        <div>
                          <p className="font-medium text-gray-900">{product.name}</p>
                          <p className="text-sm text-gray-600">
                            Qtd: {product.quantity} | Preço unitário: {' '}
                            {new Intl.NumberFormat('pt-BR', {
                              style: 'currency',
                              currency: 'BRL',
                            }).format(product.unitPrice)}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-green-600">
                          {new Intl.NumberFormat('pt-BR', {
                            style: 'currency',
                            currency: 'BRL',
                          }).format(product.totalPrice)}
                        </p>
                      </div>
                    </div>
                  ))}
                  
                  {/* Total Geral */}
                  <div className="border-t pt-4 mt-4">
                    <div className="flex items-center justify-between">
                      <span className="text-lg font-semibold text-gray-900">Total Geral:</span>
                      <span className="text-2xl font-bold text-green-600">
                        {card.saleValue ? 
                          new Intl.NumberFormat('pt-BR', {
                            style: 'currency',
                            currency: 'BRL',
                          }).format(parseFloat(card.saleValue))
                          : 
                          new Intl.NumberFormat('pt-BR', {
                            style: 'currency',
                            currency: 'BRL',
                          }).format(
                            card.products.reduce((total, product) => total + product.totalPrice, 0)
                          )
                        }
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Observações */}
          {card.notes && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center space-x-2">
                  <FileText className="h-5 w-5 text-gray-600" />
                  <span>Observações</span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="bg-gray-50 p-4 rounded-lg">
                  <p className="whitespace-pre-wrap">{card.notes}</p>
                </div>
              </CardContent>
            </Card>
          )}

          {/* 📷 Fotos / imagens do CLIENTE VIRTUAL (nov/2026): o virtual não faz check-in, então
              as fotos do dia (print de conversa, foto enviada pelo cliente...) são anexadas aqui. */}
          {!!card?.customer?.virtualService && (card.customerId || card.customer?.id) && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center space-x-2">
                  <span>📷</span>
                  <span>Fotos / imagens</span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <VirtualFotosPanel
                  customerId={String(card.customerId || card.customer?.id)}
                  date={routeDate && /^\d{4}-\d{2}-\d{2}$/.test(routeDate) ? routeDate : getBrazilDateISO()}
                />
              </CardContent>
            </Card>
          )}

          {/* Bloco de integracao com ERP removido do formulario da Rota do Dia (04/08/2026). */}
        </div>

        {/* RASCUNHO: antes não havia NENHUM botão de ação para status 'draft' (só Editar Cadastro /
            Solicitar Alteração / Fechar) — o pedido salvo não tinha como seguir para o faturamento
            por aqui. "Retomar rascunho" abre a venda com os itens salvos; lá, "Confirmar e Finalizar"
            envia ao faturamento (com as mesmas travas: telefone, foto da troca, etc.). */}
        {card.status === 'draft' && (onResumeDraft || onStartSale) && (
          <div className="border-t pt-4 space-y-2">
            <Button
              onClick={() => { const c = displayCard || card; if (onResumeDraft) onResumeDraft(c); else if (onStartSale) onStartSale(c); }}
              className="w-full bg-green-600 hover:bg-green-700 text-white"
              data-testid="button-resume-draft"
            >
              <Send className="h-4 w-4 mr-2" />
              Retomar rascunho e enviar para faturamento
            </Button>
            <p className="text-xs text-gray-500 text-center">
              Abre a venda com os itens salvos. Revise e clique em <strong>Confirmar e Finalizar</strong> para enviar ao faturamento.
            </p>
          </div>
        )}

        {/* Botões para Pedidos Finalizados (venda concluída OU não-venda) */}
        {(card.status === 'completed' || card.status === 'no_sale') && (
          <div className="border-t pt-4 space-y-3">
            {/* Check-in continua disponível mesmo com pedido registrado, enquanto não houver check-in.
                (Antes o botão só existia nos status open/pending/... e sumia ao registrar o pedido.) */}
            {!checkedInToday && !virtualSemCheckin && (
              <Button
                onClick={handleCheckIn}
                disabled={isCheckingIn}
                variant="outline"
                className="w-full border-blue-600 text-blue-600 hover:bg-blue-50"
                data-testid="button-check-in-completed"
              >
                {isCheckingIn ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <LogIn className="h-4 w-4 mr-2" />
                )}
                Check-in
              </Button>
            )}
            {onStartSale && (
              <Button
                onClick={() => onStartSale(card)}
                className="w-full bg-green-600 hover:bg-green-700 text-white"
                data-testid="button-register-sale-completed"
              >
                <Package className="h-4 w-4 mr-2" />
                Registrar / Editar Pedido
              </Button>
            )}
            {/* Não Venda também disponível com pedido registrado (revisita sem compra no dia). */}
            {onStartNoSale && (
              <Button
                onClick={() => { if (onStartNoSale && displayCard) onStartNoSale(displayCard); }}
                variant="outline"
                className="w-full border-red-600 text-red-600 hover:bg-red-50"
                data-testid="button-no-sale-completed"
              >
                <Ban className="h-4 w-4 mr-2" />
                Não Venda
              </Button>
            )}
          </div>
        )}

        {/* Botões de Ação (inclui cards auto-cancelados, p/ permitir atendimento na Rota do Dia) */}
        {(card.status === 'open' || card.status === 'pending' || card.status === 'in_progress' || card.status === 'scheduled' || card.status === 'cancelled' || card.status === 'cancelado') && (
          <div className="border-t pt-4 space-y-4">
            {/* Check-in (o check-out foi desligado — a visita conclui no check-in) */}
            <div className="flex flex-wrap justify-center gap-3">
              <Button
                onClick={handleCheckIn}
                disabled={isCheckingIn || checkedInToday}
                variant="outline"
                className="border-blue-600 text-blue-600 hover:bg-blue-50"
                data-testid="button-check-in"
              >
                {isCheckingIn ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <LogIn className="h-4 w-4 mr-2" />
                )}
                {checkedInToday ? 'Check-in Realizado' : 'Check-in'}
              </Button>
            </div>

            {/* Informações de Check-in/Check-out — só o registro de HOJE (não o antigo do card permanente) */}
            {(checkedInToday || checkedOutToday) && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <h4 className="font-semibold text-gray-700 mb-3">Registro de Presença</h4>

                {checkedInToday && (
                  <div className="border-l-4 border-blue-500 pl-3 mb-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-blue-600 font-medium">✓ Check-in Realizado</span>
                      <span className="text-sm text-gray-600">{new Date(displayCard?.checkInTime).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</span>
                    </div>
                    {(displayCard?.checkInLatitude && displayCard?.checkInLongitude) && (
                      <div className="text-xs text-gray-500">
                        Localização: {parseFloat(displayCard.checkInLatitude).toFixed(6)}, {parseFloat(displayCard.checkInLongitude).toFixed(6)}
                      </div>
                    )}
                    {displayCard?.distanceToCustomer && (
                      <div className="text-xs text-gray-500 mt-1">
                        Distância até o cliente: {parseFloat(displayCard.distanceToCustomer).toFixed(0)}m
                      </div>
                    )}
                    {displayCard?.checkInPhotoUrl && displayCard.checkInPhotoUrl.length > 100 && (
                      <div className="mt-3">
                        <span className="text-xs text-gray-600 mb-1 block">Foto do check-in:</span>
                        <img
                          src={displayCard.checkInPhotoUrl}
                          alt="Foto do check-in"
                          className="w-full max-w-sm rounded-lg border border-gray-300 cursor-pointer hover:opacity-90 transition-opacity"
                          onClick={() => displayCard.checkInPhotoUrl && setFotoCheckinView(displayCard.checkInPhotoUrl)}
                          data-testid="img-check-in-photo"
                        />
                      </div>
                    )}
                  </div>
                )}

                {checkedOutToday && (
                  <div className="border-l-4 border-purple-500 pl-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-purple-600 font-medium">✓ Check-out Realizado</span>
                      <span className="text-sm text-gray-600">{new Date(displayCard?.checkOutTime).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</span>
                    </div>
                    {(displayCard?.checkOutLatitude && displayCard?.checkOutLongitude) && (
                      <div className="text-xs text-gray-500">
                        Localização: {parseFloat(displayCard.checkOutLatitude).toFixed(6)}, {parseFloat(displayCard.checkOutLongitude).toFixed(6)}
                      </div>
                    )}
                    {displayCard?.checkOutDistanceToCustomer && (
                      <div className="text-xs text-gray-500 mt-1">
                        Distância até o cliente: {parseFloat(displayCard.checkOutDistanceToCustomer).toFixed(0)}m
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Histórico de Pedidos */}
            {orderHistory && orderHistory.length > 0 && (
              <Card className="mt-4">
                <CardHeader>
                  <CardTitle className="flex items-center space-x-2">
                    <Package className="h-5 w-5 text-orange-600" />
                    <span>Histórico de Pedidos ({orderHistory.length})</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3 max-h-64 overflow-y-auto">
                    {orderHistory.map((order: any, index: number) => (
                      <div 
                        key={order.id} 
                        className="border-l-4 border-orange-500 pl-3 py-2 bg-gray-50 rounded-r"
                        data-testid={`order-history-${index}`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-semibold text-gray-800">
                            {new Date(order.orderDate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                          </span>
                          <Badge className={
                            order.status === 'completed' ? 'bg-green-500' :
                            order.status === 'cancelled' ? 'bg-red-500' :
                            'bg-blue-500'
                          }>
                            {order.status === 'completed' ? 'Concluído' :
                             order.status === 'cancelled' ? 'Cancelado' :
                             'Pendente'}
                          </Badge>
                        </div>
                        
                        <div className="text-sm space-y-1">
                          <div className="flex justify-between">
                            <span className="text-gray-600">Valor Total:</span>
                            <span className="font-medium text-green-600">
                              R$ {parseFloat(order.totalValue || '0').toFixed(2)}
                            </span>
                          </div>
                          
                          {order.products && order.products.length > 0 && (
                            <div className="mt-2">
                              <span className="text-gray-600 text-xs">Produtos:</span>
                              <ul className="list-disc list-inside text-xs text-gray-700 mt-1">
                                {order.products.slice(0, 3).map((product: any, idx: number) => (
                                  <li key={idx}>
                                    {product.name} - {product.quantity}x R$ {parseFloat(product.unitPrice || '0').toFixed(2)}
                                  </li>
                                ))}
                                {order.products.length > 3 && (
                                  <li className="text-gray-500 italic">
                                    ...e mais {order.products.length - 3} produto(s)
                                  </li>
                                )}
                              </ul>
                            </div>
                          )}
                          
                          {order.notes && (
                            <div className="mt-2 text-xs text-gray-600 italic">
                              Obs: {order.notes}
                            </div>
                          )}
                          
                          {order.invoiceNumber && (
                            <div className="mt-1 text-xs text-blue-600">
                              NF: {order.invoiceNumber}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Botões de Venda */}
            <div className="flex flex-wrap justify-center gap-3">
              <Button
                onClick={() => {
                  if (onStartSale && displayCard) {
                    onStartSale(displayCard);
                  }
                }}
                className="bg-green-600 hover:bg-green-700 text-white"
                data-testid="button-start-sale"
              >
                <CircleDollarSign className="h-4 w-4 mr-2" />
                EFETUAR VENDA
              </Button>
              <Button
                onClick={() => {
                  if (onStartNoSale && displayCard) {
                    onStartNoSale(displayCard);
                  }
                }}
                variant="outline"
                className="border-red-600 text-red-600 hover:bg-red-50"
                data-testid="button-start-no-sale"
              >
                <Ban className="h-4 w-4 mr-2" />
                Não Venda
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap justify-end items-center gap-3 pt-4">
          {/* ✏️ Editar cadastro do cliente (respeita o que o papel do usuário pode alterar). */}
          {card?.customer?.id && podeEditarCadastro && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => abrirEdicaoCadastro(String(card.customer!.id))}
              disabled={carregandoCadastro}
              data-testid="button-editar-cadastro"
            >
              {carregandoCadastro ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <UserCog className="h-4 w-4 mr-2" />}
              Editar Cadastro
            </Button>
          )}
          {/* 📋 Solicitar Alteração — abre a solicitação formal p/ este cliente. */}
          {card?.customer?.id && (
            <ChangeRequestControl
              entityType="customer"
              entityId={String(card.customer.id)}
              customerId={card.customer.id}
              entityName={card.customer.fantasyName || card.customer.name}
              sellerId={(card as any).sellerId ?? card.seller?.id}
            />
          )}
          <Button variant="outline" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </DialogContent>

      {clienteEdicao && (
        <CustomerEditModal
          isOpen={!!clienteEdicao}
          customer={clienteEdicao}
          onClose={() => {
            setClienteEdicao(null);
            queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
            if (card?.id) queryClient.invalidateQueries({ queryKey: ['/api/sales-cards', card.id] });
            queryClient.invalidateQueries({ queryKey: ['/api/daily-routes'] });
          }}
        />
      )}

      {/* Visualizador da foto do check-in (data URL não abre em nova aba no Chrome) */}
      <FotoViewer src={fotoCheckinView} onClose={() => setFotoCheckinView(null)} title="Foto do check-in" />

      {/* Modal de Check-In com foto */}
      {card && (
        <CheckInModal
          isOpen={showCheckInModal}
          onClose={() => setShowCheckInModal(false)}
          cardId={card.id}
          customerLatitude={card.customerLatitude}
          customerLongitude={card.customerLongitude}
          customerId={card.customer?.id ?? (card as any).customerId ?? null}
          sellerId={(card as any).sellerId ?? card.seller?.id ?? null}
          debt={customerDebt}
          onSuccess={async () => {
            await queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
            await queryClient.invalidateQueries({ queryKey: ['/api/sales-cards/by-day'], exact: false });
            
            // Refetch da query do modal para atualizar displayCard imediatamente
            await queryClient.refetchQueries({ queryKey: ['/api/sales-cards', card?.id] });
            await queryClient.refetchQueries({ queryKey: ['/api/sales-cards/by-day'], exact: false });
            
            setShowCheckInModal(false);
            toast({
              title: "Sucesso",
              description: "Check-in realizado! Você já pode fazer check-out.",
            });
          }}
        />
      )}
    </Dialog>
  );
}
