// Integra Chat — Conexões: estado do 1841 (API oficial, direto na Meta) e dos números
// conectados por QR code (2630 e 7169). Só admin. Tudo em modo teste/sombra por enquanto.
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { ChevronLeft, Loader2, QrCode, Smartphone, Wifi, WifiOff } from "lucide-react";

const AZUL = "#3b5bdb";
const ROTULO: Record<string, string> = { conectado: "Conectado", conectando: "Conectando…", aguardando_qr: "Aguardando leitura do QR code", desconectado: "Desconectado", erro: "Erro" };

export default function IntegraChatConexoes() {
  const [, navegar] = useLocation();
  const { toast } = useToast();
  const { data: qr, isLoading } = useQuery<any>({ queryKey: ["/api/wa-qr/status"], refetchInterval: 3000 });
  // Dono de numero exclusivo (Leticia, Gilmar) ve so o proprio numero; a parte da Meta e so do admin.
  const admin = qr?.admin === true;
  const { data: cloud } = useQuery<any>({ queryKey: ["/api/wa/diagnostico"], refetchInterval: 30000, enabled: admin });
  const acao = useMutation({
    mutationFn: async ({ nome, tipo, sair }: { nome: string; tipo: "conectar" | "desconectar"; sair?: boolean }) => {
      const r = await fetch(`/api/wa-qr/${nome}/${tipo}`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sair: !!sair }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error || `Erro ${r.status}`); return d;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/wa-qr/status"] }),
    onError: (e: any) => toast({ title: "Não foi possível", description: e.message, variant: "destructive" }),
  });
  const n = cloud?.numero;

  return (
    <div className="min-h-screen p-6 text-[13px] text-gray-800" style={{ background: "#eef1fb" }}>
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="flex items-center gap-2">
          <button onClick={() => navegar("/chat")} className="h-8 w-8 rounded-lg hover:bg-white flex items-center justify-center"><ChevronLeft className="h-4 w-4" /></button>
          <h1 className="text-lg font-semibold">Conexões do WhatsApp</h1>
          
        </div>

        {admin && <section className="bg-white rounded-xl p-4 shadow-sm">
          <div className="flex items-center gap-2 font-semibold mb-2"><Smartphone className="h-4 w-4 text-[#3b5bdb]" />1841 — API oficial (direto na Meta)<button onClick={() => navegar("/chat/migracao-1841")} className="ml-auto text-xs font-normal text-[#3b5bdb] underline">Migração para a conta em reais →</button></div>
          {!cloud ? <Loader2 className="h-4 w-4 animate-spin" /> : (
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              <div>Token: <b>{cloud.cfg?.token ? "configurado" : "falta WA_CLOUD_TOKEN"}</b></div>
              <div>Número (id): <b>{cloud.cfg?.phoneNumberId || "falta WA_PHONE_NUMBER_ID"}</b></div>
              <div>Webhook: <b>{cloud.cfg?.verifyToken ? "pronto" : "falta WA_VERIFY_TOKEN"}</b></div>
              <div>Assinatura: <b>{cloud.cfg?.appSecret ? "ok" : "falta segredo do app"}</b></div>
              {n && !n.error && <>
                <div>Nome: <b>{n.verified_name}</b> ({n.name_status})</div>
                <div>Qualidade: <b>{n.quality_rating}</b> · limite {n.messaging_limit_tier || "—"}</div>
              </>}
              {n?.error && <div className="col-span-2 text-red-600">Meta: {n.error.message}</div>}
              <div className="col-span-2 text-gray-500">Eventos 24h: {(cloud.eventos24h || []).map((e: any) => `${e.tipo} ${e.n}`).join(" · ") || "nenhum"}</div>
            </div>
          )}
        </section>}
        {qr && !admin && <div className="bg-white rounded-xl p-3 shadow-sm text-gray-600">Abra esta tela num computador (ou outro aparelho) e leia o QR code com o WhatsApp do seu celular.</div>}
        {!isLoading && !qr && <div className="bg-white rounded-xl p-4 shadow-sm text-gray-600">Esta tela é do admin e dos donos de número exclusivo.</div>}

        {isLoading && <Loader2 className="h-5 w-5 animate-spin text-[#3b5bdb]" />}
        {(qr?.sessoes || []).map((s: any) => (
          <section key={s.nome} className="bg-white rounded-xl p-4 shadow-sm" data-testid={`conexao-${s.nome}`}>
            <div className="flex items-center gap-2 mb-3">
              <QrCode className="h-4 w-4 text-[#3b5bdb]" />
              <span className="font-semibold">{s.nome} — {({ "6422": "Letícia (exclusivo)", "8875": "Gilmar (exclusivo)", "9505": "Carlos T (exclusivo)" } as Record<string, string>)[s.nome] || "conexão por QR code"}</span>
              <span className={`ml-2 text-[11px] px-2 py-0.5 rounded-full flex items-center gap-1 ${s.estado === "conectado" ? "bg-emerald-100 text-emerald-800" : s.estado === "erro" ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-700"}`}>
                {s.estado === "conectado" ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}{ROTULO[s.estado] || s.estado}
              </span>
              {s.numero && <span className="text-gray-500">+{s.numero}</span>}
              <div className="flex-1" />
              {s.estado === "desconectado" || s.estado === "erro" ? (
                <button onClick={() => acao.mutate({ nome: s.nome, tipo: "conectar" })} disabled={acao.isPending}
                  className="h-8 px-4 rounded-full text-white disabled:opacity-50" style={{ background: AZUL }}>Gerar QR code</button>
              ) : (
                <>
                  <button onClick={() => acao.mutate({ nome: s.nome, tipo: "desconectar" })} className="h-8 px-3 rounded-full border hover:bg-gray-50">Pausar</button>
                  <button onClick={() => { if (confirm(`Desconectar o Integra do ${s.nome}? Será preciso ler um QR code novo depois.`)) acao.mutate({ nome: s.nome, tipo: "desconectar", sair: true }); }}
                    className="h-8 px-3 rounded-full border text-red-600 hover:bg-red-50">Desconectar</button>
                </>
              )}
            </div>
            {s.erro && <div className="text-xs text-amber-700 mb-2">{s.erro}</div>}
            {s.qr && (
              <div className="flex gap-6 items-center">
                <img src={s.qr} alt="QR code" className="w-56 h-56 border rounded-lg" data-testid={`qr-${s.nome}`} />
                <ol className="list-decimal pl-5 space-y-1 text-gray-700">
                  <li>No celular do número final {s.nome}, abra o WhatsApp.</li>
                  <li>Toque em ⋮ ou Configurações → <b>Aparelhos conectados</b> → <b>Conectar um aparelho</b>.</li>
                  <li>Aponte a câmera para este QR code.</li>
                  <li>O Umbler continua conectado; o Integra entra como mais um aparelho.</li>
                </ol>
              </div>
            )}
            <div className="text-gray-500 mt-2">Eventos 24h: {(s.eventos24h || []).map((e: any) => `${e.tipo} ${e.n}`).join(" · ") || "nenhum"}</div>
          </section>
        ))}
      </div>
    </div>
  );
}
