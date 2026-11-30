import { useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Camera, ImageUp, Trash2, Images } from "lucide-react";
import { fotoParaDataUrl } from "@/components/FotoPicker";

/**
 * 📷 Fotos / imagens de CLIENTE VIRTUAL (nov/2026).
 * O cliente virtual não faz check-in (onde o presencial registra a foto); aqui o vendedor anexa
 * fotos/imagens do dia: câmera, galeria/arquivo (várias de uma vez) ou colar (Ctrl+V).
 * Usado no card virtual da Rota do Dia e no card de venda (Registrar Pedido).
 * Anexar foto NÃO conta como atendimento.
 */

interface FotoVirtual {
  id: string;
  customer_id: string;
  photo_date: string;
  image: string;
  caption: string | null;
  user_id: string | null;
  user_name: string | null;
  created_at: string;
}

const ADMIN_ROLES = ["admin", "administrative", "coordinator"];

export const virtualFotosKey = (customerId: string, date: string) => ["/api/virtual-fotos", customerId, date];

/** Visualizador simples (data URL não abre em nova aba no Chrome — por isso o modal). */
export function FotoViewer({ src, onClose, title = "Foto" }: { src: string | null; onClose: () => void; title?: string }) {
  return (
    <Dialog open={!!src} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        {src && (
          <div className="flex flex-col items-center gap-2">
            <img src={src} alt={title} className="max-h-[75vh] w-auto rounded border object-contain" />
            <a href={src} download={`foto-${Date.now()}.jpg`} className="text-xs text-blue-600 underline">Baixar imagem</a>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function VirtualFotosPanel({ customerId, date }: { customerId: string; date: string }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const camRef = useRef<HTMLInputElement>(null);
  const galRef = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState(false);
  const [ver, setVer] = useState<string | null>(null);

  const { data: fotos = [], isLoading } = useQuery<FotoVirtual[]>({
    queryKey: virtualFotosKey(customerId, date),
    queryFn: async () => {
      const r = await fetch(`/api/virtual-fotos/${encodeURIComponent(customerId)}?date=${date}`, { credentials: "include" });
      if (!r.ok) throw new Error("Falha ao buscar fotos");
      return r.json();
    },
    enabled: !!customerId && !!date,
  });

  const invalidar = () => {
    queryClient.invalidateQueries({ queryKey: virtualFotosKey(customerId, date) });
    queryClient.invalidateQueries({ queryKey: ["/api/virtual-fotos/counts"] });
  };

  const enviar = async (files: File[]) => {
    const imgs = files.filter((f) => f && (f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name)));
    if (!imgs.length) { toast({ title: "Arquivo inválido", description: "Envie apenas imagens.", variant: "destructive" }); return; }
    setEnviando(true);
    try {
      const dataUrls: string[] = [];
      for (const f of imgs.slice(0, 10)) dataUrls.push(await fotoParaDataUrl(f));
      await apiRequest("POST", `/api/virtual-fotos/${encodeURIComponent(customerId)}`, { date, images: dataUrls });
      invalidar();
      toast({ title: "Foto(s) salva(s)", description: `${dataUrls.length} imagem(ns) anexada(s) ao cliente.` });
      if (imgs.length > 10) toast({ title: "Limite por envio", description: "Foram enviadas as 10 primeiras imagens." });
    } catch (e: any) {
      toast({ title: "Erro ao enviar", description: e?.message || "Não foi possível salvar a foto.", variant: "destructive" });
    } finally {
      setEnviando(false);
    }
  };

  const onInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) enviar(files);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files: File[] = [];
    for (const it of Array.from(e.clipboardData?.items || [])) {
      if (it.type.startsWith("image/")) { const f = it.getAsFile(); if (f) files.push(f); }
    }
    if (files.length) { e.preventDefault(); enviar(files); }
  };

  const excluir = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/virtual-fotos/foto/${id}`),
    onSuccess: () => { invalidar(); toast({ title: "Foto excluída" }); },
    onError: (e: any) => toast({ title: "Erro ao excluir", description: e?.message, variant: "destructive" }),
  });

  const podeExcluir = (f: FotoVirtual) => !!user && (ADMIN_ROLES.includes(String(user.role)) || String(f.user_id || "") === String(user.id));

  return (
    <div className="space-y-3" onClick={(e) => e.stopPropagation()}>
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onInput} data-testid="input-vfoto-camera" />
      <input ref={galRef} type="file" accept="image/*" multiple className="hidden" onChange={onInput} data-testid="input-vfoto-galeria" />
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" disabled={enviando} onClick={() => camRef.current?.click()} data-testid="button-vfoto-camera">
          <Camera className="h-4 w-4 mr-1.5" /> Câmera
        </Button>
        <Button type="button" variant="outline" disabled={enviando} onClick={() => galRef.current?.click()} data-testid="button-vfoto-galeria">
          <ImageUp className="h-4 w-4 mr-1.5" /> Galeria / arquivo
        </Button>
      </div>
      <div
        tabIndex={0}
        onPaste={onPaste}
        className="hidden sm:block rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        data-testid="vfoto-paste"
      >
        {enviando ? "Enviando..." : "No computador: clique aqui e cole a imagem (Ctrl+V)."}
      </div>
      {enviando && <p className="sm:hidden text-xs text-muted-foreground">Enviando...</p>}

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Carregando fotos...</p>
      ) : fotos.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma foto anexada neste dia.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {fotos.map((f) => (
            <div key={f.id} className="relative group">
              <img
                src={f.image}
                alt="Foto do cliente"
                className="w-20 h-20 object-cover rounded border cursor-pointer hover:opacity-80"
                onClick={() => setVer(f.image)}
                title={`${f.user_name || ""} • ${new Date(f.created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}`}
                data-testid={`vfoto-${f.id}`}
              />
              {podeExcluir(f) && (
                <button
                  type="button"
                  onClick={() => { if (confirm("Excluir esta foto?")) excluir.mutate(f.id); }}
                  className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 shadow"
                  title="Excluir foto"
                  data-testid={`vfoto-del-${f.id}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <FotoViewer src={ver} onClose={() => setVer(null)} title="Foto do cliente" />
    </div>
  );
}

export function VirtualFotosDialog({
  open, onClose, customerId, customerName, date,
}: { open: boolean; onClose: () => void; customerId: string; customerName: string; date: string }) {
  const dataBR = date ? date.split("-").reverse().join("/") : "";
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Images className="h-5 w-5" /> Fotos / imagens — {customerName}
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">Dia {dataBR}. Anexar foto não registra atendimento.</p>
        {open && <VirtualFotosPanel customerId={customerId} date={date} />}
      </DialogContent>
    </Dialog>
  );
}
