import { useState } from "react";
import { fmtCalendarioBR, fmtDataBR, fmtDataHoraBR } from '@shared/tempo';
import { useQuery, useMutation, useQueryClient } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest } from "@/lib/queryClient";
import { generateOrcamentoPdf } from "@/lib/orcamento-generator";
import { useLocation } from "wouter";
import { Monitor, MapPin, Upload, FileSpreadsheet, Trash2, AlertCircle, Send, Clock, Loader2, FileText, PlayCircle } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import SalesCardModal from "./SalesCardModal";
import SalesCardFilters from "./SalesCardFilters";
import SaleModal from "./SaleModal";
import SalesCardDetailsModal from "./SalesCardDetailsModal";
import SaleEditModal from "./SaleEditModal";
import NoSaleModal from "./NoSaleModal";
import WhatsAppButton from "./WhatsAppButton";
import { useDelegacaoMarks, TagDelegacao } from "@/components/SobDelegacaoBadge";
import type { SalesCardWithRelations } from "@shared/schema";

export default function SalesCards() {
  const [, navigate] = useLocation();
  const delegMarks = useDelegacaoMarks();
  // Deep-link: /?status=draft abre a tela ja filtrada em rascunhos (vindo do pipeline).
  const [statusFilter, setStatusFilter] = useState(() => {
    try {
      const s = new URLSearchParams(window.location.search).get('status');
      return s ? s : 'all';
    } catch {
      return 'all';
    }
  });
  const [routeFilter, setRouteFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingCard, setEditingCard] = useState<SalesCardWithRelations | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    type: 'sale' | 'no-sale' | null;
    card: SalesCardWithRelations | null;
  }>({ type: null, card: null });
  const [showSaleModal, setShowSaleModal] = useState(false);
  const [selectedCardForSale, setSelectedCardForSale] = useState<SalesCardWithRelations | null>(null);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedCardForDetails, setSelectedCardForDetails] = useState<SalesCardWithRelations | null>(null);
  const [showSaleEditModal, setShowSaleEditModal] = useState(false);
  const [selectedCardForEdit, setSelectedCardForEdit] = useState<SalesCardWithRelations | null>(null);
  const [showNoSaleModal, setShowNoSaleModal] = useState(false);
  const [selectedCardForNoSale, setSelectedCardForNoSale] = useState<SalesCardWithRelations | null>(null);
  const [showBulkImportDialog, setShowBulkImportDialog] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [showDeleteAllDialog, setShowDeleteAllDialog] = useState(false);
  const [discardDraftCard, setDiscardDraftCard] = useState<SalesCardWithRelations | null>(null);
  // (27/nov/2026) Filtros novos: periodo (data do card) para todos; vendedor so' para admin.
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sellerFilter, setSellerFilter] = useState('all');
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdminUser = (user as any)?.role === 'admin';

  // Construir query string para filtros
  const buildQueryString = () => {
    const params = new URLSearchParams();
    if (routeFilter && routeFilter !== 'all') params.append('route_day', routeFilter);
    if (statusFilter && statusFilter !== 'all') params.append('status', statusFilter);
    return params.toString() ? `?${params.toString()}` : '';
  };

  const { data: salesCards, isLoading } = useQuery({
    queryKey: ['/api/sales-cards', routeFilter, statusFilter],
    queryFn: () => fetch(`/api/sales-cards${buildQueryString()}`, { credentials: 'include' }).then(r => r.json()),
    retry: false,
  });

  // Contagem de rascunhos independente do filtro ativo (para o atalho no topo)
  const { data: draftCardsList } = useQuery({
    queryKey: ['/api/sales-cards', 'drafts-only'],
    queryFn: () => fetch('/api/sales-cards?status=draft', { credentials: 'include' }).then(r => r.json()),
    retry: false,
  });
  const draftCount = Array.isArray(draftCardsList) ? draftCardsList.length : 0;

  const updateCardMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      await apiRequest('PUT', `/api/sales-cards/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      setActionDialog({ type: null, card: null });
      toast({
        title: "Sucesso",
        description: "Card atualizado com sucesso!",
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

  const deleteCardMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest('DELETE', `/api/sales-cards/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      toast({
        title: "Sucesso",
        description: "Card excluído com sucesso!",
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

  // Descartar rascunho: volta o card ao estado "pendente" (visita limpa), sem apagar a visita agendada
  const discardDraftMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest('PUT', `/api/sales-cards/${id}`, {
        status: 'pending',
        products: [],
        saleValue: '0',
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      setDiscardDraftCard(null);
      toast({
        title: "Rascunho descartado",
        description: "O card voltou para a lista de visitas pendentes.",
      });
    },
    onError: (error) => {
      toast({
        title: "Erro ao descartar rascunho",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const sendToBillingMutation = useMutation({
    mutationFn: async (cardId: string) => {
      await apiRequest('POST', `/api/sales-cards/${cardId}/send-to-billing`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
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

  const bulkImportMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      
      const response = await fetch('/api/sales-cards/bulk-import', {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });
      
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Erro ao importar planilha');
      }
      
      return response.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      setShowBulkImportDialog(false);
      setImportFile(null);
      
      let description = data.message;
      
      // Se houver debugInfo, logar no console
      if (data.results?.debugInfo?.length > 0) {
        console.log('🔍 [DEBUG] Informações de importação de Sales Cards:', data.results.debugInfo);
        description += '\n\n🔍 Informações de debug disponíveis no console (F12).';
      }
      
      // Se houver erros, mostrar resumo detalhado
      if (data.results?.errors?.length > 0) {
        description += `\n\n❌ Erros encontrados: ${data.results.errors.length}`;
        
        // Se houver errorSummary, exibir contagem por tipo de erro
        if (data.results.errorSummary && Object.keys(data.results.errorSummary).length > 0) {
          description += '\n\nDetalhamento:';
          Object.entries(data.results.errorSummary).forEach(([errorType, count]) => {
            description += `\n- ${errorType}: ${count}`;
          });
        }
        
        description += '\n\nConsulte o console do navegador (F12) para ver os detalhes completos.';
        console.log('📋 Erros da importação:', data.results.errors);
      }
      
      toast({
        title: data.results?.errors?.length > 0 ? "Importação Concluída com Erros" : "Importação Concluída com Sucesso",
        description,
        variant: data.results?.errors?.length > 0 ? "default" : "default",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Erro na Importação",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteAllCardsMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest('DELETE', '/api/sales-cards');
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      setShowDeleteAllDialog(false);
      toast({
        title: "Sucesso",
        description: `${data.deletedCount} cards foram eliminados com sucesso!`,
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

  const handleBulkImport = () => {
    if (!importFile) {
      toast({
        title: "Erro",
        description: "Selecione um arquivo para importar",
        variant: "destructive",
      });
      return;
    }
    
    bulkImportMutation.mutate(importFile);
  };

  const handleStartService = (card: SalesCardWithRelations) => {
    updateCardMutation.mutate({
      id: card.id,
      data: { status: 'in_progress' }
    });
  };

  const handleFinalizeSale = (saleValue: number, notes?: string) => {
    if (!actionDialog.card) return;
    
    updateCardMutation.mutate({
      id: actionDialog.card.id,
      data: {
        status: 'completed',
        saleValue,
        completedDate: new Date(),
        notes
      }
    });
  };

  const handleMarkNoSale = (reason: string, notes?: string) => {
    if (!actionDialog.card) return;
    
    updateCardMutation.mutate({
      id: actionDialog.card.id,
      data: {
        status: 'no_sale',
        noSaleReason: reason,
        completedDate: new Date(),
        notes
      }
    });
  };

  // 💬 Criar conversa no chat do Integra
  const createChatConversationMutation = useMutation({
    mutationFn: async (data: { phone: string; customerName: string }) => {
      return apiRequest('/api/chat/conversations', 'POST', {
        customerPhone: data.phone,
        customerName: data.customerName
      });
    },
    onSuccess: () => {
      toast({
        title: "Sucesso",
        description: "Conversa criada! Redirecionando...",
      });
      setTimeout(() => {
        navigate('/telemarketing/atendimento');
      }, 500);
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

  const handleSendToBilling = (card: SalesCardWithRelations) => {
    if (!card.saleValue || parseFloat(card.saleValue) === 0) {
      toast({
        title: "Aviso",
        description: "Este card não possui uma venda registrada para enviar ao faturamento.",
        variant: "destructive",
      });
      return;
    }
    sendToBillingMutation.mutate(card.id);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed':
        return 'bg-green-100 text-green-800';
      case 'in_progress':
        return 'bg-yellow-100 text-yellow-800';
      case 'pending':
        return 'bg-blue-100 text-blue-800';
      case 'no_sale':
        return 'bg-red-100 text-red-800';
      case 'draft':
        return 'bg-amber-100 text-amber-800 border border-amber-300';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'completed':
        return 'Finalizado';
      case 'in_progress':
        return 'Em Atendimento';
      case 'pending':
        return 'Pendente';
      case 'no_sale':
        return 'Não Venda';
      case 'draft':
        return 'Rascunho';
      default:
        return status;
    }
  };

  // Gera o PDF do orçamento a partir dos dados salvos no rascunho (produtos,
  // forma de pagamento, operação, cliente, vendedor) — sem precisar "Retomar".
  const handleGerarOrcamento = (card: any) => {
    const prods = Array.isArray(card?.products) ? card.products : [];
    if (!prods.length) {
      toast({
        title: "Rascunho sem produtos",
        description: "Este rascunho não tem produtos para gerar o orçamento. Retome o pedido e adicione itens.",
        variant: "destructive",
      });
      return;
    }
    try {
      generateOrcamentoPdf({
        customer: card.customer,
        seller: card.seller,
        products: prods,
        paymentMethod: card.paymentMethod,
        boletoDays: card.boletoDays,
        operationType: card.operationType,
      });
      toast({ title: "Orçamento gerado", description: "O PDF do orçamento foi baixado." });
    } catch (e: any) {
      toast({ title: "Erro ao gerar orçamento", description: String(e?.message || e), variant: "destructive" });
    }
  };

  // Rascunho parado há N dias (a partir de updatedAt)
  const draftIdleDays = (card: SalesCardWithRelations): number => {
    const ref = (card as any).updatedAt || (card as any).createdAt;
    if (!ref) return 0;
    const diffMs = Date.now() - new Date(ref).getTime();
    return Math.max(0, Math.floor(diffMs / 86400000));
  };

  // Data do card no calendario local (YYYY-MM-DD) — mesma base de fmtCalendarioBR(scheduledDate).
  const cardDateISO = (card: any): string => {
    const raw = card?.scheduledDate || card?.createdAt;
    if (!raw) return '';
    const str = String(raw);
    if (/^\d{4}-\d{2}-\d{2}/.test(str) && str.length <= 10) return str.slice(0, 10);
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  };

  // Vendedores presentes nos cards carregados (so' admin usa o filtro).
  const sellerOptions = Array.isArray(salesCards)
    ? Array.from(new Map((salesCards as SalesCardWithRelations[])
        .filter((c: any) => c?.seller?.id)
        .map((c: any) => [String(c.seller.id), `${c.seller.firstName || ''} ${c.seller.lastName || ''}`.trim() || c.seller.email || 'Vendedor'])
      ).entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    : [];

  const filteredCards = salesCards?.filter((card: SalesCardWithRelations) => {
    // Filtro por status
    if (statusFilter !== 'all' && card.status !== statusFilter) {
      return false;
    }
    // Periodo (data do card)
    if (dateFrom || dateTo) {
      const d = cardDateISO(card);
      if (!d) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
    }
    // Vendedor (admin)
    if (isAdminUser && sellerFilter !== 'all' && String((card as any).seller?.id || (card as any).sellerId || '') !== sellerFilter) {
      return false;
    }
    
    // Filtro por pesquisa (nome fantasia ou CNPJ)
    if (searchQuery) {
      const query = searchQuery.toLowerCase().trim();
      const customerName = (card.customer?.fantasyName || card.customer?.name)?.toLowerCase() || '';
      const customerCnpj = card.customer?.cnpj?.replace(/\D/g, '') || '';
      const searchQueryClean = query.replace(/\D/g, '');
      
      const matchesName = customerName.includes(query);
      const matchesCnpj = searchQueryClean.length > 0 && customerCnpj.includes(searchQueryClean);
      
      if (!matchesName && !matchesCnpj) {
        return false;
      }
    }
    
    return true;
  }) || [];

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800">Cards de Venda</h2>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-6">
          {[...Array(6)].map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="p-6">
                <div className="h-32 bg-gray-200 rounded"></div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  const clearAllFilters = () => {
    setRouteFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
    setDateFrom('');
    setDateTo('');
    setSellerFilter('all');
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-gray-800">Cards de Venda</h2>
        <div className="flex gap-2">
          {draftCount > 0 && (
            <Button
              variant="outline"
              onClick={() => setStatusFilter(statusFilter === 'draft' ? 'all' : 'draft')}
              className={statusFilter === 'draft'
                ? 'border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200'
                : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'}
              title="Pedidos salvos como rascunho, ainda não enviados"
              data-testid="button-rascunhos"
            >
              <FileText className="w-4 h-4 mr-2" />
              Rascunhos ({draftCount})
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => setShowBulkImportDialog(true)}
            data-testid="button-bulk-import"
          >
            <Upload className="w-4 h-4 mr-2" />
            Importar Planilha
          </Button>
          {/* (E1, 05/set/2026) Botão "Eliminar Todos os Cards" removido: apagava TODOS os cards
              (db.delete sem WHERE). A rota responde 410. */}
          <Button
            className="bg-honest-blue hover:bg-blue-700"
            onClick={() => setShowModal(true)}
          >
            <i className="fas fa-plus mr-2"></i>Novo Card
          </Button>
        </div>
      </div>

      {/* Campo de Pesquisa */}
      <div className="flex items-center gap-4">
        <div className="flex-1 max-w-md">
          <div className="relative">
            <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
            <Input
              type="text"
              placeholder="Buscar por nome fantasia ou CNPJ..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10"
              data-testid="input-search-customer"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                data-testid="button-clear-search"
              >
                <i className="fas fa-times"></i>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Filtros */}
      <SalesCardFilters
        routeDay={routeFilter}
        status={statusFilter}
        onRouteChange={setRouteFilter}
        onStatusChange={setStatusFilter}
        onClearFilters={clearAllFilters}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        showSellerFilter={isAdminUser}
        sellerId={sellerFilter}
        sellerOptions={sellerOptions}
        onSellerChange={setSellerFilter}
      />

      {/* Sales Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-6">
        {filteredCards.length > 0 ? (
          filteredCards.map((card: SalesCardWithRelations) => (
            <Card 
              key={card.id} 
              className="overflow-hidden cursor-pointer hover:shadow-lg transition-shadow duration-200"
              onClick={() => {
                setSelectedCardForDetails(card);
                setShowDetailsModal(true);
              }}
            >
              <CardContent className="p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center space-x-2">
                    <Badge className={getStatusColor(card.status)}>
                      {getStatusLabel(card.status)}
                    </Badge>
                    {card.customer?.virtualService ? (
                      <Badge variant="outline" className="text-blue-600 border-blue-300 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-600 dark:text-blue-400">
                        <Monitor className="h-3 w-3 mr-1" />
                        Virtual
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="text-green-600 bg-green-50 dark:bg-green-900/20">
                        <MapPin className="h-3 w-3 mr-1" />
                        Presencial
                      </Badge>
                    )}
                    {card.status === 'draft' && draftIdleDays(card) >= 2 && (
                      <Badge className="bg-red-100 text-red-800 border border-red-300" title="Rascunho sem movimentação — retomar ou excluir">
                        <Clock className="h-3 w-3 mr-1" />
                        parado há {draftIdleDays(card)}d
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center space-x-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingCard(card);
                        setShowModal(true);
                      }}
                    >
                      <i className="fas fa-edit"></i>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteCardMutation.mutate(card.id);
                      }}
                    >
                      <i className="fas fa-trash"></i>
                    </Button>
                  </div>
                </div>
                
                <div className="space-y-3">
                  <div>
                    <h3 className="font-semibold text-gray-800"><TagDelegacao customerId={(card.customer as any)?.id ?? (card as any).customerId} marks={delegMarks} />{card.customer?.fantasyName || card.customer?.name || 'Cliente não encontrado'}</h3>
                    <p className="text-sm text-gray-600">{card.customer?.address || ''}</p>
                  </div>
                  
                  <div className="flex items-center space-x-4 text-sm text-gray-600">
                    <div className="flex items-center space-x-1">
                      <i className="fas fa-calendar"></i>
                      <span>
                        {fmtCalendarioBR(card.scheduledDate)}
                      </span>
                    </div>
                  </div>
                  
                  <div className="flex items-center space-x-1">
                    <i className="fas fa-phone text-gray-400"></i>
                    <span className="text-sm text-gray-600">{card.customer?.phone || 'Telefone não disponível'}</span>
                  </div>

                  {/* Informações de Pagamento e Operação */}
                  <div className="flex items-center space-x-4 text-sm">
                    <div className="flex items-center space-x-1">
                      <i className="fas fa-credit-card text-blue-500"></i>
                      <span className="font-medium text-blue-600">
                        {card.paymentMethod === 'a_vista' && 'À Vista'}
                        {card.paymentMethod === 'boleto' && 'Boleto'}
                        {card.paymentMethod === 'pix' && 'PIX'}
                        {!card.paymentMethod && 'À Vista'}
                      </span>
                    </div>
                    <div className="flex items-center space-x-1">
                      <i className="fas fa-tag text-purple-500"></i>
                      <span className="font-medium text-purple-600">
                        {card.operationType === 'venda' && 'Venda'}
                        {card.operationType === 'troca' && 'Troca'}
                        {card.operationType === 'amostra' && 'Amostra'}
                        {!card.operationType && 'Venda'}
                      </span>
                    </div>
                  </div>

                  {card.saleValue && (
                    <div className="text-right">
                      <p className="text-sm font-medium text-green-600">
                        {new Intl.NumberFormat('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        }).format(parseFloat(card.saleValue))}
                      </p>
                    </div>
                  )}
                </div>
                
                <div className="mt-6">
                  {card.status === 'draft' && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <Button
                        className="flex-1 min-w-[120px] bg-honest-blue hover:bg-blue-700"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCardForSale(card);
                          setShowSaleModal(true);
                        }}
                        data-testid="button-retomar-rascunho"
                      >
                        <PlayCircle className="h-4 w-4 mr-2" />
                        Retomar
                      </Button>
                      <Button
                        variant="outline"
                        className="text-honest-blue border-blue-300 hover:bg-blue-50"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleGerarOrcamento(card);
                        }}
                        title="Gerar PDF do orçamento com os itens deste rascunho"
                        data-testid="button-orcamento-rascunho"
                      >
                        <FileText className="h-4 w-4 mr-2" />
                        Orçamento
                      </Button>
                      <Button
                        variant="outline"
                        className="text-red-600 border-red-300 hover:bg-red-50"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDiscardDraftCard(card);
                        }}
                        data-testid="button-excluir-rascunho"
                      >
                        <Trash2 className="h-4 w-4 mr-2" />
                        Descartar
                      </Button>
                    </div>
                  )}
                  {card.status === 'pending' && (
                    <div className="flex items-center space-x-3">
                      <WhatsAppButton 
                        phone={card.customer.phone} 
                        customerName={card.customer.fantasyName || card.customer.name}
                        className="flex-1"
                      />
                      <Button
                        className="flex-1 bg-honest-blue hover:bg-blue-700"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStartService(card);
                        }}
                      >
                        Atender
                      </Button>
                    </div>
                  )}
                  
                  
                  {card.status === 'completed' && (
                    <div className="flex items-center space-x-2">
                      {(!card.omieOrderId || card.omieOrderId === null || card.omieOrderId === '') && (
                        <Button
                          className="bg-orange-500 hover:bg-orange-600 text-white"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSendToBilling(card);
                          }}
                          disabled={sendToBillingMutation.isPending}
                        >
                          {sendToBillingMutation.isPending ? (
                            <i className="fas fa-spinner fa-spin mr-2"></i>
                          ) : (
                            <i className="fas fa-paper-plane mr-2"></i>
                          )}
                          Enviar p/ Faturamento
                        </Button>
                      )}
                      {card.omieOrderId && card.omieOrderId !== null && card.omieOrderId !== '' && (
                        <Button
                          variant="outline"
                          className="text-green-600 border-green-600"
                          disabled
                        >
                          <i className="fas fa-check mr-2"></i>
                          Enviado
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <div className="col-span-full text-center py-12">
            <p className="text-gray-500">Nenhum card de venda encontrado</p>
          </div>
        )}
      </div>

      {/* Descartar Rascunho Dialog */}
      <Dialog open={!!discardDraftCard} onOpenChange={(o) => { if (!o) setDiscardDraftCard(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Descartar rascunho</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600">
            O pedido salvo em rascunho de{' '}
            <span className="font-semibold text-gray-800">
              {discardDraftCard?.customer?.fantasyName || discardDraftCard?.customer?.name}
            </span>{' '}
            será descartado e o card voltará para a lista de visitas pendentes. Os itens digitados serão perdidos. A visita agendada não é apagada.
          </p>
          <div className="flex justify-end space-x-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDiscardDraftCard(null)}
            >
              Cancelar
            </Button>
            <Button
              className="bg-red-500 hover:bg-red-600"
              onClick={() => discardDraftCard && discardDraftMutation.mutate(discardDraftCard.id)}
              disabled={discardDraftMutation.isPending}
              data-testid="button-confirm-discard-draft"
            >
              {discardDraftMutation.isPending ? 'Descartando...' : 'Descartar rascunho'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Sale Dialog */}
      <Dialog open={actionDialog.type === 'sale'} onOpenChange={() => setActionDialog({ type: null, card: null })}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>EFETUAR VENDA</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const formData = new FormData(e.currentTarget);
              const saleValue = parseFloat(formData.get('saleValue') as string);
              const notes = formData.get('notes') as string;
              handleFinalizeSale(saleValue, notes);
            }}
          >
            <div className="space-y-4">
              <div>
                <Label htmlFor="saleValue">Valor da Venda</Label>
                <Input
                  id="saleValue"
                  name="saleValue"
                  type="number"
                  step="0.01"
                  placeholder="0,00"
                  required
                />
              </div>
              <div>
                <Label htmlFor="notes">Observações</Label>
                <Textarea voice
                  id="notes"
                  name="notes"
                  placeholder="Observações sobre a venda..."
                />
              </div>
              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActionDialog({ type: null, card: null })}
                >
                  Cancelar
                </Button>
                <Button type="submit" className="bg-green-500 hover:bg-green-600">
                  EFETUAR VENDA
                </Button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* No Sale Dialog */}
      <Dialog open={actionDialog.type === 'no-sale'} onOpenChange={() => setActionDialog({ type: null, card: null })}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Marcar como Não Venda</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const formData = new FormData(e.currentTarget);
              const reason = formData.get('reason') as string;
              const notes = formData.get('notes') as string;
              handleMarkNoSale(reason, notes);
            }}
          >
            <div className="space-y-4">
              <div>
                <Label htmlFor="reason">Motivo</Label>
                <Select name="reason" required>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione o motivo" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sem_interesse">Sem interesse</SelectItem>
                    <SelectItem value="sem_dinheiro">Sem dinheiro</SelectItem>
                    <SelectItem value="fechado">Estabelecimento fechado</SelectItem>
                    <SelectItem value="outro_fornecedor">Já tem fornecedor</SelectItem>
                    <SelectItem value="outro">Outro motivo</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="notes">Observações</Label>
                <Textarea voice
                  id="notes"
                  name="notes"
                  placeholder="Detalhes sobre o motivo..."
                />
              </div>
              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActionDialog({ type: null, card: null })}
                >
                  Cancelar
                </Button>
                <Button type="submit" className="bg-red-500 hover:bg-red-600">
                  Confirmar
                </Button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Sales Card Modal */}
      {showModal && (
        <SalesCardModal
          isOpen={showModal}
          onClose={() => {
            setShowModal(false);
            setEditingCard(null);
          }}
          editingCard={editingCard}
        />
      )}

      {/* Sale Modal */}
      <SaleModal
        isOpen={showSaleModal}
        onClose={() => {
          setShowSaleModal(false);
          setSelectedCardForSale(null);
        }}
        salesCard={selectedCardForSale}
      />

      {/* Sales Card Details Modal */}
      <SalesCardDetailsModal
        isOpen={showDetailsModal}
        onClose={() => {
          setShowDetailsModal(false);
          setSelectedCardForDetails(null);
        }}
        card={selectedCardForDetails}
        onStartSale={(card) => {
          console.log('onStartSale called with card:', card.id);
          setShowDetailsModal(false);
          setSelectedCardForEdit(card);
          setShowSaleEditModal(true);
          console.log('Set showSaleEditModal to true');
        }}
        onStartNoSale={(card) => {
          setShowDetailsModal(false);
          setSelectedCardForNoSale(card);
          setShowNoSaleModal(true);
        }}
        // Rascunho: mesmo fluxo do botão "Retomar" da lista (SaleModal com os itens salvos).
        onResumeDraft={(card) => {
          setShowDetailsModal(false);
          setSelectedCardForDetails(null);
          setSelectedCardForSale(card);
          setShowSaleModal(true);
        }}
      />

      {/* Sale Edit Modal */}
      <SaleEditModal
        isOpen={showSaleEditModal}
        onClose={() => {
          setShowSaleEditModal(false);
          setSelectedCardForEdit(null);
        }}
        card={selectedCardForEdit}
      />

      {/* No Sale Modal */}
      <NoSaleModal
        isOpen={showNoSaleModal}
        onClose={() => {
          setShowNoSaleModal(false);
          setSelectedCardForNoSale(null);
        }}
        card={selectedCardForNoSale}
      />

      {/* Bulk Import Dialog */}
      <Dialog open={showBulkImportDialog} onOpenChange={setShowBulkImportDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5" />
              Importação em Massa de Cards
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm text-blue-900">Formato da Planilha</h4>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    window.open('/api/sales-cards/template', '_blank');
                  }}
                  className="text-xs"
                  data-testid="button-download-template"
                >
                  <FileSpreadsheet className="w-3 h-3 mr-1" />
                  Baixar Modelo
                </Button>
              </div>
              <p className="text-sm text-blue-800">
                A planilha deve conter as seguintes colunas:
              </p>
              <ul className="list-disc list-inside text-sm text-blue-800 space-y-1">
                <li><strong>ROTA</strong>: Dia da semana (SEGUNDA-FEIRA, TERÇA-FEIRA, etc.)</li>
                <li><strong>CNPJ/CPF</strong>: CNPJ do cliente (obrigatório)</li>
                <li><strong>Cliente (Nome Fantasia)</strong>: Nome do cliente</li>
                <li><strong>FREQUENCIA</strong>: SEMANAL, QUINZENAL ou MENSAL</li>
              </ul>
              <p className="text-xs text-blue-700 mt-2">
                💡 Se o CNPJ não existir no sistema, o cliente será cadastrado automaticamente via Receita Federal.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="import-file">Selecionar Arquivo</Label>
              <Input
                id="import-file"
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setImportFile(file);
                }}
                data-testid="input-import-file"
              />
              {importFile && (
                <p className="text-sm text-gray-600">
                  Arquivo selecionado: {importFile.name}
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setShowBulkImportDialog(false);
                  setImportFile(null);
                }}
                data-testid="button-cancel-import"
              >
                Cancelar
              </Button>
              <Button
                onClick={handleBulkImport}
                disabled={!importFile || bulkImportMutation.isPending}
                className="bg-honest-blue hover:bg-blue-700"
                data-testid="button-confirm-import"
              >
                {bulkImportMutation.isPending ? (
                  <>
                    <i className="fas fa-spinner fa-spin mr-2"></i>
                    Importando...
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4 mr-2" />
                    Importar
                  </>
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete All Cards Confirmation Dialog */}
      <AlertDialog open={showDeleteAllDialog} onOpenChange={setShowDeleteAllDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Tem certeza que deseja eliminar todos os cards?</AlertDialogTitle>
            <AlertDialogDescription>
              Esta ação não pode ser desfeita. Todos os cards de vendas serão permanentemente eliminados do sistema.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-all">
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteAllCardsMutation.mutate()}
              disabled={deleteAllCardsMutation.isPending}
              className="bg-red-600 hover:bg-red-700"
              data-testid="button-confirm-delete-all"
            >
              {deleteAllCardsMutation.isPending ? (
                <>
                  <i className="fas fa-spinner fa-spin mr-2"></i>
                  Eliminando...
                </>
              ) : (
                'Eliminar Todos'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}
