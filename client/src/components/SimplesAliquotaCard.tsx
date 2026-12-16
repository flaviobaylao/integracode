// Alíquota de crédito de ICMS do Simples Nacional por mês de emissão (rodapé da NF-e).
// Res. CGSN 140/2018, art. 60 § 1º: percentual efetivo de ICMS da faixa do mês anterior.
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const brl = (n: number) => (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (n: number, d = 2) => `${(Number(n) || 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d })}%`;
const mesLabel = (ym: string) => {
  const [y, m] = (ym || "").split("-");
  const n = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][Number(m) - 1];
  return n ? `${n}/${y}` : ym;
};
const parseValor = (s: string) => parseFloat(String(s || "").replace(/\./g, "").replace(",", ".")) || 0;

// Mesmo cálculo do servidor (Anexo II) — só para pré-visualizar antes de salvar.
const ANEXO_II = [
  { faixa: 1, ate: 180000, nominal: 4.5, pd: 0, icms: 32 },
  { faixa: 2, ate: 360000, nominal: 7.8, pd: 5940, icms: 32 },
  { faixa: 3, ate: 720000, nominal: 10, pd: 13860, icms: 32 },
  { faixa: 4, ate: 1800000, nominal: 11.2, pd: 22500, icms: 32 },
  { faixa: 5, ate: 3600000, nominal: 14.7, pd: 85500, icms: 32 },
  { faixa: 6, ate: 4800000, nominal: 30, pd: 720000, icms: 0 },
];
function calcular(rbt12: number) {
  const f = ANEXO_II.find(x => rbt12 <= x.ate) || ANEXO_II[5];
  const efetiva = rbt12 > 0 ? ((rbt12 * f.nominal) / 100 - f.pd) / rbt12 * 100 : f.nominal;
  return { faixa: f.faixa, efetiva, credito: Math.floor(efetiva * f.icms + 1e-7) / 100 };
}

export default function SimplesAliquotaCard() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<any>({ queryKey: ["/api/fiscal/simples-aliquota"] });
  const [mes, setMes] = useState("");
  const [rbt12, setRbt12] = useState("");
  const [obs, setObs] = useState("");

  const mesAlvo = mes || data?.mesAtual || "";
  const prev = useMemo(() => (rbt12 ? calcular(parseValor(rbt12)) : null), [rbt12]);

  const salvar = useMutation({
    mutationFn: async () =>
      (await apiRequest("PUT", `/api/fiscal/simples-aliquota/${mesAlvo}`, {
        rbt12: parseValor(rbt12), origem: "pgdas", observacao: obs || null,
      })).json(),
    onSuccess: (r: any) => {
      toast({ title: `Alíquota de ${mesLabel(mesAlvo)} gravada: ${pct(r.aliqCreditoIcms)}` });
      setRbt12(""); setObs("");
      qc.invalidateQueries({ queryKey: ["/api/fiscal/simples-aliquota"] });
    },
    onError: (e: any) => toast({ title: "Erro ao gravar", description: e?.message, variant: "destructive" }),
  });

  if (isLoading) return null;
  const vig = data?.vigente;
  const est = data?.estimativas || [];

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-lg">Crédito de ICMS do Simples Nacional (rodapé da NF-e)</CardTitle>
        <p className="text-sm text-muted-foreground">
          Vale para IND e GYN em venda para contribuinte com IE. A alíquota muda todo mês: é o percentual efetivo de ICMS
          da faixa do mês anterior (Res. CGSN 140/2018, art. 60 § 1º). Informe o RBT12 do PGDAS-D que o contador fechou.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Em uso nas NF de {mesLabel(data?.mesAtual)}:</span>
          <Badge>{pct(vig?.aliq ?? 0)}</Badge>
          {vig?.desatualizada ? (
            <Badge variant="destructive">
              {vig?.mesUsado ? `${mesLabel(data?.mesAtual)} não lançado — usando ${mesLabel(vig.mesUsado)}` : "nenhum mês lançado — usando valor antigo fixo"}
            </Badge>
          ) : (
            <Badge variant="outline">lançado</Badge>
          )}
          {vig?.foraDoSimplesIcms && <Badge variant="destructive">6ª faixa: ICMS fora do Simples, sem crédito</Badge>}
        </div>

        <div className="grid md:grid-cols-4 gap-3 items-end">
          <div>
            <Label>Mês de emissão das NF</Label>
            <Input type="month" value={mesAlvo} onChange={e => setMes(e.target.value)} />
          </div>
          <div>
            <Label>RBT12 do PGDAS-D (R$)</Label>
            <Input placeholder="ex.: 2.950.000,00" value={rbt12} onChange={e => setRbt12(e.target.value)} />
          </div>
          <div>
            <Label>Observação</Label>
            <Input placeholder="ex.: PGDAS-D out/2026" value={obs} onChange={e => setObs(e.target.value)} />
          </div>
          <Button disabled={!mesAlvo || !(parseValor(rbt12) > 0) || salvar.isPending} onClick={() => salvar.mutate()}>
            Gravar
          </Button>
        </div>
        {prev && (
          <p className="text-sm">
            Faixa {prev.faixa} · alíquota efetiva {pct(prev.efetiva, 4)} · <b>crédito de ICMS {pct(prev.credito)}</b>
            {prev.faixa >= 6 && " — acima do sublimite: ICMS fora do Simples, a NF sai sem crédito."}
          </p>
        )}

        {est.length > 0 && (
          <div className="text-sm border rounded p-3 bg-muted/30">
            <div className="font-medium mb-1">Conferência pelas NF-e do Integra (estimativa, não substitui o PGDAS-D)</div>
            {est.map((e: any) => (
              <div key={e.mesEmissao}>
                NF de {mesLabel(e.mesEmissao)} → RBT12 {mesLabel(e.janela.inicio)} a {mesLabel(e.janela.fim)}: {brl(e.rbt12)}
                {" "}(faixa {e.calculo.faixa}, crédito {pct(e.calculo.aliqCreditoIcms)})
                {e.mesesComDados < 12 && <span className="text-amber-600"> — só {e.mesesComDados} de 12 meses com nota no Integra</span>}
              </div>
            ))}
          </div>
        )}

        {(data?.linhas || []).length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th>Mês das NF</th><th>Competência</th><th>RBT12</th><th>Faixa</th><th>Efetiva</th><th>Crédito ICMS</th><th>Por</th>
              </tr>
            </thead>
            <tbody>
              {data.linhas.map((l: any) => (
                <tr key={l.mes_emissao} className="border-t">
                  <td>{mesLabel(l.mes_emissao)}</td>
                  <td>{mesLabel(l.competencia)}</td>
                  <td>{brl(l.rbt12)}</td>
                  <td>{l.faixa}</td>
                  <td>{pct(l.aliq_efetiva, 4)}</td>
                  <td><b>{pct(l.aliq_credito)}</b></td>
                  <td className="text-muted-foreground">{l.updated_by || ""}{l.observacao ? ` · ${l.observacao}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
