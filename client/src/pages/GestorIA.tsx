// ============================================================================
// GESTOR DE ATENDIMENTO — /gestor-ia (dez/2026)
// O robo atende o WhatsApp 1841; o gestor revisa as conversas 3x ao dia e ajusta
// o bloco "AJUSTES DO GESTOR" que entra no prompt do atendente. Aqui o admin ve as
// revisoes, edita as CAMPANHAS ATIVAS, o bloco e volta versoes.
// ============================================================================
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
const quando = (v: any) => (v ? new Date(v).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const corNota = (n: any) => (n == null ? "#9ca3af" : Number(n) >= 8 ? "#16a34a" : Number(n) >= 6 ? "#d97706" : "#dc2626");

export default function GestorIA() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["ia-gestor"], queryFn: () => apiGet("/api/admin/ia-gestor"), refetchInterval: 60000 });
  const [campanhas, setCampanhas] = useState("");
  const [bloco, setBloco] = useState("");
  const [aberta, setAberta] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => { if (data) { setCampanhas(data.campanhas || ""); setBloco(data.bloco || ""); } }, [data?.campanhas, data?.bloco]);

  const acao = async (fn: () => Promise<any>, ok: string) => {
    setOcupado(true);
    try { await fn(); toast({ title: ok }); qc.invalidateQueries({ queryKey: ["ia-gestor"] }); }
    catch (e: any) { toast({ title: "Erro", description: e.message, variant: "destructive" }); }
    finally { setOcupado(false); }
  };

  if (isLoading) return <div className="p-6">Carregando…</div>;
  if (error) return <div className="p-6 text-red-600">{(error as any).message}</div>;
  const revs: any[] = data?.revisoes || [];
  const ult = revs.find((r) => !r.erro && r.conversas > 0);

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Gestor de Atendimento</h1>
          <p className="text-sm text-gray-500">O robô atende o WhatsApp 1841. O gestor revisa as conversas às 11:45, 16:45 e 21:45 e ajusta a instrução do robô.</p>
        </div>
        <div className="flex gap-2 items-center">
          {["auto", "propor", "off"].map((m) => (
            <Button key={m} size="sm" variant={data.modo === m ? "default" : "outline"} disabled={ocupado}
              onClick={() => acao(() => apiPost("/api/admin/ia-gestor/config", { modo: m }), "Modo: " + m)}>
              {m === "auto" ? "Aplica sozinho" : m === "propor" ? "Só propõe" : "Desligado"}
            </Button>
          ))}
          <Button size="sm" disabled={ocupado} onClick={() => acao(() => apiPost("/api/admin/ia-gestor/rodar", {}), "Revisão concluída")}>
            {ocupado ? "Revisando…" : "Revisar agora"}
          </Button>
        </div>
      </div>

      {ult && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2">
            Última revisão <span style={{ color: corNota(ult.nota) }} className="text-2xl font-bold">{ult.nota ?? "—"}</span>
            <span className="text-sm font-normal text-gray-500">{quando(ult.criado_at)} · {ult.conversas} conversa(s)</span>
          </CardTitle></CardHeader>
          <CardContent className="text-sm space-y-2">
            <p>{ult.resumo}</p>
            {(ult.alertas || []).length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded p-2">
                <b>Precisa de uma pessoa:</b>
                <ul className="list-disc ml-5">{(ult.alertas || []).map((a: string, i: number) => <li key={i}>{a}</li>)}</ul>
              </div>
            )}
            {(ult.mudancas || []).length > 0 && (
              <div><b>{ult.aplicado ? "Ajustes aplicados" : "Ajustes propostos (" + (ult.motivo_nao_aplicado || "não aplicados") + ")"}:</b>
                <ul className="list-disc ml-5">{(ult.mudancas || []).map((a: string, i: number) => <li key={i}>{a}</li>)}</ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Campanhas ativas (o robô usa como fatos oficiais)</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <textarea value={campanhas} onChange={(e) => setCampanhas(e.target.value)} rows={14} className="w-full border rounded p-2 font-mono text-xs" />
          <div className="flex justify-end">
            <Button size="sm" disabled={ocupado || campanhas === data.campanhas}
              onClick={() => acao(() => apiPost("/api/admin/ia-gestor/config", { campanhas }), "Campanhas salvas")}>Salvar campanhas</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Ajustes do gestor (regras que o robô segue) · {bloco.length}/4000</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <textarea value={bloco} onChange={(e) => setBloco(e.target.value)} rows={10} placeholder="Vazio até a primeira revisão do gestor." className="w-full border rounded p-2 font-mono text-xs" />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" disabled={ocupado}
              onClick={() => acao(() => apiPost("/api/admin/ia-gestor/reverter", {}), "Voltou para a versão anterior")}>Desfazer último ajuste</Button>
            <Button size="sm" disabled={ocupado || bloco === data.bloco}
              onClick={() => acao(() => apiPost("/api/admin/ia-gestor/config", { bloco }), "Ajustes salvos")}>Salvar ajustes</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Revisões</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {revs.length === 0 && <p className="text-gray-500">Nenhuma revisão ainda.</p>}
          {revs.map((r) => (
            <div key={r.id} className="border-b py-1">
              <button className="w-full text-left flex items-center gap-2" onClick={() => setAberta(aberta === r.id ? null : r.id)}>
                <span className="w-24 text-gray-500">{quando(r.criado_at)}</span>
                <b style={{ color: corNota(r.nota) }} className="w-8">{r.nota ?? "—"}</b>
                <span className="w-24">{r.conversas} conversa(s)</span>
                {r.erro ? <Badge variant="destructive">erro</Badge> : r.aplicado ? <Badge>ajustou</Badge> : r.bloco_proposto ? <Badge variant="outline">propôs</Badge> : null}
                <span className="truncate text-gray-600">{r.erro || r.resumo}</span>
              </button>
              {aberta === r.id && (
                <div className="pl-4 py-2 space-y-1">
                  {(r.achados || []).filter((a: any) => a.gravidade !== "ok").map((a: any, i: number) => (
                    <div key={i}><Badge variant={a.gravidade === "grave" ? "destructive" : "outline"}>{a.gravidade}</Badge> <span className="text-xs text-gray-500">{String(a.id || "").slice(0, 8)}</span> {a.problema}</div>
                  ))}
                  {r.bloco_proposto && <pre className="whitespace-pre-wrap text-xs bg-gray-50 p-2 rounded">{r.bloco_proposto}</pre>}
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Versões da instrução</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {(data.versoes || []).map((v: any) => (
            <div key={v.id} className="flex items-center gap-2 border-b py-1">
              <span className="w-24 text-gray-500">{quando(v.criado_at)}</span>
              <Badge variant="outline">{v.origem}</Badge>
              <span className="truncate flex-1 text-gray-600">{v.motivo}</span>
              <Button size="sm" variant="ghost" disabled={ocupado}
                onClick={() => { if (window.confirm("Voltar a instrução para a versão " + v.id + "?")) acao(() => apiPost("/api/admin/ia-gestor/reverter", { versaoId: v.id }), "Versão " + v.id + " aplicada"); }}>Usar esta</Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
