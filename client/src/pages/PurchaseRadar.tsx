import { useState, useCallback } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import NfEntradaProdutor from "@/components/NfEntradaProdutor";
import DevolucaoCompraDialog from "@/components/DevolucaoCompraDialog";
import {
  Radar, Upload, FileText, Package, DollarSign, Search,
  Filter, Eye, Tag, Truck, CheckCircle2, XCircle,
  ArrowRight, BarChart3, AlertCircle, RefreshCw, Trash2, Plus, Download, Paperclip, Sprout
} from "lucide-react";

const STATUS_MAP: Record<string, { label: string; color: string }> = {
  detected: { label: "Detectada", color: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200" },
  imported: { label: "Importada", color: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200" },
  classified: { label: "Classificada", color: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200" },
  linked: { label: "Vinculada", color: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" },
  paid: { label: "Paga", color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200" },
  cancelled: { label: "Cancelada", color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
};

function formatCurrency(val: string | number | null) {
  const n = typeof val === "string" ? parseFloat(val) : val;
  if (!n && n !== 0) return "R$ 0,00";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
}

function formatDoc(doc: string) {
  const d = doc?.replace(/\D/g, "") || "";
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  return doc;
}

function formatDate(d: string | null) {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("pt-BR");
}

export default function PurchaseRadar() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("list");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [xmlContent, setXmlContent] = useState("");
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
  const [showDetail, setShowDetail] = useState(false);
  const [showClassify, setShowClassify] = useState(false);
  const [showPayable, setShowPayable] = useState(false);
  const [showEntry, setShowEntry] = useState(false);
  const [showDevolucao, setShowDevolucao] = useState(false);
  const [entryMappings, setEntryMappings] = useState<any[]>([]);
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [supplierForm, setSupplierForm] = useState<any>({ name: "", cnpj: "", cpf: "", stateRegistration: "", defaultChartAccountId: "", defaultCategory: "", omieInstanceId: "" });
  const [chaveInput, setChaveInput] = useState("");
  const [chaveInstance, setChaveInstance] = useState("");
  const [radarResult, setRadarResult] = useState<any>(null);
  const [uploadKind, setUploadKind] = useState("boleto");

  const [classifyData, setClassifyData] = useState({ chartAccountId: "", isStockPurchase: false, notes: "" });
  const [payableData, setPayableData] = useState({ dueDate: "", financialAccountId: "", paymentMethod: "boleto", description: "" });
  const [numParcelas, setNumParcelas] = useState(1);
  const [installments, setInstallments] = useState<any[]>([]);

  const { data: invoices = [], isLoading } = useQuery<any[]>({
    queryKey: ["/api/purchases", statusFilter, search],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (search) params.set("search", search);
      const res = await fetch(`/api/purchases?${params}`, { credentials: "include" });
      if (!res.ok) throw new Error("Erro ao carregar notas");
      return res.json();
    },
  });

  const { data: stats } = useQuery<any>({
    queryKey: ["/api/purchases/stats/summary"],
  });

  const { data: chartAccounts = [] } = useQuery<any[]>({
    queryKey: ["/api/financial/chart-of-accounts"],
  });

  const { data: instances = [] } = useQuery<any[]>({
    queryKey: ["/api/companies"],
  });

  const { data: certificates = [] } = useQuery<any[]>({
    queryKey: ["/api/purchases/certificates-status"],
  });

  const { data: rawMaterials = [] } = useQuery<any[]>({
    queryKey: ["/api/synced-table/raw_materials"],
    queryFn: async () => {
      const res = await fetch("/api/synced-table/raw_materials?limit=1000", { credentials: "include" });
      if (!res.ok) return [];
      const j = await res.json();
      return (j.rows || []).filter((m: any) => m.is_active !== false);
    },
  });

  const { data: supplierMatch } = useQuery<any>({
    queryKey: ["/api/suppliers/match", selectedInvoice?.supplierDocument],
    queryFn: async () => {
      const doc = selectedInvoice?.supplierDocument || "";
      if (!doc) return { supplier: null };
      const res = await fetch(`/api/suppliers/match?document=${encodeURIComponent(doc)}`, { credentials: "include" });
      if (!res.ok) return { supplier: null };
      return res.json();
    },
    enabled: !!(selectedInvoice?.supplierDocument) && showDetail,
  });
  const matchedSupplier = supplierMatch?.supplier || null;

  const importXml = useMutation({
    mutationFn: async (xml: string) => {
      const res = await apiRequest("POST", "/api/purchases/import-xml", { xmlContent: xml });
      return res;
    },
    onSuccess: (data) => {
      toast({ title: "XML importado", description: `NF ${data.invoiceNumber || "s/n"} de ${data.supplierName} importada com sucesso.` });
      setXmlContent("");
      setActiveTab("list");
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
    onError: (err: any) => {
      toast({ title: "Erro na importação", description: err.message, variant: "destructive" });
    },
  });

  const classify = useMutation({
    mutationFn: async ({ id, ...data }: any) => {
      const res = await apiRequest("PATCH", `/api/purchases/${id}/classify`, data);
      return res;
    },
    onSuccess: (_data: any, variables: any) => {
      toast({ title: "NF classificada" });
      setShowClassify(false);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
      // "Compra para estoque" marcada -> abre em seguida o vinculo item->estoque, ja com a
      // unidade da NF e o fator de conversao para a unidade do item de estoque.
      if (variables?.isStockPurchase && selectedInvoice && !selectedInvoice.stockProcessed) {
        const its = Array.isArray(selectedInvoice.items) ? selectedInvoice.items : [];
        setEntryMappings(its.map((it: any) => ({ rawMaterialId: it.rawMaterialId || "", label: it.xProd || "", nfUnit: it.uCom || "", nfQty: it.qCom || "", nfUnitCost: it.vUnCom || "", factor: "1" })));
        setShowEntry(true);
      }
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const createPayable = useMutation({
    mutationFn: async ({ id, ...data }: any) => {
      const res = await apiRequest("POST", `/api/purchases/${id}/create-payable`, data);
      return res;
    },
    onSuccess: () => {
      toast({ title: "Conta a pagar criada" });
      setShowPayable(false);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const processRaw = useMutation({
    mutationFn: async ({ id, itemMappings }: any) => {
      const res = await apiRequest("POST", `/api/purchases/${id}/process-raw-materials`, { itemMappings });
      return res;
    },
    onSuccess: () => {
      toast({ title: "Entrada de matéria-prima registrada" });
      setShowEntry(false);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
      queryClient.invalidateQueries({ queryKey: ["/api/synced-table/raw_materials"] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const revertStock = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason?: string }) => {
      const res = await apiRequest("POST", `/api/purchases/${id}/revert-stock`, { reason });
      return res;
    },
    onSuccess: (data: any) => {
      const neg = [...(data.produtos || []), ...(data.materias || [])].some((x: any) => x.negativo);
      toast({
        title: "Entrada de estoque estornada",
        description: `${(data.produtos || []).length} produto(s) e ${(data.materias || []).length} matéria(s)-prima revertidos${neg ? " — atenção: algum saldo ficou negativo" : ""}`,
        variant: neg ? "destructive" : undefined,
      });
      if (data.invoice) setSelectedInvoice(data.invoice);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
      queryClient.invalidateQueries({ queryKey: ["/api/synced-table/raw_materials"] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  // Conversao de unidade na entrada de estoque: o item de estoque tem sua unidade (kg/unidade);
  // a NF vem em outra (caixa, fardo, etc.). O fator diz "quanto cada unidade da NF vale na
  // unidade do estoque". Qtd no estoque = qtd da NF x fator; custo por unidade de estoque = custo NF / fator.
  const rmUnit = (id: string) => String((rawMaterials as any[]).find((r: any) => r.id === id)?.unit || "");
  const stockQtyOf = (m: any) => (Number(m.nfQty) || 0) * (Number(m.factor) || 0);
  const stockCostOf = (m: any) => { const f = Number(m.factor) || 0; return f > 0 ? (Number(m.nfUnitCost) || 0) / f : (Number(m.nfUnitCost) || 0); };

  // Parcelamento da conta a pagar: divide o total em N parcelas (vencimento mensal a partir
  // do 1o vencimento, valor dividido igualmente com a ultima parcela ajustando o arredondamento).
  const genParcelas = (n: number, firstDue: string, total: number) => {
    const arr: any[] = [];
    const per = Math.floor((total / n) * 100) / 100;
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const val = i === n - 1 ? Math.round((total - acc) * 100) / 100 : per;
      acc += per;
      let ds = "";
      if (firstDue) { const d = new Date(firstDue + "T12:00:00"); d.setMonth(d.getMonth() + i); ds = d.toISOString().slice(0, 10); }
      arr.push({ dueDate: ds, amount: val.toFixed(2) });
    }
    return arr;
  };
  const parcelasTotal = installments.reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0);

  const createSupplier = useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/suppliers", data);
      return res;
    },
    onSuccess: () => {
      toast({ title: "Fornecedor cadastrado" });
      setShowSupplierForm(false);
      queryClient.invalidateQueries({ queryKey: ["/api/suppliers/match", selectedInvoice?.supplierDocument] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const importByKey = useMutation({
    mutationFn: async ({ chave, instanceId }: any) => {
      const res = await apiRequest("POST", "/api/purchases/import-by-key", { chave, instanceId });
      return res;
    },
    onSuccess: (data: any) => {
      toast({ title: data?.enriched ? "XML completo importado (itens carregados)" : "NF-e importada pela chave" });
      setChaveInput("");
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
      if (data?.invoice && showDetail) { setSelectedInvoice(data.invoice); } else { setActiveTab("list"); }
    },
    onError: (err: any) => toast({ title: "Erro ao importar pela chave", description: err.message, variant: "destructive" }),
  });

  const radarScan = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/purchases/radar/scan", {});
      return res;
    },
    onSuccess: (data: any) => {
      setRadarResult(data);
      toast({ title: `Radar: ${data?.found ?? 0} nova(s) nota(s) detectada(s)` });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
    onError: (err: any) => toast({ title: "Erro no radar", description: err.message, variant: "destructive" }),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const res = await apiRequest("PATCH", `/api/purchases/${id}/status`, { status });
      return res;
    },
    onSuccess: (data) => {
      toast({ title: `Status atualizado para ${STATUS_MAP[data.status]?.label || data.status}` });
      setSelectedInvoice(data);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const uncancelInvoice = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("PATCH", `/api/purchases/${id}/uncancel`, {});
      return res;
    },
    onSuccess: (data: any) => {
      toast({ title: `Cancelamento revertido — status: ${STATUS_MAP[data.status]?.label || data.status}` });
      setSelectedInvoice(data);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
    onError: (err: any) => toast({ title: "Erro", description: err.message, variant: "destructive" }),
  });

  const deleteInvoice = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/purchases/${id}`);
    },
    onSuccess: () => {
      toast({ title: "NF removida" });
      setShowDetail(false);
      queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
    },
  });

  // ANEXAR DANFE MANUALMENTE — para compras que ja viraram conta a pagar antes
  // deste recurso existir. Nao mexe em valor/vencimento: so grava o PDF no anexo.
  // ===== ANEXOS DA COMPRA (arquivos livres) =====
  const { data: purchaseFiles = [], refetch: refetchFiles } = useQuery<any[]>({
    queryKey: ["/api/purchases/attachments", selectedInvoice?.id],
    queryFn: async () => {
      if (!selectedInvoice?.id) return [];
      const res = await fetch(`/api/purchases/${selectedInvoice.id}/attachments`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!selectedInvoice?.id && showDetail,
  });

  const uploadFile = useMutation({
    mutationFn: async ({ id, file, kind }: { id: string; file: File; kind: string }) => {
      const base64: string = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || "").split(",")[1] || "");
        r.onerror = reject;
        r.readAsDataURL(file);
      });
      return await apiRequest("POST", `/api/purchases/${id}/attachments`, {
        kind, fileName: file.name, mimeType: file.type || null, base64,
      });
    },
    onSuccess: (d: any) => {
      toast({
        title: "Arquivo anexado",
        description: d?.copiadoParaContaAPagar ? "Também foi copiado para a conta a pagar desta compra." : "Guardado na NF de compra.",
      });
      refetchFiles();
    },
    onError: (err: any) => toast({ title: "Erro ao anexar", description: err.message, variant: "destructive" }),
  });

  const deleteFile = useMutation({
    mutationFn: async (attId: string) => await apiRequest("DELETE", `/api/purchases/attachments/${attId}`),
    onSuccess: () => { toast({ title: "Anexo removido" }); refetchFiles(); },
    onError: (err: any) => toast({ title: "Erro ao remover", description: err.message, variant: "destructive" }),
  });

  const attachDanfe = useMutation({
    mutationFn: async (id: string) => await apiRequest("POST", `/api/purchases/${id}/attach-danfe`, {}),
    onSuccess: (d: any) => {
      toast({
        title: d?.anexados > 0 ? "DANFE anexado na conta a pagar" : "Nada a anexar",
        description: d?.anexados > 0
          ? `${d.anexados} conta(s) atualizada(s)${d.jaTinham ? ` · ${d.jaTinham} já tinham` : ""}.`
          : "A conta a pagar desta compra já tinha o DANFE anexado.",
      });
    },
    onError: (err: any) => toast({ title: "Erro ao anexar DANFE", description: err.message, variant: "destructive" }),
  });

  const attachDanfeBulk = useMutation({
    mutationFn: async () => await apiRequest("POST", "/api/purchases/attach-danfe-bulk", {}),
    onSuccess: (d: any) => {
      toast({
        title: "Anexo em lote concluído",
        description: `${d?.anexados || 0} DANFE(s) anexado(s) em ${d?.notasTocadas || 0} nota(s) · ${d?.jaTinham || 0} já tinham${d?.erros ? ` · ${d.erros} com erro` : ""}.`,
      });
    },
    onError: (err: any) => toast({ title: "Erro no anexo em lote", description: err.message, variant: "destructive" }),
  });

  const handleFileUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = ev.target?.result as string;
      setXmlContent(content);
    };
    reader.readAsText(file);
  }, []);

  const expenseAccounts = chartAccounts.filter((a: any) => a.type === "expense" || a.type === "despesa");

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Radar className="h-7 w-7 text-primary" />
            Compras
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Importação, classificação e controle de notas fiscais de entrada
          </p>
        </div>
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => attachDanfeBulk.mutate()}
            disabled={attachDanfeBulk.isPending}
            title="Gera o DANFE (do XML) e anexa nas contas a pagar das compras vinculadas que ainda estão sem anexo"
          >
            <Paperclip className="h-4 w-4 mr-1" />
            {attachDanfeBulk.isPending ? "Anexando..." : "Anexar DANFEs nas contas a pagar"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card className="col-span-1">
          <CardContent className="pt-4 pb-3 px-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <FileText className="h-4 w-4" />
              Total NFs
            </div>
            <p className="text-2xl font-bold">{stats?.total || 0}</p>
          </CardContent>
        </Card>
        <Card className="col-span-1">
          <CardContent className="pt-4 pb-3 px-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <Upload className="h-4 w-4" />
              Importadas
            </div>
            <p className="text-2xl font-bold text-blue-600">{stats?.imported || 0}</p>
          </CardContent>
        </Card>
        <Card className="col-span-1">
          <CardContent className="pt-4 pb-3 px-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <Tag className="h-4 w-4" />
              Classificadas
            </div>
            <p className="text-2xl font-bold text-purple-600">{stats?.classified || 0}</p>
          </CardContent>
        </Card>
        <Card className="col-span-1">
          <CardContent className="pt-4 pb-3 px-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <DollarSign className="h-4 w-4" />
              Vinculadas
            </div>
            <p className="text-2xl font-bold text-green-600">{stats?.linked || 0}</p>
          </CardContent>
        </Card>
        <Card className="col-span-2 md:col-span-1">
          <CardContent className="pt-4 pb-3 px-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <BarChart3 className="h-4 w-4" />
              Valor Total
            </div>
            <p className="text-lg font-bold">{formatCurrency(stats?.total_value)}</p>
          </CardContent>
        </Card>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="list">
            <FileText className="h-4 w-4 mr-1" /> Notas Fiscais
          </TabsTrigger>
          <TabsTrigger value="import">
            <Upload className="h-4 w-4 mr-1" /> Importar XML
          </TabsTrigger>
          <TabsTrigger value="radar">
            <Radar className="h-4 w-4 mr-1" /> Radar SEFAZ
          </TabsTrigger>
          <TabsTrigger value="entrada-propria">
            <Sprout className="h-4 w-4 mr-1" /> NF de Entrada (sem nota)
          </TabsTrigger>
        </TabsList>

        <TabsContent value="entrada-propria" className="space-y-4">
          <NfEntradaProdutor
            onCompraCriada={() => {
              queryClient.invalidateQueries({ queryKey: ["/api/purchases"] });
              queryClient.invalidateQueries({ queryKey: ["/api/purchases/stats/summary"] });
            }}
            onAbrirCompras={() => setActiveTab("list")}
          />
        </TabsContent>

        <TabsContent value="list" className="space-y-4">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Buscar por fornecedor, CNPJ, número..."
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[180px]">
                <Filter className="h-4 w-4 mr-1" />
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                <SelectItem value="detected">Detectadas</SelectItem>
                <SelectItem value="imported">Importadas</SelectItem>
                <SelectItem value="classified">Classificadas</SelectItem>
                <SelectItem value="linked">Vinculadas</SelectItem>
                <SelectItem value="paid">Pagas</SelectItem>
                <SelectItem value="cancelled">Canceladas</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {isLoading ? (
            <div className="text-center py-12 text-muted-foreground">Carregando...</div>
          ) : invoices.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center">
                <Radar className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
                <h3 className="text-lg font-medium mb-1">Nenhuma nota fiscal encontrada</h3>
                <p className="text-sm text-muted-foreground mb-4">
                  Importe um XML de NF-e ou ative o radar automático
                </p>
                <Button onClick={() => setActiveTab("import")}>
                  <Upload className="h-4 w-4 mr-1" /> Importar XML
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {invoices.map((inv: any) => {
                const st = STATUS_MAP[inv.status] || STATUS_MAP.detected;
                const instance = instances.find((i: any) => i.id === inv.omieInstanceId);
                return (
                  <Card
                    key={inv.id}
                    className="hover:shadow-md transition-shadow cursor-pointer"
                    onClick={() => { setSelectedInvoice(inv); setShowDetail(true); }}
                  >
                    <CardContent className="py-3 px-4">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold truncate">{inv.supplierName}</span>
                            <Badge className={st.color}>{st.label}</Badge>
                            {instance && (
                              <Badge variant="outline" style={{ borderColor: instance.tagColor, color: instance.tagColor }}>
                                {instance.name}
                              </Badge>
                            )}
                            {inv.isStockPurchase && (
                              <Badge variant="secondary"><Package className="h-3 w-3 mr-1" />Estoque</Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-4 text-sm text-muted-foreground mt-1">
                            <span>NF {inv.invoiceNumber || "s/n"}</span>
                            <span>{formatDoc(inv.supplierDocument)}</span>
                            <span>{formatDate(inv.issueDate)}</span>
                            {inv.cfop && <span>CFOP {inv.cfop}</span>}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-lg font-bold">{formatCurrency(inv.totalValue)}</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="import" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Upload className="h-5 w-5" />
                Importar NF-e via XML
              </CardTitle>
              <CardDescription>
                Faça upload do arquivo XML da nota fiscal de entrada ou cole o conteúdo XML
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label>Arquivo XML</Label>
                <Input type="file" accept=".xml" onChange={handleFileUpload} className="mt-1" />
              </div>

              <div className="relative">
                <div className="absolute inset-0 flex items-center"><Separator /></div>
                <div className="relative flex justify-center"><span className="bg-background px-2 text-xs text-muted-foreground">OU</span></div>
              </div>

              <div>
                <Label>Conteúdo XML</Label>
                <Textarea
                  placeholder="Cole o conteúdo XML da NF-e aqui..."
                  rows={8}
                  value={xmlContent}
                  onChange={(e) => setXmlContent(e.target.value)}
                  className="mt-1 font-mono text-xs"
                />
              </div>

              <Button
                onClick={() => importXml.mutate(xmlContent)}
                disabled={!xmlContent || importXml.isPending}
                className="w-full"
              >
                {importXml.isPending ? "Importando..." : "Importar NF-e"}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Search className="h-5 w-5" />
                Importar pela Chave de Acesso (SEFAZ)
              </CardTitle>
              <CardDescription>
                Informe a chave de 44 dígitos e a empresa destinatária. O sistema baixa o XML na SEFAZ usando o certificado A1 do CNPJ.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label>Empresa destinatária (CNPJ com certificado)</Label>
                <Select value={chaveInstance} onValueChange={setChaveInstance}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Selecione a empresa..." /></SelectTrigger>
                  <SelectContent>
                    {instances.filter((i: any) => i.isActive !== false && i.cnpj).map((i: any) => (
                      <SelectItem key={i.id} value={i.id}>{i.name} — {i.cnpj}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Chave de Acesso (44 dígitos)</Label>
                <Input
                  value={chaveInput}
                  onChange={(e) => setChaveInput(e.target.value.replace(/\D/g, "").slice(0, 44))}
                  placeholder="00000000000000000000000000000000000000000000"
                  className="mt-1 font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground mt-1">{chaveInput.replace(/\D/g, "").length}/44 dígitos</p>
              </div>
              <Button
                onClick={() => importByKey.mutate({ chave: chaveInput, instanceId: chaveInstance })}
                disabled={chaveInput.replace(/\D/g, "").length !== 44 || !chaveInstance || importByKey.isPending}
                className="w-full"
              >
                {importByKey.isPending ? "Buscando na SEFAZ..." : "Buscar e importar"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="radar" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Radar className="h-5 w-5" />
                Radar Automático SEFAZ
              </CardTitle>
              <CardDescription>
                Busca automática de NF-e emitidas contra os CNPJs das instâncias cadastradas
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-col gap-3">
                <Button onClick={() => radarScan.mutate()} disabled={radarScan.isPending} className="w-full md:w-auto">
                  <Radar className="h-4 w-4 mr-1" /> {radarScan.isPending ? "Buscando na SEFAZ..." : "Buscar notas na SEFAZ"}
                </Button>
                {radarResult && (
                  <div className="rounded-lg border p-3 text-sm">
                    <p className="font-medium mb-1">{radarResult.found ?? 0} nova(s) nota(s) · {radarResult.scanned ?? 0} empresa(s) consultada(s)</p>
                    <div className="space-y-1">
                      {(radarResult.instances || []).map((r: any, i: number) => (
                        <div key={i} className="flex items-center justify-between gap-2 text-xs">
                          <span>{r.instance} ({formatDoc(r.cnpj)})</span>
                          <span className={r.error ? "text-red-600" : "text-muted-foreground"}>{r.error ? r.error : `${r.found} nova(s) · NSU ${r.ultNSU}`}</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">As notas detectadas entram como "Detectada" (só o resumo). Abra a nota e use "Baixar XML (SEFAZ)" para trazer os itens completos. Clique novamente em "Buscar" para paginar mais notas.</p>
                  </div>
                )}
              </div>
              {(() => {
                const certData = certificates as any;
                const certInstances = certData?.instances || [];
                const unmatchedCerts = certData?.unmatchedCertificates || [];
                const totalCerts = certData?.totalCertificates || 0;
                const allReady = certInstances.length > 0 && certInstances.every((i: any) => i.hasCertificate && i.certificateValid && i.cnpj);

                return (
                  <>
                    {allReady ? (
                      <div className="bg-green-50 dark:bg-green-950 border border-green-200 dark:border-green-800 rounded-lg p-4">
                        <div className="flex items-start gap-3">
                          <CheckCircle2 className="h-5 w-5 text-green-600 mt-0.5" />
                          <div>
                            <h4 className="font-medium text-green-800 dark:text-green-200">Radar Pronto</h4>
                            <p className="text-sm text-green-700 dark:text-green-300 mt-1">
                              Todas as instâncias possuem CNPJ e certificado digital A1 válido configurados.
                              O radar automático pode ser ativado para detectar NF-e emitidas contra seus CNPJs.
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
                        <div className="flex items-start gap-3">
                          <AlertCircle className="h-5 w-5 text-amber-600 mt-0.5" />
                          <div>
                            <h4 className="font-medium text-amber-800 dark:text-amber-200">Configuração Necessária</h4>
                            <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                              Para ativar o radar automático, cada empresa do grupo precisa ter um CNPJ cadastrado e
                              um certificado digital A1 válido configurado no módulo Indústria → Documentação.
                              O certificado deve ter o mesmo CNPJ da empresa.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    <div>
                      <h4 className="font-medium mb-2">Status das Empresas ({certInstances.length})</h4>
                      {certInstances.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          Nenhuma empresa ativa encontrada. Acesse Administração → Empresas do Grupo para configurar.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {certInstances.map((inst: any) => (
                            <div key={inst.instanceId} className="flex items-center justify-between p-3 border rounded-lg">
                              <div className="flex items-center gap-2">
                                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: inst.tagColor }} />
                                <span className="font-medium">{inst.instanceName}</span>
                                {inst.cnpj ? (
                                  <span className="text-sm text-muted-foreground">{formatDoc(inst.cnpj)}</span>
                                ) : (
                                  <span className="text-sm text-red-500">Sem CNPJ</span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {inst.hasCertificate ? (
                                  inst.certificateValid ? (
                                    <Badge variant="default" className="bg-green-600">
                                      Certificado válido
                                    </Badge>
                                  ) : (
                                    <Badge variant="destructive">Certificado expirado</Badge>
                                  )
                                ) : inst.cnpj ? (
                                  <Badge variant="outline" className="text-amber-600 border-amber-300">
                                    Sem certificado
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="text-red-500 border-red-300">
                                    CNPJ necessário
                                  </Badge>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {unmatchedCerts.length > 0 && (
                      <div>
                        <h4 className="font-medium mb-2 text-amber-600">Certificados não vinculados ({unmatchedCerts.length})</h4>
                        <p className="text-sm text-muted-foreground mb-2">
                          Estes certificados estão cadastrados mas não correspondem ao CNPJ de nenhuma instância:
                        </p>
                        <div className="space-y-1">
                          {unmatchedCerts.map((cert: any) => (
                            <div key={cert.id} className="flex items-center justify-between p-2 border rounded text-sm">
                              <span>{cert.companyName} ({formatDoc(cert.cnpj)})</span>
                              <Badge variant="outline">Não vinculado</Badge>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {totalCerts === 0 && (
                      <div className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                        <p className="text-sm text-blue-700 dark:text-blue-300">
                          Nenhum certificado digital cadastrado. Para cadastrar, acesse <strong>Indústria → Documentação</strong> e 
                          faça o upload do arquivo PFX/P12 do certificado A1 de cada empresa.
                        </p>
                      </div>
                    )}
                  </>
                );
              })()}

              <p className="text-sm text-muted-foreground">
                Enquanto o radar automático não estiver ativo, utilize a importação manual de XML na aba "Importar XML".
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={showDetail} onOpenChange={setShowDetail}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Detalhes da NF de Compra</DialogTitle>
            <DialogDescription>NF {selectedInvoice?.invoiceNumber || "s/n"}</DialogDescription>
          </DialogHeader>
          {selectedInvoice && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground">Fornecedor</Label>
                  <p className="font-medium">{selectedInvoice.supplierName}</p>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">CNPJ/CPF</Label>
                  <p>{formatDoc(selectedInvoice.supplierDocument)}</p>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Data Emissão</Label>
                  <p>{formatDate(selectedInvoice.issueDate)}</p>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Valor Total</Label>
                  <p className="font-bold text-lg">{formatCurrency(selectedInvoice.totalValue)}</p>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Status</Label>
                  <Badge className={STATUS_MAP[selectedInvoice.status]?.color}>
                    {STATUS_MAP[selectedInvoice.status]?.label}
                  </Badge>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">CFOP</Label>
                  <p>{selectedInvoice.cfop || "-"}</p>
                </div>
              </div>

              {selectedInvoice.accessKey && (
                <div>
                  <Label className="text-xs text-muted-foreground">Chave de Acesso</Label>
                  <p className="font-mono text-xs break-all">{selectedInvoice.accessKey}</p>
                </div>
              )}

              {/* DANFE da compra — gerado do XML guardado na importacao. */}
              {(() => { const temXml = !!selectedInvoice.xmlContent || ["imported", "classified", "linked", "paid"].includes(selectedInvoice.status); return (
              <div className="rounded-lg border p-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm">
                    <span className="text-xs text-muted-foreground">Documento da nota:</span>{" "}
                    {temXml ? (
                      <span className="font-medium text-emerald-700">DANFE disponível</span>
                    ) : (
                      <span className="font-medium text-amber-700">sem XML — baixe o XML na SEFAZ para gerar o DANFE</span>
                    )}
                  </div>
                  {temXml && (
                    <div className="flex gap-2 flex-wrap">
                      <Button size="sm" variant="outline" onClick={() => window.open(`/api/purchases/${selectedInvoice.id}/danfe`, "_blank")}>
                        <FileText className="h-4 w-4 mr-1" /> Ver DANFE
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => window.open(`/api/purchases/${selectedInvoice.id}/danfe?download=1`, "_blank")}>
                        <Download className="h-4 w-4 mr-1" /> Baixar PDF
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => window.open(`/api/purchases/${selectedInvoice.id}/xml`, "_blank")}>
                        <Download className="h-4 w-4 mr-1" /> XML
                      </Button>
                      {selectedInvoice.payableId && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => attachDanfe.mutate(selectedInvoice.id)}
                          disabled={attachDanfe.isPending}
                          title="Anexa o DANFE na conta a pagar desta compra (não altera valor nem vencimento)"
                        >
                          <Paperclip className="h-4 w-4 mr-1" />
                          {attachDanfe.isPending ? "Anexando..." : "Anexar na conta a pagar"}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {temXml && (
                  <p className="text-xs text-muted-foreground mt-1">
                    O DANFE é anexado automaticamente à conta a pagar quando ela for criada a partir desta compra.
                  </p>
                )}
              </div> ); })()}

              {/* ANEXOS DA COMPRA — qualquer arquivo (boleto, comprovante, o
                  DANFE em PDF que o fornecedor mandou, XML, pedido...). Quando a
                  compra ja tem conta a pagar, a copia vai junto para o Financeiro. */}
              <div className="rounded-lg border p-3">
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  <Label className="text-xs text-muted-foreground">Anexos da compra ({purchaseFiles.length})</Label>
                  <div className="flex items-center gap-2">
                    <Select value={uploadKind} onValueChange={setUploadKind}>
                      <SelectTrigger className="h-8 w-[150px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="boleto">Boleto</SelectItem>
                        <SelectItem value="comprovante">Comprovante</SelectItem>
                        <SelectItem value="danfe">DANFE</SelectItem>
                        <SelectItem value="xml">XML</SelectItem>
                        <SelectItem value="pedido">Pedido</SelectItem>
                        <SelectItem value="outro">Outro</SelectItem>
                      </SelectContent>
                    </Select>
                    <input
                      id="purchase-file-input"
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        const files = Array.from(e.target.files || []);
                        files.forEach((f) => uploadFile.mutate({ id: selectedInvoice.id, file: f, kind: uploadKind }));
                        e.target.value = "";
                      }}
                    />
                    <Button size="sm" variant="outline" disabled={uploadFile.isPending}
                      onClick={() => document.getElementById("purchase-file-input")?.click()}>
                      <Upload className="h-4 w-4 mr-1" /> {uploadFile.isPending ? "Enviando..." : "Anexar arquivo"}
                    </Button>
                  </div>
                </div>
                {purchaseFiles.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhum arquivo anexado. Limite de 15MB por arquivo.</p>
                ) : (
                  <div className="space-y-1">
                    {purchaseFiles.map((f: any) => (
                      <div key={f.id} className="flex items-center justify-between gap-2 text-sm border rounded px-2 py-1">
                        <div className="min-w-0">
                          <span className="font-medium truncate block">{f.file_name}</span>
                          <span className="text-xs text-muted-foreground">
                            {f.kind} · {Math.max(1, Math.round((f.size_bytes || 0) / 1024))} KB · {formatDate(f.created_at)}
                          </span>
                        </div>
                        <div className="flex gap-1 shrink-0">
                          <Button size="sm" variant="ghost" title="Abrir"
                            onClick={() => window.open(`/api/purchases/attachments/${f.id}/download`, "_blank")}>
                            <Eye className="h-4 w-4" />
                          </Button>
                          <Button size="sm" variant="ghost" title="Baixar"
                            onClick={() => window.open(`/api/purchases/attachments/${f.id}/download?download=1`, "_blank")}>
                            <Download className="h-4 w-4" />
                          </Button>
                          <Button size="sm" variant="ghost" title="Remover" className="text-red-600"
                            onClick={() => deleteFile.mutate(f.id)} disabled={deleteFile.isPending}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border p-3 bg-muted/30">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm">
                    <span className="text-xs text-muted-foreground">Fornecedor no cadastro:</span>{" "}
                    {matchedSupplier ? (
                      <span className="font-medium text-emerald-700">✓ {matchedSupplier.name} (cadastrado)</span>
                    ) : (
                      <span className="font-medium text-amber-700">não cadastrado</span>
                    )}
                  </div>
                  {!matchedSupplier && (
                    <Button size="sm" variant="outline" onClick={() => {
                      const doc = (selectedInvoice.supplierDocument || "").replace(/\D/g, "");
                      setSupplierForm({ name: selectedInvoice.supplierName || "", cnpj: doc.length === 14 ? doc : "", cpf: doc.length === 11 ? doc : "", stateRegistration: selectedInvoice.supplierIe || "", defaultChartAccountId: "", defaultCategory: "", omieInstanceId: selectedInvoice.omieInstanceId || "" });
                      setShowSupplierForm(true);
                    }}>
                      <Plus className="h-4 w-4 mr-1" /> Cadastrar fornecedor
                    </Button>
                  )}
                </div>
                {matchedSupplier?.default_chart_account_id && (
                  <p className="text-xs text-muted-foreground mt-1">Plano de contas padrão do fornecedor será sugerido ao classificar.</p>
                )}
              </div>

              {Array.isArray(selectedInvoice.items) && selectedInvoice.items.length > 0 && (
                <div>
                  <Label className="text-xs text-muted-foreground mb-2 block">Itens ({selectedInvoice.items.length})</Label>
                  <div className="border rounded-lg overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-muted">
                        <tr>
                          <th className="text-left p-2">#</th>
                          <th className="text-left p-2">Produto</th>
                          <th className="text-right p-2">Qtd</th>
                          <th className="text-right p-2">Vlr Unit</th>
                          <th className="text-right p-2">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedInvoice.items.map((item: any, i: number) => (
                          <tr key={i} className="border-t">
                            <td className="p-2">{item.nItem || i + 1}</td>
                            <td className="p-2">{item.xProd}</td>
                            <td className="text-right p-2">{item.qCom}</td>
                            <td className="text-right p-2">{formatCurrency(item.vUnCom)}</td>
                            <td className="text-right p-2">{formatCurrency(item.vProd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {selectedInvoice.taxes && Object.keys(selectedInvoice.taxes).length > 0 && (
                <div>
                  <Label className="text-xs text-muted-foreground mb-2 block">Impostos</Label>
                  <div className="grid grid-cols-3 gap-2">
                    {Object.entries(selectedInvoice.taxes).map(([key, val]: [string, any]) => (
                      val && val !== "0" && val !== "0.00" ? (
                        <div key={key} className="bg-muted rounded p-2">
                          <span className="text-xs text-muted-foreground">{key}</span>
                          <p className="font-medium text-sm">{formatCurrency(val)}</p>
                        </div>
                      ) : null
                    ))}
                  </div>
                </div>
              )}

              <Separator />

              <div className="flex flex-wrap gap-2">
                {(selectedInvoice.status === "imported") && (
                  <Button
                    size="sm"
                    onClick={() => {
                      const def = matchedSupplier?.default_chart_account_id && chartAccounts.some((a: any) => a.id === matchedSupplier.default_chart_account_id) ? matchedSupplier.default_chart_account_id : "";
                      setClassifyData({ chartAccountId: def, isStockPurchase: false, notes: "" });
                      setShowClassify(true);
                    }}
                  >
                    <Tag className="h-4 w-4 mr-1" /> Classificar
                  </Button>
                )}
                {(selectedInvoice.status === "classified") && !selectedInvoice.payableId && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setPayableData({ dueDate: "", financialAccountId: "", paymentMethod: "boleto", description: "" });
                      setNumParcelas(1);
                      setInstallments([]);
                      setShowPayable(true);
                    }}
                  >
                    <DollarSign className="h-4 w-4 mr-1" /> Criar Conta a Pagar
                  </Button>
                )}
                {(selectedInvoice.status === "linked") && (
                  <Button
                    size="sm"
                    variant="default"
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={() => updateStatus.mutate({ id: selectedInvoice.id, status: "paid" })}
                    disabled={updateStatus.isPending}
                  >
                    <CheckCircle2 className="h-4 w-4 mr-1" /> Marcar como Paga
                  </Button>
                )}
                {["classified", "linked"].includes(selectedInvoice.status) && selectedInvoice.isStockPurchase && !selectedInvoice.stockProcessed && (
                  <Button
                    size="sm"
                    variant="default"
                    className="bg-amber-600 hover:bg-amber-700"
                    onClick={() => {
                      const its = Array.isArray(selectedInvoice.items) ? selectedInvoice.items : [];
                      setEntryMappings(its.map((it: any) => ({ rawMaterialId: it.rawMaterialId || "", label: it.xProd || "", nfUnit: it.uCom || "", nfQty: it.qCom || "", nfUnitCost: it.vUnCom || "", factor: "1" })));
                      setShowEntry(true);
                    }}
                  >
                    <Package className="h-4 w-4 mr-1" /> Dar entrada (matéria-prima)
                  </Button>
                )}
                {selectedInvoice.isStockPurchase && selectedInvoice.stockProcessed && (
                  <Badge className="bg-emerald-100 text-emerald-800 self-center"><CheckCircle2 className="h-3 w-3 mr-1 inline" />Estoque processado</Badge>
                )}
                {selectedInvoice.isStockPurchase && selectedInvoice.stockProcessed && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-amber-700 border-amber-300 hover:bg-amber-50"
                    disabled={revertStock.isPending}
                    onClick={() => {
                      const reason = window.prompt(
                        `Reverter a entrada no estoque da NF ${selectedInvoice.invoiceNumber || ""}?\n\nAs quantidades lançadas serão retiradas do estoque e a NF volta a ficar pendente de entrada.\n\nMotivo (opcional):`,
                        ""
                      );
                      if (reason === null) return;
                      revertStock.mutate({ id: selectedInvoice.id, reason });
                    }}
                  >
                    <RefreshCw className="h-4 w-4 mr-1" /> {revertStock.isPending ? "Revertendo..." : "Reverter entrada no estoque"}
                  </Button>
                )}
                {!["detected", "cancelled"].includes(selectedInvoice.status) && selectedInvoice.accessKey && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-purple-700 border-purple-300 hover:bg-purple-50"
                    onClick={() => setShowDevolucao(true)}
                  >
                    <RefreshCw className="h-4 w-4 mr-1" /> Devolver ao fornecedor
                  </Button>
                )}
                {selectedInvoice.status === "detected" && selectedInvoice.accessKey && selectedInvoice.omieInstanceId && (
                  <Button
                    size="sm"
                    onClick={() => importByKey.mutate({ chave: selectedInvoice.accessKey, instanceId: selectedInvoice.omieInstanceId })}
                    disabled={importByKey.isPending}
                  >
                    <Search className="h-4 w-4 mr-1" /> {importByKey.isPending ? "Baixando..." : "Baixar XML (SEFAZ)"}
                  </Button>
                )}
                {!["paid", "cancelled"].includes(selectedInvoice.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-red-600 border-red-300 hover:bg-red-50"
                    onClick={() => updateStatus.mutate({ id: selectedInvoice.id, status: "cancelled" })}
                    disabled={updateStatus.isPending}
                  >
                    <XCircle className="h-4 w-4 mr-1" /> Cancelar
                  </Button>
                )}
                {selectedInvoice.status === "cancelled" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-emerald-700 border-emerald-300 hover:bg-emerald-50"
                    onClick={() => uncancelInvoice.mutate(selectedInvoice.id)}
                    disabled={uncancelInvoice.isPending}
                  >
                    <RefreshCw className="h-4 w-4 mr-1" /> {uncancelInvoice.isPending ? "Revertendo..." : "Reverter cancelamento"}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => deleteInvoice.mutate(selectedInvoice.id)}
                >
                  <Trash2 className="h-4 w-4 mr-1" /> Excluir
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <DevolucaoCompraDialog purchaseId={selectedInvoice?.id || null} open={showDevolucao} onOpenChange={setShowDevolucao} />

      <Dialog open={showClassify} onOpenChange={setShowClassify}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Classificar NF de Compra</DialogTitle>
            <DialogDescription>Selecione a categoria de despesa e se é compra para estoque</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Categoria (Plano de Contas)</Label>
              <Select value={classifyData.chartAccountId} onValueChange={(v) => setClassifyData(prev => ({ ...prev, chartAccountId: v }))}>
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Selecione a categoria..." />
                </SelectTrigger>
                <SelectContent>
                  {chartAccounts.map((acc: any) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.code ? `${acc.code} - ` : ""}{acc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="isStock"
                checked={classifyData.isStockPurchase}
                onCheckedChange={(v) => setClassifyData(prev => ({ ...prev, isStockPurchase: !!v }))}
              />
              <Label htmlFor="isStock" className="cursor-pointer">
                <Package className="h-4 w-4 inline mr-1" />
                Compra para estoque (habilita entrada de estoque)
              </Label>
            </div>

            <div>
              <Label>Observações</Label>
              <Textarea voice
                value={classifyData.notes}
                onChange={(e) => setClassifyData(prev => ({ ...prev, notes: e.target.value }))}
                className="mt-1"
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowClassify(false)}>Cancelar</Button>
            <Button
              disabled={!classifyData.chartAccountId || classify.isPending}
              onClick={() => classify.mutate({ id: selectedInvoice?.id, ...classifyData })}
            >
              {classify.isPending ? "Salvando..." : "Classificar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPayable} onOpenChange={setShowPayable}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Criar Conta a Pagar</DialogTitle>
            <DialogDescription>
              Vincular NF {selectedInvoice?.invoiceNumber} a uma conta a pagar - {formatCurrency(selectedInvoice?.totalValue)}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{numParcelas > 1 ? "1º Vencimento" : "Data de Vencimento"}</Label>
                <Input
                  type="date"
                  value={payableData.dueDate}
                  onChange={(e) => { const v = e.target.value; setPayableData(prev => ({ ...prev, dueDate: v })); if (numParcelas > 1) setInstallments(genParcelas(numParcelas, v, Number(selectedInvoice?.totalValue || 0))); }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Parcelas</Label>
                <Input
                  type="number" min={1} max={60}
                  value={numParcelas}
                  onChange={(e) => { const n = Math.max(1, Math.min(60, parseInt(e.target.value) || 1)); setNumParcelas(n); setInstallments(n > 1 ? genParcelas(n, payableData.dueDate, Number(selectedInvoice?.totalValue || 0)) : []); }}
                  className="mt-1"
                />
              </div>
            </div>
            {numParcelas > 1 && (
              <div className="border rounded-lg overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted"><tr><th className="text-left p-2">Parcela</th><th className="text-left p-2">Vencimento</th><th className="text-right p-2">Valor</th></tr></thead>
                  <tbody>
                    {installments.map((p: any, i: number) => (
                      <tr key={i} className="border-t">
                        <td className="p-2">{i + 1}/{numParcelas}</td>
                        <td className="p-2"><Input type="date" value={p.dueDate} onChange={(e) => setInstallments(prev => prev.map((x, j) => j === i ? { ...x, dueDate: e.target.value } : x))} className="h-8" /></td>
                        <td className="p-2 w-32"><Input type="number" step="0.01" value={p.amount} onChange={(e) => setInstallments(prev => prev.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} className="h-8 text-right" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className={`text-xs px-2 py-1 ${Math.abs(parcelasTotal - Number(selectedInvoice?.totalValue || 0)) < 0.01 ? "text-muted-foreground" : "text-red-600 font-medium"}`}>Soma das parcelas: {formatCurrency(parcelasTotal)} de {formatCurrency(selectedInvoice?.totalValue)}</div>
              </div>
            )}
            <div>
              <Label>Forma de Pagamento</Label>
              <Select value={payableData.paymentMethod} onValueChange={(v) => setPayableData(prev => ({ ...prev, paymentMethod: v }))}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="boleto">Boleto</SelectItem>
                  <SelectItem value="pix">PIX</SelectItem>
                  <SelectItem value="transferencia">Transferência</SelectItem>
                  <SelectItem value="cartao">Cartão</SelectItem>
                  <SelectItem value="dinheiro">Dinheiro</SelectItem>
                  <SelectItem value="cheque">Cheque</SelectItem>
                  <SelectItem value="outro">Outro</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Descrição</Label>
              <Input
                value={payableData.description}
                onChange={(e) => setPayableData(prev => ({ ...prev, description: e.target.value }))}
                placeholder={`Compra NF ${selectedInvoice?.invoiceNumber} - ${selectedInvoice?.supplierName}`}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPayable(false)}>Cancelar</Button>
            <Button
              disabled={createPayable.isPending || (numParcelas > 1 ? !(installments.length > 0 && installments.every((p: any) => p.dueDate && Number(p.amount) > 0)) : !payableData.dueDate)}
              onClick={() => { if (numParcelas > 1) { createPayable.mutate({ id: selectedInvoice?.id, paymentMethod: payableData.paymentMethod, financialAccountId: payableData.financialAccountId, description: payableData.description, installments }); } else { createPayable.mutate({ id: selectedInvoice?.id, ...payableData }); } }}
            >
              {createPayable.isPending ? "Criando..." : (numParcelas > 1 ? `Criar ${numParcelas} parcelas` : "Criar Conta a Pagar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showSupplierForm} onOpenChange={setShowSupplierForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cadastrar Fornecedor</DialogTitle>
            <DialogDescription>Cadastro gerido no INTEGRA 2.0. Preenchido a partir da NF; ajuste se necessário.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Nome</Label>
              <Input value={supplierForm.name} onChange={(e) => setSupplierForm((p: any) => ({ ...p, name: e.target.value }))} className="mt-1" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>CNPJ</Label>
                <Input value={supplierForm.cnpj} onChange={(e) => setSupplierForm((p: any) => ({ ...p, cnpj: e.target.value }))} className="mt-1" />
              </div>
              <div>
                <Label>CPF</Label>
                <Input value={supplierForm.cpf} onChange={(e) => setSupplierForm((p: any) => ({ ...p, cpf: e.target.value }))} className="mt-1" />
              </div>
            </div>
            <div>
              <Label>Inscrição Estadual</Label>
              <Input value={supplierForm.stateRegistration} onChange={(e) => setSupplierForm((p: any) => ({ ...p, stateRegistration: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Plano de Contas padrão (opcional)</Label>
              <Select value={supplierForm.defaultChartAccountId} onValueChange={(v) => setSupplierForm((p: any) => ({ ...p, defaultChartAccountId: v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Nenhum" /></SelectTrigger>
                <SelectContent>
                  {chartAccounts.map((acc: any) => (
                    <SelectItem key={acc.id} value={acc.id}>{acc.code ? `${acc.code} - ` : ""}{acc.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">Se definido, futuras compras deste fornecedor já vêm classificadas.</p>
            </div>
            <div>
              <Label>Categoria padrão (opcional)</Label>
              <Input value={supplierForm.defaultCategory} onChange={(e) => setSupplierForm((p: any) => ({ ...p, defaultCategory: e.target.value }))} className="mt-1" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSupplierForm(false)}>Cancelar</Button>
            <Button disabled={!supplierForm.name || createSupplier.isPending} onClick={() => createSupplier.mutate(supplierForm)}>
              {createSupplier.isPending ? "Salvando..." : "Cadastrar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showEntry} onOpenChange={setShowEntry}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Dar entrada — Matéria-Prima</DialogTitle>
            <DialogDescription>
              Para cada item da NF {selectedInvoice?.invoiceNumber}, escolha o item de estoque e informe o fator de conversão da unidade da NF para a unidade do estoque. A quantidade no estoque é calculada automaticamente. Itens sem item de estoque selecionado são ignorados.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted">
                  <tr>
                    <th className="text-left p-2">Item da NF</th>
                    <th className="text-left p-2">Item de estoque</th>
                    <th className="text-center p-2">Fator (NF → estoque)</th>
                    <th className="text-right p-2">Qtd no estoque</th>
                    <th className="text-right p-2">Custo unit.</th>
                  </tr>
                </thead>
                <tbody>
                  {entryMappings.map((m: any, i: number) => { const u = rmUnit(m.rawMaterialId); return (
                    <tr key={i} className="border-t align-top">
                      <td className="p-2 max-w-[200px]">
                        <div className="font-medium truncate" title={m.label}>{m.label || `Item ${i + 1}`}</div>
                        <div className="text-xs text-muted-foreground">{m.nfQty || 0} {m.nfUnit || "un"} · {formatCurrency(m.nfUnitCost)}/{m.nfUnit || "un"}</div>
                      </td>
                      <td className="p-2 min-w-[200px]">
                        <Select value={m.rawMaterialId} onValueChange={(v) => setEntryMappings((prev) => prev.map((x, j) => j === i ? { ...x, rawMaterialId: v } : x))}>
                          <SelectTrigger><SelectValue placeholder="Selecione (ou ignore)..." /></SelectTrigger>
                          <SelectContent>
                            {rawMaterials.map((rm: any) => (
                              <SelectItem key={rm.id} value={rm.id}>{rm.name}{rm.unit ? ` (${rm.unit})` : ""}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2 w-44">
                        <div className="flex items-center gap-1 justify-center">
                          <span className="text-xs text-muted-foreground whitespace-nowrap">1 {m.nfUnit || "un"} =</span>
                          <Input type="number" step="0.0001" value={m.factor} onChange={(e) => setEntryMappings((prev) => prev.map((x, j) => j === i ? { ...x, factor: e.target.value } : x))} className="text-right w-20" />
                          <span className="text-xs text-muted-foreground whitespace-nowrap">{u || "?"}</span>
                        </div>
                      </td>
                      <td className="p-2 text-right whitespace-nowrap font-medium">{stockQtyOf(m).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {u}</td>
                      <td className="p-2 text-right whitespace-nowrap">{formatCurrency(stockCostOf(m))}{u ? `/${u}` : ""}</td>
                    </tr>
                  ); })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">A entrada soma a "Qtd no estoque" à quantidade do item selecionado (na unidade dele) e registra um movimento de "entrada_compra" com o custo unitário convertido. Não afeta o estoque de produtos acabados.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEntry(false)}>Cancelar</Button>
            <Button
              className="bg-amber-600 hover:bg-amber-700"
              disabled={processRaw.isPending || !entryMappings.some((m: any) => m.rawMaterialId && stockQtyOf(m) > 0)}
              onClick={() => processRaw.mutate({ id: selectedInvoice?.id, itemMappings: entryMappings.filter((m: any) => m.rawMaterialId && stockQtyOf(m) > 0).map((m: any) => ({ rawMaterialId: m.rawMaterialId, quantity: stockQtyOf(m), unitCost: stockCostOf(m) })) })}
            >
              {processRaw.isPending ? "Registrando..." : "Confirmar entrada"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
