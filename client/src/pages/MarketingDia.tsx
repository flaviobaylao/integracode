// ============================================================================
// MARKETING DO DIA — /marketing (modo simples, nov/2026)
// Uma tela, 15 minutos, celular: 5 números · fazer hoje (régua + post) ·
// a semana no Instagram · saúde dos canais. O resto da Central fica em
// /marketing/avancado (só consulta).
// ============================================================================
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";

async function apiGet(url: string) {
  const r = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!r.ok) throw new Error("Erro ao carregar (" + r.status + ")");
  return r.json();
}
async function apiPost(url: string, body: any = {}) {
  const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || "Erro (" + r.status + ")");
  return j;
}
const brl = (v: any) => "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const dataCurta = (v: any) => (v ? new Date(v).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—");
const COR: Record<string, string> = { verde: "#16a34a", amarelo: "#d97706", vermelho: "#dc2626", cinza: "#9ca3af" };

function Numero({ titulo, valor, sub, alerta }: { titulo: string; valor: string; sub?: string; alerta?: boolean }) {
  return (
    <div className="rounded-lg border p-3 bg-card">
      <div className="text-xs text-muted-foreground">{titulo}</div>
      <div className={"text-xl font-semibold " + (alerta ? "text-red-600" : "")}>{valor}</div>
      {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

export default function MarketingDia() {
  const { toast } = useToast();
  const [ocupado, setOcupado] = useState<string | null>(null);
  const q = useQuery<any>({ queryKey: ["/api/mkt/dia"], queryFn: () => apiGet("/api/mkt/dia"), refetchInterval: 60000 });
  const d = q.data;

  const acao = async (chave: string, url: string, body: any, okMsg: (r: any) => string) => {
    setOcupado(chave);
    try { const r = await apiPost(url, body); toast({ title: okMsg(r) }); q.refetch(); }
    catch (e: any) { toast({ title: "Não deu certo", description: e.message, variant: "destructive" }); }
    finally { setOcupado(null); }
  };

  if (q.isLoading) return <div className="p-6 text-muted-foreground">Carregando…</div>;
  if (q.error || !d) return <div className="p-6 text-red-600">Erro ao carregar o Marketing do Dia.</div>;

  const n = d.numeros || {};
  const v = n.vendas || {};
  const varPct = v.receitaAnt ? Math.round(((v.receita7d - v.receitaAnt) / v.receitaAnt) * 100) : null;
  const posts = n.instagram?.posts7d;
  const regua = d.regua;
  const post = d.post;

  return (
    <div className="max-w-3xl mx-auto p-3 md:p-6 space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold">Marketing do Dia</h1>
          <p className="text-xs text-muted-foreground">Recompra · Instagram · Google — atualiza a cada minuto</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={!!ocupado}
            onClick={() => acao("msg", "/api/mkt/dia/mensagem", {}, r => "Mensagem enviada para " + (r.enviados || []).filter((e: any) => e.success).length + " aprovador(es)")}>
            Reenviar mensagem
          </Button>
          <Link href="/marketing/avancado"><Button size="sm" variant="ghost">Central avançada</Button></Link>
        </div>
      </div>

      {/* 1. Números */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        <Numero titulo="Vendas 7 dias" valor={brl(v.receita7d)} sub={(v.pedidos7d || 0) + " pedidos" + (varPct != null ? " · " + (varPct >= 0 ? "+" : "") + varPct + "%" : "")} alerta={varPct != null && varPct < -10} />
        <Numero titulo="Loja online 7d" valor={String(n.loja?.pedidos7d || 0)} sub={brl(n.loja?.receita7d)} />
        <Numero titulo="Régua 14 dias" valor={(n.regua?.enviados14d || 0) + " → " + (n.regua?.pedidos14d || 0)} sub={"enviadas → pedidos · " + brl(n.regua?.receita14d)} />
        <Numero titulo="Instagram na semana" valor={(posts ?? "?") + " / 3"} sub={"último " + dataCurta(n.instagram?.ultimoPost)} alerta={posts != null && posts < 3} />
        <Numero titulo="Google (30 dias)" valor={n.google?.pedidos30d != null ? String(n.google.pedidos30d) : "—"} sub="pedidos de anúncio" />
      </div>

      {/* 2. Fazer hoje */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Fazer hoje</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {/* Régua */}
          <div className="rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-medium">💬 Régua de recompra</div>
              {regua && <Badge variant={regua.status === "liberado" ? "default" : regua.status === "descartado" ? "secondary" : "outline"}>{regua.status === "previsto" ? "esperando" : regua.status}</Badge>}
            </div>
            {regua ? (
              <>
                <p className="text-sm mt-1">{regua.total} cliente(s) para lembrar hoje · custo ~{brl(regua.custo)} · retorno esperado ~{brl(regua.receita)}</p>
                {regua.status === "previsto" && (
                  <>
                    <p className="text-xs text-muted-foreground mt-1">{d.reguaAuto ? "Sai sozinha às 11:00 se você não cancelar." : "Só sai com o seu OK."}</p>
                    <div className="flex gap-2 mt-2">
                      <Button size="sm" disabled={!!ocupado} onClick={() => acao("rl", "/api/mkt/dia/regua/liberar", {}, () => "Régua enviada para a fila do 1841")}>Enviar agora</Button>
                      <Button size="sm" variant="outline" disabled={!!ocupado} onClick={() => acao("rp", "/api/mkt/dia/regua/parar", {}, () => "Régua de hoje cancelada")}>Cancelar hoje</Button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <div className="text-sm text-muted-foreground mt-1">
                Nenhuma régua montada hoje (monta sozinha às 08:00).{" "}
                <Button size="sm" variant="link" className="px-1" disabled={!!ocupado} onClick={() => acao("rm", "/api/mkt/dia/regua/montar", {}, r => r.regua ? "Régua montada: " + r.regua.total + " cliente(s)" : (r.motivo || "Nada a montar"))}>Montar agora</Button>
              </div>
            )}
            <div className="text-xs text-muted-foreground mt-2 flex items-center gap-3 flex-wrap">
              <span>Teto: {d.reguaTeto}/dia</span>
              <button className="underline" disabled={!!ocupado} onClick={() => acao("ra", "/api/mkt/dia/config", { reguaAuto: d.reguaAuto ? "off" : "on" }, () => d.reguaAuto ? "Régua agora só sai com OK" : "Régua sai sozinha às 11:00")}>
                {d.reguaAuto ? "exigir meu OK" : "liberar sozinha às 11:00"}
              </button>
            </div>
          </div>

          {/* Post */}
          <div className="rounded-lg border p-3">
            <div className="font-medium">📸 Post de hoje (Instagram)</div>
            {post ? (
              <div className="mt-2 flex gap-3 flex-col sm:flex-row">
                {post.foto && <img src={post.foto} alt="" className="w-full sm:w-40 h-40 object-cover rounded" />}
                <div className="flex-1">
                  <div className="text-xs text-muted-foreground">#{post.numero}{post.gancho ? " · " + post.gancho : ""}</div>
                  <p className="text-sm whitespace-pre-wrap mt-1">{String(post.copy || post.titulo || "").slice(0, 600)}</p>
                  <div className="flex gap-2 mt-2">
                    <Button size="sm" disabled={!!ocupado} onClick={() => acao("pa", "/api/mkt/dia/post/" + post.id, { decisao: "aprovar" }, r => r.publicado ? "Publicado no Instagram" : "Aprovado" + (r.motivo ? " — " + r.motivo : ""))}>Aprovar e publicar</Button>
                    <Button size="sm" variant="outline" disabled={!!ocupado} onClick={() => acao("pt", "/api/mkt/dia/post/" + post.id, { decisao: "trocar" }, () => "Descartado — o agente escreve outro")}>Trocar</Button>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground mt-1">Nada esperando aprovação. O agente de conteúdo escreve 3 peças por semana.</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 3. Semana */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Instagram — esta semana</CardTitle></CardHeader>
        <CardContent>
          {(d.semana || []).length ? (
            <ul className="text-sm space-y-1">
              {d.semana.map((p: any) => (
                <li key={p.id} className="flex items-center gap-2">
                  <Badge variant={p.estado === "publicado" ? "default" : "outline"}>{p.estado === "aguardando_aprovacao" ? "esperando" : p.estado}</Badge>
                  <span className="text-muted-foreground">{dataCurta(p.quando)}</span>
                  <span className="truncate">#{p.numero} {p.titulo || p.gancho || ""}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Nenhuma peça na semana.</p>}
          <p className="text-xs text-muted-foreground mt-2">Meta: 3 posts por semana (seg, qua, sex).</p>
        </CardContent>
      </Card>

      {/* 4. Saúde */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Saúde dos canais</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {(d.saude || []).map((l: any) => (
            <div key={l.canal} className="flex items-start gap-2 text-sm">
              <span className="mt-1.5 inline-block w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COR[l.cor] || "#9ca3af" }} />
              <div><span className="font-medium">{l.canal}:</span> {l.texto}{l.acao && <div className="text-xs text-muted-foreground">→ {l.acao}</div>}</div>
            </div>
          ))}
          <div className="text-xs text-muted-foreground pt-1">
            Google Ads está ativo?{" "}
            <button className="underline" disabled={!!ocupado} onClick={() => acao("ga", "/api/mkt/dia/config", { googleConta: "ativa" }, () => "Marcado: conta ativa")}>sim</button>{" · "}
            <button className="underline" disabled={!!ocupado} onClick={() => acao("gp", "/api/mkt/dia/config", { googleConta: "pausada" }, () => "Marcado: conta pausada")}>não</button>
          </div>
        </CardContent>
      </Card>

      {(d.filasAntigas?.acoes > 0 || d.filasAntigas?.pecas > 1) && (
        <div className="rounded-lg border border-dashed p-3 text-sm flex items-center justify-between gap-2 flex-wrap">
          <span>Do modelo antigo: {d.filasAntigas.acoes} ação(ões) e {d.filasAntigas.pecas} peça(s) paradas.</span>
          <Button size="sm" variant="outline" disabled={!!ocupado}
            onClick={() => acao("lf", "/api/mkt/dia/limpar", {}, r => "Limpo: " + r.acoes + " ação(ões), " + r.pecas + " peça(s), " + r.lotes + " lote(s)")}>
            Limpar (mantém a peça mais nova)
          </Button>
        </div>
      )}
    </div>
  );
}
