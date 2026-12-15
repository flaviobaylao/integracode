// Migração do 1841 para a conta própria em reais (15/dez/2026). Só admin.
// Cada passo é um botão. Código SMS e PIN são digitados aqui pelo Flavio e vão direto para a Meta.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { ChevronLeft, Loader2 } from "lucide-react";

function Res({ r }: { r: any }) {
  if (!r) return null;
  const err = r?.json?.error;
  return (
    <div className={`mt-2 rounded-lg p-2 text-xs whitespace-pre-wrap ${r.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>
      {r.ok ? "OK — " + JSON.stringify(r.json) : `Erro ${r.status}${err?.code ? ` (código ${err.code}${err.error_subcode ? "/" + err.error_subcode : ""})` : ""}: ${err?.error_user_msg || err?.message || JSON.stringify(r.json)}`}
    </div>
  );
}

export default function IntegraChatMigracao1841() {
  const [, navegar] = useLocation();
  const { data: est, isLoading } = useQuery<any>({ queryKey: ["/api/wa/migracao/estado"], refetchInterval: false, refetchOnWindowFocus: false });
  const [res, setRes] = useState<Record<string, any>>({});
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [codigo, setCodigo] = useState(""); const [pin, setPin] = useState(""); const [pin2, setPin2] = useState("");
  const [pinOrig, setPinOrig] = useState("");
  const [novoNum, setNovoNum] = useState("62995702946"); const [novoNome, setNovoNome] = useState("Honest Sucos Naturais");

  async function chamar(passo: string, url: string, corpo?: any, confirmar?: string) {
    if (confirmar && !window.confirm(confirmar)) return;
    setOcupado(passo);
    try {
      const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo || {}) });
      const d = await r.json().catch(() => ({}));
      setRes(x => ({ ...x, [passo]: d?.status !== undefined ? d : { ok: r.ok, status: r.status, json: d } }));
    } finally { setOcupado(null); queryClient.invalidateQueries({ queryKey: ["/api/wa/migracao/estado"] }); }
  }
  const btn = "px-3 py-1.5 rounded-lg text-white text-xs disabled:opacity-50";
  const Linha = ({ t, v }: { t: string; v: any }) => <div><span className="text-gray-500">{t}:</span> <b>{v ?? "—"}</b></div>;
  const conta = (x: any) => x?.ok ? `${x.json?.id} · ${x.json?.currency || "sem moeda"} · ${x.json?.account_review_status || ""}` : `sem acesso (${x?.json?.error?.message || x?.status})`;

  return (
    <div className="min-h-screen p-6 text-[13px] text-gray-800" style={{ background: "#eef1fb" }}>
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="flex items-center gap-2">
          <button onClick={() => navegar("/chat/conexoes")} className="h-8 w-8 rounded-lg hover:bg-white flex items-center justify-center"><ChevronLeft className="h-4 w-4" /></button>
          <h1 className="text-lg font-semibold">Migração do 1841 para a conta em reais</h1>
        </div>

        <section className="bg-white rounded-xl p-4 shadow-sm space-y-1">
          <div className="font-semibold mb-1">Situação</div>
          {isLoading || !est ? <Loader2 className="h-4 w-4 animate-spin" /> : (<>
            <Linha t="Conta de origem (Umbler/INR)" v={conta(est.origem)} />
            <Linha t="Conta nova (BRL)" v={conta(est.destino)} />
            <Linha t="Nome do 1841" v={est.numero?.json ? `${est.numero.json.verified_name} · ${est.numero.json.name_status}${est.numero.json.new_display_name ? ` · pedido "${est.numero.json.new_display_name}" ${est.numero.json.new_name_status || ""}` : ""}` : null} />
            <Linha t="App ligado à conta nova" v={est.appsDestino?.ok ? ((est.appsDestino.json?.data || []).length ? "sim" : "não") : `sem acesso (${est.appsDestino?.json?.error?.message || ""})`} />
            <Linha t="Número na conta nova" v={est.numsDestino?.ok ? ((est.numsDestino.json?.data || []).map((n: any) => `${n.display_phone_number} (${n.status || n.code_verification_status})`).join(", ") || "nenhum") : null} />
          </>)}
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm">
          <div className="font-semibold">1 · Ligar o Integra à conta nova</div>
          <p className="text-xs text-gray-500">Não mexe no 1841 nem no Umbler.</p>
          <button disabled={!!ocupado} onClick={() => chamar("assinar", "/api/wa/migracao/assinar")} className={btn} style={{ background: "#3b5bdb" }}>{ocupado === "assinar" ? "…" : "Ligar"}</button>
          <Res r={res.assinar} />
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm space-y-2 border-2 border-emerald-300">
          <div className="font-semibold">Número novo na conta em reais (ex.: 2946)</div>
          <p className="text-xs text-gray-500">A Meta não deixa mover o 1841 entre contas. Cadastre um número novo aqui; depois use os passos 3 e 4 (código no chip e PIN). Entra e sai direto pelo Integra, sem Umbler.</p>
          <div className="flex gap-2 items-center flex-wrap">
            <input value={novoNum} onChange={e => setNovoNum(e.target.value)} placeholder="DDD + número" className="border rounded-lg px-2 py-1 w-40" />
            <input value={novoNome} onChange={e => setNovoNome(e.target.value)} placeholder="nome de exibição" className="border rounded-lg px-2 py-1 w-56" />
            <button disabled={!!ocupado} onClick={() => chamar("novo", "/api/wa/migracao/novo-numero", { numero: novoNum, nome: novoNome }, `Cadastrar ${novoNum} como "${novoNome}" na conta em reais?`)} className={btn} style={{ background: "#059669" }}>{ocupado === "novo" ? "…" : "Cadastrar número"}</button>
          </div>
          {est?.direto && <div className="text-xs text-emerald-700">Número direto ativo: {(() => { try { return JSON.parse(est.direto).numero; } catch { return est.direto; } })()}</div>}
          <Res r={res.novo} />
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm">
          <div className="font-semibold">2 · Pedir a migração (teste)</div>
          <p className="text-xs text-gray-500">Só prepara a migração; o 1841 continua funcionando pelo Umbler. Se a Meta exigir o PIN desligado, aparece o erro 2388001.</p>
          <button disabled={!!ocupado} onClick={() => chamar("iniciar", "/api/wa/migracao/iniciar")} className={btn} style={{ background: "#3b5bdb" }}>{ocupado === "iniciar" ? "…" : "Pedir migração"}</button>
          <Res r={res.iniciar} />
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm space-y-2">
          <div className="font-semibold">3 · Código no chip (do número cadastrado)</div>
          <div className="flex gap-2">
            <button disabled={!!ocupado || !est?.idNovo} onClick={() => chamar("sms", "/api/wa/migracao/pedir-codigo", { metodo: "SMS" })} className={btn} style={{ background: "#3b5bdb" }}>Enviar SMS</button>
            <button disabled={!!ocupado || !est?.idNovo} onClick={() => chamar("sms", "/api/wa/migracao/pedir-codigo", { metodo: "VOICE" })} className={btn} style={{ background: "#64748b" }}>Ligação</button>
          </div>
          <Res r={res.sms} />
          <div className="flex gap-2 items-center">
            <input value={codigo} onChange={e => setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="código recebido" inputMode="numeric" autoComplete="one-time-code" className="border rounded-lg px-2 py-1 w-36" />
            <button disabled={!!ocupado || codigo.length < 6} onClick={() => chamar("verificar", "/api/wa/migracao/verificar", { code: codigo })} className={btn} style={{ background: "#3b5bdb" }}>Confirmar código</button>
          </div>
          <Res r={res.verificar} />
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm space-y-2">
          <div className="font-semibold">4 · Ativar o número na conta nova</div>
          <p className="text-xs text-red-600">A partir daqui o número passa a funcionar pelo Integra, direto na Meta.</p>
          <div className="flex gap-2 items-center">
            <input type="password" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="PIN novo (6 dígitos)" inputMode="numeric" autoComplete="new-password" className="border rounded-lg px-2 py-1 w-40" />
            <input type="password" value={pin2} onChange={e => setPin2(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="repita o PIN" inputMode="numeric" autoComplete="new-password" className="border rounded-lg px-2 py-1 w-32" />
            <button disabled={!!ocupado || pin.length !== 6 || pin !== pin2} onClick={() => chamar("registrar", "/api/wa/migracao/registrar", { pin }, "Ativar o número na conta nova agora?")} className={btn} style={{ background: "#dc2626" }}>Ativar</button>
          </div>
          <p className="text-[11px] text-gray-500">Guarde esse PIN: ele é pedido para mudar o número de conta no futuro.</p>
          <Res r={res.registrar} />
        </section>

        <section className="bg-white rounded-xl p-4 shadow-sm space-y-2">
          <div className="font-semibold">Alternativa · Trocar o PIN do 1841 na conta atual</div>
          <p className="text-xs text-gray-500">Use se o passo 2 der erro de PIN. Define um PIN conhecido no 1841 (não precisa do PIN antigo do Umbler). Não derruba o número.</p>
          <div className="flex gap-2 items-center">
            <input type="password" value={pinOrig} onChange={e => setPinOrig(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="PIN (6 dígitos)" inputMode="numeric" autoComplete="new-password" className="border rounded-lg px-2 py-1 w-40" />
            <button disabled={!!ocupado || pinOrig.length !== 6} onClick={() => chamar("pinOrig", "/api/wa/migracao/trocar-pin", { pin: pinOrig }, "Definir esse PIN no 1841?")} className={btn} style={{ background: "#3b5bdb" }}>Trocar PIN</button>
          </div>
          <Res r={res.pinOrig} />
        </section>

        {est?.log?.length > 0 && (
          <section className="bg-white rounded-xl p-4 shadow-sm">
            <div className="font-semibold mb-1">Histórico</div>
            {est.log.map((l: any, i: number) => <div key={i} className="text-[11px] text-gray-600">{new Date(l.em).toLocaleString("pt-BR")} · {l.passo} · {l.resultado?.ok ? "ok" : (l.resultado?.json?.error?.message || "erro")}</div>)}
          </section>
        )}
      </div>
    </div>
  );
}
