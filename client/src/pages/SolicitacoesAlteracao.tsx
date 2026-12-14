// =============================================================================
//  INTEGRA 2.0 — Solicitações de Alteração (inbox — somente admin)
//  client/src/pages/SolicitacoesAlteracao.tsx  — rota /admin/solicitacoes-alteracao
//  Lista as solicitações abertas pelos usuários a partir do botão "Solicitar
//  Alteração" nos cards. O admin faz as alterações manualmente no sistema e
//  fecha cada tarefa com Efetuadas / Parcial / Rejeitadas (+ observação).
// =============================================================================
import { useState } from "react";
import { useQuery, useMutation, queryClient, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Card } from "@/components/ui/card";
import { QuarentenaTag } from "@/components/QuarentenaTag";
import { SalesCycleDotsCliente } from "@/components/SalesCycleDots";
import ClientActionsModal from "@/components/ClientActionsModal";
import ActionHistoryModal from "@/components/ActionHistoryModal";
import { useMotivoInativacao } from "@/components/useMotivoInativacao";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MessageThread } from "@/components/change-request/ChangeRequestControl";
import { VoiceDictateButton } from "@/components/VoiceDictateButton";
import { AnexosPicker, prepararAnexos, arquivosDoColar, type AnexoNovo } from "@/components/change-request/Anexos";
// Volta em 06/nov/2026: tinha saído em 03/11 com a campanha de outubro encerrada,
// e a de novembro ficou sem lugar para aprovar cliente novo. O painel some sozinho
// quando o mês não tem a premissa de novo cliente ligada.
import CampanhaInboxPanel from "@/components/CampanhaInboxPanel";
import { semanaDoMesDaData, ROTULO_SEMANA, normalizarSemana } from "@shared/visitSchedule";
import { Inbox, CheckCircle2, XCircle, Loader2, User as UserIcon, Clock, Copy, Check, Reply, CheckSquare, Square, Trash2, MessageCircle, ShoppingCart, CalendarClock, Target, DollarSign, CalendarPlus, ChevronDown, Undo2, Ban } from "lucide-react";
import { useVendedoresStatus } from "@/lib/vendedoresAtivos";

const TYPE_LABEL: Record<string, string> = {
  periodicidade: "Periodicidade", dia_rota: "Dia de Rota", area_vendas: "Área de vendas",
  presencial_virtual: "Presencial/Virtual",
  inicio_atendimento: "Início de atendimento", inativar: "Inativar",
  dia_sobrecarregado: "Dia sobrecarregado", outro: "Outro",
};
const ENTITY_LABEL: Record<string, string> = {
  customer: "Cliente", lead: "Lead", repescagem: "Repescagem", agenda_dia: "Agenda da carteira",
  sistema: "Verificação do sistema",
};
const RESULT_META: Record<string, { label: string; cls: string }> = {
  efetuadas: { label: "Efetuadas", cls: "bg-green-100 text-green-800 border-green-300" },
  parcial: { label: "Parcial", cls: "bg-amber-100 text-amber-800 border-amber-300" },
  rejeitadas: { label: "Rejeitadas", cls: "bg-red-100 text-red-800 border-red-300" },
  lido: { label: "Lido", cls: "bg-indigo-100 text-indigo-800 border-indigo-300" },
};

// 🛒 Última compra do cliente (último faturamento). Mostra a data e há quantos dias.
const fmtDiaBR = (s?: string) => {
  if (!s) return "";
  try { return new Date(s).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }); }
  catch { return ""; }
};
const fmtDate = (s?: string) => {
  if (!s) return "";
  try { return new Date(s).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); }
  catch { return String(s); }
};

// 📋 Botão de copiar a razão social do cliente para a área de transferência
// (facilita colar a busca no Omie/sistema ao efetuar a alteração manual). (30/jul/2026)
function CopyBtn({ text }: { text: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  const copyText = async (t: string): Promise<boolean> => {
    try { await navigator.clipboard.writeText(t); return true; }
    catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta); return ok;
      } catch { return false; }
    }
  };
  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(text);
        if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); toast({ title: "Copiado", description: text }); }
        else toast({ title: "Não foi possível copiar", variant: "destructive" });
      }}
      title="Copiar razão social"
      className="shrink-0 text-muted-foreground hover:text-foreground transition-colors"
      data-testid="button-copy-name"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

// Periodicidade de visita do cliente, como rótulo curto para o card do Inbox.
// 15/out/2026 — pedido do Flavio: ao ler um report de não-venda é a periodicidade que diz se
// o caso é grave (semanal sem vender) ou esperado (mensal com estoque ainda cheio).
const PERIODICIDADE_LABEL: Record<string, string> = {
  semanal: "Semanal", quinzenal: "Quinzenal", mensal: "Mensal", bimestral: "Bimestral",
};
function fmtPeriodicidade(v?: string | null): string {
  const k = String(v || "").trim().toLowerCase();
  if (!k) return "";
  return PERIODICIDADE_LABEL[k] || (k.charAt(0).toUpperCase() + k.slice(1));
}
// Linha cinza sob o cabeçalho do card: onde fica o cliente e quando ele é visitado
// (bairro · cidade · periodicidade · dia de rota · semana do mês). O que não existe no
// cadastro simplesmente não aparece — lead, por exemplo, não tem nenhuma das três últimas.
function LinhaCadastro({ r }: { r: any }) {
  // 24/out/2026 — periodicidade/dia/semana saíram daqui: agora vêm no cabeçalho igual ao card da
  // Rota do Dia (CabecalhoRota), sem duplicar. Aqui fica só onde o cliente está.
  const local = [r.neighborhood, r.city].filter(Boolean).join(" · ");
  if (!local) return null;
  return <div className="text-[11px] text-muted-foreground mt-0.5">{local}</div>;
}

// 🧾📅 Cabeçalho igual ao card da Rota do Dia (24/out/2026):
//   📅 Seg • Quinzenal • 2ª e 4ª do mês
//   🧾 Último faturamento: 28/09/2026 - R$ 294,00 (Seg-4ªSem-26 dias)
const DIA_ABREV: Record<string, string> = { seg: "Seg", ter: "Ter", qua: "Qua", qui: "Qui", sex: "Sex", sab: "Sáb", "sáb": "Sáb", dom: "Dom" };
function fmtUltimoFaturamento(r: any): string {
  if (!r.lastOrderAt) return "Sem registro";
  let d: Date;
  if (r.lastOrderDia && /^\d{4}-\d{2}-\d{2}$/.test(r.lastOrderDia)) { const [y, m, dd] = String(r.lastOrderDia).split("-").map(Number); d = new Date(y, m - 1, dd); }
  else d = new Date(r.lastOrderAt);
  if (isNaN(d.getTime())) return "Sem registro";
  const dow = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][d.getDay()];
  let sem = "";
  try { sem = `-${semanaDoMesDaData(d).n}ªSem`; } catch { /* sem semana */ }
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const base = new Date(d); base.setHours(0, 0, 0, 0);
  const dias = Math.max(0, Math.round((hoje.getTime() - base.getTime()) / 86400000));
  const txtDias = dias === 0 ? "hoje" : dias === 1 ? "1 dia" : `${dias} dias`;
  const valor = r.lastOrderValue != null ? ` - R$ ${Number(r.lastOrderValue).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}` : "";
  return `${d.toLocaleDateString("pt-BR")}${valor} (${dow}${sem}-${txtDias})`;
}
function CabecalhoRota({ r }: { r: any }) {
  if (r.entityType !== "customer") return null;
  const dias = Array.isArray(r.diasRota)
    ? r.diasRota.map((x: any) => { const k = String(x || "").trim().toLowerCase().slice(0, 3); return DIA_ABREV[k] || String(x); }).filter(Boolean).join(", ")
    : "";
  const per = fmtPeriodicidade(r.periodicidade);
  const sem = r.periodicidade || r.semanaAtendimento ? ROTULO_SEMANA[normalizarSemana(r.semanaAtendimento)] : "";
  const agenda = [dias, per, sem].filter(Boolean).join(" • ");
  return (
    <div className="mt-0.5 space-y-0.5">
      {/* 26/out/2026 — agenda (dia • periodicidade • semana) primeiro; último faturamento abaixo. */}
      {agenda && (
        <div className="text-[11px] text-blue-600 dark:text-blue-400 font-medium flex items-center gap-1" data-testid={`cr-agenda-${r.id}`}>
          <CalendarClock className="h-3 w-3" /> {agenda}
        </div>
      )}
      <div className="text-[11px] text-gray-600 dark:text-gray-300" data-testid={`cr-ultimo-faturamento-${r.id}`}>
        🧾 Último faturamento: {fmtUltimoFaturamento(r)}
      </div>
    </div>
  );
}

// 💰 Débito vencido de HOJE nos reports de débito (24/out/2026) — mesma régua e mesmo selo
// vermelho do card da Rota do Dia. O servidor só manda o campo nos reports de débito; abaixo
// do piso de R$ 50 vem 0 e o card avisa que não há débito vencido no momento.
function DebitoVencido({ r }: { r: any }) {
  if (r?.debitoVencido === undefined || r?.debitoVencido === null) return null;
  const v = Number(r.debitoVencido) || 0;
  if (v <= 0) {
    return <div className="text-[11px] text-emerald-700 dark:text-emerald-400">Sem débito vencido no momento.</div>;
  }
  return (
    <div>
      <Badge variant="destructive" className="text-xs" data-testid={`cr-debito-${r.id}`}>
        <DollarSign className="h-3 w-3 mr-1" />
        Débito vencido: R$ {v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </Badge>
    </div>
  );
}

// 📷 Foto do check-in da Rota do Dia (24/out/2026). Só aparece quando o servidor diz que o
// report tem foto (r.temFoto); a imagem vem sob demanda de /api/change-requests/:id/foto-checkin
// — base64 pesado não trafega na listagem. Clicar abre a foto inteira numa aba nova.
function FotoCheckin({ r, tamanho }: { r: any; tamanho: string }) {
  const [falhou, setFalhou] = useState(false);
  if (!r?.temFoto || falhou) return null;
  const src = `/api/change-requests/${encodeURIComponent(String(r.id))}/foto-checkin`;
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Foto do check-in</div>
      <a href={src} target="_blank" rel="noreferrer" data-testid={`cr-foto-${r.id}`}>
        <img src={src} alt="Foto tirada no check-in" loading="lazy" onError={() => setFalhou(true)}
          className={`mt-1 ${tamanho} rounded border object-contain bg-white`} />
      </a>
    </div>
  );
}

// 📅 Enviar para Agenda (28/out/2026): cria um evento na Minha Agenda de quem está logado.
// Título = nome do cliente do report; dia, horário e descrição escolhidos no popup (a descrição
// já vem com o resumo do report e pode ser editada). Usa o mesmo POST /api/agenda/items da Agenda.
function ymdLocal(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function resumoDoReport(r: any): string {
  const rd = r?.details || {};
  const linhas: string[] = [];
  if (rd.reportLabel) linhas.push(`Report: ${rd.reportLabel}`);
  if (rd.motivo) linhas.push(`Motivo: ${rd.motivo}`);
  if (rd.texto) linhas.push(`Observação do vendedor: ${rd.texto}`);
  const vend = r?.sellerName || r?.requestedByName;
  if (vend) linhas.push(`Vendedor: ${vend}`);
  if (r?.createdAt) { try { linhas.push(`Reportado em: ${new Date(r.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}`); } catch {} }
  return linhas.join("\n");
}
function EnviarParaAgenda({ r, compacto }: { r: any; compacto?: boolean }) {
  const { toast } = useToast();
  const titulo = String(r?.entityName || r?.entityId || "").trim();
  const [aberto, setAberto] = useState(false);
  const [dia, setDia] = useState("");
  const [hora, setHora] = useState("09:00");
  const [descricao, setDescricao] = useState("");
  const abrir = () => {
    const amanha = new Date(); amanha.setDate(amanha.getDate() + 1);
    setDia(ymdLocal(amanha)); setHora("09:00"); setDescricao(resumoDoReport(r)); setAberto(true);
  };
  const criar = useMutation({
    mutationFn: async () => {
      const [y, m, d] = dia.split("-").map(Number);
      const [hh, mm] = hora.split(":").map(Number);
      const start = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return apiRequest("POST", "/api/agenda/items", { title: titulo, start, end, allDay: false, description: descricao.trim() });
    },
    onSuccess: () => {
      const [y, m, d] = dia.split("-");
      toast({ title: "Evento criado na Agenda", description: `${titulo} · ${d}/${m}/${y} às ${hora}` });
      queryClient.invalidateQueries({ queryKey: ["/api/agenda/items"] });
      setAberto(false);
    },
    onError: (e: any) => toast({ title: "Erro ao criar evento", description: String(e?.message || "Tente novamente.").replace(/^\d{3}:\s*/, ""), variant: "destructive" }),
  });
  const valido = !!titulo && /^\d{4}-\d{2}-\d{2}$/.test(dia) && /^\d{2}:\d{2}$/.test(hora);
  return (
    <>
      <Button size="sm" variant="outline" className={`border-sky-400 text-sky-700 hover:bg-sky-50${compacto ? " h-7 text-xs" : ""}`}
        title="Cria um evento na sua Agenda com o nome do cliente" data-testid={`cr-agenda-${r.id}`} onClick={abrir}>
        <CalendarPlus className={compacto ? "h-3.5 w-3.5 mr-1" : "h-4 w-4 mr-1"} /> Enviar para Agenda
      </Button>
      <Dialog open={aberto} onOpenChange={(o) => { if (!criar.isPending) setAberto(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Enviar para Agenda</DialogTitle>
            <DialogDescription>O evento entra na sua Agenda com o nome do cliente como título.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <div className="text-xs font-medium text-muted-foreground mb-1">Título</div>
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm font-semibold" data-testid={`cr-agenda-titulo-${r.id}`}>{titulo || "—"}</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-medium text-muted-foreground">Dia
                <Input type="date" value={dia} onChange={(e) => setDia(e.target.value)} className="mt-1" data-testid={`cr-agenda-dia-${r.id}`} />
              </label>
              <label className="text-xs font-medium text-muted-foreground">Horário
                <Input type="time" value={hora} onChange={(e) => setHora(e.target.value)} className="mt-1" data-testid={`cr-agenda-hora-${r.id}`} />
              </label>
            </div>
            <label className="block text-xs font-medium text-muted-foreground">Descrição
              <Textarea value={descricao} onChange={(e) => setDescricao(e.target.value)} rows={5} className="mt-1 text-sm" data-testid={`cr-agenda-desc-${r.id}`} />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAberto(false)} disabled={criar.isPending}>Cancelar</Button>
            <Button onClick={() => criar.mutate()} disabled={!valido || criar.isPending} data-testid={`cr-agenda-salvar-${r.id}`}>
              {criar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CalendarPlus className="h-4 w-4 mr-1" /> Criar evento</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// 🏷️ Origem do report no selo (30/out/2026). Justificativas: Fechar Rota (no fim do dia),
// Pendência de DD/MM (tela Justificativas, dia anterior) ou Check-in (débito explicado na visita).
const ORIGEM_REPORT: Record<string, string> = { fechar_rota: "Fechar Rota", pendencia: "Pendência", checkin: "Check-in" };
function origemDoReport(rd: any): string {
  const o = String(rd?.origem || "");
  if (!o) return "";
  const base = ORIGEM_REPORT[o] || o;
  const dv = String(rd?.dataVisita || "");
  const dm = /^\d{4}-\d{2}-\d{2}$/.test(dv) ? `${dv.slice(8, 10)}/${dv.slice(5, 7)}` : "";
  if (o === "pendencia") return dm ? `Pendência de ${dm}` : base;
  return dm && o === "fechar_rota" ? `${base} ${dm}` : base;
}

// 🎯 Captura de carteira (10/nov/2026): o report foi feito por um vendedor que NÃO é o dono do
// cliente. Com repescagem atribuída a ele → "Repescagem · cliente de X"; sem → "Cliente de X".
function SeloCaptura({ r }: { r: any }) {
  const c = r?.captura;
  if (!c) return null;
  const dono = c.donoNome || "outro vendedor";
  const quem = c.capturadoPor || r.sellerName || "o vendedor";
  return (
    <Badge variant="outline"
      className={`text-[10px] ${c.repescagem ? "bg-rose-50 text-rose-700 border-rose-300" : "bg-amber-50 text-amber-800 border-amber-300"}`}
      title={c.repescagem ? `Cliente da carteira de ${dono}, caiu na repescagem e foi atendido por ${quem}.` : `Cliente da carteira de ${dono}, atendido por ${quem}.`}
      data-testid={`cr-captura-${r.id}`}>
      {c.repescagem ? "🎯 Repescagem · " : ""}Cliente de {dono} · atendido por {quem}
    </Badge>
  );
}

// 🚫 Tirar da repescagem (10/nov/2026): só aparece quando o cliente ESTÁ em repescagem agora.
// Pede justificativa (mín. 5 caracteres); o cliente sai de todas as listas e rotas de repescagem
// SÓ HOJE, e quem estava com ele (atribuído/capturado) é avisado do motivo.
// Texto do resultado do botão "Repescagem" (imediato + próximo dia útil, nov/2026).
function textoRepescagemForcada(res: any): string {
  const d = res?.forcedDate ? String(res.forcedDate).split("-").reverse().join("/") : "o próximo dia útil";
  if (res?.imediato === "inserido") return `Já está na repescagem de hoje e também cai na de ${d}. Depois volta às regras normais.`;
  if (res?.imediato === "ja_estava") return `Ele já estava na repescagem de hoje e também cai na de ${d}.`;
  return `Hoje não tem repescagem (fim de semana); ele cai na de ${d}.`;
}

function TirarDaRepescagem({ r, compacto }: { r: any; compacto?: boolean }) {
  const { toast } = useToast();
  const { pedirMotivo, MotivoModal } = useMotivoInativacao();
  const mut = useMutation({
    mutationFn: async (motivo: string) => apiRequest("POST", "/api/repescagem/retirar", { customerId: r.customerId || r.entityId, motivo, reportId: r.id }),
    onSuccess: (d: any) => {
      const av = Array.isArray(d?.notificados) && d.notificados.length ? ` Avisado: ${d.notificados.map((n: any) => n.nome).join(", ")}.` : "";
      toast({ title: "Retirado da repescagem", description: `Saiu na hora das listas e rotas de repescagem e não volta neste ciclo; só cai de novo se perder a próxima visita.${av}` });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/repescagem/assignments"] });
    },
    onError: (e: any) => toast({ title: "Não foi possível retirar", description: String(e?.message || "Tente novamente.").replace(/^\d{3}:\s*/, ""), variant: "destructive" }),
  });
  if (r?.entityType !== "customer" || !r?.isRepescagem) return null;
  return (
    <>
      <Button size="sm" variant="outline" className={`border-rose-400 text-rose-700 hover:bg-rose-50${compacto ? " h-7 text-xs" : ""}`} disabled={mut.isPending}
        title="Tira o cliente da repescagem agora: sai de todas as listas e rotas e não volta neste ciclo. Cliente capturado não pode ser tirado. Exige justificativa."
        data-testid={`cr-tirar-repescagem-${r.id}`}
        onClick={async () => {
          const m = await pedirMotivo({
            titulo: `Tirar ${r.entityName || "cliente"} da repescagem`,
            descricao: "Ele sai agora de todas as listas e rotas de repescagem e não cai amanhã: é como se tivesse sido atendido neste ciclo. Só volta a cair se perder a próxima visita. Quem estava com ele é avisado. Se estiver capturado por alguém, não sai. Informe a justificativa (mín. 5 caracteres).",
            textoBotao: "Tirar da repescagem",
          });
          if (m) mut.mutate(m);
        }}>
        {mut.isPending ? <Loader2 className={compacto ? "h-3.5 w-3.5 animate-spin" : "h-4 w-4 animate-spin"} /> : <><Ban className={compacto ? "h-3.5 w-3.5 mr-1" : "h-4 w-4 mr-1"} /> Tirar da repescagem</>}
      </Button>
      {MotivoModal}
    </>
  );
}

function Detalhes({ details }: { details: any }) {
  if (!details || Object.keys(details).length === 0) return null;
  return (
    <div className="rounded-md bg-muted/60 p-2 text-xs space-y-0.5">
      {details.periodicidade && <div>Periodicidade: <b>{details.periodicidade}</b></div>}
      {Array.isArray(details.diaRota) && details.diaRota.length > 0 && <div>Dias: <b>{details.diaRota.join(", ")}</b></div>}
      {details.areaVendas && <div>Área de vendas: <b>{details.areaVendas}</b></div>}
      {details.modalidade && <div>Modalidade: <b>{details.modalidade === "virtual" ? "Virtual" : "Presencial"}</b></div>}
      {details.inicioAtendimento && <div>Início de atendimento: <b>{details.inicioAtendimento}</b></div>}
      {details.inativar && <div>Motivo da inativação: <span className="italic">{details.inativar}</span></div>}
      {details.outro && <div>Outro: <span className="italic whitespace-pre-wrap break-words">{details.outro}</span></div>}
    </div>
  );
}

// 🗒️ Motivo da inativação pelo Inbox = TODO o texto disponível no card: a observação digitada
// pelo admin (note) + os textos da própria solicitação (motivo do inativar, "outro", motivo/texto
// do report). Assim o botão "Inativar" não falha na exigência de motivo (mín. 5 caracteres) e o
// que foi escrito nas observações vira o motivo registrado. (out/2026)
// 21/out/2026 — Redeploy: o build de 0470787 (este helper) não chegou à produção e o botão
// Inativar seguia mandando a inativação sem motivo, caindo no erro "mínimo 5 caracteres".
function motivoInativacaoDe(note: string, details: any): string {
  const d = details || {};
  const cand = [note, d?.inativar, d?.outro, d?.motivo, d?.texto, d?.observacao]
    .map((x: any) => String(x || "").trim())
    .filter(Boolean);
  const uniq = cand.filter((v, i) => cand.indexOf(v) === i);
  const txt = uniq.join(" • ").trim();
  return txt.length >= 5 ? txt : "Cliente inativado via Inbox.";
}

// 📋 REPORT DIÁRIO (18h) — "Repescagem não atendida" (nov/2026). Um único card do Sistema com
// todos os clientes que caíram na repescagem do dia e não foram atendidos. O admin escolhe se
// eles VOLTAM para a repescagem (redistribuídos no próximo sorteio) ou não.
// 📋 REPORT DIÁRIO (17h) — "Repescagem atendida" (nov/2026): clientes atendidos na repescagem
// do dia, de que carteira são, quem atendeu e se houve venda. O admin só lê (marcar como lido).
function CardRepescagemAtendida({ r, resolved }: { r: any; resolved?: boolean }) {
  const { toast } = useToast();
  const rd = r?.details || {};
  const clientes: any[] = Array.isArray(rd.clientes) ? rd.clientes : [];
  const brl = (v: any) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const lidoMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" }),
    onSuccess: () => {
      toast({ title: "Report marcado como lido" });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  return (
    <Card className="p-4 space-y-3 border-emerald-200 dark:border-emerald-900" data-testid={`cr-rep-atendida-${r.id}`}>
      <div>
        <div className="font-semibold flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> {r.entityName || "Repescagem atendida"}</div>
        <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
          <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-300">Repescagem atendida</Badge>
          <Badge variant="outline" className="text-[10px]">Sistema · 17h</Badge>
          {Number(rd.comVenda || 0) > 0 && <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-green-300">{rd.comVenda} com venda · {brl(rd.valorTotal)}</Badge>}
          <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {fmtDate(r.createdAt)}</span>
        </div>
      </div>
      {rd.texto && <div className="text-sm rounded-md bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900 p-2.5">{rd.texto}</div>}
      {clientes.length > 0 && (
        <div className="rounded-md border overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr><th className="text-left px-2 py-1.5">Cliente</th><th className="text-left px-2 py-1.5">Carteira</th><th className="text-left px-2 py-1.5">Quem atendeu</th><th className="text-left px-2 py-1.5">Venda</th></tr>
            </thead>
            <tbody className="divide-y">
              {clientes.map((c) => (
                <tr key={c.customerId} data-testid={`rep-at-row-${c.customerId}`}>
                  <td className="px-2 py-1.5 font-medium">{c.nome}</td>
                  <td className="px-2 py-1.5">{c.carteira}</td>
                  <td className="px-2 py-1.5">{c.atendeu}</td>
                  <td className="px-2 py-1.5">{c.venda
                    ? <span className="text-green-700 dark:text-green-400 font-semibold">Sim · {brl(c.valor)}{c.vendedorPedido ? ` (${c.vendedorPedido})` : ""}</span>
                    : <span className="text-muted-foreground">Sem venda</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!resolved && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700" disabled={lidoMut.isPending} onClick={() => lidoMut.mutate()} data-testid={`rep-at-lido-${r.id}`}>
            {lidoMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Marcar como lido</>}
          </Button>
        </div>
      )}
    </Card>
  );
}

// 🎯 CAPTURA DE REPESCAGEM (nov/2026): um item por cliente e desfecho da captura — venda,
// atendido sem venda (com o registro), liberado com justificativa, pendência (18h sem registro)
// e pendência justificada. O admin só lê (marcar como lido).
const REP_CAPT_COR: Record<string, string> = {
  venda: "bg-green-50 text-green-700 border-green-300",
  venda_outro: "bg-sky-50 text-sky-700 border-sky-300",
  atendida: "bg-emerald-50 text-emerald-700 border-emerald-300",
  liberada: "bg-orange-50 text-orange-700 border-orange-300",
  pendente: "bg-red-50 text-red-700 border-red-300",
  justificada: "bg-amber-50 text-amber-800 border-amber-300",
};
function CardRepescagemCaptura({ r, resolved }: { r: any; resolved?: boolean }) {
  const { toast } = useToast();
  const rd = r?.details || {};
  const brl = (v: any) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const lidoMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" }),
    onSuccess: () => {
      toast({ title: "Marcado como lido" });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 💬 Réplica a QUEM CAPTUROU (nov/2026): mesma conversa dos reports — a mensagem cai nas
  // "Pendências do Inbox" da Rota do Dia do atendente; a tréplica dele devolve o card para cá.
  const [note, setNote] = useState("");
  const [anexos, setAnexos] = useState<AnexoNovo[]>([]);
  const [preparandoAnexo, setPreparandoAnexo] = useState(false);
  const adicionarAnexos = async (files: File[]) => {
    if (!files.length) return;
    setPreparandoAnexo(true);
    try {
      const { anexos: novos, avisos } = await prepararAnexos(files, anexos.length);
      if (novos.length) setAnexos((p) => [...p, ...novos].slice(0, 5));
      if (avisos.length) toast({ title: "Alguns anexos não entraram", description: avisos.join(" "), variant: "destructive" });
    } finally { setPreparandoAnexo(false); }
  };
  const temResposta = !!note.trim() || anexos.length > 0;
  const replyMut = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/change-requests/${r.id}/reply`, {
        text: note.trim(),
        attachments: anexos.length ? anexos.map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl })) : undefined,
      });
      if (!resolved) return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
    },
    onSuccess: () => {
      toast({ title: "Réplica enviada", description: `${rd.atendente || "O atendente"} recebe a mensagem nas Pendências do Inbox da Rota do Dia.` });
      setNote(""); setAnexos([]);
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro ao enviar réplica", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const conversa = (Array.isArray(r.messages) ? r.messages : []).filter((m: any) => m && m.kind !== "system");
  const ultima = conversa[conversa.length - 1];
  const temTreplica = !!ultima && ultima.role === "seller";
  const podeReplicar = !!r.sellerId;
  const rotuloTexto = rd.desfecho === "liberada" || rd.desfecho === "justificada" ? "Justificativa" : "Registro do atendimento";
  const borda = rd.desfecho === "pendente" ? "border-red-300 dark:border-red-900" : rd.desfecho === "venda" ? "border-green-200 dark:border-green-900" : "";
  return (
    <Card className={`p-4 space-y-2 ${borda}`} data-testid={`cr-rep-captura-${r.id}`}>
      <div>
        <div className="font-semibold">{rd.cliente || r.entityName}</div>
        <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
          <Badge variant="outline" className={`text-[10px] ${REP_CAPT_COR[rd.desfecho] || ""}`}>{rd.desfechoLabel || "Captura de repescagem"}</Badge>
          <Badge variant="outline" className="text-[10px]">Captura de repescagem</Badge>
          {temTreplica && <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-300"><Reply className="h-3 w-3 mr-1" /> Tréplica de {rd.atendente || "quem capturou"}</Badge>}
          <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {fmtDate(r.createdAt)}</span>
        </div>
      </div>
      <div className="text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5">
        <div><span className="text-muted-foreground">Atendente:</span> <b>{rd.atendente || "—"}</b></div>
        <div><span className="text-muted-foreground">Carteira:</span> {rd.carteira || "—"}</div>
        <div><span className="text-muted-foreground">Capturado em:</span> {rd.capturadoEm || "—"}</div>
        <div><span className="text-muted-foreground">Desfecho em:</span> {rd.desfechoEm || "—"}</div>
        {(rd.desfecho === "venda" || rd.desfecho === "venda_outro") && <div><span className="text-muted-foreground">{rd.desfecho === "venda_outro" ? "Pedido implantado por outro:" : "Venda:"}</span> <b className="text-green-700 dark:text-green-400">{brl(rd.valor)}</b>{rd.quemVendeu ? ` (${rd.quemVendeu})` : ""}</div>}
        {rd.quemRegistrou && <div><span className="text-muted-foreground">Registrado por:</span> {rd.quemRegistrou}</div>}
      </div>
      {rd.resumo && <div className="text-sm text-muted-foreground">{rd.resumo}</div>}
      {rd.texto && (
        <div className="text-sm rounded-md bg-muted/50 border p-2.5 whitespace-pre-wrap"><span className="text-xs font-medium text-muted-foreground block mb-0.5">{rotuloTexto}</span>{rd.texto}</div>
      )}
      {conversa.length > 0 && (
        <div className="pt-1 border-t">
          <div className="text-[11px] font-semibold text-muted-foreground mb-1">Conversa</div>
          <MessageThread messages={conversa} />
        </div>
      )}
      {podeReplicar && (
        <div className="space-y-1">
          <Textarea placeholder={`Escreva uma réplica para ${rd.atendente || "quem capturou"}… Pode colar imagens (Ctrl+V).`} value={note} onChange={(e) => setNote(e.target.value)} rows={2}
            onPaste={(e) => {
              const fs = arquivosDoColar(e);
              if (!fs.length) return;
              if (!e.clipboardData.getData("text/plain")) e.preventDefault();
              adicionarAnexos(fs);
            }}
            data-testid={`rep-capt-replica-txt-${r.id}`} />
          <div className="flex flex-wrap items-center gap-2">
            <VoiceDictateButton onText={(t) => setNote((p) => (p ? p.trim() + " " : "") + t)} testId={`rep-capt-audio-${r.id}`} />
            <AnexosPicker value={anexos} onAdd={adicionarAnexos} onRemove={(i) => setAnexos((p) => p.filter((_, j) => j !== i))}
              disabled={replyMut.isPending || preparandoAnexo} testId={`rep-capt-anexar-${r.id}`} />
            {preparandoAnexo && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {podeReplicar && (
          <Button size="sm" variant="outline" className="border-indigo-300 text-indigo-700 hover:bg-indigo-50" disabled={replyMut.isPending || preparandoAnexo || !temResposta} onClick={() => replyMut.mutate()} data-testid={`rep-capt-replica-${r.id}`}>
            {replyMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Reply className="h-4 w-4 mr-1" /> Réplica</>}
          </Button>
        )}
        {!resolved && (
          <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700" disabled={lidoMut.isPending} onClick={() => lidoMut.mutate()} data-testid={`rep-capt-lido-${r.id}`}>
            {lidoMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Marcar como lido</>}
          </Button>
        )}
      </div>
    </Card>
  );
}

// 📝 Lista de ALTERAÇÕES DE CADASTRO (02/dez/2026): gerada às 12h e às 18h pelo sistema, com
// cliente, campo, de → para, quem alterou e quando — agrupada por cliente.
function CardAlteracoesCadastro({ r, resolved }: { r: any; resolved?: boolean }) {
  const { toast } = useToast();
  const rd = r?.details || {};
  const itens: any[] = Array.isArray(rd.itens) ? rd.itens : [];
  const grupos = new Map<string, { cliente: string; itens: any[] }>();
  for (const i of itens) {
    const k = String(i.customerId || i.cliente);
    if (!grupos.has(k)) grupos.set(k, { cliente: String(i.cliente || k), itens: [] });
    grupos.get(k)!.itens.push(i);
  }
  const hora = (iso: any) => { try { return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
  const lidoMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" }),
    onSuccess: () => { toast({ title: "Lista marcada como lida" }); queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] }); },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  return (
    <Card className="p-4 space-y-3 border-sky-200 dark:border-sky-900" data-testid={`cr-alteracoes-cadastro-${r.id}`}>
      <div>
        <div className="font-semibold">📝 {r.entityName || "Alterações de cadastro"}</div>
        <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
          <Badge variant="outline" className="text-[10px] bg-sky-50 text-sky-700 border-sky-300">Alterações de cadastro</Badge>
          <Badge variant="outline" className="text-[10px]">Sistema · 12h/18h</Badge>
          <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {fmtDate(r.createdAt)}</span>
          {resolved && r.resolvedByName && <span>Lido por {r.resolvedByName}</span>}
        </div>
      </div>
      {rd.texto && <div className="text-sm text-muted-foreground">{rd.texto}</div>}
      <div className="rounded-md border divide-y max-h-[480px] overflow-y-auto">
        {Array.from(grupos.values()).map((g, gi) => (
          <div key={gi} className="p-2.5">
            <div className="font-semibold text-sm mb-1">{g.cliente}</div>
            <div className="space-y-1">
              {g.itens.map((i: any, ii: number) => (
                <div key={ii} className="text-xs flex flex-wrap items-baseline gap-x-1.5">
                  <span className="font-medium">{i.campo}:</span>
                  <span className="line-through text-rose-700/80 dark:text-rose-300/80 break-all">{i.de}</span>
                  <span>→</span>
                  <span className="text-emerald-700 dark:text-emerald-300 font-medium break-all">{i.para}</span>
                  <span className="text-muted-foreground">· {i.por} · {hora(i.quando)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
        {grupos.size === 0 && <div className="p-2.5 text-sm text-muted-foreground">Nenhuma alteração.</div>}
      </div>
      {!resolved && (
        <div className="flex justify-end">
          <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700" disabled={lidoMut.isPending} onClick={() => lidoMut.mutate()} data-testid={`cr-alteracoes-lido-${r.id}`}>
            {lidoMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Marcar como lido</>}
          </Button>
        </div>
      )}
    </Card>
  );
}

function CardRepescagemNaoAtendida({ r, resolved }: { r: any; resolved?: boolean }) {
  const { toast } = useToast();
  const rd = r?.details || {};
  const clientes: any[] = Array.isArray(rd.clientes) ? rd.clientes : [];
  const [sel, setSel] = useState<string[]>(() => clientes.map((c) => String(c.customerId)));
  const fmtD = (d: any) => (d ? String(d).split("-").reverse().join("/") : "");
  const invalidar = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
    queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    queryClient.invalidateQueries({ queryKey: ["/api/repescagem/assignments"] });
  };
  const devolverMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/repescagem/nao-atendidos/${r.id}/devolver`, { customerIds: sel }),
    onSuccess: (res: any) => {
      toast({ title: "Devolvidos à repescagem", description: `${res?.devolvidos ?? sel.length} cliente(s) voltam na repescagem de ${fmtD(res?.forcedDate)}${res?.redistribuidoAgora ? " (redistribuídos agora)" : " (sorteio das 00:10)"}. O report foi para Resolvidas.` });
      invalidar();
    },
    onError: (e: any) => toast({ title: "Erro ao devolver", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const naoDevolverMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido", note: "Não devolvidos à repescagem (decisão do Admin) — seguem as regras normais." }),
    onSuccess: () => { toast({ title: "Report marcado como lido", description: "Os clientes não voltam por decisão do Admin; seguem as regras normais." }); invalidar(); },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const busy = devolverMut.isPending || naoDevolverMut.isPending;
  const devolvidos = new Set<string>(Array.isArray(rd.devolvidos) ? rd.devolvidos.map(String) : []);
  return (
    <Card className="p-4 space-y-3 border-rose-200 dark:border-rose-900" data-testid={`cr-rep-nao-atendida-${r.id}`}>
      <div>
        <div className="font-semibold flex items-center gap-1.5"><Target className="h-4 w-4 text-rose-600" /> {r.entityName || "Repescagem não atendida"}</div>
        <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
          <Badge variant="outline" className="text-[10px] bg-rose-50 text-rose-700 border-rose-300">Repescagem não atendida</Badge>
          <Badge variant="outline" className="text-[10px]">Sistema · 18h</Badge>
          <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {fmtDate(r.createdAt)}</span>
          {resolved && r.resolvedByName && <span>Decisão: {r.resolvedByName}</span>}
        </div>
      </div>
      {rd.texto && <div className="text-sm rounded-md bg-rose-50/60 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900 p-2.5">{rd.texto}</div>}
      {resolved && r.resolutionNote && <div className="text-sm text-emerald-700 dark:text-emerald-300">{r.resolutionNote}</div>}
      <div className="rounded-md border">
        {!resolved && (
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 border-b text-[11px]">
            <span className="text-muted-foreground">{sel.length} de {clientes.length} selecionado(s) para voltar</span>
            <span className="flex items-center gap-2">
              <button type="button" className="text-blue-600 hover:underline" onClick={() => setSel(clientes.map((c) => String(c.customerId)))} data-testid={`rep-na-all-${r.id}`}>Marcar todos</button>
              <span className="text-gray-300">·</span>
              <button type="button" className="text-blue-600 hover:underline" onClick={() => setSel([])} data-testid={`rep-na-none-${r.id}`}>Desmarcar todos</button>
            </span>
          </div>
        )}
        <div className="max-h-80 overflow-y-auto divide-y">
          {clientes.map((c) => {
            const id = String(c.customerId);
            const on = sel.includes(id);
            return (
              <label key={id} className={`flex items-start gap-2 px-2 py-1.5 text-xs ${resolved ? "" : "cursor-pointer hover:bg-muted/50"}`} data-testid={`rep-na-row-${id}`}>
                {!resolved && <Checkbox checked={on} onCheckedChange={(v) => setSel((p) => (v ? Array.from(new Set([...p, id])) : p.filter((x) => x !== id)))} className="mt-0.5" />}
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{c.nome}</span>
                  <span className="text-muted-foreground"> · Carteira: {c.vendedor}{c.atendente ? ` · Atendente: ${c.atendente}` : ""}{c.periodicidade ? ` · ${c.periodicidade}` : ""}{c.cidade ? ` · ${c.cidade}` : ""}</span>
                </span>
                {resolved && devolvidos.has(id) && <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-300 shrink-0">Devolvido</Badge>}
              </label>
            );
          })}
          {clientes.length === 0 && <div className="px-2 py-2 text-xs text-muted-foreground">Nenhum cliente.</div>}
        </div>
      </div>
      {!resolved && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="bg-blue-600 hover:bg-blue-700" disabled={busy || sel.length === 0} data-testid={`rep-na-devolver-${r.id}`}
            onClick={() => { if (window.confirm(`Devolver ${sel.length} cliente(s) para a repescagem?\n\nEles entram no sorteio do próximo dia útil (decisão do Admin) e são redistribuídos conforme o painel de carteiras.`)) devolverMut.mutate(); }}>
            {devolverMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Target className="h-4 w-4 mr-1" /> Voltar para a repescagem ({sel.length})</>}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} data-testid={`rep-na-lido-${r.id}`}
            onClick={() => { if (window.confirm("Não devolver nenhum cliente? Eles seguem as regras normais da repescagem.")) naoDevolverMut.mutate(); }}>
            {naoDevolverMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Não devolver (marcar como lido)</>}
          </Button>
        </div>
      )}
    </Card>
  );
}

function PendingCard({ r, selected, onToggleSelect, onAbrirAcoes, onAbrirHistoricoLead }: { r: any; selected?: boolean; onToggleSelect?: (id: string) => void; onAbrirAcoes?: (id: string, name: string) => void; onAbrirHistoricoLead?: (id: string, name: string) => void }) {
  const { toast } = useToast();
  const { pedirMotivo, MotivoModal } = useMotivoInativacao();
  const [note, setNote] = useState("");
  // 📎 Anexos da réplica (imagens e arquivos) — 27/out/2026
  const [anexos, setAnexos] = useState<AnexoNovo[]>([]);
  const [preparandoAnexo, setPreparandoAnexo] = useState(false);
  const adicionarAnexos = async (files: File[]) => {
    if (!files.length) return;
    setPreparandoAnexo(true);
    try {
      const { anexos: novos, avisos } = await prepararAnexos(files, anexos.length);
      if (novos.length) setAnexos((p) => [...p, ...novos].slice(0, 5));
      if (avisos.length) toast({ title: "Alguns anexos não entraram", description: avisos.join(" "), variant: "destructive" });
    } finally { setPreparandoAnexo(false); }
  };
  const temResposta = !!note.trim() || anexos.length > 0;
  // Item 4: ao retornar "Efetuadas", a rota do dia do vendedor é reotimizada automaticamente.
  // Para "Parcial"/"Rejeitadas" não há otimização automática.
  async function otimizarRotaAposEfetuada() {
    try {
      const sellerId = r.sellerId;
      if (!sellerId) return;
      const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const rd: any = await apiRequest("GET", `/api/daily-routes/${encodeURIComponent(sellerId)}/date/${hoje}`);
      const routeId = rd?.route?.id || rd?.id;
      if (!routeId) return;
      await apiRequest("POST", `/api/daily-routes/${routeId}/optimize`);
      queryClient.invalidateQueries({ queryKey: ["/api/daily-routes"] });
      toast({ title: "Rota otimizada", description: "A rota do vendedor foi reotimizada após a alteração efetuada." });
    } catch { /* silencioso: otimização é um efeito colateral opcional */ }
  }
  const resolveMut = useMutation({
    mutationFn: async (status: string) => apiRequest("POST", `/api/change-requests/${r.id}/resolve`, {
      status, note: note.trim() || undefined,
      // 📎 14/dez/2026 — imagens/arquivos (inclusive colados) vão junto com a resolução.
      attachments: anexos.length ? anexos.map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl })) : undefined,
    }),
    onSuccess: (_data, status) => {
      setAnexos([]);
      toast({ title: "Solicitação fechada", description: "O resultado já aparece no card." });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      if (status === "efetuadas") otimizarRotaAposEfetuada();
    },
    onError: (e: any) => toast({ title: "Erro ao resolver", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // Item 2 — botão Inativar direto no Inbox: inativa o cliente e fecha a solicitação.
  const inativarMut = useMutation({
    mutationFn: async (motivo: string) => {
      const cid = r.customerId || r.entityId;
      await apiRequest("POST", "/api/customers/bulk-inactivate", { ids: [cid], motivo });
      return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, {
        status: "efetuadas",
        note: (motivo ? motivo + " • " : "") + "Cliente inativado via Inbox.",
      });
    },
    onSuccess: () => {
      toast({ title: "Cliente inativado", description: "Saiu dos Clientes Ativos e a solicitação foi fechada." });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/active-customers"] });
    },
    onError: (e: any) => toast({ title: "Erro ao inativar", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 💬 Réplica do admin ao vendedor (report): registra a mensagem na conversa e, em seguida,
  // FECHA o report (status "lido") — ao acionar "Réplica" o card SAI de pendentes. O vendedor
  // continua recebendo a resposta no card do atendimento.
  const replyMut = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/change-requests/${r.id}/reply`, {
        text: note.trim(),
        attachments: anexos.length ? anexos.map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl })) : undefined,
      });
      return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
    },
    onSuccess: () => {
      toast({ title: "Réplica enviada", description: "O vendedor recebe a resposta e o card saiu de pendentes." });
      setNote("");
      setAnexos([]);
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro ao enviar réplica", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 🚫 Inativar Cliente (no card de report): mesma ação/regras/impactos do "Inativar" do Integra
  // (POST /api/customers/bulk-inactivate, com auditoria) e, em seguida, fecha o report (status "lido").
  const inativarReportMut = useMutation({
    mutationFn: async (motivo: string) => {
      const cid = r.customerId || r.entityId;
      await apiRequest("POST", "/api/customers/bulk-inactivate", { ids: [cid], motivo });
      return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
    },
    onSuccess: () => {
      toast({ title: "Cliente inativado", description: "Saiu dos Clientes Ativos e o report foi para Resolvidas." });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/active-customers"] });
    },
    onError: (e: any) => toast({ title: "Erro ao inativar", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 🎯 Repescagem (decisão do Admin): força o cliente a cair em repescagem EXCEPCIONALMENTE no
  // dia seguinte e, em seguida, FECHA o report (status "lido") — o card vai para Resolvidas.
  // Depois disso o cliente volta a respeitar todas as regras normais de repescagem.
  const forcarRepescagemMut = useMutation({
    mutationFn: async () => {
      const cid = r.customerId || r.entityId;
      const res = await apiRequest("POST", "/api/repescagem/forcar", { customerId: cid, reportId: r.id });
      await apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
      return res;
    },
    onSuccess: (res: any) => {
      toast({ title: "Enviado para a repescagem", description: `${textoRepescagemForcada(res)} O report foi para Resolvidas.` });
      queryClient.invalidateQueries({ queryKey: ["/api/repescagem/assignments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro ao enviar para repescagem", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 🕒 Quarentena: atualiza a "Data de Início do Fornecimento" (serviceStartDate) do cliente —
  // mesmo caminho do formulário "Editar Dados do Cliente" (PATCH /api/customers/:id, regenera agenda) —
  // e fecha o report (status "lido").
  const [quarentenaOpen, setQuarentenaOpen] = useState(false);
  const [quarentenaDate, setQuarentenaDate] = useState("");
  const quarentenaMut = useMutation({
    mutationFn: async () => {
      const cid = r.customerId || r.entityId;
      await apiRequest("PATCH", `/api/customers/${cid}`, { serviceStartDate: quarentenaDate });
      return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
    },
    onSuccess: () => {
      toast({ title: "Quarentena aplicada", description: "Data de Início do Fornecimento atualizada e report enviado para Resolvidas." });
      setQuarentenaOpen(false); setQuarentenaDate("");
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customers"] });
    },
    onError: (e: any) => toast({ title: "Erro ao aplicar quarentena", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 📲 Envio Whatsapp (card de report): o servidor recorta o report (cliente, motivo, observação
  // do vendedor, quem/quando) e manda pelo WhatsApp da Honest para o número de
  // "DÉBITOS - Inbox de Informações" (+55 62 9451-1997; ajustável em system_settings
  // 'inbox_whatsapp_destino'). A observação digitada no card vai junto como "Obs. do admin".
  // Não muda o status do report — fica registrado na conversa do card.
  const whatsappMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/whatsapp`, { extra: note.trim() || undefined }),
    onSuccess: (data: any) => {
      toast({ title: "Enviado por WhatsApp", description: `Recorte do report enviado para +${data?.destino || "55 62 9451-1997"}.` });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
    },
    onError: (e: any) => toast({ title: "Erro no envio por WhatsApp", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 💰 Previsão de pagamento: a data em que o cliente prometeu pagar. Ao chegar o dia, o sistema
  // lança uma pendência na Rota do Dia do vendedor (trava o Fechar Rota) e, se ele for externo,
  // manda um WhatsApp no celular dele para fazer a cobrança.
  // 🤖 Card aberto pelo SISTEMA (cadastro incompleto etc.): não tem vendedor. A Réplica abre um
  // box com a lista de vendedores + a escolha de rezonear ou manter o cadastro como está; ao
  // enviar, a mensagem cai na Rota do Dia do vendedor escolhido como uma réplica normal.
  // 23/set: a maioria dos cards do Sistema JÁ vem com um vendedor (o do cadastro) — exigir
  // sellerId vazio deixava o botão sem abrir o seletor, parecendo travado. Basta a origem ser
  // o Sistema; o vendedor atual, quando existe, vem pré-selecionado no box.
  const doSistema = /sistema/i.test(String(r.requestedByName || r.sellerName || ""));
  const [destOpen, setDestOpen] = useState(false);
  const [destSeller, setDestSeller] = useState(String(r.sellerId || ""));
  const [destRezonear, setDestRezonear] = useState<"manter" | "rezonear">("manter");
  const { data: vendedores = [] } = useQuery<any[]>({
    queryKey: ["/api/sellers/active"],
    enabled: doSistema && destOpen,
    staleTime: 300_000,
  });
  const atribuirMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/atribuir-vendedor`, {
      sellerId: destSeller,
      sellerName: (vendedores.find((v: any) => String(v.id) === destSeller) || {}).name,
      texto: note.trim(),
      rezonear: destRezonear === "rezonear",
    }),
    onSuccess: (d: any) => {
      toast({
        title: "Enviado ao vendedor",
        description: `A pendência está na Rota do Dia de ${d?.sellerName || "quem você escolheu"}${d?.rezoneado ? " · cliente rezoneado" : ""}.`,
      });
      setDestOpen(false); setDestRezonear("manter"); setNote("");
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customers"] });
    },
    onError: (e: any) => toast({ title: "Não foi possível enviar", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // Mesmo padrão da Quarentena: o botão só ABRE o box; ao confirmar, grava a previsão e fecha o
  // report (status "lido") — o card vai para Resolvidas. O aviso ao vendedor no dia continua
  // valendo: o cron das 07:00 reabre o card quando dispara a cobrança.
  const [previsaoOpen, setPrevisaoOpen] = useState(false);
  const [previsao, setPrevisao] = useState<string>("");
  const previsaoMut = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/change-requests/${r.id}/previsao-pagamento`, { data: previsao });
      return apiRequest("POST", `/api/change-requests/${r.id}/resolve`, { status: "lido" });
    },
    onSuccess: () => {
      toast({ title: "Cobrança agendada", description: "No dia, o vendedor é avisado (WhatsApp se for externo). O report foi para Resolvidas." });
      setPrevisaoOpen(false); setPrevisao("");
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro ao agendar cobrança", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  const busy = resolveMut.isPending || inativarMut.isPending || inativarReportMut.isPending || quarentenaMut.isPending || whatsappMut.isPending || forcarRepescagemMut.isPending;
  // 🗂️ Report do vendedor (não-venda, justificativa, atendimento virtual, desfecho de lead):
  // aparece no Inbox como item pendente; o admin só precisa "Marcar como lido".
  const isReport = r?.kind === "report";
  const rd = r?.details || {};
  if (isReport && rd.reportKind === "alteracoes_cadastro") return <CardAlteracoesCadastro r={r} />;
  if (isReport && rd.reportKind === "repescagem_nao_atendida") return <CardRepescagemNaoAtendida r={r} />;
  if (isReport && rd.reportKind === "repescagem_atendida") return <CardRepescagemAtendida r={r} />;
  if (isReport && rd.reportKind === "repescagem_captura") return <CardRepescagemCaptura r={r} />;

  return (
    <Card className="p-4 space-y-3">
      {MotivoModal}
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold flex items-center gap-1.5">
            {onToggleSelect && (
              <input
                type="checkbox"
                checked={!!selected}
                onChange={() => onToggleSelect(r.id)}
                className="h-4 w-4 shrink-0 accent-indigo-600 cursor-pointer"
                title="Selecionar para limpar em lote"
                data-testid={`cr-select-${r.id}`}
              />
            )}
            {r.entityType === "customer" ? (
              <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => onAbrirAcoes?.(r.customerId || r.entityId, r.entityName || r.entityId)} data-testid="btn-acoes-cliente">{r.entityName || r.entityId}</button>
            ) : r.entityType === "lead" ? (
              <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => onAbrirHistoricoLead?.(r.entityId, r.entityName || r.entityId)} data-testid="btn-hist-lead">{r.entityName || r.entityId}</button>
            ) : (
              <span>{r.entityName || r.entityId}</span>
            )}
            {r.entityType === "customer" && <QuarentenaTag customerId={r.customerId || r.entityId} />}
            {/* 🟢🟡🔴 Efetividade em vendas por ciclo — as mesmas bolinhas da Rota do Dia (26/out/2026) */}
            {r.entityType === "customer" && <SalesCycleDotsCliente customerId={r.customerId || r.entityId} />}
            {/* 💻 Só aparece para cliente de atendimento virtual (26/out/2026) */}
            {r.virtual && <span className="text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 rounded px-1.5 py-0.5" data-testid={`cr-virtual-${r.id}`}>{(r as any).cicloPresencial ? "Virtual – Ciclo presencial" : "Virtual"}</span>}
            <CopyBtn text={r.entityName || r.entityId} />
          </div>
          <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
            <Badge variant="outline" className="text-[10px]">{ENTITY_LABEL[r.entityType] || r.entityType}</Badge>
            {r.isRepescagem && !r.captura?.repescagem && <Badge variant="outline" className="text-[10px] bg-rose-50 text-rose-700 border-rose-300">Repescagem</Badge>}
            {isReport && <Badge variant="outline" className="text-[10px] bg-indigo-50 text-indigo-700 border-indigo-300" title="Tipo e origem do report">Report · {rd.reportLabel || "Registro"}{origemDoReport(rd) ? ` · ${origemDoReport(rd)}` : ""}</Badge>}
            <SeloCaptura r={r} />
            {/* 🔁 Voltou ao Inbox porque o vendedor respondeu à réplica do admin */}
            {isReport && Array.isArray(r.messages) && r.messages.length > 0 && r.messages[r.messages.length - 1]?.role === "seller" && r.messages[r.messages.length - 1]?.kind === "reply" && (
              <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-300"><Reply className="h-3 w-3 mr-1" /> Tréplica do vendedor</Badge>
            )}
            <span className="flex items-center gap-1"><UserIcon className="h-3 w-3" /> {r.sellerName || r.requestedByName || "—"}</span>
            <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {fmtDate(r.createdAt)}</span>
          </div>
          <LinhaCadastro r={r} />
          <CabecalhoRota r={r} />
        </div>
      </div>

      {isReport ? (
        <div className="rounded-md bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900 p-2.5 text-sm space-y-1.5">
          {rd.motivo && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Motivo</div>
              <div>{rd.motivo}</div>
            </div>
          )}
          <DebitoVencido r={r} />
          {rd.texto && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Observação do vendedor</div>
              <div className="whitespace-pre-wrap break-words">{rd.texto}</div>
            </div>
          )}
          <FotoCheckin r={r} tamanho="max-h-48" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {(r.types || []).map((t: string) => (
              <Badge key={t} variant="secondary" className="text-[11px]">{TYPE_LABEL[t] || t}</Badge>
            ))}
          </div>
          <Detalhes details={r.details} />
        </>
      )}

      {Array.isArray(r.messages) && r.messages.length > 0 && (
        <div className="pt-1 border-t">
          <div className="text-[11px] font-semibold text-muted-foreground mb-1">Conversa</div>
          <MessageThread messages={r.messages} />
        </div>
      )}

      <div className="space-y-1">
        <Textarea placeholder={isReport ? "Escreva uma réplica ao vendedor (ou observação ao marcar como lido)… Pode colar imagens (Ctrl+V)." : "Observação (opcional) — ex.: o que foi feito ou por que foi rejeitado… Pode colar imagens (Ctrl+V)."} value={note} onChange={(e) => setNote(e.target.value)} rows={2}
          onPaste={(e) => {
            // 📎 14/dez/2026 — colar imagem vale em qualquer card (report ou solicitação).
            const fs = arquivosDoColar(e);
            if (!fs.length) return;
            if (!e.clipboardData.getData("text/plain")) e.preventDefault();
            adicionarAnexos(fs);
          }} />
        <div className="flex flex-wrap items-center gap-2">
          <VoiceDictateButton onText={(t) => setNote((p) => (p ? p.trim() + " " : "") + t)} testId="cr-admin-obs-audio" />
          <AnexosPicker value={anexos} onAdd={adicionarAnexos} onRemove={(i) => setAnexos((p) => p.filter((_, j) => j !== i))}
            disabled={replyMut.isPending || preparandoAnexo} testId={`cr-anexar-${r.id}`} />
          {preparandoAnexo && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {isReport ? (<>
          <Button size="sm" variant="outline" className="border-indigo-300 text-indigo-700 hover:bg-indigo-50" disabled={busy || replyMut.isPending || preparandoAnexo || !temResposta} onClick={() => replyMut.mutate()}>
            {replyMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Reply className="h-4 w-4 mr-1" /> Réplica</>}
          </Button>
          <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700" disabled={busy} onClick={() => resolveMut.mutate("lido")}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Marcar como lido</>}
          </Button>
          <Button size="sm" variant="outline" className="border-green-500 text-green-700 hover:bg-green-50" disabled={busy}
            title="Envia o recorte deste report para DÉBITOS - Inbox de Informações (+55 62 9451-1997)"
            data-testid={`cr-whatsapp-${r.id}`}
            onClick={() => whatsappMut.mutate()}>
            {whatsappMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><MessageCircle className="h-4 w-4 mr-1" /> Envio Whatsapp</>}
          </Button>
          <EnviarParaAgenda r={r} />
          {r.entityType === "customer" && (<>
            <Button size="sm" variant="outline" className="border-blue-400 text-blue-700 hover:bg-blue-50" disabled={busy}
              title="Envia este cliente para a repescagem agora (hoje) e no próximo dia útil (decisão do Admin). Depois ele volta a respeitar as regras normais."
              data-testid={`cr-repescagem-${r.id}`}
              onClick={() => { if (window.confirm(`Enviar ${r.entityName || "este cliente"} para a repescagem?\n\nEle entra na repescagem AGORA (hoje) e também no próximo dia útil, por decisão do Admin. Depois volta a respeitar as regras normais.`)) forcarRepescagemMut.mutate(); }}>
              {forcarRepescagemMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Target className="h-4 w-4 mr-1" /> Repescagem</>}
            </Button>
            <TirarDaRepescagem r={r} />
            <Button size="sm" variant="outline" className="border-red-400 text-red-700 hover:bg-red-50" disabled={busy}
              onClick={async () => { const m = await pedirMotivo({ titulo: `Inativar ${r.entityName || "cliente"}`, descricao: "Ele sai dos Clientes Ativos e o report vai para Resolvidas. Informe/confirme o motivo (mín. 5 caracteres) — aparece na coluna Motivo.", valorInicial: motivoInativacaoDe(note, r.details) }); if (m) inativarReportMut.mutate(m); }}>
              {inativarReportMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><XCircle className="h-4 w-4 mr-1" /> Inativar Cliente</>}
            </Button>
            <Button size="sm" variant="outline" className="border-amber-400 text-amber-700 hover:bg-amber-50" disabled={busy} onClick={() => setQuarentenaOpen((o) => !o)}>
              <Clock className="h-4 w-4 mr-1" /> Quarentena
            </Button>
            <Button size="sm" variant="outline" className="border-amber-500 text-amber-800 hover:bg-amber-50" disabled={busy}
              title="Registra a data em que o cliente prometeu pagar: no dia, o vendedor é avisado para cobrar"
              data-testid={`cr-previsao-abrir-${r.id}`}
              onClick={() => setPrevisaoOpen((o) => !o)}>
              <CalendarClock className="h-4 w-4 mr-1" /> Agendar cobrança
            </Button>
          </>)}
        </>) : (<>
        <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={busy} onClick={() => resolveMut.mutate("efetuadas")}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4 mr-1" /> Efetuadas</>}
        </Button>
        <Button size="sm" variant="outline" className="border-indigo-300 text-indigo-700 hover:bg-indigo-50"
          disabled={busy || replyMut.isPending || preparandoAnexo || (!doSistema && !temResposta)}
          title={doSistema ? "Escolher o vendedor que receberá esta pendência na Rota do Dia" : undefined}
          onClick={() => { if (doSistema) setDestOpen((o) => !o); else replyMut.mutate(); }}>
          {replyMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Reply className="h-4 w-4 mr-1" /> Réplica</>}
        </Button>
        <Button size="sm" variant="outline" className="border-green-500 text-green-700 hover:bg-green-50" disabled={busy}
          title="Envia o recorte desta solicitação para DÉBITOS - Inbox de Informações (+55 62 9451-1997)"
          data-testid={`cr-whatsapp-sol-${r.id}`}
          onClick={() => whatsappMut.mutate()}>
          {whatsappMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><MessageCircle className="h-4 w-4 mr-1" /> Envio Whatsapp</>}
        </Button>
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => resolveMut.mutate("rejeitadas")}>
          <XCircle className="h-4 w-4 mr-1" /> Rejeitar
        </Button>
        {r.entityType === "customer" && (
          <Button
            size="sm"
            variant="outline"
            className="border-red-400 text-red-700 hover:bg-red-50"
            disabled={busy}
            onClick={() => {
              pedirMotivo({ titulo: `Inativar ${r.entityName || "cliente"}`, descricao: "Ele sai dos Clientes Ativos e a solicitação é fechada como Efetuada. Informe/confirme o motivo (mín. 5 caracteres) — aparece na coluna Motivo.", valorInicial: motivoInativacaoDe(note, r.details) }).then((m) => { if (m) inativarMut.mutate(m); });
            }}
          >
            {inativarMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><XCircle className="h-4 w-4 mr-1" /> Inativar cliente</>}
          </Button>
        )}
        </>)}
      </div>

      {doSistema && destOpen && (
        <div className="rounded-md bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 p-2.5 space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
            Enviar para a Rota do Dia de qual vendedor?
          </div>
          <select
            value={destSeller}
            onChange={(e) => setDestSeller(e.target.value)}
            className="w-full sm:w-72 border rounded-md px-2 py-1.5 text-sm bg-white dark:bg-transparent"
            data-testid={`cr-dest-seller-${r.id}`}
          >
            <option value="">Escolha o vendedor…</option>
            {r.sellerId && !vendedores.some((v: any) => String(v.id) === String(r.sellerId)) && (
              <option value={String(r.sellerId)}>{r.sellerName || "Vendedor atual do cadastro"} (atual)</option>
            )}
            {vendedores.map((v: any) => (
              <option key={v.id} value={v.id}>{v.name}{v.role === "telemarketing" ? " (telemarketing)" : ""}</option>
            ))}
          </select>
          {r.entityType === "customer" && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-muted-foreground">O cadastro deve ser rezoneado para esse vendedor?</div>
              <div className="flex flex-wrap gap-3 text-sm">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" name={`rez-${r.id}`} checked={destRezonear === "manter"} onChange={() => setDestRezonear("manter")} className="accent-indigo-600" />
                  Manter como está
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" name={`rez-${r.id}`} checked={destRezonear === "rezonear"} onChange={() => setDestRezonear("rezonear")} className="accent-indigo-600" data-testid={`cr-dest-rezonear-${r.id}`} />
                  Rezonear (troca o vendedor do cadastro)
                </label>
              </div>
            </div>
          )}
          <div className="text-[11px] text-muted-foreground">
            A mensagem enviada é a que está escrita na caixa de texto acima.
            {!note.trim() && <span className="text-rose-600 dark:text-rose-400"> Escreva a mensagem para habilitar o envio.</span>}
            {r.sellerName && <> Vendedor atual do cadastro: <b>{r.sellerName}</b>.</>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700"
              disabled={!destSeller || !note.trim() || atribuirMut.isPending}
              onClick={() => atribuirMut.mutate()} data-testid={`cr-dest-enviar-${r.id}`}>
              {atribuirMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Reply className="h-4 w-4 mr-1" /> Enviar ao vendedor</>}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setDestOpen(false); setDestSeller(String(r.sellerId || "")); setDestRezonear("manter"); }}>Cancelar</Button>
          </div>
        </div>
      )}

      {isReport && previsaoOpen && r.entityType === "customer" && (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-2.5">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300 mb-1">Previsão de pagamento</div>
            <input type="date" value={previsao} onChange={(e) => setPrevisao(e.target.value)} className="border rounded-md px-2 py-1 text-sm bg-white dark:bg-transparent" data-testid={`cr-previsao-date-${r.id}`} />
            <div className="text-[10px] text-muted-foreground mt-1">Data que o cliente prometeu pagar. Às 7h do dia, o vendedor recebe a pendência na Rota do Dia (e WhatsApp, se for externo).</div>
          </div>
          <Button size="sm" className="bg-amber-600 hover:bg-amber-700" disabled={!previsao || previsaoMut.isPending} onClick={() => previsaoMut.mutate()} data-testid={`cr-previsao-save-${r.id}`}>
            {previsaoMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CalendarClock className="h-4 w-4 mr-1" /> Agendar cobrança</>}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setPrevisaoOpen(false); setPrevisao(""); }}>Cancelar</Button>
          {rd?.previsaoPagamento && (
            <div className="basis-full text-[11px] text-amber-800 dark:text-amber-300">
              Já agendado para <b>{fmtDiaBR(rd.previsaoPagamento)}</b>{rd.previsaoAvisadaEm ? " · vendedor já avisado" : ""}. Confirmar de novo substitui a data.
            </div>
          )}
        </div>
      )}

      {isReport && quarentenaOpen && r.entityType === "customer" && (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-2.5">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300 mb-1">Data de Início do Fornecimento</div>
            <input type="date" value={quarentenaDate} onChange={(e) => setQuarentenaDate(e.target.value)} className="border rounded-md px-2 py-1 text-sm bg-white dark:bg-transparent" data-testid="cr-quarentena-date" />
            <div className="text-[10px] text-muted-foreground mt-1">Data a partir da qual as visitas/fornecimento serão iniciados.</div>
          </div>
          <Button size="sm" className="bg-amber-600 hover:bg-amber-700" disabled={!quarentenaDate || quarentenaMut.isPending} onClick={() => quarentenaMut.mutate()}>
            {quarentenaMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Clock className="h-4 w-4 mr-1" /> Aplicar quarentena</>}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setQuarentenaOpen(false); setQuarentenaDate(""); }}>Cancelar</Button>
        </div>
      )}
    </Card>
  );
}

function ResolvedCard({ r, onAbrirAcoes, onAbrirHistoricoLead }: { r: any; onAbrirAcoes?: (id: string, name: string) => void; onAbrirHistoricoLead?: (id: string, name: string) => void }) {
  const { toast } = useToast();
  const m = RESULT_META[r.status];
  const isReport = r?.kind === "report";
  const rd = r?.details || {};
  // 📲 Envio Whatsapp também no report já resolvido (mesma rota do card pendente).
  const whatsappMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/whatsapp`, {}),
    onSuccess: (data: any) => {
      toast({ title: "Enviado por WhatsApp", description: `Recorte do report enviado para +${data?.destino || "55 62 9451-1997"}.` });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
    },
    onError: (e: any) => toast({ title: "Erro no envio por WhatsApp", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // 🎯 Repescagem (decisão do Admin) — também disponível no report já resolvido.
  const forcarRepescagemMut = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/repescagem/forcar", { customerId: r.customerId || r.entityId, reportId: r.id }),
    onSuccess: (res: any) => {
      toast({ title: "Enviado para a repescagem", description: textoRepescagemForcada(res) });
      queryClient.invalidateQueries({ queryKey: ["/api/repescagem/assignments"] });
    },
    onError: (e: any) => toast({ title: "Erro ao enviar para repescagem", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });
  // ↩️ Voltar para Pendentes (05/nov/2026): desfaz um "Marcar como lido"/resolução feita por engano.
  const reabrirMut = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/change-requests/${r.id}/reabrir`, {}),
    onSuccess: () => {
      toast({ title: "Report de volta em Pendentes", description: "Ele saiu de Resolvidas e voltou para a caixa de pendentes." });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Não foi possível reabrir", description: String(e?.message || "Tente novamente.").replace(/^\d{3}:\s*/, ""), variant: "destructive" }),
  });
  if (isReport && rd.reportKind === "alteracoes_cadastro") return <CardAlteracoesCadastro r={r} resolved />;
  if (isReport && rd.reportKind === "repescagem_nao_atendida") return <CardRepescagemNaoAtendida r={r} resolved />;
  if (isReport && rd.reportKind === "repescagem_atendida") return <CardRepescagemAtendida r={r} resolved />;
  if (isReport && rd.reportKind === "repescagem_captura") return <CardRepescagemCaptura r={r} resolved />;
  return (
    <Card className="p-4 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold flex items-center gap-1.5">
            {r.entityType === "customer" ? (
              <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => onAbrirAcoes?.(r.customerId || r.entityId, r.entityName || r.entityId)} data-testid="btn-acoes-cliente">{r.entityName || r.entityId}</button>
            ) : r.entityType === "lead" ? (
              <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => onAbrirHistoricoLead?.(r.entityId, r.entityName || r.entityId)} data-testid="btn-hist-lead">{r.entityName || r.entityId}</button>
            ) : (
              <span>{r.entityName || r.entityId}</span>
            )}
            {r.entityType === "customer" && <QuarentenaTag customerId={r.customerId || r.entityId} />}
            {/* 🟢🟡🔴 Efetividade em vendas por ciclo — as mesmas bolinhas da Rota do Dia (26/out/2026) */}
            {r.entityType === "customer" && <SalesCycleDotsCliente customerId={r.customerId || r.entityId} />}
            {/* 💻 Só aparece para cliente de atendimento virtual (26/out/2026) */}
            {r.virtual && <span className="text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 rounded px-1.5 py-0.5" data-testid={`cr-virtual-${r.id}`}>{(r as any).cicloPresencial ? "Virtual – Ciclo presencial" : "Virtual"}</span>}
            <CopyBtn text={r.entityName || r.entityId} />
          </div>
          <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
            <Badge variant="outline" className="text-[10px]">{ENTITY_LABEL[r.entityType] || r.entityType}</Badge>
            {r.isRepescagem && !r.captura?.repescagem && <Badge variant="outline" className="text-[10px] bg-rose-50 text-rose-700 border-rose-300">Repescagem</Badge>}
            {isReport && <Badge variant="outline" className="text-[10px] bg-indigo-50 text-indigo-700 border-indigo-300" title="Tipo e origem do report">Report · {rd.reportLabel || "Registro"}{origemDoReport(rd) ? ` · ${origemDoReport(rd)}` : ""}</Badge>}
            <SeloCaptura r={r} />
            <span className="flex items-center gap-1"><UserIcon className="h-3 w-3" /> {r.sellerName || r.requestedByName || "—"}</span>
            <span>{fmtDate(r.createdAt)}</span>
          </div>
          <LinhaCadastro r={r} />
          <CabecalhoRota r={r} />
          {rd?.previsaoPagamento && (
            <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5 flex items-center gap-1">
              <CalendarClock className="h-3 w-3" /> Previsão de pagamento: <b>{fmtDiaBR(rd.previsaoPagamento)}</b>
              {rd.previsaoAvisadaEm ? " · vendedor avisado" : ""}
            </div>
          )}
        </div>
        {m && <Badge variant="outline" className={m.cls}>{m.label}</Badge>}
      </div>
      {isReport ? (
        <div className="rounded-md bg-muted/50 border p-2.5 text-sm space-y-1">
          {rd.motivo && <div><span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Motivo: </span>{rd.motivo}</div>}
          <DebitoVencido r={r} />
          {rd.texto && <div className="whitespace-pre-wrap break-words">{rd.texto}</div>}
          <FotoCheckin r={r} tamanho="max-h-32" />
        </div>
      ) : (<>
      <div className="flex flex-wrap gap-1">
        {(r.types || []).map((t: string) => <Badge key={t} variant="secondary" className="text-[11px]">{TYPE_LABEL[t] || t}</Badge>)}
      </div>
      <Detalhes details={r.details} />
      </>)}
      {Array.isArray(r.messages) && r.messages.length > 0 && (
        <div className="pt-1 border-t">
          <div className="text-[11px] font-semibold text-muted-foreground mb-1">Conversa</div>
          <MessageThread messages={r.messages} />
        </div>
      )}
      {(!Array.isArray(r.messages) || r.messages.length === 0) && r.resolutionNote && (
        <div className="text-xs">Obs.: {r.resolutionNote}</div>
      )}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs text-muted-foreground">Resolvido por {r.resolvedByName || "—"} • {fmtDate(r.resolvedAt)}</div>
        {isReport && (
          <div className="flex items-center gap-2 flex-wrap">
            {r.entityType === "customer" && (
              <Button size="sm" variant="outline" className="border-blue-400 text-blue-700 hover:bg-blue-50 h-7 text-xs" disabled={forcarRepescagemMut.isPending}
                title="Envia este cliente para a repescagem agora (hoje) e no próximo dia útil (decisão do Admin). Depois ele volta a respeitar as regras normais."
                data-testid={`cr-repescagem-resolved-${r.id}`}
                onClick={() => { if (window.confirm(`Enviar ${r.entityName || "este cliente"} para a repescagem?\n\nEle entra na repescagem AGORA (hoje) e também no próximo dia útil, por decisão do Admin. Depois volta a respeitar as regras normais.`)) forcarRepescagemMut.mutate(); }}>
                {forcarRepescagemMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Target className="h-3.5 w-3.5 mr-1" /> Repescagem</>}
              </Button>
            )}
            <TirarDaRepescagem r={r} compacto />
            <Button size="sm" variant="outline" className="border-green-500 text-green-700 hover:bg-green-50 h-7 text-xs" disabled={whatsappMut.isPending}
              title="Envia o recorte deste report para DÉBITOS - Inbox de Informações (+55 62 9451-1997)"
              data-testid={`cr-whatsapp-resolved-${r.id}`}
              onClick={() => whatsappMut.mutate()}>
              {whatsappMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><MessageCircle className="h-3.5 w-3.5 mr-1" /> Envio Whatsapp</>}
            </Button>
            <EnviarParaAgenda r={r} compacto />
            <Button size="sm" variant="outline" className="border-indigo-300 text-indigo-700 hover:bg-indigo-50 h-7 text-xs" disabled={reabrirMut.isPending}
              title="Devolve este report para Pendentes (use quando ele foi resolvido por engano)"
              data-testid={`cr-reabrir-${r.id}`}
              onClick={() => { if (window.confirm("Voltar este report para Pendentes?")) reabrirMut.mutate(); }}>
              {reabrirMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Undo2 className="h-3.5 w-3.5 mr-1" /> Voltar para pendentes</>}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

// Card de SUGESTÃO DE MIGRAÇÃO DE CARTEIRA (repescagem) — decidido aqui no Inbox do admin.
function CarteiraSugestaoCard({ s }: { s: any }) {
  const { toast } = useToast();
  const decidir = useMutation({
    mutationFn: async (acao: "aprovar" | "rejeitar") => apiRequest("POST", `/api/repescagem/carteira-sugestoes/${s.id}/decidir`, { acao }),
    onSuccess: (_d, acao) => {
      queryClient.invalidateQueries({ queryKey: ["/api/repescagem/carteira-sugestoes"] });
      toast({ title: acao === "aprovar" ? "Carteira migrada" : "Sugestão rejeitada", description: acao === "aprovar" ? "O cliente foi movido para o novo vendedor." : "Nenhuma alteração foi feita." });
    },
    onError: (e: any) => toast({ title: "Erro", description: e?.message || "Falha ao decidir", variant: "destructive" }),
  });
  return (
    <Card className="p-3 border-amber-300">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge className="bg-amber-500 text-[11px]">Migração de carteira</Badge>
            <span className="text-sm font-semibold truncate">{s.customer_name || s.customer_id}</span>
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">Repescagem: 2º pedido implantado pelo mesmo vendedor · {s.from_name || s.from_seller_id || "—"} → <span className="font-semibold text-gray-700">{s.to_name || s.to_seller_id}</span></div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 h-8" disabled={decidir.isPending} onClick={() => decidir.mutate("aprovar")}><CheckCircle2 className="h-3.5 w-3.5 mr-1" />Aprovar</Button>
          <Button size="sm" variant="outline" className="h-8" disabled={decidir.isPending} onClick={() => decidir.mutate("rejeitar")}><XCircle className="h-3.5 w-3.5 mr-1" />Rejeitar</Button>
        </div>
      </div>
    </Card>
  );
}

export default function SolicitacoesAlteracao() {
  const { inativo: vendInativo } = useVendedoresStatus(); // dez/2026: vendedor inativo fora dos picklists
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [acaoCliente, setAcaoCliente] = useState<{ id: string; name: string } | null>(null);
  const [histLead, setHistLead] = useState<{ id: string; name: string } | null>(null);

  const { data: pendingData, isLoading: loadingP } = useQuery<any>({
    queryKey: ["/api/change-requests", "pending"],
    queryFn: async () => apiRequest("GET", "/api/change-requests?status=pending"),
    enabled: isAdmin,
    refetchInterval: 60_000,
  });
  const { data: resolvedData, isLoading: loadingR } = useQuery<any>({
    queryKey: ["/api/change-requests", "resolved"],
    queryFn: async () => apiRequest("GET", "/api/change-requests?status=resolved"),
    enabled: isAdmin,
  });
  // Sugestões de migração de carteira (repescagem) — entram no mesmo Inbox.
  const { data: sugData } = useQuery<any>({
    queryKey: ["/api/repescagem/carteira-sugestoes"],
    queryFn: async () => apiRequest("GET", "/api/repescagem/carteira-sugestoes"),
    enabled: isAdmin,
    refetchInterval: 60_000,
  });

  // Busca por cliente (aplica a Pendentes e Resolvidas).
  const [busca, setBusca] = useState("");
  // Filtro por vendedor (quem solicitou; aplica a Pendentes e Resolvidas).
  const [filtroVendedor, setFiltroVendedor] = useState("");
  // 09/out/2026 — Filtro por HORIZONTE DE DATAS (de / até), pela data de abertura do card.
  // Substituiu o filtro por motivo, que virou uma lista comprida demais para ser útil.
  // Os dois campos são independentes: só "de" = daquele dia em diante; só "até" = até aquele
  // dia. As datas são comparadas no fuso de Brasília, igual ao que o card mostra.
  const [dataDe, setDataDe] = useState("");
  const [dataAte, setDataAte] = useState("");
  // 30/out/2026 — Filtro pelo TIPO da solicitação de alteração (Periodicidade, Dia de Rota,
  // Área de vendas…). "report" mostra só os reports; um tipo mostra só as solicitações que o têm.
  // Múltipla escolha (30/out/2026): vale o card que bater com QUALQUER um dos marcados.
  const [filtroTipos, setFiltroTipos] = useState<string[]>([]);
  // 🏢 27/nov/2026 — Filtro PF/PJ (pelo documento do cadastro do cliente; lead não tem).
  const [filtroPessoa, setFiltroPessoa] = useState<"" | "PF" | "PJ">("");
  const filtroTipo = filtroTipos.length > 0;

  // ✅ Seleção em lote + "Limpar caixa de pendentes": marca solicitações e as resolve
  // (status "lido") de uma vez — elas saem de Pendentes e vão para Resolvidas.
  const { toast } = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const bulkClear = useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(ids.map((id) => apiRequest("POST", `/api/change-requests/${id}/resolve`, { status: "lido" })));
      const ok = results.filter((r) => r.status === "fulfilled").length;
      return { ok, fail: results.length - ok };
    },
    onSuccess: ({ ok, fail }: any) => {
      toast({ title: "Caixa de pendentes limpa", description: `${ok} solicitação(ões) enviada(s) para Resolvidas${fail ? ` · ${fail} falharam` : ""}.` });
      setSelected(new Set());
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/change-requests/states"] });
    },
    onError: (e: any) => toast({ title: "Erro ao limpar", description: e?.message || "Tente novamente.", variant: "destructive" }),
  });

  if (!isAdmin) {
    return <div className="p-6 text-sm text-muted-foreground">Acesso restrito aos administradores.</div>;
  }

  const pending: any[] = pendingData?.requests || [];
  const resolved: any[] = resolvedData?.requests || [];
  const sugestoes: any[] = sugData?.sugestoes || [];
  const totalPend = pending.length + sugestoes.length;

  // Lista de vendedores para o filtro: quem abriu a solicitação (requestedByName)
  // + origem/destino das sugestões de migração de carteira. Ordenada em pt-BR.
  const vendedoresSet = new Set<string>();
  for (const r of [...pending, ...resolved]) { if (r.requestedByName) vendedoresSet.add(r.requestedByName); }
  for (const s of sugestoes) { if (s.from_name) vendedoresSet.add(s.from_name); if (s.to_name) vendedoresSet.add(s.to_name); }
  const vendedores = Array.from(vendedoresSet).filter((v) => !vendInativo(v)).sort((a, b) => a.localeCompare(b, "pt-BR"));

  // Dia (AAAA-MM-DD) no fuso de Brasília — mesma data que aparece no card.
  const diaBRT = (iso: any) => {
    if (!iso) return "";
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(iso)); } catch { return ""; }
  };
  const dentroDoPeriodo = (iso: any) => {
    if (!dataDe && !dataAte) return true;
    const d = diaBRT(iso);
    if (!d) return false; // sem data não entra em um recorte por data
    if (dataDe && d < dataDe) return false;
    if (dataAte && d > dataAte) return false;
    return true;
  };

  // Filtro de busca por nome do cliente (case-insensitive) + filtro por vendedor.
  const q = busca.trim().toLowerCase();
  const matchNome = (nome) => !q || String(nome || "").toLowerCase().includes(q);
  const matchVend = (nome?: string) => !filtroVendedor || String(nome || "") === filtroVendedor;
  const matchVendSug = (s: any) => !filtroVendedor || s.from_name === filtroVendedor || s.to_name === filtroVendedor;
  const ehReport = (r: any) => r?.kind === "report";
  const matchTipo = (r: any) => {
    if (filtroTipos.length === 0) return true;
    if (ehReport(r)) return filtroTipos.includes("report");
    return Array.isArray(r?.types) && r.types.some((t: string) => filtroTipos.includes(t));
  };
  const matchPessoa = (r: any) => !filtroPessoa || r?.pessoa === filtroPessoa;
  const baseOk = (r: any) => matchNome(r.entityName || r.entityId) && matchVend(r.requestedByName) && dentroDoPeriodo(r.createdAt) && matchPessoa(r);
  const pendingF = pending.filter((r) => baseOk(r) && matchTipo(r));
  const resolvedF = resolved.filter((r) => baseOk(r) && matchTipo(r));
  // Sugestões de carteira não têm tipo de solicitação: somem quando há um tipo escolhido.
  const sugestoesF = (filtroTipo || filtroPessoa) ? [] : sugestoes.filter((s) => matchNome(s.customer_name || s.customer_id) && matchVendSug(s) && dentroDoPeriodo(s.created_at || s.createdAt));

  // Seleção em lote (escopada à lista de pendentes já filtrada).
  const selectedIds = pendingF.filter((r) => selected.has(r.id)).map((r) => r.id);
  const allSelected = pendingF.length > 0 && selectedIds.length === pendingF.length;
  const toggleSelect = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleSelectAll = () => setSelected(() => (allSelected ? new Set<string>() : new Set(pendingF.map((r) => r.id))));
  // Aba controlada: o painel congelado precisa saber qual aba está aberta para mostrar (ou não)
  // a barra de seleção em lote, que agora vive fora do TabsContent.
  const [tab, setTab] = useState("pendentes");
  // Contagem por tipo na aba aberta (já respeitando busca, vendedor e datas).
  const contagemTipo = (() => {
    const lista = (tab === "pendentes" ? pending : resolved).filter(baseOk);
    const c: Record<string, number> = { report: 0 };
    for (const r of lista) {
      if (ehReport(r)) { c.report++; continue; }
      for (const t of (Array.isArray(r.types) ? r.types : [])) c[t] = (c[t] || 0) + 1;
    }
    return c;
  })();
  const limparCaixa = () => {
    if (selectedIds.length === 0) return;
    if (window.confirm(`Limpar ${selectedIds.length} solicitação(ões) da caixa de pendentes? Elas vão para Resolvidas (marcadas como lidas).`)) bulkClear.mutate(selectedIds);
  };

  return (
    // 🧊 25/set/2026 — Painel CONGELADO na rolagem: título + contador, busca, filtro de
    // vendedor, abas e a barra de seleção em lote ficam fixos no topo (sticky) enquanto só a
    // lista de cards rola. Para isso a barra "Selecionar tudo / Limpar caixa" saiu de dentro do
    // TabsContent e subiu para o painel — por isso a aba virou estado controlado (`tab`).
    // 22/out/2026 — No PC o Inbox ocupa bem mais da tela (até ~1150px); no celular segue
    // com a largura de leitura (max-w-3xl), que é a mesma de antes.
    <div className="px-4 md:px-6 pb-6 max-w-3xl lg:max-w-6xl mx-auto">
    <Tabs value={tab} onValueChange={setTab}>
      <div className="sticky top-0 z-30 -mx-4 md:-mx-6 px-4 md:px-6 pt-4 md:pt-6 pb-3 space-y-3 bg-background/95 supports-[backdrop-filter]:backdrop-blur border-b shadow-sm">
      <div className="flex items-center gap-2">
        <Inbox className="h-6 w-6 text-indigo-600" />
        <h1 className="text-xl font-bold">Solicitações de Alteração</h1>
        {totalPend > 0 && <Badge className="bg-indigo-600">{totalPend}</Badge>}
      </div>

      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <Input
          placeholder="Buscar cliente..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="max-w-sm"
          data-testid="input-busca-cliente"
        />
        <select
          value={filtroPessoa}
          onChange={(e) => setFiltroPessoa(e.target.value as any)}
          className="border rounded-lg px-3 py-2 text-sm bg-white max-w-[160px]"
          title="Filtrar por pessoa física (CPF) ou jurídica (CNPJ)"
          data-testid="select-filtro-pessoa"
        >
          <option value="">PF e PJ</option>
          <option value="PJ">Só PJ (CNPJ)</option>
          <option value="PF">Só PF (CPF)</option>
        </select>
        <select
          value={filtroVendedor}
          onChange={(e) => setFiltroVendedor(e.target.value)}
          className="border rounded-lg px-3 py-2 text-sm bg-white max-w-[220px]"
          title="Filtrar por vendedor"
          data-testid="select-filtro-vendedor"
        >
          <option value="">Todos os vendedores</option>
          {vendedores.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button"
              className="border rounded-lg px-3 py-2 text-sm bg-white max-w-[240px] flex items-center justify-between gap-2 text-left"
              title="Filtrar pelo tipo de solicitação de alteração (pode marcar vários)"
              data-testid="select-filtro-tipo">
              <span className="truncate">
                {filtroTipos.length === 0 ? "Todos os tipos"
                  : filtroTipos.length === 1 ? (filtroTipos[0] === "report" ? "Reports" : (TYPE_LABEL[filtroTipos[0]] || filtroTipos[0]))
                  : `${filtroTipos.length} tipos`}
              </span>
              <ChevronDown className="h-4 w-4 opacity-60 shrink-0" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-2">
            <div className="max-h-80 overflow-y-auto space-y-0.5">
              {[...Object.keys(TYPE_LABEL), "report"].map((t) => {
                const marcado = filtroTipos.includes(t);
                const rot = t === "report" ? "Reports" : TYPE_LABEL[t];
                return (
                  <label key={t} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm cursor-pointer hover:bg-muted" data-testid={`filtro-tipo-${t}`}>
                    <Checkbox checked={marcado}
                      onCheckedChange={(v) => setFiltroTipos((p) => v ? (p.includes(t) ? p : [...p, t]) : p.filter((x) => x !== t))} />
                    <span className="flex-1">{rot}</span>
                    {contagemTipo[t] ? <span className="text-xs text-muted-foreground">{contagemTipo[t]}</span> : null}
                  </label>
                );
              })}
            </div>
            {filtroTipos.length > 0 && (
              <button type="button" className="mt-1 w-full text-xs text-muted-foreground hover:underline py-1" onClick={() => setFiltroTipos([])}>
                Limpar tipos
              </button>
            )}
          </PopoverContent>
        </Popover>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground shrink-0">De</span>
          <input
            type="date"
            value={dataDe}
            max={dataAte || undefined}
            onChange={(e) => setDataDe(e.target.value)}
            className="border rounded-lg px-2 py-2 text-sm bg-white"
            title="Mostrar a partir desta data (abertura do card)"
            data-testid="input-data-de"
          />
          <span className="text-xs text-muted-foreground shrink-0">até</span>
          <input
            type="date"
            value={dataAte}
            min={dataDe || undefined}
            onChange={(e) => setDataAte(e.target.value)}
            className="border rounded-lg px-2 py-2 text-sm bg-white"
            title="Mostrar até esta data (abertura do card)"
            data-testid="input-data-ate"
          />
        </div>
        {(filtroVendedor || filtroTipo || filtroPessoa || dataDe || dataAte) && (
          <Button variant="ghost" size="sm" className="text-xs text-muted-foreground w-fit" onClick={() => { setFiltroVendedor(""); setFiltroTipos([]); setFiltroPessoa(""); setDataDe(""); setDataAte(""); }}>
            Limpar filtros
          </Button>
        )}
      </div>

        <TabsList>
          <TabsTrigger value="pendentes">Pendentes {totalPend > 0 ? `(${totalPend})` : ""}</TabsTrigger>
          <TabsTrigger value="resolvidas">Resolvidas</TabsTrigger>
        </TabsList>

        {tab === "pendentes" && pendingF.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="gap-1" onClick={toggleSelectAll} data-testid="cr-selecionar-tudo">
              {allSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
              {allSelected ? "Desmarcar tudo" : "Selecionar tudo"}
            </Button>
            <span className="text-xs text-muted-foreground">{selectedIds.length} selecionada(s)</span>
            <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700 ml-auto gap-1" disabled={selectedIds.length === 0 || bulkClear.isPending} onClick={limparCaixa} data-testid="cr-limpar-caixa">
              {bulkClear.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Limpar caixa de pendentes{selectedIds.length > 0 ? ` (${selectedIds.length})` : ""}
            </Button>
          </div>
        )}
      </div>

        <TabsContent value="pendentes" className="space-y-3 mt-3">
          <CampanhaInboxPanel />
          {sugestoesF.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-amber-700 uppercase tracking-wide">Migração de carteira (repescagem)</div>
              {sugestoesF.map((s) => <CarteiraSugestaoCard key={s.id} s={s} />)}
            </div>
          )}
          {loadingP ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
          ) : pendingF.length === 0 ? (
            sugestoesF.length === 0 ? <div className="text-sm text-muted-foreground py-8 text-center">Nenhuma solicitação pendente. 🎉</div> : null
          ) : (
            pendingF.map((r) => <PendingCard key={r.id} r={r} selected={selected.has(r.id)} onToggleSelect={toggleSelect} onAbrirAcoes={(id, name) => setAcaoCliente({ id, name })} onAbrirHistoricoLead={(id, name) => setHistLead({ id, name })} />)
          )}
        </TabsContent>

        <TabsContent value="resolvidas" className="space-y-3 mt-3">
          {loadingR ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
          ) : resolvedF.length === 0 ? (
            <div className="text-sm text-muted-foreground py-8 text-center">Nada resolvido ainda.</div>
          ) : (
            resolvedF.map((r) => <ResolvedCard key={r.id} r={r} onAbrirAcoes={(id, name) => setAcaoCliente({ id, name })} onAbrirHistoricoLead={(id, name) => setHistLead({ id, name })} />)
          )}
        </TabsContent>
    </Tabs>

    <ClientActionsModal
      open={!!acaoCliente}
      onClose={() => setAcaoCliente(null)}
      customerId={acaoCliente?.id || null}
      customerName={acaoCliente?.name || null}
    />

    <ActionHistoryModal
      open={!!histLead}
      onClose={() => setHistLead(null)}
      entityType="lead"
      customerId={histLead?.id || null}
      customerName={histLead?.name || null}
    />
    </div>
  );
}
