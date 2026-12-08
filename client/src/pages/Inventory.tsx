import { useState, useMemo } from 'react';
import { useLocation } from 'wouter';
import { useTableSort, SortableTh } from "@/lib/tableTools";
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
import { toast } from '@/hooks/use-toast';
import BackToDashboardButton from '@/components/BackToDashboardButton';
import {
  Package, Plus, Edit, Trash2, RefreshCw, ArrowRightLeft, Lock, Unlock,
  Loader2, Search, AlertTriangle, CheckCircle2, Archive,
  TrendingDown, TrendingUp, History
} from 'lucide-react';

interface InventoryLot {
  id: string;
  productId: string;
  instanceId: string;
  stockType: 'in_use' | 'blocked';
  lotNumber: string;
  quantity: string;
  minQuantity: string;
  isActive: boolean;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  // Trava de transferencia (server/lot-lock.ts): lote em pedido/NF de
  // transferencia entre filiais. Renomear/Excluir ficam indisponiveis;
  // quantidade e bloquear/desbloquear continuam liberados (05/out/2026).
  transferLock?: { reason: string; orderNumber: string | null; invoiceNumber: number | null } | null;
  // Responsavel pelo desbloqueio (recebimento com conferencia, 22/out/2026).
  desbloqueadoPor?: string | null;
  desbloqueadoPorNome?: string | null;
  desbloqueadoEm?: string | null;
  recebimentoId?: string | null;
}

interface InventoryMovement {
  id: string;
  lotId: string;
  productId: string;
  instanceId: string;
  movementType: string;
  quantity: string;
  previousQuantity: string;
  newQuantity: string;
  sourceType: string;
  sourceId: string | null;
  lotNumber: string;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
}

interface Product {
  id: string;
  name: string;
  omieInstanceId?: string;
}

interface OmieInstance {
  id: string;
  name: string;
  shortCode: string;
}

interface InventorySummary {
  lots: (InventoryLot & { product: Product | null; instance: OmieInstance | null })[];
  totalProducts: number;
  totalInstances: number;
  totalInUse: number;
  totalBlocked: number;
}

const INSTANCE_COLORS: Record<string, string> = {
  'GYN': 'bg-blue-100 text-blue-800 border-blue-300',
  'BSB': 'bg-green-100 text-green-800 border-green-300',
  'UBR': 'bg-purple-100 text-purple-800 border-purple-300',
  'default': 'bg-gray-100 text-gray-800 border-gray-300',
};

function getInstanceColor(code: string) {
  return INSTANCE_COLORS[code] || INSTANCE_COLORS['default'];
}

export default function Inventory() {
  const [, setLocation] = useLocation();
  const [activeTab, setActiveTab] = useState('lots');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterInstance, setFilterInstance] = useState('all');
  const [filterStockType, setFilterStockType] = useState('all');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editingLot, setEditingLot] = useState<InventoryLot | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);

  const [formData, setFormData] = useState({
    productId: '',
    instanceId: '',
    stockType: 'in_use' as 'in_use' | 'blocked',
    lotNumber: '',
    quantity: '',
    minQuantity: '0',
    notes: '',
  });
  // Motivo do ajuste de saldo: obrigatorio quando a quantidade muda (o servidor recusa sem ele).
  const [motivoAjuste, setMotivoAjuste] = useState('');
  // Bloquear / Desbloquear: move saldo (total ou parcial) para o lote de mesmo
  // numero do outro tipo (POST /api/inventory/lots/:id/mover-tipo).
  const [moverLot, setMoverLot] = useState<(InventoryLot & { product?: Product | null }) | null>(null);
  const [moverQty, setMoverQty] = useState('');
  const [moverMotivo, setMoverMotivo] = useState('');

  const summaryQuery = useQuery<InventorySummary>({
    queryKey: ['/api/inventory/summary'],
  });

  const lotsQuery = useQuery<InventoryLot[]>({
    queryKey: ['/api/inventory/lots'],
  });

  const movementsQuery = useQuery<InventoryMovement[]>({
    queryKey: ['/api/inventory/movements'],
    enabled: activeTab === 'movements',
  });

  const productsQuery = useQuery<Product[]>({
    queryKey: ['/api/products'],
  });

  const instancesQuery = useQuery<OmieInstance[]>({
    queryKey: ['/api/companies'],
  });

  const createMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      const res = await apiRequest('POST', '/api/inventory/lots', data);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/lots'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/summary'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/movements'] });
      setShowCreateDialog(false);
      resetForm();
      toast({ title: 'Lote criado com sucesso' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao criar lote', description: err.message, variant: 'destructive' });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      const res = await apiRequest('PUT', `/api/inventory/lots/${id}`, data);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/lots'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/summary'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/movements'] });
      setShowEditDialog(false);
      setEditingLot(null);
      toast({ title: 'Lote atualizado com sucesso' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao atualizar lote', description: err.message, variant: 'destructive' });
    },
  });

  const moverTipoMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: { stockType: 'in_use' | 'blocked'; quantity: string; motivo: string } }) => {
      const res = await apiRequest('POST', `/api/inventory/lots/${id}/mover-tipo`, data);
      return res;
    },
    onSuccess: (_r: any, vars) => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/lots'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/summary'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/movements'] });
      setMoverLot(null);
      toast({ title: vars.data.stockType === 'in_use' ? 'Estoque desbloqueado' : 'Estoque bloqueado' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao mover estoque', description: err.message, variant: 'destructive' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest('DELETE', `/api/inventory/lots/${id}`);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/lots'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/summary'] });
      toast({ title: 'Lote excluído com sucesso' });
    },
    onError: (err: any) => {
      toast({ title: 'Erro ao excluir lote', description: err.message, variant: 'destructive' });
    },
  });

  const resetForm = () => {
    setFormData({
      productId: '',
      instanceId: '',
      stockType: 'in_use',
      lotNumber: '',
      quantity: '',
      minQuantity: '0',
      notes: '',
    });
  };

  const products = productsQuery.data || [];
  const instances = instancesQuery.data || [];

  const productMap = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const instanceMap = useMemo(() => new Map(instances.map(i => [i.id, i])), [instances]);
  const { sortKey, sortDir, toggleSort, sortRows } = useTableSort();

  const filteredLots = useMemo(() => {
    const lots = summaryQuery.data?.lots || [];
    return lots.filter(lot => {
      if (filterInstance !== 'all' && lot.instanceId !== filterInstance) return false;
      if (filterStockType !== 'all' && lot.stockType !== filterStockType) return false;
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const productName = lot.product?.name || '';
        const lotNumber = lot.lotNumber || '';
        if (!productName.toLowerCase().includes(term) && !lotNumber.toLowerCase().includes(term)) return false;
      }
      return true;
    });
  }, [summaryQuery.data?.lots, filterInstance, filterStockType, searchTerm]);

  // FINALIZADO (Flavio, 04/out/2026): lote sem saldo sai da lista principal e vai
  // para a aba "Estoques Finalizados". Na lista principal: em uso primeiro,
  // bloqueados (fila de reposicao, entrada por transferencia) no final.
  const isFinalizado = (lot: { quantity: string }) => (parseFloat(lot.quantity || '0') || 0) <= 0;
  const finalizedLots = useMemo(() => filteredLots.filter(isFinalizado), [filteredLots]);
  const activeLots = useMemo(() => filteredLots.filter(l => !isFinalizado(l)), [filteredLots]);

  const groupBy = (list: typeof filteredLots) => {
    const groups: Record<string, typeof filteredLots> = {};
    for (const lot of list) {
      const key = lot.instanceId;
      if (!groups[key]) groups[key] = [];
      groups[key].push(lot);
    }
    return groups;
  };
  const finalizedByInstance = useMemo(() => groupBy(finalizedLots), [finalizedLots]);

  const groupedByInstance = useMemo(() => {
    const groups: Record<string, typeof filteredLots> = {};
    for (const lot of activeLots) {
      const key = lot.instanceId;
      if (!groups[key]) groups[key] = [];
      groups[key].push(lot);
    }
    return groups;
  }, [activeLots]);

  // Em uso no topo, bloqueados no fim; dentro de cada tipo vale a ordenacao da coluna
  // escolhida (sem coluna escolhida, bloqueados ficam na ordem de chegada = FIFO).
  const orderLots = (list: any[]) => {
    const getVal = (lot: any, key: string) => { switch (key) { case 'produto': return (lot.product && lot.product.name) || lot.productId || ''; case 'tipo': return lot.stockType || ''; case 'lote': return lot.lotNumber || ''; case 'qty': return parseFloat(lot.quantity || '0'); case 'minQty': return parseFloat(lot.minQuantity || '0'); case 'status': return (parseFloat(lot.minQuantity || '0') > 0 && parseFloat(lot.quantity || '0') <= parseFloat(lot.minQuantity || '0')) ? 0 : 1; default: return ''; } };
    const emUso = sortRows(list.filter(l => l.stockType === 'in_use'), getVal);
    const bloqueados = sortRows(list.filter(l => l.stockType !== 'in_use'), getVal);
    return [...emUso, ...bloqueados];
  };


  const renderInstanceGroups = (groups: Record<string, any[]>, finalizados = false) => (
    Object.entries(groups).map(([instanceId, lots]) => {
                const instance = instanceMap.get(instanceId);
                const colorClass = getInstanceColor(instance?.shortCode || 'default');
                return (
                  <Card key={instanceId} className="mb-4">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <Badge variant="outline" className={`${colorClass} border px-3 py-1`}>
                          {instance?.shortCode || instanceId}
                        </Badge>
                        <span className="text-gray-700 dark:text-gray-300">{instance?.name || 'Instância Desconhecida'}</span>
                        <Badge variant="secondary" className="ml-auto">{lots.length} lotes</Badge>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <SortableTh label="Produto" colKey="produto" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                              <SortableTh label="Tipo" colKey="tipo" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                              <SortableTh label="Lote" colKey="lote" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                              <SortableTh label="Quantidade" colKey="qty" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="right" className="sticky top-0 z-20 bg-background h-12 px-4 text-right align-middle font-medium text-muted-foreground" />
                              <SortableTh label="Qtd. Mínima" colKey="minQty" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="right" className="sticky top-0 z-20 bg-background h-12 px-4 text-right align-middle font-medium text-muted-foreground" />
                              <SortableTh label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="sticky top-0 z-20 bg-background h-12 px-4 text-left align-middle font-medium text-muted-foreground" />
                              <TableHead className="text-right">Ações</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {orderLots(lots).map(lot => {
                              const qty = parseFloat(lot.quantity);
                              const minQty = parseFloat(lot.minQuantity || '0');
                              const isLow = minQty > 0 && qty <= minQty;
                              return (
                                <TableRow key={lot.id} className={isLow ? 'bg-red-50 dark:bg-red-950/20' : ''}>
                                  <TableCell className="font-medium">
                                    {lot.product?.name || lot.productId}
                                  </TableCell>
                                  <TableCell>
                                    {lot.stockType === 'in_use' ? (
                                      <Badge className="bg-green-100 text-green-800 border-green-300">Em Uso</Badge>
                                    ) : (
                                      <Badge className="bg-amber-100 text-amber-800 border-amber-300">Bloqueado</Badge>
                                    )}
                                    {lot.desbloqueadoPorNome && (
                                      <div className="text-[11px] text-muted-foreground mt-0.5 whitespace-nowrap" title={`Desbloqueado por ${lot.desbloqueadoPorNome}${lot.desbloqueadoEm ? ' em ' + new Date(lot.desbloqueadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : ''}${lot.recebimentoId ? ' (recebimento conferido)' : ''}`}>
                                        <Unlock className="inline h-3 w-3 mr-0.5 text-green-700" />
                                        {lot.desbloqueadoPorNome}{lot.desbloqueadoEm ? ` · ${new Date(lot.desbloqueadoEm).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''}
                                      </div>
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    <code className="text-sm bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">
                                      {lot.lotNumber}
                                    </code>
                                  </TableCell>
                                  <TableCell className="text-right font-mono">
                                    <span className={isLow ? 'text-red-600 font-bold' : ''}>
                                      {qty.toFixed(2)}
                                    </span>
                                  </TableCell>
                                  <TableCell className="text-right font-mono text-gray-500">
                                    {minQty.toFixed(2)}
                                  </TableCell>
                                  <TableCell>
                                    {isFinalizado(lot) ? (
                                      <Badge variant="secondary" className={qty < 0 ? 'bg-red-100 text-red-800' : 'bg-gray-200 text-gray-700'}>
                                        {qty < 0 ? 'Finalizado (saldo negativo)' : 'Finalizado'}
                                      </Badge>
                                    ) : !lot.isActive ? (
                                      <Badge variant="secondary">Inativo</Badge>
                                    ) : isLow ? (
                                      <Badge variant="destructive" className="flex items-center gap-1 w-fit">
                                        <AlertTriangle className="h-3 w-3" />
                                        Estoque Baixo
                                      </Badge>
                                    ) : (
                                      <Badge variant="outline" className="text-green-600 border-green-300 flex items-center gap-1 w-fit">
                                        <CheckCircle2 className="h-3 w-3" />
                                        Normal
                                      </Badge>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-right">
                                    <div className="flex justify-end items-center gap-1">
                                      {lot.transferLock && (
                                        <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 gap-1 font-normal cursor-help mr-1"
                                          title={lot.transferLock.reason}>
                                          <Lock className="h-3 w-3" />
                                          {lot.transferLock.invoiceNumber ? `NF-e ${lot.transferLock.invoiceNumber}` : (lot.transferLock.orderNumber || 'transferência')}
                                        </Badge>
                                      )}
                                      {!finalizados && qty > 0 && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className={lot.stockType === 'in_use' ? 'text-amber-700 hover:text-amber-900' : 'text-green-700 hover:text-green-900'}
                                          title={lot.stockType === 'in_use' ? 'Bloquear estoque' : 'Conferir recebimento e desbloquear'}
                                          onClick={() => lot.stockType === 'in_use' ? handleMoverTipo(lot) : setLocation(`/recebimento-estoque?lot=${lot.id}`)}
                                        >
                                          {lot.stockType === 'in_use' ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
                                        </Button>
                                      )}
                                      <Button variant="ghost" size="sm" onClick={() => handleEdit(lot)}>
                                        <Edit className="h-4 w-4" />
                                      </Button>
                                      {!lot.transferLock && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className="text-red-500 hover:text-red-700"
                                          onClick={() => handleDelete(lot)}
                                        >
                                          <Trash2 className="h-4 w-4" />
                                        </Button>
                                      )}
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
  );

  const handleCreate = () => {
    if (!formData.productId || !formData.instanceId || !formData.lotNumber || !formData.quantity) {
      toast({ title: 'Preencha todos os campos obrigatórios', variant: 'destructive' });
      return;
    }
    createMutation.mutate(formData);
  };

  const handleEdit = (lot: InventoryLot) => {
    setEditingLot(lot);
    setFormData({
      productId: lot.productId,
      instanceId: lot.instanceId,
      stockType: lot.stockType,
      lotNumber: lot.lotNumber,
      quantity: lot.quantity,
      minQuantity: lot.minQuantity || '0',
      notes: lot.notes || '',
    });
    setMotivoAjuste('');
    setShowEditDialog(true);
  };

  const quantidadeMudou = !!editingLot && Math.abs((parseFloat(formData.quantity) || 0) - (parseFloat(editingLot.quantity) || 0)) > 1e-9;
  const faltaMotivo = quantidadeMudou && motivoAjuste.trim().length < 3;

  const handleUpdate = () => {
    if (!editingLot) return;
    if (faltaMotivo) {
      toast({ title: 'Informe o motivo do ajuste de saldo', description: 'A quantidade mudou — escreva o motivo (mínimo 3 caracteres) para salvar.', variant: 'destructive' });
      document.getElementById('motivo-ajuste-lote')?.focus();
      return;
    }
    updateMutation.mutate({
      id: editingLot.id,
      data: {
        lotNumber: formData.lotNumber,
        quantity: formData.quantity,
        minQuantity: formData.minQuantity,
        notes: formData.notes,
        isActive: editingLot.isActive,
        motivo: motivoAjuste,
      },
    });
  };

  const handleMoverTipo = (lot: InventoryLot & { product?: Product | null }) => {
    setMoverLot(lot);
    setMoverQty(String(parseFloat(lot.quantity) || 0));
    setMoverMotivo('');
  };

  const moverQtyNum = parseFloat(moverQty) || 0;
  const moverSaldo = moverLot ? (parseFloat(moverLot.quantity) || 0) : 0;
  const moverValido = !!moverLot && moverQtyNum > 0 && moverQtyNum - moverSaldo <= 1e-9 && moverMotivo.trim().length >= 3;

  const handleConfirmMoverTipo = () => {
    if (!moverLot || !moverValido) return;
    moverTipoMutation.mutate({
      id: moverLot.id,
      data: {
        stockType: moverLot.stockType === 'in_use' ? 'blocked' : 'in_use',
        quantity: moverQty,
        motivo: moverMotivo.trim(),
      },
    });
  };

  const handleDelete = (lot: InventoryLot) => {
    if (confirm(`Deseja excluir o lote ${lot.lotNumber}?`)) {
      deleteMutation.mutate(lot.id);
    }
  };

  const isLoading = summaryQuery.isLoading || productsQuery.isLoading || instancesQuery.isLoading;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-4 md:p-6">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <BackToDashboardButton />
            <div>
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Package className="h-7 w-7 text-blue-600" />
                Gestão de Estoque
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Controle de lotes, estoque em uso e bloqueado por instância
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                queryClient.invalidateQueries({ queryKey: ['/api/inventory/summary'] });
                queryClient.invalidateQueries({ queryKey: ['/api/inventory/lots'] });
                queryClient.invalidateQueries({ queryKey: ['/api/inventory/movements'] });
              }}
            >
              <RefreshCw className="h-4 w-4 mr-1" />
              Atualizar
            </Button>
            <Button
              size="sm"
              onClick={() => { resetForm(); setShowCreateDialog(true); }}
            >
              <Plus className="h-4 w-4 mr-1" />
              Novo Lote
            </Button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <Card>
            <CardContent className="pt-4 pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500 uppercase">Produtos</p>
                  <p className="text-2xl font-bold">{summaryQuery.data?.totalProducts || 0}</p>
                </div>
                <Package className="h-8 w-8 text-blue-500 opacity-50" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500 uppercase">Instâncias</p>
                  <p className="text-2xl font-bold">{summaryQuery.data?.totalInstances || 0}</p>
                </div>
                <Archive className="h-8 w-8 text-purple-500 opacity-50" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500 uppercase">Estoque em Uso</p>
                  <p className="text-2xl font-bold text-green-600">{(summaryQuery.data?.totalInUse || 0).toFixed(0)}</p>
                </div>
                <TrendingUp className="h-8 w-8 text-green-500 opacity-50" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500 uppercase">Estoque Bloqueado</p>
                  <p className="text-2xl font-bold text-amber-600">{(summaryQuery.data?.totalBlocked || 0).toFixed(0)}</p>
                </div>
                <AlertTriangle className="h-8 w-8 text-amber-500 opacity-50" />
              </div>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="lots">
              <Package className="h-4 w-4 mr-1" />
              Lotes de Estoque
            </TabsTrigger>
            <TabsTrigger value="finalized">
              <CheckCircle2 className="h-4 w-4 mr-1" />
              Estoques Finalizados ({finalizedLots.length})
            </TabsTrigger>
            <TabsTrigger value="movements">
              <History className="h-4 w-4 mr-1" />
              Movimentações
            </TabsTrigger>
          </TabsList>

          <TabsContent value="lots" className="mt-4">
            {/* Filters */}
            <div className="flex flex-wrap gap-3 mb-4">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Buscar por produto ou lote..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
              <Select value={filterInstance} onValueChange={setFilterInstance}>
                <SelectTrigger className="w-[180px]">
                  <SelectValue placeholder="Instância" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas Instâncias</SelectItem>
                  {instances.map(i => (
                    <SelectItem key={i.id} value={i.id}>{i.shortCode} - {i.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterStockType} onValueChange={setFilterStockType}>
                <SelectTrigger className="w-[180px]">
                  <SelectValue placeholder="Tipo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos os Tipos</SelectItem>
                  <SelectItem value="in_use">Em Uso</SelectItem>
                  <SelectItem value="blocked">Bloqueado</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {isLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
              </div>
            ) : activeLots.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-gray-500">
                  <Package className="h-12 w-12 mx-auto mb-3 opacity-30" />
                  <p>Nenhum lote de estoque encontrado</p>
                  <p className="text-sm mt-1">Crie um novo lote para começar a controlar seu estoque</p>
                </CardContent>
              </Card>
            ) : (
              renderInstanceGroups(groupedByInstance)

            )}
          </TabsContent>

          <TabsContent value="finalized" className="mt-4">
            {isLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
              </div>
            ) : finalizedLots.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-gray-500">
                  <CheckCircle2 className="h-12 w-12 mx-auto mb-3 opacity-30" />
                  <p>Nenhum estoque finalizado</p>
                  <p className="text-sm mt-1">Lotes que zeram o saldo aparecem aqui automaticamente</p>
                </CardContent>
              </Card>
            ) : (
              renderInstanceGroups(finalizedByInstance, true)
            )}
          </TabsContent>

          <TabsContent value="movements" className="mt-4">
            {movementsQuery.isLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
              </div>
            ) : (
              <Card>
                <CardContent className="pt-4">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Data/Hora</TableHead>
                          <TableHead>Produto</TableHead>
                          <TableHead>Instância</TableHead>
                          <TableHead>Tipo</TableHead>
                          <TableHead>Lote</TableHead>
                          <TableHead className="text-right">Quantidade</TableHead>
                          <TableHead>Origem</TableHead>
                          <TableHead>Notas</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {(movementsQuery.data || []).length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={8} className="text-center py-8 text-gray-500">
                              Nenhuma movimentação encontrada
                            </TableCell>
                          </TableRow>
                        ) : (
                          (movementsQuery.data || []).map(mov => {
                            const product = productMap.get(mov.productId);
                            const instance = instanceMap.get(mov.instanceId);
                            const qty = parseFloat(mov.quantity);
                            return (
                              <TableRow key={mov.id}>
                                <TableCell className="text-sm whitespace-nowrap">
                                  {new Date(mov.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                                </TableCell>
                                <TableCell className="font-medium">
                                  {product?.name || mov.productId}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={getInstanceColor(instance?.shortCode || 'default')}>
                                    {instance?.shortCode || mov.instanceId}
                                  </Badge>
                                </TableCell>
                                <TableCell>
                                  <MovementTypeBadge type={mov.movementType} />
                                </TableCell>
                                <TableCell>
                                  <code className="text-sm bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">
                                    {mov.lotNumber}
                                  </code>
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                  <span className={qty >= 0 ? 'text-green-600' : 'text-red-600'}>
                                    {qty >= 0 ? '+' : ''}{qty.toFixed(2)}
                                  </span>
                                  <span className="text-gray-400 text-xs ml-1">
                                    ({mov.previousQuantity} → {mov.newQuantity})
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <SourceTypeBadge type={mov.sourceType} sourceId={mov.sourceId} />
                                </TableCell>
                                <TableCell className="text-sm text-gray-500 max-w-[200px] truncate">
                                  {mov.notes}
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Create Lot Dialog */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Novo Lote de Estoque</DialogTitle>
            <DialogDescription>Cadastre um novo lote de estoque para controle</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Produto *</Label>
              <Select value={formData.productId} onValueChange={(v) => setFormData({...formData, productId: v})}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione o produto" />
                </SelectTrigger>
                <SelectContent className="max-h-[300px]">
                  {products.map(p => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Instância *</Label>
              <Select value={formData.instanceId} onValueChange={(v) => setFormData({...formData, instanceId: v})}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione a instância" />
                </SelectTrigger>
                <SelectContent>
                  {instances.map(i => (
                    <SelectItem key={i.id} value={i.id}>{i.shortCode} - {i.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Tipo de Estoque *</Label>
              <Select value={formData.stockType} onValueChange={(v: 'in_use' | 'blocked') => setFormData({...formData, stockType: v})}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in_use">Em Uso</SelectItem>
                  <SelectItem value="blocked">Bloqueado</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Número do Lote *</Label>
              <Input
                value={formData.lotNumber}
                onChange={(e) => setFormData({...formData, lotNumber: e.target.value})}
                placeholder="Ex: LOTE-2026-001"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Quantidade *</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formData.quantity}
                  onChange={(e) => setFormData({...formData, quantity: e.target.value})}
                  placeholder="0.00"
                />
              </div>
              <div>
                <Label>Qtd. Mínima</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formData.minQuantity}
                  onChange={(e) => setFormData({...formData, minQuantity: e.target.value})}
                  placeholder="0.00"
                />
              </div>
            </div>
            <div>
              <Label>Observações</Label>
              <Textarea voice
                value={formData.notes}
                onChange={(e) => setFormData({...formData, notes: e.target.value})}
                placeholder="Notas opcionais sobre o lote..."
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateDialog(false)}>Cancelar</Button>
            <Button onClick={handleCreate} disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Criar Lote
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Lot Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Editar Lote</DialogTitle>
            <DialogDescription>Altere as informações do lote de estoque</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Produto</Label>
              <Input disabled value={productMap.get(editingLot?.productId || '')?.name || editingLot?.productId || ''} />
            </div>
            <div>
              <Label>Instância</Label>
              <Input disabled value={instanceMap.get(editingLot?.instanceId || '')?.name || editingLot?.instanceId || ''} />
            </div>
            <div>
              <Label>Tipo</Label>
              <div className="flex gap-2">
                <Input disabled value={editingLot?.stockType === 'in_use' ? 'Em Uso' : 'Bloqueado'} />
                {editingLot && (parseFloat(editingLot.quantity) || 0) > 0 && (
                  <Button type="button" variant="outline" size="sm" className="shrink-0 h-10"
                    onClick={() => { const l = editingLot; setShowEditDialog(false); setEditingLot(null); if (l.stockType === 'in_use') handleMoverTipo(l); else setLocation(`/recebimento-estoque?lot=${l.id}`); }}>
                    {editingLot.stockType === 'in_use' ? <><Lock className="h-4 w-4 mr-1" />Bloquear</> : <><Unlock className="h-4 w-4 mr-1" />Desbloquear</>}
                  </Button>
                )}
              </div>
            </div>
            <div>
              <Label>Número do Lote</Label>
              <Input
                value={formData.lotNumber}
                disabled={!!editingLot?.transferLock}
                title={editingLot?.transferLock ? editingLot.transferLock.reason : undefined}
                onChange={(e) => setFormData({...formData, lotNumber: e.target.value})}
              />
              {editingLot?.transferLock && (
                <p className="text-xs text-amber-700 mt-1">Lote em pedido/NF de transferência: o número não pode ser alterado, mas a quantidade sim.</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Quantidade</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formData.quantity}
                  onChange={(e) => setFormData({...formData, quantity: e.target.value})}
                />
              </div>
              <div>
                <Label>Qtd. Mínima</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formData.minQuantity}
                  onChange={(e) => setFormData({...formData, minQuantity: e.target.value})}
                />
              </div>
            </div>
            {editingLot && Math.abs((parseFloat(formData.quantity) || 0) - (parseFloat(editingLot.quantity) || 0)) > 1e-9 && (
              <div>
                <Label className={faltaMotivo ? 'text-red-600' : ''}>Motivo do ajuste de saldo *</Label>
                <Textarea
                  id="motivo-ajuste-lote"
                  value={motivoAjuste}
                  onChange={(e) => setMotivoAjuste(e.target.value)}
                  placeholder="Ex.: contagem física de 30/09, avaria, quebra no transporte"
                  rows={2}
                  className={faltaMotivo ? 'border-red-400 focus-visible:ring-red-400' : ''}
                />
                <p className={`text-xs mt-1 ${faltaMotivo ? 'text-red-600' : 'text-gray-500'}`}>
                  Quantidade {parseFloat(editingLot.quantity).toFixed(2)} → {(parseFloat(formData.quantity) || 0).toFixed(2)}: o motivo é obrigatório para salvar.
                </p>
              </div>
            )}
            <div>
              <Label>Observações</Label>
              <Textarea voice
                value={formData.notes}
                onChange={(e) => setFormData({...formData, notes: e.target.value})}
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEditDialog(false)}>Cancelar</Button>
            <Button onClick={handleUpdate} disabled={updateMutation.isPending}>
              {updateMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bloquear / Desbloquear Dialog */}
      <Dialog open={!!moverLot} onOpenChange={(o) => { if (!o) setMoverLot(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {moverLot?.stockType === 'in_use' ? <Lock className="h-5 w-5 text-amber-600" /> : <Unlock className="h-5 w-5 text-green-600" />}
              {moverLot?.stockType === 'in_use' ? 'Bloquear estoque' : 'Desbloquear estoque'}
            </DialogTitle>
            <DialogDescription>
              {moverLot?.stockType === 'in_use'
                ? 'O saldo informado sai de "Em Uso" e vai para "Bloqueado" (não é faturado).'
                : 'O saldo informado sai de "Bloqueado" e passa a "Em Uso" (disponível para faturar).'}
              {' '}Se já existir um lote de mesmo número no tipo de destino, o saldo é somado a ele.
            </DialogDescription>
          </DialogHeader>
          {moverLot && (
            <div className="space-y-4">
              <div>
                <Label>Produto</Label>
                <Input disabled value={moverLot.product?.name || productMap.get(moverLot.productId)?.name || moverLot.productId} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Lote</Label>
                  <Input disabled value={moverLot.lotNumber} />
                </div>
                <div>
                  <Label>Saldo atual ({moverLot.stockType === 'in_use' ? 'Em Uso' : 'Bloqueado'})</Label>
                  <Input disabled value={moverSaldo.toFixed(2)} />
                </div>
              </div>
              <div>
                <Label>Quantidade a {moverLot.stockType === 'in_use' ? 'bloquear' : 'desbloquear'} *</Label>
                <div className="flex gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max={moverSaldo}
                    value={moverQty}
                    onChange={(e) => setMoverQty(e.target.value)}
                  />
                  <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setMoverQty(String(moverSaldo))}>
                    Tudo
                  </Button>
                </div>
                {moverQtyNum - moverSaldo > 1e-9 && (
                  <p className="text-xs text-red-600 mt-1">Maior que o saldo do lote ({moverSaldo.toFixed(2)}).</p>
                )}
                {moverQtyNum > 0 && moverQtyNum - moverSaldo <= 1e-9 && moverSaldo - moverQtyNum > 1e-9 && (
                  <p className="text-xs text-gray-500 mt-1">Ficam {(moverSaldo - moverQtyNum).toFixed(2)} em {moverLot.stockType === 'in_use' ? 'Em Uso' : 'Bloqueado'}.</p>
                )}
              </div>
              <div>
                <Label>Motivo *</Label>
                <Textarea
                  value={moverMotivo}
                  onChange={(e) => setMoverMotivo(e.target.value)}
                  placeholder={moverLot.stockType === 'in_use' ? 'Ex.: avaria na embalagem, aguardando conferência' : 'Ex.: conferência de recebimento concluída'}
                  rows={2}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setMoverLot(null)}>Cancelar</Button>
            <Button
              onClick={handleConfirmMoverTipo}
              disabled={!moverValido || moverTipoMutation.isPending}
              className={moverLot?.stockType === 'in_use' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-green-600 hover:bg-green-700'}
            >
              {moverTipoMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              {moverLot?.stockType === 'in_use' ? 'Bloquear' : 'Desbloquear'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MovementTypeBadge({ type }: { type: string }) {
  const config: Record<string, { label: string; className: string }> = {
    'consume': { label: 'Consumo', className: 'bg-red-100 text-red-800' },
    'adjust': { label: 'Ajuste', className: 'bg-blue-100 text-blue-800' },
    'transfer': { label: 'Transferência', className: 'bg-purple-100 text-purple-800' },
    'cancel_reversal': { label: 'Cancelamento', className: 'bg-green-100 text-green-800' },
    'return': { label: 'Devolução', className: 'bg-amber-100 text-amber-800' },
    'replenish': { label: 'Entrada', className: 'bg-emerald-100 text-emerald-800' },
    'block': { label: 'Bloqueio', className: 'bg-amber-100 text-amber-800' },
    'unblock': { label: 'Desbloqueio', className: 'bg-green-100 text-green-800' },
  };
  const c = config[type] || { label: type, className: 'bg-gray-100 text-gray-800' };
  return <Badge className={c.className}>{c.label}</Badge>;
}

function SourceTypeBadge({ type, sourceId }: { type: string; sourceId: string | null }) {
  const config: Record<string, { label: string; className: string }> = {
    'invoice': { label: 'NF-e', className: 'bg-indigo-100 text-indigo-800' },
    'order': { label: 'Pedido', className: 'bg-cyan-100 text-cyan-800' },
    'manual': { label: 'Manual', className: 'bg-gray-100 text-gray-800' },
  };
  const c = config[type] || { label: type, className: 'bg-gray-100 text-gray-800' };
  return (
    <div className="flex items-center gap-1">
      <Badge className={c.className}>{c.label}</Badge>
      {sourceId && <span className="text-xs text-gray-400">#{sourceId.substring(0, 8)}</span>}
    </div>
  );
}
