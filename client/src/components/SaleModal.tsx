import PeriodosRecebimento from "@/components/PeriodosRecebimento";
import { prepararFotoSegura } from "@/lib/fotoSegura";
import { useState, useEffect, useMemo, useRef } from 'react';
import ContactPickerButton from "@/components/ContactPickerButton";
import { analisarTelefoneBR } from "@shared/telefone";
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Plus, Minus, ShoppingCart, Receipt, Check, CreditCard, MapPin, FileText, MessageCircle, Truck, Calendar, Phone, AlertTriangle, Camera, Upload } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import WhatsAppButton from "./WhatsAppButton";
import PaymentLinkDialog from "./PaymentLinkDialog";
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { writeLine, brl } from '@/lib/pdfLayout';
import honestLogo from '@/assets/honest-logo.png';
import { apiRequest } from "@/lib/queryClient";
import { useLocation } from "wouter";
import type { SalesCard, Product, PaymentMethod, OperationType } from "@shared/schema";
import { PAYMENT_METHOD_LABELS, OPERATION_TYPE_LABELS } from "@shared/schema";

interface SaleItem {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

import { precoParaCliente } from "@/lib/precoCliente";
import { useDistribuidorCliente, mensagemBloqueioDistribuidor } from "@/hooks/useDistribuidorCliente";

interface SaleModalProps {
  isOpen: boolean;
  onClose: () => void;
  salesCard: SalesCard | null;
}

// Data/hora do último rascunho salvo, no formato pt-BR
function fmtRascunhoSalvoEm(value: any): string {
  try {
    const d = new Date(value);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '';
  }
}

// Troca: nº máximo de fotos dos produtos (mesma regra do SaleEditModal).
const TROCA_MAX_FOTOS = 3;

export default function SaleModal({ isOpen, onClose, salesCard }: SaleModalProps) {
  const ehDegustacao = (salesCard as any)?.source === 'degustacao';
  // Amostra de degustação: dias da semana para ENTREGA (vão no card, não mexem nos dias de visita do cliente)
  const [entregaDias, setEntregaDias] = useState<string[]>([]);
  const { toast } = useToast();
  const [, navigate] = useLocation();
  
  // Estados principais
  const [saleItems, setSaleItems] = useState<SaleItem[]>([]);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [selectedProducts, setSelectedProducts] = useState<{[key: string]: number}>({});
  
  // Estados dos campos de pagamento
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('a_vista');
  // CARTAO: quando o vendedor escolhe Cartao, ao finalizar a venda abrimos o dialog
  // do LINK de pagamento (Cielo). Guardamos os dados do pedido aqui porque o
  // SaleModal fecha e o `salesCard` da prop pode ser zerado pelo pai.
  const [linkPedido, setLinkPedido] = useState<{ id: string; nome?: string | null; total: number } | null>(null);
  const [operationType, setOperationType] = useState<OperationType>('venda');
  const [boletoDays, setBoletoDays] = useState<number>(7);
  // BOLETO PARCELADO (21/28, 28/35): 2 boletos, um em cada prazo, com o valor dividido.
  // Quando escolhido, boletoDays = 1º prazo (mantém a regra de aprovação de prazo != 7).
  const [boletoParcelas, setBoletoParcelas] = useState<string | null>(null);
  const prazoBoletoTxt = boletoParcelas ? `${boletoParcelas} dias (2 boletos)` : `${boletoDays} dias`;
  // Troca: fotos dos produtos (câmera OU galeria/arquivos), até TROCA_MAX_FOTOS. Obrigatória.
  const [trocaPhotos, setTrocaPhotos] = useState<string[]>([]);
  const [uploadingTrocaPhoto, setUploadingTrocaPhoto] = useState(false);
  
  // Estados dos horários de entrega
  const [enableSaturdayDelivery, setEnableSaturdayDelivery] = useState(false);
  const [selectedSaturdaySlots, setSelectedSaturdaySlots] = useState<string[]>([]);
  const [selectedWeekdaySlots, setSelectedWeekdaySlots] = useState<string[]>([]);
  
  // Estados da localização
  const [customerLocation, setCustomerLocation] = useState({ latitude: '', longitude: '' });
  const [isCapturingLocation, setIsCapturingLocation] = useState(false);
  
  // Estados do veículo exclusivo
  const [exclusiveVehicle, setExclusiveVehicle] = useState(false);
  const [vehicleTypes, setVehicleTypes] = useState<string[]>([]);
  
  // Estados dos dias da semana de visita ao cliente
  const [customerWeekdays, setCustomerWeekdays] = useState<string[]>([]);
  const [initialWeekdays, setInitialWeekdays] = useState<string[]>([]);
  
  const queryClient = useQueryClient();

  // Carregar produtos
  const { data: products, isLoading: productsLoading } = useQuery({
    queryKey: ['/api/products'],
    retry: false,
  });

  // Configurações do sistema
  const { data: systemSettings } = useQuery({
    queryKey: ['/api/system-settings'],
    retry: false,
  });

  // Buscar usuário atual para verificar permissões
  const { data: currentUser } = useQuery({
    queryKey: ['/api/auth/user'],
    retry: false,
  });

  // Verificar se o usuário é administrativo
  const isAdministrative = ['admin', 'coordinator', 'administrative'].includes((currentUser as any)?.role);

  const customerId = salesCard?.customerId;
  // DISTRIBUIDOR (19/nov/2026): cliente da carteira Amorix — so' gestor lanca pedido.
  const distCliente = useDistribuidorCliente(customerId);

  // ── PONTO DE ENTREGA sem CNPJ (rede de clientes) ──────────────────────────
  // Cliente de CNPJ unico que recebe em varios enderecos. A lista so' vem cheia
  // para quem tem pontos cadastrados na rede; para todo o resto o seletor nem
  // aparece e o pedido segue como sempre.
  const [deliveryPointId, setDeliveryPointId] = useState<string>('');
  // 📞 nov/2026: telefone + responsável do comprador obrigatórios para implantar o pedido.
  const [telComprador, setTelComprador] = useState('');
  const [respComprador, setRespComprador] = useState('');
  useEffect(() => {
    const cu: any = (salesCard as any)?.customer || {};
    const a = analisarTelefoneBR(cu.phone);
    setTelComprador(a.valido ? a.novo : '');
    setRespComprador(String(cu.contact || ''));
  }, [(salesCard as any)?.id]);
  const validarComprador = (): boolean => {
    if (!analisarTelefoneBR(telComprador).valido) {
      toast({ title: 'Telefone do comprador obrigatório', description: 'Informe um telefone válido: celular (DDD) 9XXXX-XXXX ou fixo (DDD) XXXX-XXXX.', variant: 'destructive' });
      return false;
    }
    const r = respComprador.replace(/\s+/g, ' ').trim();
    if (r.length < 2 || !/[A-Za-zÀ-ÿ]/.test(r)) {
      toast({ title: 'Responsável obrigatório', description: 'Informe o nome do responsável pelo telefone do comprador.', variant: 'destructive' });
      return false;
    }
    return true;
  };
  const dadosComprador = () => {
    const a = analisarTelefoneBR(telComprador);
    return { customerPhone: a.valido ? a.novo : telComprador.trim(), customerContact: respComprador.replace(/\s+/g, ' ').trim() };
  };
  const { data: pontosRede } = useQuery<any>({
    queryKey: ['/api/carteira/redes/pontos-do-cliente', customerId],
    enabled: !!customerId && isOpen,
    staleTime: 60000,
    queryFn: async () => {
      const r = await fetch(`/api/carteira/redes/pontos-do-cliente/${customerId}`, { credentials: 'include' });
      if (!r.ok) return { pontos: [] };
      return r.json();
    },
  });
  const pontosEntrega: any[] = pontosRede?.pontos || [];
  const { data: debtCheck } = useQuery<{ hasDebt: boolean; debtAmount?: number; daysOverdue?: number; message?: string }>({
    queryKey: ['/api/customers', customerId, 'check-debt'],
    queryFn: async () => {
      if (!customerId) return { hasDebt: false };
      const res = await fetch(`/api/customers/${customerId}/check-debt`, { credentials: 'include' });
      if (!res.ok) return { hasDebt: false };
      return res.json();
    },
    enabled: isOpen && !!customerId,
    staleTime: 60000,
  });

  // Valor mínimo de pedido
  const minimumOrderValue = useMemo(() => {
    if (!systemSettings || !Array.isArray(systemSettings)) return 0;
    const setting = systemSettings.find((s: any) => s.key === 'minimum_order_value');
    return setting ? parseFloat(setting.value) : 0;
  }, [systemSettings]);

  // Calcular total da venda
  const totalSale = useMemo(() => {
    return saleItems.reduce((sum, item) => sum + item.totalPrice, 0);
  }, [saleItems]);

  // Agrupar produtos por tamanho (apenas produtos ativos)
  const groupedProducts = useMemo(() => {
    if (!products || !Array.isArray(products)) return { '350ml': [], '900ml': [], outros: [] };
    
    // Filtrar apenas produtos ativos
    const activeProducts = products.filter((product: Product) => product.isActive);
    
    const groups = activeProducts.reduce((acc: any, product: Product) => {
      const name = product.name.toLowerCase();
      if (name.includes('350ml')) {
        acc['350ml'].push(product);
      } else if (name.includes('900ml') || name.includes('500ml')) {
        acc['900ml'].push(product);
      } else {
        acc.outros.push(product);
      }
      return acc;
    }, { '350ml': [], '900ml': [], outros: [] });

    // Ordenar alfabeticamente
    Object.keys(groups).forEach(key => {
      groups[key].sort((a: Product, b: Product) => a.name.localeCompare(b.name));
    });

    return groups;
  }, [products]);

  const hasOverdueDebt = debtCheck?.hasDebt === true;

  // Verificar se pedido deve ser bloqueado
  const shouldBlockOrder = useMemo(() => {
    if (hasOverdueDebt) return true;
    return paymentMethod === 'boleto' && boletoDays !== 7;
  }, [paymentMethod, boletoDays, hasOverdueDebt]);

  // Função para gerar PDF do orçamento
  const generateQuotePDF = () => {
    const pdf = new jsPDF();
    
    // Adicionar logomarca no canto superior direito
    try {
      pdf.addImage(honestLogo, 'PNG', 150, 10, 40, 40);
    } catch (error) {
      console.log('Erro ao carregar logomarca:', error);
    }
    
    // Configurações da página
    pdf.setFontSize(20);
    pdf.text('ORÇAMENTO DE VENDA', 20, 30);
    
    // Cabecalho com cursor (antes: posicoes fixas ate y=170, que empurravam a
    // tabela para 190 e estouravam a folha em orcamentos com varios itens).
    let hy = 50;
    hy = writeLine(pdf, hy, ['Honest Sucos', 'Sucos Naturais e Saudáveis'], { size: 12, gap: 7 });
    
    // Informações do cliente
    const customer = (salesCard as any)?.customer;
    if (customer) {
      const dadosCliente = [`Cliente: ${customer.fantasyName || customer.name}`];
      if (customer.cnpj) dadosCliente.push(`CNPJ: ${customer.cnpj}`);
      else if (customer.cpf) dadosCliente.push(`CPF: ${customer.cpf}`);
      if (customer.phone) dadosCliente.push(`Telefone: ${customer.phone}`);
      hy = writeLine(pdf, hy + 4, dadosCliente, { size: 12, gap: 7 });
    }
    
    // Informações do vendedor
    const seller = (salesCard as any)?.seller;
    if (seller) {
      hy = writeLine(pdf, hy, `Vendedor: ${seller.firstName} ${seller.lastName}`, { size: 12, gap: 7 });
    }
    
    // Informações do orçamento
    const dadosPedido = [
      `Número do Orçamento: HS-${Date.now()}`,
      `Data: ${new Date().toLocaleDateString('pt-BR')}`,
      `Forma de Pagamento: ${PAYMENT_METHOD_LABELS[paymentMethod]}`,
    ];
    if (paymentMethod === 'boleto') dadosPedido.push(`Prazo do Boleto: ${prazoBoletoTxt}`);
    dadosPedido.push(`Tipo de Operação: ${OPERATION_TYPE_LABELS[operationType]}`);
    hy = writeLine(pdf, hy + 4, dadosPedido, { size: 12, gap: 7 });
    
    // Tabela de produtos. O somatorio vai TAMBEM como rodape da tabela
    // (`foot`), acompanhando a quebra de pagina do autoTable.
    const totalItens = saleItems.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
    const tableColumn = ['Produto', 'Qtd', 'Preço Unit.', 'Total'];
    const tableRows = saleItems.map(item => [
      item.name,
      item.quantity.toString(),
      brl(item.unitPrice),
      brl(item.totalPrice)
    ]);
    
    autoTable(pdf, {
      head: [tableColumn],
      body: tableRows,
      foot: [[`TOTAL (${saleItems.length} itens / ${totalItens} un.)`, '', '', brl(totalSale)]],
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
    
    // Total em destaque — `writeLine` abre pagina nova se nao couber. Antes era
    // `finalY + 20` fixo e, com a tabela terminando baixo, caia fora da folha.
    let y = ((pdf as any).lastAutoTable?.finalY || 250) + 10;
    y = writeLine(pdf, y, `TOTAL GERAL: ${brl(totalSale)}`, { size: 14, gap: 10 });
    
    // Observações
    y = writeLine(pdf, y + 4, [
      'Observações:',
      '- Este orçamento tem validade de 15 dias.',
      '- Preços sujeitos a alteração sem aviso prévio.',
      '- Produtos naturais, sem conservantes.',
      ...(shouldBlockOrder ? ['- Este pedido requer aprovação manual.'] : []),
    ], { size: 10 });
    
    // Salvar o PDF
    const fileName = `orcamento-${customer?.name || 'cliente'}-${Date.now()}.pdf`;
    pdf.save(fileName);
    
    toast({
      title: "PDF Gerado",
      description: "O orçamento foi gerado e baixado com sucesso!",
    });
  };

  // Função para enviar PDF por WhatsApp
  const sendPDFToWhatsApp = async () => {
    const customer = (salesCard as any)?.customer;
    if (!customer?.phone) {
      toast({
        title: "Erro",
        description: "Cliente não possui número de WhatsApp cadastrado.",
        variant: "destructive"
      });
      return;
    }

    // Gerar o PDF primeiro
    const pdf = new jsPDF();
    
    // Adicionar logomarca no canto superior direito
    try {
      pdf.addImage(honestLogo, 'PNG', 150, 10, 40, 40);
    } catch (error) {
      console.log('Erro ao carregar logomarca:', error);
    }
    
    // Configurações da página
    pdf.setFontSize(20);
    pdf.text('ORÇAMENTO DE VENDA', 20, 30);
    
    // Cabecalho com cursor (antes: posicoes fixas ate y=170, que empurravam a
    // tabela para 190 e estouravam a folha em orcamentos com varios itens).
    let hy = 50;
    hy = writeLine(pdf, hy, ['Honest Sucos', 'Sucos Naturais e Saudáveis'], { size: 12, gap: 7 });
    
    // Informações do cliente
    if (customer) {
      const dadosCliente = [`Cliente: ${customer.fantasyName || customer.name}`];
      if (customer.cnpj) dadosCliente.push(`CNPJ: ${customer.cnpj}`);
      else if (customer.cpf) dadosCliente.push(`CPF: ${customer.cpf}`);
      if (customer.phone) dadosCliente.push(`Telefone: ${customer.phone}`);
      hy = writeLine(pdf, hy + 4, dadosCliente, { size: 12, gap: 7 });
    }
    
    // Informações do vendedor
    const seller = (salesCard as any)?.seller;
    if (seller) {
      hy = writeLine(pdf, hy, `Vendedor: ${seller.firstName} ${seller.lastName}`, { size: 12, gap: 7 });
    }
    
    // Informações do orçamento
    const dadosPedido = [
      `Número do Orçamento: HS-${Date.now()}`,
      `Data: ${new Date().toLocaleDateString('pt-BR')}`,
      `Forma de Pagamento: ${PAYMENT_METHOD_LABELS[paymentMethod]}`,
    ];
    if (paymentMethod === 'boleto') dadosPedido.push(`Prazo do Boleto: ${prazoBoletoTxt}`);
    dadosPedido.push(`Tipo de Operação: ${OPERATION_TYPE_LABELS[operationType]}`);
    hy = writeLine(pdf, hy + 4, dadosPedido, { size: 12, gap: 7 });
    
    // Tabela de produtos. O somatorio vai TAMBEM como rodape da tabela
    // (`foot`), acompanhando a quebra de pagina do autoTable.
    const totalItens = saleItems.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
    const tableColumn = ['Produto', 'Qtd', 'Preço Unit.', 'Total'];
    const tableRows = saleItems.map(item => [
      item.name,
      item.quantity.toString(),
      brl(item.unitPrice),
      brl(item.totalPrice)
    ]);
    
    autoTable(pdf, {
      head: [tableColumn],
      body: tableRows,
      foot: [[`TOTAL (${saleItems.length} itens / ${totalItens} un.)`, '', '', brl(totalSale)]],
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
    
    // Total em destaque — `writeLine` abre pagina nova se nao couber. Antes era
    // `finalY + 20` fixo e, com a tabela terminando baixo, caia fora da folha.
    let y = ((pdf as any).lastAutoTable?.finalY || 250) + 10;
    y = writeLine(pdf, y, `TOTAL GERAL: ${brl(totalSale)}`, { size: 14, gap: 10 });
    
    // Observações
    y = writeLine(pdf, y + 4, [
      'Observações:',
      '- Este orçamento tem validade de 15 dias.',
      '- Preços sujeitos a alteração sem aviso prévio.',
      '- Produtos naturais, sem conservantes.',
      ...(shouldBlockOrder ? ['- Este pedido requer aprovação manual.'] : []),
    ], { size: 10 });

    // 💬 Criar conversa no Integra
    try {
      await apiRequest('/api/chat/conversations', 'POST', {
        customerPhone: customer.phone,
        customerName: customer.fantasyName || customer.name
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

  // Carregar preferências do card
  useEffect(() => {
    if (salesCard && isOpen) {
      const card = salesCard as any;
      
      // Carregar preferências salvas
      setPaymentMethod(card.paymentMethod || 'a_vista');
      setOperationType(card.operationType || 'venda');
      setBoletoDays(card.boletoDays || 7);
      setBoletoParcelas(null);
      // Rascunho retomado com boleto parcelado: o parcelamento fica no card (fora do schema).
      if (card.id && (card.paymentMethod === 'boleto')) {
        fetch(`/api/sales-cards/${card.id}/boleto-parcelas`, { credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => { if (j?.boletoParcelas) setBoletoParcelas(String(j.boletoParcelas)); })
          .catch(() => {});
      }
      setSelectedWeekdaySlots(card.deliveryTimeSlots || []);
      setSelectedSaturdaySlots(card.deliverySaturdayTimeSlots || []);
      setEnableSaturdayDelivery((card.deliverySaturdayTimeSlots || []).length > 0);
      
      // Carregar configuração de veículo exclusivo
      setExclusiveVehicle(card.exclusiveVehicle || false);
      setVehicleTypes(card.vehicleTypes || []);
      
      // Amostra de degustação: entrega de segunda a sábado por padrão (editável)
      setEntregaDias(Array.isArray(card.deliveryWeekdays) && card.deliveryWeekdays.length ? card.deliveryWeekdays : ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab']);

      // Carregar localização
      if (card.customerLatitude && card.customerLongitude) {
        setCustomerLocation({
          latitude: card.customerLatitude.toString(),
          longitude: card.customerLongitude.toString()
        });
      }

      // Carregar dias da semana do cliente
      if (card.customer?.weekdays) {
        try {
          const parsedWeekdays = typeof card.customer.weekdays === 'string' 
            ? (() => { try { return JSON.parse(card.customer.weekdays); } catch { return []; } })() 
            : card.customer.weekdays;
          setCustomerWeekdays(parsedWeekdays);
          setInitialWeekdays(parsedWeekdays);
        } catch (e) {
          console.error('Erro ao parsear weekdays:', e);
          setCustomerWeekdays([]);
          setInitialWeekdays([]);
        }
      } else {
        setCustomerWeekdays([]);
        setInitialWeekdays([]);
      }

      // Carregar produtos salvos do pedido anterior
      if (card.products && Array.isArray(card.products) && card.products.length > 0) {
        const savedProducts: {[key: string]: number} = {};
        card.products.forEach((item: any) => {
          if (item.id && item.quantity > 0) {
            savedProducts[item.id] = item.quantity;
          }
        });
        setSelectedProducts(savedProducts);
      }
    }
  }, [salesCard, isOpen]);

  // Amostra de degustação nova (sem produtos ainda): já vem com todos os 900 ml
  // marcados — 2 unidades cada, Limonada com 1. Tudo editável depois.
  const degustacaoPreenchida = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) { degustacaoPreenchida.current = null; return; }
    if (!ehDegustacao || !salesCard || !Array.isArray(products)) return;
    const card = salesCard as any;
    if (degustacaoPreenchida.current === card.id) return;
    degustacaoPreenchida.current = card.id;
    if (Array.isArray(card.products) && card.products.length > 0) return;
    const sel: { [key: string]: number } = {};
    for (const p of products as any[]) {
      const nome = String(p?.name || '').toLowerCase();
      if (!p?.isActive || p?.availableForSale === false || !nome.includes('900')) continue;
      sel[p.id] = nome.includes('limonada') ? 1 : 2;
    }
    if (Object.keys(sel).length) setSelectedProducts(sel);
  }, [isOpen, ehDegustacao, salesCard, products]);

  // Controlar seleção de produtos
  // DISPONIBILIDADE (set/2026): produto sem disponibilidade CONTINUA na lista — o
  // vendedor precisa ver que ele existe — mas nao pode ser marcado. Quem decide e a
  // tela de Produtos (interruptor "Disponivel para venda"). Enquanto o campo nao
  // existir na resposta da API (deploy antigo), `=== false` mantem tudo liberado.
  // Item indisponivel liberado so para alguns usuarios (ex.: bombonas para Flavio e Lanucy) vem com vendaLiberadaParaUsuario.
  const indisponivel = (product: any) => product?.availableForSale === false && product?.vendaLiberadaParaUsuario !== true;

  const handleProductSelect = (productId: string, isSelected: boolean) => {
    // Trava tambem aqui: um clique via teclado/atalho nao pode furar o `disabled`.
    if (isSelected) {
      const p = Array.isArray(products) ? products.find((x: Product) => x.id === productId) : null;
      if (indisponivel(p)) return;
    }
    if (isSelected) {
      setSelectedProducts(prev => ({ ...prev, [productId]: 1 }));
    } else {
      setSelectedProducts(prev => {
        const newSelected = { ...prev };
        delete newSelected[productId];
        return newSelected;
      });
    }
  };

  // Alterar quantidade do produto
  const handleQuantityChange = (productId: string, quantity: number) => {
    if (quantity > 0) {
      setSelectedProducts(prev => ({ ...prev, [productId]: quantity }));
    } else {
      setSelectedProducts(prev => {
        const newSelected = { ...prev };
        delete newSelected[productId];
        return newSelected;
      });
    }
  };

  // Sincronizar produtos selecionados com itens da venda
  useEffect(() => {
    const newItems: SaleItem[] = [];
    Object.entries(selectedProducts).forEach(([productId, quantity]) => {
      const product = Array.isArray(products) ? products.find((p: Product) => p.id === productId) : null;
      if (product && quantity > 0) {
        newItems.push({
          id: product.id,
          name: product.name,
          quantity,
          unitPrice: precoParaCliente(product, (salesCard as any)?.customer),
          totalPrice: precoParaCliente(product, (salesCard as any)?.customer) * quantity
        });
      }
    });
    setSaleItems(newItems);
  }, [selectedProducts, products]);

  // Capturar localização GPS
  const captureLocation = () => {
    if (!navigator.geolocation) {
      toast({
        title: "Erro",
        description: "Geolocalização não suportada pelo navegador",
        variant: "destructive"
      });
      return;
    }

    setIsCapturingLocation(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCustomerLocation({
          latitude: position.coords.latitude.toString(),
          longitude: position.coords.longitude.toString()
        });
        setIsCapturingLocation(false);
        toast({
          title: "Sucesso",
          description: "Localização capturada com sucesso!"
        });
      },
      (error) => {
        setIsCapturingLocation(false);
        toast({
          title: "Erro",
          description: "Erro ao capturar localização: " + error.message,
          variant: "destructive"
        });
      }
    );
  };

  // Salvar preferências no card
  const saveCardPreferences = async () => {
    if (!salesCard) return;
    
    const updateData = {
      paymentMethod,
      operationType,
      boletoDays,
      boletoParcelas: paymentMethod === 'boleto' ? boletoParcelas : null,
      deliveryTimeSlots: selectedWeekdaySlots,
      ...(ehDegustacao ? { deliveryWeekdays: entregaDias } : {}),
      deliverySaturdayTimeSlots: selectedSaturdaySlots,
      customerLatitude: customerLocation.latitude ? parseFloat(customerLocation.latitude) : null,
      customerLongitude: customerLocation.longitude ? parseFloat(customerLocation.longitude) : null,
      // Salvar produtos selecionados para reutilização
      products: saleItems.map(item => ({
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice
      }))
    };
    
    try {
      await fetch(`/api/sales-cards/${salesCard.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(updateData),
      });
    } catch (error) {
      console.warn('Erro ao salvar preferências:', error);
    }
  };

  // Finalizar venda
  // ── TROCA: captura/compressão/upload das fotos (mesma lógica do SaleEditModal) ──
  const handleTrocaPhotoChange = async (e: any) => {
    const arquivos: File[] = Array.from(e?.target?.files || []);
    if (e?.target) e.target.value = '';
    if (!arquivos.length) return;
    const espaco = TROCA_MAX_FOTOS - trocaPhotos.length;
    if (espaco <= 0) {
      toast({ title: `Máximo de ${TROCA_MAX_FOTOS} fotos`, description: 'Remova uma das fotos anexadas para colocar outra no lugar.', variant: 'destructive' });
      return;
    }
    const aceitos = arquivos.filter((f) => String(f.type || '').startsWith('image/')).slice(0, espaco);
    if (!aceitos.length) { toast({ title: 'Arquivo inválido', description: 'Selecione imagens (JPG, PNG ou WEBP).', variant: 'destructive' }); return; }
    try {
      const novas: string[] = [];
      // prepararFotoSegura: reduz e confere se não saiu preta (falha de alguns celulares).
      for (const f of aceitos) novas.push(await prepararFotoSegura(f));
      setTrocaPhotos((atuais) => [...atuais, ...novas].slice(0, TROCA_MAX_FOTOS));
    } catch (err: any) {
      toast({ title: 'Não foi possível ler a imagem', description: err?.message || 'Tente novamente ou escolha outro arquivo.', variant: 'destructive' });
    }
  };
  const removerTrocaPhoto = (i: number) => setTrocaPhotos((atuais) => atuais.filter((_, k) => k !== i));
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

  const handleFinalizeSale = () => {
    if (!distCliente.podeLancar) {
      toast({ title: "Pedido não permitido", description: mensagemBloqueioDistribuidor(distCliente.distribuidorNome), variant: "destructive" });
      return;
    }
    if (saleItems.length === 0) {
      toast({
        title: "Atenção",
        description: "Selecione pelo menos um produto para finalizar a venda",
        variant: "destructive"
      });
      return;
    }

    if (operationType === 'venda' && minimumOrderValue > 0 && totalSale < minimumOrderValue) {
      toast({
        title: "Valor Mínimo",
        description: `Valor mínimo do pedido: R$ ${minimumOrderValue.toFixed(2)}. Atual: R$ ${totalSale.toFixed(2)}`,
        variant: "destructive"
      });
      return;
    }

    // Validação de veículo exclusivo
    if (exclusiveVehicle && vehicleTypes.length > 2) {
      toast({
        title: "Erro de Validação",
        description: "Selecione no máximo 2 tipos de veículos",
        variant: "destructive"
      });
      return;
    }

    // 🔒 TRAVA Troca: foto dos produtos obrigatória (mesma regra do SaleEditModal).
    if (operationType === 'troca' && trocaPhotos.length === 0) {
      toast({
        title: 'Foto obrigatória na Troca',
        description: `Tire ou anexe pelo menos uma foto dos produtos da troca (até ${TROCA_MAX_FOTOS}) antes de finalizar.`,
        variant: 'destructive',
      });
      return;
    }

    saveCardPreferences();
    setShowConfirmation(true);
  };

  // Atualizar cliente weekdays se alterado (apenas admin)
  const updateCustomerWeekdaysIfChanged = async () => {
    if (!isAdministrative || !salesCard) return;
    
    const card = salesCard as any;
    const hasChanged = JSON.stringify(customerWeekdays.sort()) !== JSON.stringify([...initialWeekdays].sort());
    
    if (hasChanged && customerWeekdays.length > 0) {
      try {
        await apiRequest('PUT', `/api/customers/${card.customer.id}`, {
          weekdays: customerWeekdays
        });
        
        toast({
          title: "Dias de visita atualizados",
          description: "Os dias da semana do cliente foram atualizados com sucesso.",
        });
      } catch (error: any) {
        toast({
          title: "Aviso",
          description: `Não foi possível atualizar os dias de visita: ${error.message}`,
          variant: "destructive"
        });
      }
    }
  };

  // Mutation para finalizar venda
  const finalizeSaleMutation = useMutation({
    mutationFn: async (saleData: any) => {
      const response = await fetch(`/api/sales-cards/${salesCard?.id}/finalize-sale`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(saleData),
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`${response.status}: ${errorText}`);
      }
      
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      // CARTAO -> disponibiliza o LINK de pagamento (regra de 25/ago/2026).
      const ehCartao = paymentMethod === 'card';
      if (ehCartao && salesCard?.id) {
        setLinkPedido({
          id: String(salesCard.id),
          nome: (salesCard as any)?.customer?.name || (salesCard as any)?.customerName || null,
          total: totalSale,
        });
      }
      toast({
        title: "Sucesso!",
        description: ehCartao
          ? "Venda finalizada. Gerando o link de pagamento no cartão..."
          : shouldBlockOrder
            ? "Pedido enviado para aprovação devido ao prazo do boleto"
            : "Venda finalizada e enviada ao Pipeline de Faturamento!"
      });
      onClose();
      resetForm();
    },
    onError: (error) => {
      toast({
        title: "Erro ao Finalizar Venda",
        description: error.message,
        variant: "destructive"
      });
    }
  });

  // Mutation para salvar como rascunho
  const saveDraftMutation = useMutation({
    mutationFn: async (saleData: any) => {
      const response = await fetch(`/api/sales-cards/${salesCard?.id}/save-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(saleData),
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`${response.status}: ${errorText}`);
      }
      
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/sales-cards'] });
      toast({
        title: "Rascunho Salvo!",
        description: "O pedido foi salvo como rascunho com sucesso!"
      });
      onClose();
      resetForm();
    },
    onError: (error) => {
      toast({
        title: "Erro ao Salvar Rascunho",
        description: error.message,
        variant: "destructive"
      });
    }
  });

  // Confirmar venda
  const confirmSale = async () => {
    if (!validarComprador()) return;
    // Atualizar weekdays do cliente se admin alterou
    if (!ehDegustacao) await updateCustomerWeekdaysIfChanged();
    
    const saleData = {
      items: saleItems,
      paymentMethod,
      operationType,
      boletoDays,
      boletoParcelas: paymentMethod === 'boleto' ? boletoParcelas : null,
      deliveryTimeSlots: selectedWeekdaySlots,
      ...(ehDegustacao ? { deliveryWeekdays: entregaDias } : {}),
      deliverySaturdayTimeSlots: selectedSaturdaySlots,
      customerLatitude: customerLocation.latitude ? parseFloat(customerLocation.latitude) : null,
      customerLongitude: customerLocation.longitude ? parseFloat(customerLocation.longitude) : null,
      totalValue: totalSale,
      shouldBlock: shouldBlockOrder,
      exclusiveVehicle,
      vehicleTypes,
      // Ponto de entrega sem CNPJ escolhido acima (vazio = entrega no endereço do cadastro)
      deliveryPointId: deliveryPointId || null,
      // Salvar configurações para reutilização
      saveForReuse: true,
      ...dadosComprador(),
    };

    finalizeSaleMutation.mutate(saleData);
  };

  // Salvar como rascunho
  const saveDraft = async () => {
    // Atualizar weekdays do cliente se admin alterou
    if (!ehDegustacao) await updateCustomerWeekdaysIfChanged();
    
    const saleData = {
      items: saleItems,
      paymentMethod,
      operationType,
      boletoDays,
      boletoParcelas: paymentMethod === 'boleto' ? boletoParcelas : null,
      deliveryTimeSlots: selectedWeekdaySlots,
      ...(ehDegustacao ? { deliveryWeekdays: entregaDias } : {}),
      deliverySaturdayTimeSlots: selectedSaturdaySlots,
      customerLatitude: customerLocation.latitude ? parseFloat(customerLocation.latitude) : null,
      customerLongitude: customerLocation.longitude ? parseFloat(customerLocation.longitude) : null,
      totalValue: totalSale,
      shouldBlock: shouldBlockOrder,
      exclusiveVehicle,
      vehicleTypes,
      deliveryPointId: deliveryPointId || null,
      status: 'rascunho'
    };

    saveDraftMutation.mutate(saleData);
  };

  // Fazer checkout
  const handleCheckout = async () => {
    if (!validarComprador()) return;
    // Atualizar weekdays do cliente se admin alterou
    if (!ehDegustacao) await updateCustomerWeekdaysIfChanged();
    
    const saleData = {
      items: saleItems,
      paymentMethod,
      operationType,
      boletoDays,
      boletoParcelas: paymentMethod === 'boleto' ? boletoParcelas : null,
      deliveryTimeSlots: selectedWeekdaySlots,
      ...(ehDegustacao ? { deliveryWeekdays: entregaDias } : {}),
      deliverySaturdayTimeSlots: selectedSaturdaySlots,
      customerLatitude: customerLocation.latitude ? parseFloat(customerLocation.latitude) : null,
      customerLongitude: customerLocation.longitude ? parseFloat(customerLocation.longitude) : null,
      totalValue: totalSale,
      shouldBlock: shouldBlockOrder,
      exclusiveVehicle,
      vehicleTypes,
      deliveryPointId: deliveryPointId || null,
      saveForReuse: true,
      ...dadosComprador(),
    };

    // Troca: enviar a(s) foto(s) dos produtos ANTES de finalizar (se falhar, aborta).
    if (operationType === 'troca') {
      if (trocaPhotos.length === 0) {
        toast({ title: 'Foto obrigatória na Troca', description: 'Anexe pelo menos uma foto dos produtos da troca.', variant: 'destructive' });
        return;
      }
      const ok = await uploadTrocaPhotos(String((salesCard as any).id), trocaPhotos);
      if (!ok) {
        toast({ title: trocaPhotos.length > 1 ? 'Falha ao enviar as fotos' : 'Falha ao enviar a foto', description: 'Não foi possível enviar as fotos da troca. Verifique a conexão e tente novamente.', variant: 'destructive' });
        return;
      }
    }

    // Checkout finaliza a venda
    finalizeSaleMutation.mutate(saleData);
  };

  // Reset form
  const resetForm = () => {
    setSaleItems([]);
    setSelectedProducts({});
    setShowConfirmation(false);
    setPaymentMethod('a_vista');
    setOperationType('venda');
    setBoletoDays(7);
    setTrocaPhotos([]);
    setDeliveryPointId('');
    setEnableSaturdayDelivery(false);
    setSelectedSaturdaySlots([]);
    setSelectedWeekdaySlots([]);
    setCustomerLocation({ latitude: '', longitude: '' });
  };

  if (!salesCard) return null;

  return (
    <>
    <Dialog open={isOpen} onOpenChange={onClose}>
      {/* Na confirmação o modal vira coluna flex: a lista rola e os botões (Voltar/Rascunho/Checkout/Confirmar)
          ficam SEMPRE visíveis. Antes a altura somada passava da janela e o overflow-hidden cortava a 2ª linha de
          botões — nos rascunhos (linha extra "Último rascunho salvo em") o "Confirmar e Finalizar" sumia. */}
      <DialogContent className={`w-full max-w-[95vw] lg:max-w-6xl h-[95vh] lg:max-h-[90vh] overflow-hidden p-3 lg:p-6 ${showConfirmation ? 'flex flex-col' : ''}`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base lg:text-lg">
            <ShoppingCart className="h-4 w-4 lg:h-5 lg:w-5" />
            <span className="truncate">
              EFETUAR VENDA - {(salesCard as any).customer?.fantasyName || (salesCard as any).customer?.name}
            </span>
          </DialogTitle>
        </DialogHeader>

        {showConfirmation ? (
          // Tela de Confirmação com ScrollArea
          <div className="flex flex-col flex-1 min-h-0">
            <ScrollArea className="flex-1 min-h-0 pr-4">
              <div className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Receipt className="h-5 w-5" />
                      Resumo do Pedido
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      <div><strong>Cliente:</strong> {(salesCard as any).customer?.fantasyName || (salesCard as any).customer?.name}</div>
                      <div className="rounded-md border border-amber-300 bg-amber-50 p-2 space-y-1" data-testid="bloco-telefone-comprador">
                        <div className="text-sm font-semibold flex items-center gap-1"><Phone className="h-4 w-4" /> Telefone e responsável do comprador *</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <Input type="tel" inputMode="numeric" value={telComprador} onChange={(e) => setTelComprador(e.target.value)}
                            onBlur={() => { const a = analisarTelefoneBR(telComprador); if (a.situacao === 'corrigir') setTelComprador(a.novo); }}
                            placeholder="(DDD) 9XXXX-XXXX" data-testid="input-tel-comprador" />
                          <Input value={respComprador} onChange={(e) => setRespComprador(e.target.value)} maxLength={120}
                            placeholder="Responsável (comprador) *" data-testid="input-resp-comprador" />
                        </div>
                        <ContactPickerButton onPick={({ nome, telefone }) => { if (telefone) setTelComprador(telefone); if (nome) setRespComprador(nome); }} />
                        <p className="text-xs text-amber-900">Obrigatório para implantar o pedido. O que for informado aqui atualiza o cadastro do cliente.</p>
                      </div>
                      <div><strong>Vendedor:</strong> {(salesCard as any).seller?.firstName} {(salesCard as any).seller?.lastName}</div>
                      <div><strong>Número do Pedido:</strong> HS-{Date.now()}</div>
                      <div><strong>Pagamento:</strong> {PAYMENT_METHOD_LABELS[paymentMethod]}</div>
                      {paymentMethod === 'boleto' && <div><strong>Prazo do Boleto:</strong> {prazoBoletoTxt}</div>}
                      <div><strong>Tipo:</strong> {OPERATION_TYPE_LABELS[operationType]}</div>
                      
                      
                      <Separator />
                      
                      <div className="space-y-2">
                        <strong>Produtos:</strong>
                        {saleItems.map((item) => (
                          <div key={item.id} className="flex justify-between items-center py-2 border-b">
                            <div>
                              <div className="font-medium">{item.name}</div>
                              <div className="text-sm text-gray-500">{item.quantity} x R$ {item.unitPrice.toFixed(2)}</div>
                            </div>
                            <div className="font-medium">R$ {item.totalPrice.toFixed(2)}</div>
                          </div>
                        ))}
                      </div>
                      
                      <Separator />
                      
                      <div className="flex justify-between items-center text-lg font-bold">
                        <span>Total da Venda:</span>
                        <span>R$ {totalSale.toFixed(2)}</span>
                      </div>

                      {hasOverdueDebt && (
                        <div className="bg-red-50 border border-red-300 rounded-lg p-3">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-5 w-5 text-red-600" />
                            <Badge variant="destructive">CLIENTE COM DÉBITO VENCIDO</Badge>
                          </div>
                          <p className="text-sm text-red-700 mt-1 font-medium">
                            {debtCheck?.message || 'Cliente possui débitos vencidos'}
                          </p>
                          <p className="text-xs text-red-600 mt-1">
                            Este pedido será enviado para aprovação manual. Regularize a situação financeira do cliente.
                          </p>
                        </div>
                      )}
                      {shouldBlockOrder && !hasOverdueDebt && (
                        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                          <Badge variant="outline" className="bg-yellow-100">ATENÇÃO</Badge>
                          <p className="text-sm text-yellow-800 mt-1">
                            Este pedido será enviado para aprovação manual devido ao prazo do boleto ser de {prazoBoletoTxt} (diferente de 7 dias).
                          </p>
                        </div>
                      )}
                      
                      {/* Botões para PDF e WhatsApp */}
                      <div className="pt-4 space-y-2">
                        <Button
                          variant="outline"
                          className="w-full"
                          onClick={generateQuotePDF}
                          data-testid="button-generate-pdf"
                        >
                          <FileText className="h-4 w-4 mr-2" />
                          Gerar PDF do Pedido
                        </Button>
                        
                        <Button
                          variant="outline"
                          className="w-full bg-green-50 hover:bg-green-100 border-green-200"
                          onClick={sendPDFToWhatsApp}
                          data-testid="button-send-whatsapp"
                        >
                          <MessageCircle className="h-4 w-4 mr-2" />
                          Enviar PDF para Cliente
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </ScrollArea>

            {/* Botões de Ação */}
            <div className="flex flex-col gap-3 pt-4 border-t bg-white shrink-0">
              <div className="grid grid-cols-2 gap-3">
                <Button 
                  variant="outline" 
                  onClick={() => setShowConfirmation(false)}
                  data-testid="button-back"
                >
                  Voltar
                </Button>
                
                <div className="flex flex-col">
                  <Button
                    variant="outline"
                    onClick={saveDraft}
                    disabled={saveDraftMutation.isPending}
                    className="bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-800"
                    data-testid="button-save-draft"
                  >
                    {saveDraftMutation.isPending ? (
                      <>Salvando...</>
                    ) : (
                      <>
                        <FileText className="h-4 w-4 mr-2" />
                        Salvar rascunho
                      </>
                    )}
                  </Button>
                  {(salesCard as any)?.status === 'draft' && (salesCard as any)?.updatedAt && (
                    <span className="text-[11px] text-gray-500 mt-1 text-center">
                      Último rascunho salvo em {fmtRascunhoSalvoEm((salesCard as any).updatedAt)}
                    </span>
                  )}
                </div>
              </div>

              <div className={`grid ${ehDegustacao ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
                {/* Amostra de degustação: sem checkout — só Voltar, Salvar rascunho e Confirmar */}
                {!ehDegustacao && (
                <Button 
                  onClick={handleCheckout}
                  disabled={finalizeSaleMutation.isPending}
                  className="bg-orange-600 hover:bg-orange-700"
                  data-testid="button-checkout"
                >
                  {finalizeSaleMutation.isPending ? (
                    <>Processando...</>
                  ) : (
                    <>
                      <CreditCard className="h-4 w-4 mr-2" />
                      Fazer Checkout
                    </>
                  )}
                </Button>
                )}
                
                <Button 
                  onClick={confirmSale}
                  disabled={finalizeSaleMutation.isPending}
                  className="bg-green-600 hover:bg-green-700"
                  data-testid="button-confirm-sale"
                >
                  {finalizeSaleMutation.isPending ? (
                    <>Processando...</>
                  ) : (
                    <>
                      <Check className="h-4 w-4 mr-2" />
                      Confirmar e Finalizar
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          // Tela de Seleção de Produtos
          <div className="flex flex-col lg:grid lg:grid-cols-3 gap-4 lg:gap-6 h-auto lg:h-[600px]">
            {/* Lista de Produtos */}
            <div className="lg:col-span-2 order-2 lg:order-1">
              <div className="mb-4">
                <h3 className="text-lg font-semibold mb-2">Seleção de Produtos</h3>
              </div>
              
              <ScrollArea className="h-[300px] lg:h-[500px]">
                {productsLoading ? (
                  <div className="text-center py-8">Carregando produtos...</div>
                ) : !products || !Array.isArray(products) ? (
                  <div className="text-center py-8 text-red-500">Erro ao carregar produtos</div>
                ) : products.length === 0 ? (
                  <div className="text-center py-8">Nenhum produto encontrado</div>
                ) : (
                  <div className="space-y-6">
                    {/* Produtos 350ml */}
                    {groupedProducts['350ml']?.length > 0 && (
                      <div>
                        <h4 className="font-semibold text-lg mb-3 text-blue-700">Produtos 350ml</h4>
                        <div className="space-y-3">
                          {groupedProducts['350ml'].map((product: Product) => (
                            <div key={product.id} className="border rounded-lg p-3 bg-blue-50/30">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center space-x-3 flex-1">
                                  <Checkbox
                                    id={`product-${product.id}`}
                                    checked={!!selectedProducts[product.id]}
                                    disabled={indisponivel(product)}
                                    onCheckedChange={(checked) => handleProductSelect(product.id, checked as boolean)}
                                    data-testid={`checkbox-product-${product.id}`}
                                  />
                                  <Label 
                                    htmlFor={`product-${product.id}`}
                                    className="text-sm cursor-pointer flex-1"
                                  >
                                    <div className={`font-medium ${indisponivel(product) ? 'text-gray-400' : ''}`}>
                                      {product.name}
                                      {indisponivel(product) && (
                                        <span className="ml-2 text-xs font-normal text-amber-700">(ainda não disponível)</span>
                                      )}
                                    </div>
                                    <div className="text-gray-600">R$ {precoParaCliente(product, (salesCard as any)?.customer).toFixed(2)}</div>
                                    <div className="text-xs text-gray-500">Estoque: {product.stock}</div>
                                  </Label>
                                </div>
                                
                                {selectedProducts[product.id] && (
                                  <div className="flex items-center space-x-2 ml-4">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] - 1)}
                                    >
                                      <Minus className="h-3 w-3" />
                                    </Button>
                                    <span className="w-8 text-center font-medium">
                                      {selectedProducts[product.id]}
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] + 1)}
                                    >
                                      <Plus className="h-3 w-3" />
                                    </Button>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Produtos 900ml */}
                    {groupedProducts['900ml']?.length > 0 && (
                      <div>
                        <h4 className="font-semibold text-lg mb-3 text-green-700">Produtos 900ml</h4>
                        <div className="space-y-3">
                          {groupedProducts['900ml'].map((product: Product) => (
                            <div key={product.id} className="border rounded-lg p-3 bg-green-50/30">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center space-x-3 flex-1">
                                  <Checkbox
                                    id={`product-${product.id}`}
                                    checked={!!selectedProducts[product.id]}
                                    disabled={indisponivel(product)}
                                    onCheckedChange={(checked) => handleProductSelect(product.id, checked as boolean)}
                                    data-testid={`checkbox-product-${product.id}`}
                                  />
                                  <Label 
                                    htmlFor={`product-${product.id}`}
                                    className="text-sm cursor-pointer flex-1"
                                  >
                                    <div className={`font-medium ${indisponivel(product) ? 'text-gray-400' : ''}`}>
                                      {product.name}
                                      {indisponivel(product) && (
                                        <span className="ml-2 text-xs font-normal text-amber-700">(ainda não disponível)</span>
                                      )}
                                    </div>
                                    <div className="text-gray-600">R$ {precoParaCliente(product, (salesCard as any)?.customer).toFixed(2)}</div>
                                    <div className="text-xs text-gray-500">Estoque: {product.stock}</div>
                                  </Label>
                                </div>
                                
                                {selectedProducts[product.id] && (
                                  <div className="flex items-center space-x-2 ml-4">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] - 1)}
                                    >
                                      <Minus className="h-3 w-3" />
                                    </Button>
                                    <span className="w-8 text-center font-medium">
                                      {selectedProducts[product.id]}
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] + 1)}
                                    >
                                      <Plus className="h-3 w-3" />
                                    </Button>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Outros Produtos */}
                    {groupedProducts.outros?.length > 0 && (
                      <div>
                        <h4 className="font-semibold text-lg mb-3 text-gray-700">Outros Produtos</h4>
                        <div className="space-y-3">
                          {groupedProducts.outros.map((product: Product) => (
                            <div key={product.id} className="border rounded-lg p-3">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center space-x-3 flex-1">
                                  <Checkbox
                                    id={`product-${product.id}`}
                                    checked={!!selectedProducts[product.id]}
                                    disabled={indisponivel(product)}
                                    onCheckedChange={(checked) => handleProductSelect(product.id, checked as boolean)}
                                    data-testid={`checkbox-product-${product.id}`}
                                  />
                                  <Label 
                                    htmlFor={`product-${product.id}`}
                                    className="text-sm cursor-pointer flex-1"
                                  >
                                    <div className={`font-medium ${indisponivel(product) ? 'text-gray-400' : ''}`}>
                                      {product.name}
                                      {indisponivel(product) && (
                                        <span className="ml-2 text-xs font-normal text-amber-700">(ainda não disponível)</span>
                                      )}
                                    </div>
                                    <div className="text-gray-600">R$ {precoParaCliente(product, (salesCard as any)?.customer).toFixed(2)}</div>
                                    <div className="text-xs text-gray-500">Estoque: {product.stock}</div>
                                  </Label>
                                </div>
                                
                                {selectedProducts[product.id] && (
                                  <div className="flex items-center space-x-2 ml-4">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] - 1)}
                                    >
                                      <Minus className="h-3 w-3" />
                                    </Button>
                                    <span className="w-8 text-center font-medium">
                                      {selectedProducts[product.id]}
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleQuantityChange(product.id, selectedProducts[product.id] + 1)}
                                    >
                                      <Plus className="h-3 w-3" />
                                    </Button>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </ScrollArea>
            </div>

            {/* Painel Lateral - Configurações */}
            <div className="order-1 lg:order-2 h-auto lg:h-[600px]">
              <ScrollArea className="h-full pr-4">
                <div className="space-y-4">
                {/* Resumo da Venda */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm">Resumo da Venda</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span>Itens:</span>
                      <span>{saleItems.length}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span>Quantidade:</span>
                      <span>{saleItems.reduce((sum, item) => sum + item.quantity, 0)}</span>
                    </div>
                    <Separator />
                    <div className="flex justify-between font-bold">
                      <span>Total:</span>
                      <span>R$ {totalSale.toFixed(2)}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Configurações */}
              <div className="space-y-3">
                {/* Modo de Pagamento */}
                <div className="space-y-2">
                  <Label className="text-sm flex items-center gap-2">
                    <CreditCard className="h-4 w-4" />
                    Modo de Pagamento
                  </Label>
                  <Select value={paymentMethod} onValueChange={(value) => setPaymentMethod(value as PaymentMethod)}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(PAYMENT_METHOD_LABELS).map(([key, label]) => (
                        <SelectItem key={key} value={key}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* CARTAO: o que vai acontecer ao finalizar */}
                {paymentMethod === 'card' && (
                  <div className="rounded-md border border-blue-200 bg-blue-50 p-2 text-xs text-blue-800" data-testid="aviso-cartao">
                    Ao finalizar, o sistema gera o <strong>link de pagamento</strong> e envia ao cliente por
                    WhatsApp (você também vê o link e o QR na tela). O pedido é confirmado automaticamente
                    assim que o pagamento for aprovado.
                  </div>
                )}

                {/* Prazo do Boleto */}
                {paymentMethod === 'boleto' && (
                  <div className="space-y-2">
                    <Label className="text-sm">Prazo do Boleto</Label>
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
                      <SelectTrigger className="w-full" data-testid="select-prazo-boleto">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[7, 10, 14, 15, 21, 28, 30, 32].map((days) => (
                          <SelectItem key={days} value={days.toString()}>
                            {days} dias
                          </SelectItem>
                        ))}
                        {['21/28', '28/35'].map((p) => (
                          <SelectItem key={p} value={p}>
                            {p} dias (2 boletos)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {boletoParcelas && (
                      <p className="text-xs text-muted-foreground" data-testid="texto-boleto-parcelado">
                        Uma nota fiscal com 2 boletos: metade do valor vence em {boletoParcelas.split('/')[0]} dias
                        e a outra metade em {boletoParcelas.split('/')[1]} dias após o faturamento.
                      </p>
                    )}
                  </div>
                )}

                {/* Tipo de Operação */}
                <div className="space-y-2">
                  <Label className="text-sm">Tipo de Operação</Label>
                  <Select value={operationType} onValueChange={(value) => setOperationType(value as OperationType)}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(OPERATION_TYPE_LABELS).map(([key, label]) => (
                        <SelectItem key={key} value={key}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Troca: fotos obrigatórias dos produtos (câmera OU galeria/arquivos, até 3) */}
                {operationType === 'troca' && (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-2">
                    <p className="text-sm font-medium text-red-800">
                      <Camera className="h-4 w-4 inline mr-1" />
                      Fotos dos produtos da troca <span className="font-bold">(obrigatória)</span>
                      <span className="font-normal text-red-700"> — {trocaPhotos.length} de {TROCA_MAX_FOTOS}</span>
                    </p>
                    {trocaPhotos.length > 0 && (
                      <div className="grid grid-cols-3 gap-2">
                        {trocaPhotos.map((foto, i) => (
                          <div key={i} className="relative group">
                            <img src={foto} alt={`Foto ${i + 1} da troca`} className="w-full h-24 object-cover rounded border bg-white" data-testid={`img-troca-photo-${i}`} />
                            <button
                              type="button"
                              onClick={() => removerTrocaPhoto(i)}
                              aria-label={`Remover foto ${i + 1}`}
                              title="Remover esta foto"
                              className="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full bg-red-600 text-white text-sm font-bold leading-none shadow flex items-center justify-center hover:bg-red-700"
                              data-testid={`button-remove-troca-photo-${i}`}
                            >×</button>
                          </div>
                        ))}
                      </div>
                    )}
                    {trocaPhotos.length < TROCA_MAX_FOTOS ? (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center justify-center gap-2 cursor-pointer bg-red-100 hover:bg-red-200 border border-red-300 text-red-800 rounded-md py-2 text-sm font-medium" data-testid="label-troca-photo">
                          <Camera className="h-4 w-4" />
                          Tirar foto
                          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handleTrocaPhotoChange} data-testid="input-troca-photo" />
                        </label>
                        <label className="flex items-center justify-center gap-2 cursor-pointer bg-white hover:bg-red-50 border border-red-300 text-red-800 rounded-md py-2 text-sm font-medium" data-testid="label-troca-photo-galeria">
                          <Upload className="h-4 w-4" />
                          Galeria / arquivos
                          <input type="file" accept="image/*" multiple className="hidden" onChange={handleTrocaPhotoChange} data-testid="input-troca-photo-galeria" />
                        </label>
                      </div>
                    ) : (
                      <p className="text-xs text-red-700">Limite de {TROCA_MAX_FOTOS} fotos atingido. Remova uma para anexar outra.</p>
                    )}
                    <p className="text-xs text-red-700">Pelo menos uma foto é obrigatória. "Tirar foto" abre a câmera no celular; "Galeria / arquivos" usa imagens já salvas.</p>
                  </div>
                )}

                {/* PONTO DE ENTREGA sem CNPJ — só aparece para clientes que têm pontos
                    cadastrados na rede. O pedido continua no CNPJ do cliente; isto diz
                    apenas onde a mercadoria desce (e vai no LOCAL DE ENTREGA da NF-e). */}
                {pontosEntrega.length > 0 && (
                  <div className="space-y-2">
                    <Label className="text-sm flex items-center gap-2">
                      <MapPin className="h-4 w-4 text-sky-700" />
                      Ponto de entrega
                    </Label>
                    <Select value={deliveryPointId || 'cadastro'} onValueChange={(v) => setDeliveryPointId(v === 'cadastro' ? '' : v)}>
                      <SelectTrigger className="w-full" data-testid="select-ponto-entrega">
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
                        <div className="text-xs bg-sky-50 border border-sky-200 rounded p-2 space-y-0.5">
                          <p className="text-sky-900">
                            <b>Entrega em:</b> {[p.endereco, p.numero].filter(Boolean).join(', ')}
                            {p.complemento ? ` — ${p.complemento}` : ''}{p.bairro ? ` — ${p.bairro}` : ''}
                          </p>
                          {p.observacao ? <p className="text-sky-800">{p.observacao}</p> : null}
                          <p className="text-sky-700">
                            A nota continua no CNPJ do cliente; este endereço vai no quadro LOCAL DE ENTREGA.
                          </p>
                        </div>
                      );
                    })() : (
                      <p className="text-xs text-muted-foreground">
                        Sem escolher, a entrega é no endereço do cadastro e a nota sai como sempre.
                      </p>
                    )}
                  </div>
                )}

                {/* Localização do Cliente (amostra de degustação usa a do cadastro) */}
                {!ehDegustacao && (
                <div className="space-y-2">
                  <Label className="text-sm flex items-center gap-2">
                    <MapPin className="h-4 w-4" />
                    Localização do Cliente
                  </Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      placeholder="Latitude"
                      value={customerLocation.latitude}
                      onChange={(e) => setCustomerLocation(prev => ({ ...prev, latitude: e.target.value }))}
                      onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setCustomerLocation(prev => ({ ...prev, latitude: p[1], longitude: p[2] })); } }}
                    />
                    <Input
                      placeholder="Longitude"
                      value={customerLocation.longitude}
                      onChange={(e) => setCustomerLocation(prev => ({ ...prev, longitude: e.target.value }))}
                      onPaste={(e) => { const p = e.clipboardData.getData('text').match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); if (p) { e.preventDefault(); setCustomerLocation(prev => ({ ...prev, latitude: p[1], longitude: p[2] })); } }}
                    />
                  </div>
                  <Button 
                    variant="outline" 
                    size="sm" 
                    onClick={captureLocation}
                    disabled={isCapturingLocation}
                    className="w-full"
                  >
                    {isCapturingLocation ? 'Capturando...' : 'Capturar GPS'}
                  </Button>
                </div>
                )}

                {/* Amostra de degustação: dias da semana para ENTREGA */}
                {ehDegustacao && (
                <div className="space-y-3 border-t border-gray-200 pt-4 bg-blue-50 p-3 rounded-lg">
                  <div className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-blue-600" />
                    <Label className="text-sm font-medium text-blue-900">Dias da Semana para Entrega</Label>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {[['Seg','Seg'],['Ter','Ter'],['Qua','Qua'],['Qui','Qui'],['Sex','Sex'],['Sab','Sáb'],['Dom','Dom']].map(([v, l]) => (
                      <div key={v} className="flex items-center space-x-2">
                        <Checkbox id={`entrega-dia-${v}`} checked={entregaDias.includes(v)}
                          onCheckedChange={(c) => setEntregaDias((p) => c ? Array.from(new Set([...p, v])) : p.filter((d) => d !== v))}
                          data-testid={`checkbox-entrega-dia-${v}`} />
                        <Label htmlFor={`entrega-dia-${v}`} className="text-sm cursor-pointer">{l}</Label>
                      </div>
                    ))}
                  </div>
                </div>
                )}

                {/* Dias da Semana de Visita */}
                {!ehDegustacao && (
                <div className="space-y-3 border-t border-gray-200 pt-4 bg-blue-50 p-3 rounded-lg">
                  <div className="flex items-center gap-2 justify-between">
                    <div className="flex items-center gap-2">
                      <Calendar className="h-4 w-4 text-blue-600" />
                      <Label className="text-sm font-medium text-blue-900">Dias da Semana de Visita</Label>
                    </div>
                    {!isAdministrative && (
                      <Badge variant="outline" className="text-xs bg-gray-100">Somente leitura</Badge>
                    )}
                  </div>
                  
                  <div className="grid grid-cols-3 gap-3">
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
                          id={`customer-weekday-${day.value}`}
                          checked={customerWeekdays.includes(day.value)}
                          disabled={!isAdministrative}
                          onCheckedChange={(checked) => {
                            if (isAdministrative) {
                              if (checked) {
                                setCustomerWeekdays(prev => [...prev, day.value]);
                              } else {
                                setCustomerWeekdays(prev => prev.filter(d => d !== day.value));
                              }
                            }
                          }}
                          data-testid={`checkbox-customer-weekday-${day.value}`}
                        />
                        <Label 
                          htmlFor={`customer-weekday-${day.value}`} 
                          className={`text-sm ${!isAdministrative ? 'cursor-default' : 'cursor-pointer'}`}
                        >
                          {day.label}
                        </Label>
                      </div>
                    ))}
                  </div>
                  
                  {isAdministrative && customerWeekdays.length > 0 && (
                    JSON.stringify(customerWeekdays.sort()) !== JSON.stringify([...initialWeekdays].sort())
                  ) && (
                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-2 mt-2">
                      <p className="text-xs text-yellow-800">
                        ⚠️ Alterar os dias da semana atualizará o cliente e todos os seus cards futuros
                      </p>
                    </div>
                  )}
                </div>
                )}

                {/* Veículo Exclusivo - Somente Admin (fora da amostra de degustação) */}
                {isAdministrative && !ehDegustacao && (
                  <div className="space-y-3 border-t border-gray-200 pt-4 bg-orange-50 p-3 rounded-lg">
                    <div className="flex items-center gap-2">
                      <Truck className="h-4 w-4 text-orange-600" />
                      <Label className="text-sm font-medium text-orange-900">Veículo Exclusivo (Admin)</Label>
                    </div>
                    
                    <div className="flex items-center space-x-2">
                      <Checkbox
                        id="exclusive-vehicle-sale"
                        checked={exclusiveVehicle}
                        onCheckedChange={(checked) => {
                          setExclusiveVehicle(checked as boolean);
                          if (!checked) setVehicleTypes([]);
                        }}
                        data-testid="checkbox-exclusive-vehicle-sale"
                      />
                      <Label htmlFor="exclusive-vehicle-sale" className="text-sm cursor-pointer">
                        Entrega em veículo exclusivo?
                      </Label>
                    </div>

                    {exclusiveVehicle && (
                      <div className="ml-6 space-y-2">
                        <Label className="text-sm font-medium">Tipos de Veículos (máximo 2)</Label>
                        <div className="grid grid-cols-3 gap-3">
                          {[
                            { value: 'caminhao', label: 'Caminhão' },
                            { value: 'carro', label: 'Carro' },
                            { value: 'moto', label: 'Moto' }
                          ].map((vehicle) => (
                            <div key={vehicle.value} className="flex items-center space-x-2">
                              <Checkbox
                                id={`vehicle-sale-${vehicle.value}`}
                                checked={vehicleTypes.includes(vehicle.value)}
                                onCheckedChange={(checked) => {
                                  const newVehicleTypes = checked 
                                    ? [...vehicleTypes, vehicle.value]
                                    : vehicleTypes.filter(v => v !== vehicle.value);
                                  
                                  if (newVehicleTypes.length > 2) {
                                    toast({
                                      title: "Limite excedido",
                                      description: "Selecione no máximo 2 tipos de veículos",
                                      variant: "destructive",
                                    });
                                    return;
                                  }
                                  
                                  setVehicleTypes(newVehicleTypes);
                                }}
                                data-testid={`checkbox-vehicle-sale-${vehicle.value}`}
                              />
                              <Label htmlFor={`vehicle-sale-${vehicle.value}`} className="text-sm cursor-pointer">
                                {vehicle.label}
                              </Label>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Dias de Recebimento */}
                <div className="space-y-3">
                  <Label className="text-sm font-medium">Dias e Horários de Recebimento:</Label>
                  
                  {/* Dias de semana (segunda a sexta) */}
                  <div className="space-y-3">
                    <Label className="text-sm text-gray-600">Horário de recebimento (Seg-Sex):</Label>
                    <PeriodosRecebimento
                      idPrefix="horario-semana-venda"
                      value={selectedWeekdaySlots}
                      onChange={setSelectedWeekdaySlots}
                    />
                  </div>

                  <Separator />

                  {/* Entrega aos Sábados */}
                  <div className="space-y-2">
                    <div className="flex items-center space-x-2">
                      <Checkbox
                        id="saturday-delivery"
                        checked={enableSaturdayDelivery}
                        onCheckedChange={(checked) => setEnableSaturdayDelivery(checked === true)}
                      />
                      <Label htmlFor="saturday-delivery" className="text-sm font-medium">
                        Habilitar entrega aos sábados
                      </Label>
                    </div>
                    
                    {enableSaturdayDelivery && (
                      <div className="space-y-2 pl-6">
                        <Label className="text-sm text-gray-600">Horário de recebimento aos sábados:</Label>
                        <PeriodosRecebimento
                          sabado
                          idPrefix="horario-sabado-venda"
                          value={selectedSaturdaySlots}
                          onChange={setSelectedSaturdaySlots}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Alerta de Bloqueio */}
                {hasOverdueDebt && (
                  <div className="bg-red-50 border border-red-300 rounded-lg p-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-5 w-5 text-red-600" />
                      <Badge variant="destructive">DÉBITO VENCIDO</Badge>
                    </div>
                    <p className="text-sm text-red-700 mt-1">
                      {debtCheck?.message} - Pedido será enviado para aprovação.
                    </p>
                  </div>
                )}
                {shouldBlockOrder && !hasOverdueDebt && (
                  <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                    <Badge variant="outline" className="bg-yellow-100">ATENÇÃO</Badge>
                    <p className="text-sm text-yellow-800 mt-1">
                      Este pedido será enviado para aprovação manual devido ao prazo do boleto.
                    </p>
                  </div>
                )}
              </div>
              
                {/* Botões de Ação */}
                <div className="flex flex-col gap-2">
                  {!distCliente.podeLancar && (
                    <div className="rounded-md border border-red-300 bg-red-50 text-red-800 text-sm p-3" data-testid="aviso-distribuidor">
                      <strong>Cliente atendido pela {distCliente.distribuidorNome || 'Amorix'}.</strong> Pedidos para esta carteira só pela administração (admin, administrativo ou coordenação).
                    </div>
                  )}
                  <Button 
                    onClick={handleFinalizeSale}
                    disabled={saleItems.length === 0 || !distCliente.podeLancar}
                    className="w-full"
                  >
                    <Receipt className="h-4 w-4 mr-2" />
                    Finalizar {OPERATION_TYPE_LABELS[operationType]}
                  </Button>
                  <Button variant="outline" onClick={onClose} className="w-full">
                    Cancelar
                  </Button>
                </div>
                </div>
              </ScrollArea>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>

    <PaymentLinkDialog
      open={!!linkPedido}
      onOpenChange={(o) => { if (!o) setLinkPedido(null); }}
      salesCardId={linkPedido?.id}
      customerName={linkPedido?.nome}
      amountHint={linkPedido?.total}
      autoSendWhatsapp
    />
    </>
  );
}
