import React, { useEffect, useMemo, useRef, useState } from "react";
import { useCieloEdi, CieloBotoes, CieloLista, CieloPainel, CieloChip } from "@/components/CieloEdiPanel";
import { hojeBR, diaMaisBR } from '@shared/tempo';
import BackToDashboardButton from "@/components/BackToDashboardButton";
import RelatorioConciliacao from "@/pages/RelatorioConciliacao";
import { VoiceWrap } from "@/components/VoiceDictateButton";

// ---------------------------------------------------------------------------
// Conciliação Bancária — paridade com o 1.0: extratos + lançamentos (paginação/
// ordenação/filtro) + modal "Conciliar Transação" (carrinho com juros/desconto,
// abas Sugestões / Buscar Título, Δ deve zerar). Conciliar dá baixa (financeiro).
// ---------------------------------------------------------------------------

type Account = { id: string; name: string; omie_instance_id: string | null };
type Statement = {
  id: string; file_name: string; source: string | null;
  start_date: string | null; end_date: string | null;
  items: number; reconciled: number; ignored: number;
  account_name: string | null; omie_instance_id: string | null;
};
type Item = {
  id: string; transaction_date: string; amount: string; type: string;
  description: string; document: string; origin_name?: string | null; origin_document?: string | null; reconciliation_status: string | null;
  matched_at: string | null; notes: string | null; observacao_conciliacao?: string | null;
  is_mirror?: boolean; mirror_from?: string | null;
  reconciliation_group_id?: string | null;
};
type Title = { kind: string; id: string; title: string | null; name: string | null; document?: string | null; amount: any; due?: any; instance?: string | null; score?: number; motivos?: string[]; restante?: any; chartAccountId?: string | null; chartLabel?: string | null; jaBaixado?: boolean };
type CartLine = { kind: string; id: string; title: string | null; name: string | null; amount: number; interest: number; discount: number; chartAccountId: string; chartLabel: string };

const fmtDate = (d: any): string => {
  if (!d) return "—";
  const s = String(d).slice(0, 10);
  const p = s.split("-");
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : s;
};
const num = (v: any): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0").replace(/[^0-9.-]/g, ""));
  return isNaN(n) ? 0 : n;
};
const fmtMoney = (v: any): string => num(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
// --- PIX recebido: informacoes de quem efetuou o PIX (nome + documento) ---------
const soDig = (v: any): string => String(v ?? "").replace(/\D/g, "");
const fmtDoc = (v: any): string => {
  const d = soDig(v);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return d;
};
// --- DETALHE DO LANCAMENTO (extrato BB) ------------------------------------
// O extrato do BB traz DOIS campos por lancamento e a tela mostrava so um deles:
//   <NAME>  = rotulo generico do historico ("Pix - Enviado", "Pagamento de
//             Boleto", "Tarifa Pix Enviado") -> vem em origin_name
//   <MEMO>  = o DETALHE de verdade (contraparte, data/hora, CPF/CNPJ)
//             ex.: "01/07 17:55 FLAVIO EVANGELISTA BAYLAO",
//                  "ALPLAST ATACADISTA E APOIO ADM",
//                  "01/07 12:39 51212906000100 COLONIAL GR"  -> vem em description
// Nos extratos antigos o <NAME> vem vazio e o proprio MEMO comeca com o rotulo
// ("PIX - RECEBIDO - 19/05 10:37 00002723345106 LANUCY MACH").
// parseLanc separa tudo para exibir a CONTRAPARTE em destaque e o resto embaixo.
type Lanc = { contraparte: string; tipo: string; doc: string; dia: string; hora: string; memo: string; docBanco: string };
const parseLanc = (it: any): Lanc => {
  const memo = String(it?.description ?? "").trim();
  let tipo = String(it?.origin_name ?? "").trim();
  let resto = memo;
  // Extrato antigo (sem <NAME>): o rotulo esta no inicio do proprio MEMO, em
  // caixa alta, separado por " - ". Preferimos o corte que deixa uma data logo
  // apos (PIX - RECEBIDO - 19/05 ...); senao o primeiro " - ".
  if (!tipo && memo) {
    const cabe = (s: string) => /^[A-Z0-9ÀÁÂÃÉÊÍÓÔÕÚÇ .\/-]{3,45}$/.test(s);
    const a = memo.match(/^(.+?)\s+-\s+(\d{1,2}\/\d{1,2}\s.*)$/);
    const b = memo.match(/^(.+?)\s+-\s+(.+)$/);
    const m = a && cabe(a[1]) ? a : b && cabe(b[1]) ? b : null;
    if (m) { tipo = m[1].trim(); resto = m[2].trim(); }
  }
  // "01/07 17:55 ..." / "19/05 ..." no inicio do detalhe
  let dia = "", hora = "";
  const dh = resto.match(/^(\d{1,2}\/\d{1,2})(?:\s+(\d{1,2}:\d{2}))?\s+/);
  if (dh) { dia = dh[1]; hora = dh[2] || ""; resto = resto.slice(dh[0].length).trim(); }
  // CPF/CNPJ da contraparte embutido no detalhe
  let doc = "";
  const dm = resto.match(/(?<!\d)(\d{11}|\d{14})(?!\d)/);
  if (dm) { doc = dm[1]; resto = (resto.slice(0, dm.index) + " " + resto.slice((dm.index || 0) + dm[1].length)).trim(); }
  if (!doc) { const d2 = soDig(it?.origin_document); if (d2.length === 11 || d2.length === 14) doc = d2; }
  // o BB completa o CPF com zeros a esquerda ate 14 digitos ("00094172218172"
  // = CPF 941.722.181-72). CNPJ real nao comeca com tres zeros.
  if (doc.length === 14 && doc.startsWith("000")) doc = doc.slice(3);
  const contraparte = resto.replace(/\s{2,}/g, " ").replace(/^[-\s.]+|[-\s]+$/g, "").trim();
  // numero do documento do banco (CHECKNUM). Nos extratos antigos vem codificado
  // como data+valor (ex. 20260512013860) -> nao serve de informacao, esconder.
  const dbRaw = String(it?.document ?? "").trim();
  const dbDig = soDig(dbRaw);
  const docBanco = (/^(19|20)\d{6}/.test(dbDig) || /^0*$/.test(dbDig)) ? "" : dbRaw;
  return { contraparte, tipo, doc, dia, hora, memo, docBanco };
};
// Texto unico do lancamento (busca/ordenacao) com TUDO que da p/ identificar.
const lancTexto = (it: any): string => {
  const L = parseLanc(it);
  return [L.contraparte, L.tipo, L.doc, L.dia, L.hora, L.docBanco, L.memo].filter(Boolean).join(" ");
};

// --- Painel "Detalhes" do lançamento ---------------------------------------
// Mostra TUDO o que se sabe da linha: o que o banco mandou (inclusive as tags
// cruas do OFX), o que foi derivado do texto e o cruzamento com o sistema.
function Campo({ k, v }: { k: string; v: any }) {
  if (v === null || v === undefined || v === "") return null;
  return (
    <div className="flex gap-1.5 text-xs py-0.5">
      <span className="text-gray-500 shrink-0">{k}:</span>
      <span className="text-gray-800 break-all">{String(v)}</span>
    </div>
  );
}
function Bloco({ titulo, children }: { titulo: string; children: any }) {
  return (
    <div className="border rounded bg-white p-3">
      <div className="text-[11px] font-semibold text-gray-600 uppercase tracking-wide mb-1.5">{titulo}</div>
      {children}
    </div>
  );
}
function DetalhePanel({ d }: { d: any }) {
  if (!d) return <div className="text-xs text-gray-500">Sem dados.</div>;
  if (d.erro) return <div className="text-xs text-red-600">Erro: {d.erro}</div>;
  const b = d.banco || {}, e = d.extrato || {};
  const tags: Record<string, string> = b.tagsOfx || {};
  const api = b.lancamentoApi || null;
  const jaVistos = new Set(["MEMO", "NAME", "FITID", "CHECKNUM", "TRNTYPE", "TRNAMT", "DTPOSTED", "STMTTRN"]);
  const extras = Object.entries(tags).filter(([k]) => !jaVistos.has(k));
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
      <Bloco titulo="Do banco (extrato)">
        <Campo k="Data" v={b.data ? fmtDate(b.data) : ""} />
        <Campo k="Valor" v={`${b.tipo === "C" ? "crédito +" : "débito −"} ${fmtMoney(b.valor)}`} />
        <Campo k="Histórico do banco" v={b.historico} />
        <Campo k="Contraparte" v={b.contraparte} />
        <Campo k="CPF/CNPJ" v={b.documento ? fmtDoc(b.documento) : ""} />
        <Campo k="Data/hora do lançamento" v={b.diaHora} />
        <Campo k="Texto completo" v={b.detalhe} />
        <Campo k="Nº documento (banco)" v={b.numeroDocumento} />
        <Campo k="FITID" v={b.fitid} />
        <Campo k="Tipo (TRNTYPE)" v={tags.TRNTYPE} />
        <Campo k="Saldo após" v={b.saldoApos} />
        {extras.length > 0 && (
          <div className="mt-1.5 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Outros campos do arquivo</div>
            {extras.map(([k, v]) => <Campo key={k} k={k} v={v} />)}
          </div>
        )}
        {api && (
          <div className="mt-1.5 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Campos da API do BB</div>
            {Object.entries(api).map(([k, v]) => <Campo key={k} k={k} v={v as any} />)}
          </div>
        )}
        {!Object.keys(tags).length && !api && (
          <div className="text-[11px] text-amber-700 mt-1">Importado antes da captura do arquivo bruto — os campos acima vêm do que já estava gravado. Reimportar o OFX passa a guardar todas as tags.</div>
        )}
      </Bloco>

      <Bloco titulo="Origem / conta">
        <Campo k="Extrato" v={e.arquivo} />
        <Campo k="Importado via" v={e.origem === "bb-api" ? "API do Banco do Brasil" : "arquivo OFX"} />
        <Campo k="Período" v={e.periodo?.de ? `${fmtDate(e.periodo.de)} a ${fmtDate(e.periodo.ate)}` : ""} />
        <Campo k="Conta financeira" v={e.conta} />
        <Campo k="Banco" v={e.banco} />
        <Campo k="Agência / conta" v={[e.agencia, e.numeroConta].filter(Boolean).join(" / ")} />
        <Campo k="Instância" v={e.instancia} />
        {d.matches?.length > 0 && (
          <div className="mt-2 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Títulos baixados neste lançamento</div>
            {d.matches.map((m: any, i: number) => (
              <div key={i} className="text-xs text-gray-800">
                {m.receivable_id ? "Receber" : "Pagar"} <b>{m.r_title || m.p_title || "—"}</b> {m.r_name || m.p_name || ""} — {fmtMoney(m.title_amount_settled || m.amount)}
                {num(m.interest) ? ` · juros ${fmtMoney(m.interest)}` : ""}{num(m.discount) ? ` · desc. ${fmtMoney(m.discount)}` : ""}
              </div>
            ))}
          </div>
        )}
        {d.auditoria?.length > 0 && (
          <div className="mt-2 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Histórico da conciliação</div>
            {d.auditoria.map((a: any, i: number) => (
              <div key={i} className="text-[11px] text-gray-600">{fmtDate(a.event_at)} · {a.action} · {a.performed_by || "—"}</div>
            ))}
          </div>
        )}
      </Bloco>

      <Bloco titulo="No sistema">
        {d.cadastro?.achados?.length ? (
          <div className="mb-1.5">
            <div className="text-[10px] text-gray-400 mb-0.5">{d.cadastro.tipo === "cliente" ? "Cliente no cadastro" : "Fornecedor no cadastro"}</div>
            {d.cadastro.achados.map((c: any) => (
              <div key={c.id} className="text-xs text-gray-800">✓ {c.name}{c.cnpj || c.cpf ? ` · ${fmtDoc(c.cnpj || c.cpf)}` : ""}{c.city ? ` · ${c.city}` : ""}</div>
            ))}
          </div>
        ) : <div className="text-[11px] text-gray-400 mb-1.5">Contraparte não encontrada no cadastro.</div>}

        {d.titulosCadastro?.length > 0 && (
          <div className="mb-1.5 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Títulos em aberto dessa contraparte</div>
            {d.titulosCadastro.slice(0, 6).map((t: any) => (
              <div key={t.id} className="text-xs text-gray-800">{t.title_number || "—"} · {fmtMoney(num(t.amount) - num(t.amount_paid))} · vence {fmtDate(t.due_date)}</div>
            ))}
          </div>
        )}

        {(d.cobrancas?.boletos?.length > 0 || d.cobrancas?.pix?.length > 0) && (
          <div className="mb-1.5 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Cobranças emitidas com este valor</div>
            {(d.cobrancas.boletos || []).map((x: any) => (
              <div key={x.id} className="text-xs text-gray-800">Boleto {x.nosso_numero || ""} · {x.debtor_name || ""} · {x.status || ""} · venc. {fmtDate(x.data_vencimento)}</div>
            ))}
            {(d.cobrancas.pix || []).map((x: any) => (
              <div key={x.id} className="text-xs text-gray-800">PIX {x.title_number || ""} · {x.customer_name || ""} · {x.status || ""} · {fmtDate(x.paid_at)}</div>
            ))}
          </div>
        )}

        {d.padrao && (
          <div className="mb-1.5 pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Padrão aprendido</div>
            <div className="text-xs text-gray-800">{d.padrao.counterparty_name || "—"}{d.padrao.suggested_category ? ` · ${d.padrao.suggested_category}` : ""} · usado {d.padrao.match_count}×</div>
          </div>
        )}

        {d.conciliacoesAnteriores?.length > 0 && (
          <div className="pt-1.5 border-t">
            <div className="text-[10px] text-gray-400 mb-0.5">Conciliado antes com</div>
            {d.conciliacoesAnteriores.map((c: any, i: number) => (
              <div key={i} className="text-xs text-gray-800">{fmtDate(c.transaction_date)} · {fmtMoney(c.amount)} → <b>{c.r_title || c.p_title || "—"}</b> {c.r_name || c.p_name || ""}</div>
            ))}
          </div>
        )}
      </Bloco>
    </div>
  );
}

function StatusBadge({ s }: { s: string | null }) {
  const map: Record<string, string> = {
    reconciled: "bg-green-100 text-green-700",
    ignored: "bg-gray-200 text-gray-600",
    pending: "bg-amber-100 text-amber-700",
    mirror: "bg-slate-100 text-slate-500",
  };
  const label: Record<string, string> = { reconciled: "Conciliado", ignored: "Ignorado", pending: "Pendente", mirror: "Já importado" };
  const k = s || "pending";
  const txt = label[k] || (k.charAt(0).toUpperCase() + k.slice(1));
  return <span className={`px-2 py-0.5 rounded text-xs font-medium ${map[k] || map.pending}`}>{txt}</span>;
}

export default function ConciliacaoBancaria() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [instances, setInstances] = useState<string[]>([]);
  const [instance, setInstance] = useState("");
  const [account, setAccount] = useState("");
  const [statements, setStatements] = useState<Statement[]>([]);
  const [selected, setSelected] = useState<Statement | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [me, setMe] = useState<string>("");
  const [busy, setBusy] = useState<string>("");
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Painel "Detalhes" do lançamento (linha expansível)
  const [detId, setDetId] = useState("");
  const [detData, setDetData] = useState<any>(null);
  const [detLoading, setDetLoading] = useState(false);
  // Importar via API de Extratos do BB (sem arquivo)
  const [bbOpen, setBbOpen] = useState(false);
  const [bbDe, setBbDe] = useState("");
  const [bbAte, setBbAte] = useState("");
  const [bbMsg, setBbMsg] = useState("");

  // filtro / ordenação / paginação da tabela de lançamentos
  const [filterText, setFilterText] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  // campos de pesquisa dedicados (nome, valor, data) — situação usa filterStatus
  const [fNome, setFNome] = useState("");
  const [fValor, setFValor] = useState("");
  const [fData, setFData] = useState("");
  // seleção em lote (ignorar vários de uma vez)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sortKey, setSortKey] = useState<"date" | "name" | "amount" | "status" | "title">("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);
  const pageSize = 20;

  // modal de conciliação
  const [modalItem, setModalItem] = useState<Item | null>(null);
  // CONCILIACAO EM CONJUNTO (16/09/2026): 2+ lancamentos selecionados quitando um
  // mesmo titulo. `modalGroup` guarda os lancamentos; `modalItem` vira um item
  // sintetico com a SOMA (o carrinho e as travas funcionam iguais).
  const [modalGroup, setModalGroup] = useState<Item[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [obsConc, setObsConc] = useState("");
  const [tab, setTab] = useState<"sug" | "search" | "novo">("sug");
  const [novo, setNovo] = useState<any>({});
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<Title[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  // FASE 3.4c - autocomplete de fornecedor (cadastro) e categoria (DRE) no Criar Novo
  const [supSug, setSupSug] = useState<any[]>([]);
  const [supNovo, setSupNovo] = useState(false);
  const [catSug, setCatSug] = useState<any[]>([]);
  const supTimer = useRef<any>(null);
  const catTimer = useRef<any>(null);
  // FASE 3.4h - categoria DRE por titulo no carrinho de conciliacao
  const [cartCatSug, setCartCatSug] = useState<{ idx: number; list: any[] } | null>(null);
  const cartCatTimer = useRef<any>(null);
  const buscarCatCarrinho = (idx: number, v: string) => {
    if (cartCatTimer.current) clearTimeout(cartCatTimer.current);
    cartCatTimer.current = setTimeout(async () => {
      try {
        const r = await fetch("/api/reconciliation/dre-categories?q=" + encodeURIComponent(v.trim()), { credentials: "include" });
        const j = await r.json();
        setCartCatSug({ idx, list: j.categories || [] });
      } catch { setCartCatSug(null); }
    }, 250);
  };
  const buscarFornecedores = (v: string) => {
    if (supTimer.current) clearTimeout(supTimer.current);
    const q = v.trim();
    if (q.length < 2) { setSupSug([]); setSupNovo(false); return; }
    supTimer.current = setTimeout(async () => {
      try {
        const r = await fetch("/api/reconciliation/suppliers/search?q=" + encodeURIComponent(q), { credentials: "include" });
        const j = await r.json();
        const list = j.suppliers || [];
        setSupSug(list);
        setSupNovo(list.length === 0 && q.length >= 3);
      } catch { setSupSug([]); }
    }, 250);
  };
  // Busca clientes no cadastro p/ o campo Cliente de Conta a Receber (nome/razao/cnpj/cpf).
  // Antes o campo era texto livre e o titulo nascia sem customer_id.
  const [custSug, setCustSug] = useState<any[]>([]);
  const custTimer = useRef<any>(null);
  const buscarClientes = (v: string) => {
    if (custTimer.current) clearTimeout(custTimer.current);
    const q = v.trim();
    if (q.length < 2) { setCustSug([]); return; }
    custTimer.current = setTimeout(async () => {
      try {
        const r = await fetch("/api/reconciliation/customers/search?q=" + encodeURIComponent(q), { credentials: "include" });
        const j = await r.json();
        setCustSug(Array.isArray(j.customers) ? j.customers : []);
      } catch { setCustSug([]); }
    }, 250);
  };
  const buscarCategorias = (v: string) => {
    if (catTimer.current) clearTimeout(catTimer.current);
    const q = v.trim();
    catTimer.current = setTimeout(async () => {
      try {
        const r = await fetch("/api/reconciliation/dre-categories?q=" + encodeURIComponent(q), { credentials: "include" });
        const j = await r.json();
        const list = j.categories || [];
        setCatSug(list);
        // FASE 3.4m - se o texto casa exatamente com uma categoria, resolve o id
        // automaticamente (habilita "Criar e Conciliar" sem exigir novo clique).
        const ql = q.toLowerCase();
        const codeTok = q.split(/\s+/)[0].toLowerCase();
        const hit = list.find((c: any) => `${c.code} ${c.name}`.toLowerCase() === ql || String(c.name).toLowerCase() === ql || String(c.code).toLowerCase() === codeTok);
        if (hit) setNovo((prev: any) => (prev && !prev.chartAccountId ? { ...prev, chartAccountId: hit.id } : prev));
      } catch { setCatSug([]); }
    }, 250);
  };

  useEffect(() => {
    fetch("/api/reconciliation/filters", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => { setAccounts(d.accounts || []); setInstances(d.instances || []); })
      .catch(() => {});
    fetch("/api/auth/user", { credentials: "include" })
      .then((r) => r.ok ? r.json() : null)
      .then((u) => setMe((u && (u.email || u.username || u.name)) || "conciliacao-2.0"))
      .catch(() => setMe("conciliacao-2.0"));
  }, []);

  const loadStatements = () => {
    setLoadingList(true);
    const qs = new URLSearchParams();
    if (instance) qs.set("instanceId", instance);
    if (account) qs.set("accountId", account);
    return fetch("/api/reconciliation/statements?" + qs.toString(), { credentials: "include" })
      .then((r) => r.json())
      .then((d) => setStatements(d.statements || []))
      .catch(() => setStatements([]))
      .finally(() => setLoadingList(false));
  };
  useEffect(() => {
    loadStatements();
    if (selected?.id === "__pendentes__" || selected?.id === "__ledger__") loadDetail(selected);
    else if (account) openLedger(); // livro da conta é a visão padrão ao escolher a conta
  }, [instance, account]);

  // ABA DE TOPO: "Conciliar" (a tela de sempre) x "Relatórios" (modulo fixo de
  // relatorios de conciliacao). Read-only, nao interfere na conciliacao.
  const [abaTopo, setAbaTopo] = useState<"conciliar" | "relatorios">("conciliar");
  // CIELO (Extrato Eletrônico): painel de repasses aberto na direita (id do arquivo ou "__all__")
  const [cieloView, setCieloView] = useState<string | null>(null);
  const cieloReloadRef = useRef<null | (() => void)>(null);

  const accountOptions = useMemo(
    () => accounts.filter((a) => !instance || a.omie_instance_id === instance),
    [accounts, instance]
  );

  const loadDetail = (s: Statement) => {
    setLoadingDetail(true);
    const qs = new URLSearchParams({ ...(instance ? { instanceId: instance } : {}), ...(account ? { accountId: account } : {}) }).toString();
    const url = s.id === "__ledger__"
      ? "/api/reconciliation/ledger?" + qs
      : s.id === "__pendentes__"
      ? "/api/reconciliation/pending-items?" + qs
      : `/api/reconciliation/statements/${s.id}/items`;
    return fetch(url, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => { setDetail(d); try { cieloReloadRef.current && cieloReloadRef.current(); } catch {} })
      .catch(() => setDetail({ items: [], matchesByItem: {}, suggestions: {} }))
      .finally(() => setLoadingDetail(false));
  };
  const openStatement = (s: Statement) => { setCieloView(null); setSelected(s); setDetail(null); setPage(0); setFilterText(""); setFilterStatus(""); loadDetail(s); };
  // Livro único da conta: cada lançamento uma vez, todos os status (visão padrão).
  // Abre SEMPRE ordenado por data decrescente -> 1ª página = último lançamento.
  const openLedger = () => { setSortKey("date"); setSortDir("desc"); openStatement({ id: "__ledger__", file_name: "Livro da conta — todos os lançamentos" } as any); };
  // FASE 3.4b - visao consolidada: pendentes de todos os extratos da conta
  const openPendentes = () => openStatement({ id: "__pendentes__", file_name: "Pendentes — todos os extratos" } as any);
  const refresh = async () => { if (selected) await loadDetail(selected); await loadStatements(); };
  const openCielo = (id: string) => { setSelected(null); setDetail(null); setCieloView(id); };
  // Ir do repasse Cielo para o lançamento correspondente no Livro da conta
  const irParaItem = (itemId: string) => { setFilterText(""); setFNome(""); setFValor(""); setFData(""); setFilterStatus(""); openLedger(); setTimeout(() => setDetId(itemId), 800); };

  const post = async (url: string, body: any) => {
    const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j?.error) {
      // FIX 09/08/2026: o 422 da conciliacao explica QUAL titulo barrou (`problemas[]`)
      // e, quando o carrinho nao fecha, manda os numeros (`valorExtrato/totalTitulos/
      // diferenca`). Nada disso chegava na tela: o operador so via "Conciliacao nao
      // executada - nenhum titulo foi baixado." e nao tinha o que corrigir.
      const problemas = Array.isArray(j?.problemas) && j.problemas.length
        ? "\n\n- " + j.problemas.join("\n- ")
        : "";
      const numeros = j?.diferenca !== undefined && j?.valorExtrato !== undefined
        ? `\n\nExtrato ${fmtMoney(j.valorExtrato)} - carrinho ${fmtMoney(j.totalTitulos)} - diferenca ${fmtMoney(j.diferenca)}.`
        : "";
      throw new Error((j?.error || ("HTTP " + r.status)) + problemas + numeros);
    }
    return j;
  };

  // CIELO: estado/chamadas do Extrato Eletrônico (arquivos, repasses, casamento com o BB)
  const cielo = useCieloEdi({ me, post, refresh });
  cieloReloadRef.current = cielo.loadSugestoes;
  const doDeleteCielo = async (a: any) => {
    if (!window.confirm(`Remover o arquivo Cielo "${a.file_name || a.id}"? (só é permitido se nenhum repasse dele estiver conciliado)`)) return;
    try { await post(`/api/reconciliation/cielo-edi/arquivos/${a.id}/delete`, { by: me }); await cielo.loadArquivos(); await cielo.loadSugestoes(); if (cieloView === a.id) setCieloView("__all__"); }
    catch (e: any) { alert("Erro ao remover: " + e.message); }
  };

  const items: Item[] = detail?.items || [];
  const matchesByItem: Record<string, any[]> = detail?.matchesByItem || {};
  const suggestions: Record<string, any> = detail?.suggestions || {};

  // título/nome resolvido do item (p/ ordenação e exibição)
  const itemTitleStr = (it: Item): string => {
    const ms = matchesByItem[it.id] || [];
    if (ms.length) return String(ms[0].r_title || ms[0].p_title || "");
    const sg = suggestions[it.id];
    if (sg?.titles?.length) return String(sg.titles[0].title || "");
    return "";
  };
  const itemNameStr = (it: Item): string => {
    const L = parseLanc(it);
    return (L.contraparte || L.tipo || L.memo || "").trim();
  };

  const viewItems = useMemo(() => {
    let arr = items.slice();
    const q = filterText.trim().toLowerCase();
    if (q) {
      const qd = q.replace(/\D/g, "");
      arr = arr.filter((it) =>
        lancTexto(it).toLowerCase().includes(q) ||
        itemTitleStr(it).toLowerCase().includes(q) ||
        (qd && lancTexto(it).replace(/\D/g, "").includes(qd)) ||
        (qd && (it.document || "").replace(/\D/g, "").includes(qd)) ||
        (qd && String(it.amount).replace(/\D/g, "").includes(qd))
      );
    }
    if (filterStatus) arr = arr.filter((it) => (it.reconciliation_status || "pending") === filterStatus);
    // pesquisa dedicada: nome, valor, data
    const nq = fNome.trim().toLowerCase();
    if (nq) arr = arr.filter((it) => lancTexto(it).toLowerCase().includes(nq));
    const vq = fValor.trim().replace(/\D/g, "");
    if (vq) arr = arr.filter((it) => String(it.amount).replace(/\D/g, "").includes(vq));
    if (fData) arr = arr.filter((it) => String(it.transaction_date || "").slice(0, 10) === fData);
    const dir = sortDir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      let va: any, vb: any;
      if (sortKey === "date") { va = a.transaction_date || ""; vb = b.transaction_date || ""; }
      else if (sortKey === "amount") { va = num(a.amount); vb = num(b.amount); }
      else if (sortKey === "status") { va = a.reconciliation_status || "pending"; vb = b.reconciliation_status || "pending"; }
      else if (sortKey === "title") { va = itemTitleStr(a).toLowerCase(); vb = itemTitleStr(b).toLowerCase(); }
      else { va = itemNameStr(a).toLowerCase(); vb = itemNameStr(b).toLowerCase(); }
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });
    return arr;
  }, [items, matchesByItem, suggestions, filterText, filterStatus, fNome, fValor, fData, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(viewItems.length / pageSize));
  const curPage = Math.min(page, totalPages - 1);
  const pageItems = viewItems.slice(curPage * pageSize, curPage * pageSize + pageSize);
  useEffect(() => { setPage(0); }, [filterText, filterStatus, fNome, fValor, fData, sortKey, sortDir]);

  // ---- seleção em lote ----
  const canIgnore = (it: Item) => !it.is_mirror && (it.reconciliation_status || "pending") !== "reconciled";
  const eligibleView = useMemo(() => viewItems.filter(canIgnore), [viewItems]);
  const allEligibleSelected = eligibleView.length > 0 && eligibleView.every((it) => selectedIds.has(it.id));
  const toggleOne = (id: string) => setSelectedIds((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSelectedIds((s) => {
    const n = new Set(s);
    if (allEligibleSelected) eligibleView.forEach((it) => n.delete(it.id));
    else eligibleView.forEach((it) => n.add(it.id));
    return n;
  });
  useEffect(() => { setSelectedIds(new Set()); }, [selected]);

  const setSort = (k: typeof sortKey) => {
    if (sortKey === k) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(k); setSortDir("asc"); }
  };
  const Arrow = ({ k }: { k: typeof sortKey }) => <span className="text-gray-400">{sortKey === k ? (sortDir === "asc" ? " ▲" : " ▼") : ""}</span>;

  // ---- ações simples (ignore/undo) ----
  const doIgnore = async (item: Item) => {
    if (!window.confirm(`Ignorar este lançamento (${fmtMoney(item.amount)})? Não dá baixa em nada.`)) return;
    setBusy(item.id);
    try { await post(`/api/reconciliation/items/${item.id}/ignore`, { by: me }); await refresh(); }
    catch (e: any) { alert("Erro ao ignorar: " + e.message); }
    finally { setBusy(""); }
  };
  const doUndo = async (item: Item) => {
    const msg = item.reconciliation_group_id
      ? `Este lançamento foi conciliado EM CONJUNTO com outro(s). Desfazer reverte o GRUPO INTEIRO: todos os lançamentos do conjunto voltam a pendente e a baixa do título é estornada. Continuar?`
      : `Desfazer a conciliação/ignore deste lançamento? Reverte a baixa (o título volta a ficar em aberto).`;
    if (!window.confirm(msg)) return;
    setBusy(item.id);
    try { await post(`/api/reconciliation/items/${item.id}/undo`, { by: me }); await refresh(); }
    catch (e: any) { alert("Erro ao desfazer: " + e.message); }
    finally { setBusy(""); }
  };
  const doIgnoreBatch = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    if (!window.confirm(`Ignorar ${ids.length} lançamento(s) selecionado(s)? Não dá baixa em nada.`)) return;
    setBusy("batch");
    try {
      const r = await post(`/api/reconciliation/items/ignore-batch`, { ids, by: me });
      setSelectedIds(new Set());
      await refresh();
      if (r?.skippedReconciled) alert(`${r.ignored} ignorado(s). ${r.skippedReconciled} já conciliado(s) foram pulados (desfaça antes de ignorar).`);
    } catch (e: any) { alert("Erro ao ignorar em lote: " + e.message); }
    finally { setBusy(""); }
  };

  // ---- ações em lote MANUAIS (não rodam na importação) ----
  // Prévia (dryRun) → confirma → aplica. Dá baixa nos títulos correspondentes.
  const runBatch = async (endpoint: string, label: string) => {
    setBusy("batch");
    try {
      const prev = await post(endpoint, { by: me, dryRun: true });
      const n = Number(prev.conciliados || prev.candidatos || 0);
      if (!n) { alert(`${label}: nenhum lançamento pendente elegível agora.`); return; }
      if (!window.confirm(`${label}: ${n} lançamento(s) elegível(is). Conciliar agora? Isso dá baixa nos títulos correspondentes.`)) return;
      const r = await post(endpoint, { by: me, dryRun: false });
      alert(`${label}: ${Number(r.conciliados || 0)} conciliado(s).` + (r.ambiguos ? ` ${r.ambiguos} ambíguo(s).` : "") + (r.erros?.length ? ` ${r.erros.length} erro(s).` : ""));
      await refresh();
    } catch (e: any) { alert(`Erro (${label}): ` + e.message); }
    finally { setBusy(""); }
  };

  // ---- limpeza de duplicatas legadas (colapsa em uma linha; reversível) ----
  const runDedup = async () => {
    setBusy("batch");
    try {
      const prev = await post("/api/reconciliation/dedup-canonical", { by: me, dryRun: true, accountId: account || null });
      const n = Number(prev.linhasParaEspelhar || 0);
      const gm = Number(prev.gruposMultiReconciliadas || 0);
      const ls = Number(prev.linhasDeSaldo || 0);
      const rc = Number(prev.repassesCobranca || 0);
      if (!n && !gm && !ls && !rc) { alert("Nenhuma duplicata legada encontrada."); return; }
      if (!n && !ls && !rc) { alert(`Nenhuma linha a colapsar. ${gm} grupo(s) com mais de uma conciliada precisam de conferência manual (possível baixa dupla).`); return; }
      if (!window.confirm(`Deduplicar: ${prev.gruposDuplicados} grupo(s) duplicado(s); ${n} linha(s) viram "já importado" (espelho).`
        + (ls ? `\n${ls} linha(s) informativa(s) de saldo saem do saldo (não são lançamento).` : "")
        + (rc ? `\n${rc} repasse(s) de cobrança do BB viram "ignorado" (boletos já baixados pelo webhook; continuam no saldo).` : "")
        + ` Não apaga nada e é reversível.`
        + (gm ? `\n${gm} grupo(s) com >1 conciliada serão PULADOS p/ conferência manual.` : "") + `\nAplicar?`)) return;
      const r = await post("/api/reconciliation/dedup-canonical", { by: me, dryRun: false, accountId: account || null });
      alert(`Deduplicação: ${Number(r.espelhados || 0)} linha(s) colapsada(s).`
        + (r.linhasDeSaldo ? ` ${r.linhasDeSaldo} linha(s) de saldo retirada(s) do cálculo.` : "")
        + (r.repassesCobranca ? ` ${r.repassesCobranca} repasse(s) de cobrança ignorado(s).` : "")
        + (r.gruposMultiReconciliadas ? ` ${r.gruposMultiReconciliadas} grupo(s) p/ conferência manual.` : ""));
      await refresh();
    } catch (e: any) { alert("Erro (deduplicar): " + e.message); }
    finally { setBusy(""); }
  };

  // ---- modal de conciliação (carrinho) ----
  const openModal = (it: Item) => {
    setModalItem(it); setCart([]); setObsConc(""); setTab("sug"); setSearchQ(""); setSearchResults([]); setCartCatSug(null);
  };
  // Abre o modal com os lancamentos SELECIONADOS somados (2 a 20, todos pendentes,
  // mesmo sentido). O titulo e baixado uma unica vez pelo total; cada lancamento
  // guarda a sua fatia. Desfazer qualquer um desfaz o conjunto.
  const groupSel = useMemo(() => items.filter((it) => selectedIds.has(it.id) && (it.reconciliation_status || "pending") === "pending" && !it.is_mirror), [items, selectedIds]);
  const groupTipos = useMemo(() => new Set(groupSel.map((it) => (it.type === "C" ? "C" : "D"))), [groupSel]);
  const canGroup = groupSel.length >= 2 && groupSel.length <= 20 && groupTipos.size === 1 && groupSel.length === selectedIds.size;
  const groupSum = groupSel.reduce((acc, it) => acc + Math.abs(num(it.amount)), 0);
  const openGroupModal = () => {
    if (groupSel.length < 2) { alert("Selecione pelo menos 2 lançamentos pendentes para conciliar em conjunto."); return; }
    if (groupTipos.size !== 1) { alert("Crédito e débito não se combinam: selecione lançamentos do mesmo sentido."); return; }
    if (groupSel.length !== selectedIds.size) { alert("Só lançamentos PENDENTES entram na conciliação em conjunto. Desmarque os conciliados/ignorados."); return; }
    const ordenados = groupSel.slice().sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date)));
    const sint: Item = {
      id: "__grupo__", transaction_date: ordenados[ordenados.length - 1].transaction_date, amount: groupSum.toFixed(2),
      type: ordenados[0].type, description: `${ordenados.length} lançamentos em conjunto`, document: "", reconciliation_status: "pending", matched_at: null, notes: null,
    };
    setModalGroup(ordenados); setModalItem(sint); setCart([]); setObsConc(""); setTab("sug"); setSearchQ(""); setSearchResults([]); setCartCatSug(null);
  };
  const closeModal = () => { setModalItem(null); setModalGroup([]); setCart([]); setCartCatSug(null); setObsConc(""); };
  const isGroupModal = modalGroup.length >= 2;
  // Sugestoes do conjunto = uniao das sugestoes de cada lancamento (sem repetir titulo)
  const groupSuggestion = useMemo(() => {
    if (!isGroupModal) return null;
    const seen = new Set<string>(); const titles: Title[] = [];
    let counterparty: any = null; let pix: any = null;
    for (const it of modalGroup) {
      const sg = suggestions[it.id]; if (!sg) continue;
      if (!counterparty && sg.counterparty) counterparty = sg.counterparty;
      if (!pix && sg.pix) pix = sg.pix;
      for (const t of (sg.titles || []) as Title[]) { const k = t.kind + ":" + t.id; if (seen.has(k)) continue; seen.add(k); titles.push(t); }
    }
    titles.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    return { titles, counterparty, pix };
  }, [isGroupModal, modalGroup, suggestions]);
  const itemAmt = modalItem ? Math.abs(num(modalItem.amount)) : 0;
  const cartTotal = cart.reduce((s, c) => s + (num(c.amount) + num(c.interest) - num(c.discount)), 0);
  const delta = Math.round((itemAmt - cartTotal) * 100) / 100;

  const addToCart = (t: Title) => {
    setCart((prev) => {
      if (prev.some((c) => c.id === t.id && c.kind === t.kind)) return prev;
      // Valor padrao = saldo em aberto do PROPRIO titulo (restante), nao o valor do extrato.
      // Se o extrato cobre varios titulos, o usuario adiciona os demais ate zerar o delta.
      const saldoTitulo = num(t.restante) > 0 ? num(t.restante) : Math.abs(num(t.amount));
      const defAmt = Math.round(saldoTitulo * 100) / 100;
      return [...prev, { kind: t.kind, id: t.id, title: t.title, name: t.name, amount: defAmt, interest: 0, discount: 0, chartAccountId: (t.chartAccountId as string) || "", chartLabel: (t.chartLabel as string) || "" }];
    });
  };
  const removeCart = (idx: number) => { setCart((prev) => prev.filter((_, i) => i !== idx)); setCartCatSug(null); };
  const setCartField = (idx: number, field: "amount" | "interest" | "discount", val: string) =>
    setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, [field]: num(val) } : c)));

  const searchTitles = async (q: string) => {
    if (!modalItem) return;
    setSearchLoading(true);
    try {
      const type = modalItem.type === "C" ? "C" : "D";
      const r = await fetch(`/api/reconciliation/titles/search?type=${type}&q=${encodeURIComponent(q)}`, { credentials: "include" });
      const j = await r.json();
      setSearchResults(j.titles || []);
    } catch { setSearchResults([]); }
    finally { setSearchLoading(false); }
  };

  const confirmReconcile = async () => {
    if (!modalItem || !cart.length) return;
    if (Math.abs(delta) >= 0.01) { alert(`O total do carrinho (${fmtMoney(cartTotal)}) precisa igualar o valor do extrato (${fmtMoney(itemAmt)}). Δ = ${fmtMoney(delta)}.`); return; }
    if (cart.some((c) => c.kind === "payable" && !c.chartAccountId)) { alert("Selecione a categoria DRE de todos os títulos a pagar do carrinho. Nenhuma baixa sem categoria."); return; }
    const titlesBody = cart.map((c) => ({ kind: c.kind, id: c.id, amount: num(c.amount), interest: num(c.interest), discount: num(c.discount), chartAccountId: c.chartAccountId || null }));
    if (isGroupModal) {
      if (!window.confirm(`Conciliar EM CONJUNTO ${modalGroup.length} lançamentos (total ${fmtMoney(itemAmt)}) com ${cart.length} título(s)? O título é baixado uma única vez pelo total; os lançamentos ficam vinculados como um conjunto.`)) return;
      setBusy(modalItem.id);
      try {
        await post(`/api/reconciliation/items/reconcile-group`, { by: me, itemIds: modalGroup.map((g) => g.id), titles: titlesBody, observacao: obsConc.trim() || null });
        closeModal();
        setSelectedIds(new Set());
        await refresh();
      } catch (e: any) { alert("Erro ao conciliar em conjunto: " + e.message); }
      finally { setBusy(""); }
      return;
    }
    if (!window.confirm(`Conciliar ${fmtMoney(itemAmt)} com ${cart.length} título(s)? Isso DÁ BAIXA (marca como pago).`)) return;
    setBusy(modalItem.id);
    try {
      await post(`/api/reconciliation/items/${modalItem.id}/reconcile`, {
        by: me,
        titles: titlesBody,
        observacao: obsConc.trim() || null,
      });
      closeModal();
      await refresh();
    } catch (e: any) { alert("Erro ao conciliar: " + e.message); }
    finally { setBusy(""); }
  };

  const initNovo = () => {
    if (!modalItem) return;
    const d = (() => { try { return new Date(modalItem.transaction_date).toISOString().slice(0, 10); } catch { return ""; } })();
    setNovo({
      tipo: modalItem.type === "C" ? "receber" : "pagar",
      // pre-preenche com a CONTRAPARTE do extrato (nome do favorecido/pagador),
      // nao com o historico bruto; documento vem do CPF/CNPJ do lancamento.
      name: parseLanc(modalItem).contraparte || modalItem.description || "",
      document: parseLanc(modalItem).doc || "",
      customerId: "",
      amount: itemAmt,
      issueDate: d, dueDate: d,
      description: [parseLanc(modalItem).tipo, modalItem.description].filter(Boolean).join(" — "),
      category: "",
      chartAccountId: "",
      omieInstanceId: instance || "",
    });
    setSupSug([]); setSupNovo(false); setCatSug([]);
  };
  const createAndReconcile = async () => {
    if (!modalItem) return;
    const amt = num(novo.amount);
    if (!(amt > 0)) { alert("Informe um valor válido."); return; }
    if (!String(novo.name || "").trim()) { alert("Informe o nome do " + (novo.tipo === "receber" ? "cliente" : "fornecedor") + "."); return; }
    if (!novo.chartAccountId && !String(novo.category || "").trim()) { alert("Selecione ou preencha a categoria DRE (plano de contas). Nenhuma conta pode ser criada sem categoria."); return; }
    if (!window.confirm(`Criar ${novo.tipo === "receber" ? "conta a receber" : "conta a pagar"} de ${fmtMoney(amt)} e CONCILIAR (dar baixa) com este lançamento?`)) return;
    setBusy(modalItem.id);
    try {
      await post(`/api/reconciliation/items/${modalItem.id}/create-and-reconcile`, {
        by: me, tipo: novo.tipo, name: novo.name, document: novo.document, customerId: novo.customerId || null,
        amount: amt, issueDate: novo.issueDate || null, dueDate: novo.dueDate || null,
        description: novo.description, category: novo.category || null, chartAccountId: novo.chartAccountId || null, omieInstanceId: novo.omieInstanceId || null,
        observacao: obsConc.trim() || null,
      });
      closeModal(); await refresh();
    } catch (e: any) { alert("Erro ao criar/conciliar: " + e.message); }
    finally { setBusy(""); }
  };

  // Editar/limpar a observacao de um lancamento ja conciliado.
  const editarObs = async (it: Item) => {
    const atual = it.observacao_conciliacao || "";
    const nova = window.prompt("Observação da conciliação (deixe em branco para apagar):", atual);
    if (nova === null || nova.trim() === atual.trim()) return;
    setBusy(it.id);
    try { await post(`/api/reconciliation/items/${it.id}/observacao`, { by: me, observacao: nova.trim() || null }); await refresh(); }
    catch (e: any) { alert("Erro ao salvar observação: " + e.message); }
    finally { setBusy(""); }
  };

  // ---- OFX / delete ----
  const onPickOfx = () => {
    if (!account) { alert("Selecione a CONTA (no filtro acima) antes de importar o OFX."); return; }
    fileRef.current?.click();
  };
  const onOfxFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const j = await post("/api/reconciliation/import-ofx", { ofxText: text, accountId: account, by: me, fileName: file.name });
      alert(`OFX importado: ${j.inserted} lançamento(s) novo(s)`
        + (j.espelhados ? `, ${j.espelhados} já existia(m)` : "")
        + (j.enriquecidos ? `, ${j.enriquecidos} lançamento(s) já existentes ganharam os detalhes do arquivo` : "")
        + (j.linhasDeSaldo ? `.\n${j.linhasDeSaldo} linha(s) informativa(s) de saldo do arquivo foram ignoradas (não são lançamento)` : "")
        + (j.repassesCobranca ? `.\n${j.repassesCobranca} repasse(s) de cobrança do BB entraram como ignorados (boletos já baixados pelo webhook)` : "")
        + (j.inserted ? `.\nCréditos ${fmtMoney(j.totalCredits)} · Débitos ${fmtMoney(j.totalDebits)}` : "."));
      await loadStatements();
      if (j.statementId) openStatement({ id: j.statementId, file_name: j.fileName, source: "ofx", start_date: j.period?.start, end_date: j.period?.end, items: j.inserted, reconciled: 0, ignored: 0, account_name: j.account, omie_instance_id: j.instance } as any);
    } catch (err: any) { alert("Erro ao importar OFX: " + err.message); }
    finally { setImporting(false); }
  };

  // ---- Painel "Detalhes" do lançamento ------------------------------------
  // Mostra TUDO: o que veio do banco (todas as tags do OFX), o que foi derivado
  // do texto (contraparte/CPF/CNPJ/hora) e o cruzamento com o sistema.
  const toggleDetalhe = async (it: Item) => {
    if (detId === it.id) { setDetId(""); setDetData(null); return; }
    setDetId(it.id); setDetData(null); setDetLoading(true);
    try {
      const r = await fetch(`/api/reconciliation/items/${it.id}/detalhe`, { credentials: "include" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || "falha ao carregar detalhes");
      setDetData(j);
    } catch (e: any) { setDetData({ erro: e.message }); }
    finally { setDetLoading(false); }
  };

  // ---- Importar via API de EXTRATOS do BB ---------------------------------
  // Puxa o extrato direto do banco (sem arquivo). Traz MAIS dados que o OFX:
  // contraparte, CPF/CNPJ e data/hora de cada lançamento.
  const abrirBbApi = () => {
    if (!account) { alert("Selecione a CONTA (no filtro acima) antes de importar pela API do BB."); return; }
    setBbDe(diaMaisBR(-30));
    setBbAte(hojeBR());
    setBbMsg(""); setBbOpen(true);
  };
  const bbDiag = async () => {
    setImporting(true); setBbMsg("Testando conexão com o BB…");
    try {
      const r = await fetch(`/api/reconciliation/bb-extrato/diag?accountId=${encodeURIComponent(account)}&de=${bbDe}&ate=${bbAte}`, { credentials: "include" });
      const j = await r.json();
      setBbMsg(j.ok
        ? `✅ Conexão OK (${j.ambiente}) — ${j.lancamentos} lançamento(s) na 1ª página do período. Credencial: ${j.credenciais?.origem}.`
        : `❌ Falhou na etapa "${j.etapa}"${j.status ? ` (HTTP ${j.status})` : ""}: ${j.erro}\nCredencial usada: ${j.credenciais?.origem || "nenhuma"}.`);
    } catch (e: any) { setBbMsg("Erro: " + e.message); }
    finally { setImporting(false); }
  };
  const bbImportar = async () => {
    if (!window.confirm(`Importar o extrato da conta pela API do BB de ${fmtDate(bbDe)} a ${fmtDate(bbAte)}?\nLançamentos já importados entram como "já importado" (espelho) — não duplica nem dá baixa.`)) return;
    setImporting(true); setBbMsg("Consultando o BB…");
    try {
      const j = await post("/api/reconciliation/import-bb-api", { accountId: account, de: bbDe, ate: bbAte, by: me });
      if (!j.statementId) { setBbMsg(j.message || "Nenhum lançamento no período."); return; }
      setBbOpen(false);
      alert(`Extrato importado pela API do BB: ${j.inserted} lançamento(s) novo(s)` + (j.espelhados ? `, ${j.espelhados} já existia(m)` : "") + (j.inserted ? `.\nCréditos ${fmtMoney(j.totalCredits)} · Débitos ${fmtMoney(j.totalDebits)}` : "."));
      await loadStatements();
      openStatement({ id: j.statementId, file_name: j.fileName, source: "bb-api", start_date: j.periodo?.de, end_date: j.periodo?.ate, items: j.inserted, reconciled: 0, ignored: 0, account_name: j.account, omie_instance_id: j.instance } as any);
    } catch (e: any) { setBbMsg("Erro ao importar: " + e.message); }
    finally { setImporting(false); }
  };

  const doDeleteStatement = async (s: Statement, e?: any) => {
    if (e) e.stopPropagation();
    if ((s.reconciled || 0) > 0) { alert(`Este extrato tem ${s.reconciled} item(ns) já conciliado(s). Desfaça as conciliações antes de remover.`); return; }
    if (!window.confirm(`Remover o extrato "${s.file_name || s.id}" e seus ${s.items} lançamento(s)?\nNão afeta títulos (não há baixa). Você pode reimportar o OFX depois.`)) return;
    setBusy("stmt:" + s.id);
    try {
      await post(`/api/reconciliation/statements/${s.id}/delete`, { by: me });
      if (selected?.id === s.id) { setSelected(null); setDetail(null); }
      await loadStatements();
    } catch (err: any) { alert("Erro ao remover extrato: " + err.message); }
    finally { setBusy(""); }
  };

  const pend = viewItems.filter((i) => !i.is_mirror && (i.reconciliation_status || "pending") === "pending").length;
  const conc = viewItems.filter((i) => i.reconciliation_status === "reconciled").length;

  return (
    <div className="p-6">
      <BackToDashboardButton />
      <div className="flex items-center gap-2 mb-4">
        <h1 className="text-2xl font-bold text-green-700">⇄ Conciliação</h1>
        {me ? <span className="text-xs text-gray-400">operador: {me}</span> : null}
      </div>

      {/* ABAS: Conciliar | Relatórios ------------------------------------- */}
      <div className="flex gap-1 flex-wrap border-b mb-4 no-print">
        {[{ id: "conciliar", label: "⇄ Conciliar" }, { id: "relatorios", label: "📊 Relatórios de Conciliação" }].map((t) => (
          <button key={t.id} onClick={() => setAbaTopo(t.id as any)}
            className={`px-4 py-2 text-sm rounded-t-md border border-b-0 -mb-px ${
              abaTopo === t.id ? "bg-white font-semibold text-green-700 border-gray-300" : "bg-gray-50 text-gray-600 border-transparent hover:bg-gray-100"}`}
            data-testid={`tab-topo-${t.id}`}>{t.label}</button>
        ))}
      </div>

      {abaTopo === "relatorios" ? (
        <RelatorioConciliacao contaInicial={account} embutido />
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <select value={instance} onChange={(e) => { setInstance(e.target.value); setAccount(""); }} className="border rounded px-3 py-2 text-sm">
          <option value="">Todas as instâncias</option>
          {instances.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <select value={account} onChange={(e) => setAccount(e.target.value)} className="border rounded px-3 py-2 text-sm">
          <option value="">Todas as contas</option>
          {accountOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <div className="flex-1" />
        <button onClick={() => runBatch("/api/reconciliation/conciliar-tarifas", "Conciliar tarifas do BB")} disabled={busy === "batch"} title="Concilia (dá baixa) as tarifas bancárias do BB pendentes — ação manual, não roda na importação" className="px-3 py-2 text-sm rounded border text-gray-700 hover:bg-gray-50 disabled:opacity-50">🧾 Conciliar tarifas BB</button>
        <button onClick={() => runBatch("/api/reconciliation/conciliar-pix-webhook", "Conciliar PIX recebidos")} disabled={busy === "batch"} title="Vincula os PIX recebidos já baixados via webhook aos títulos — ação manual, não roda na importação" className="px-3 py-2 text-sm rounded border text-gray-700 hover:bg-gray-50 disabled:opacity-50">↔ Conciliar PIX recebidos</button>
        <button onClick={runDedup} disabled={busy === "batch"} title="Colapsa duplicatas legadas (mesma transação em várias linhas) em uma só — reversível, não apaga nada" className="px-3 py-2 text-sm rounded border text-gray-700 hover:bg-gray-50 disabled:opacity-50">🧹 Deduplicar</button>
        <CieloBotoes c={cielo} />
        <input ref={fileRef} type="file" accept=".ofx,.OFX,text/plain" className="hidden" onChange={onOfxFile} />
        <button onClick={onPickOfx} disabled={importing} title={account ? "Importar arquivo .ofx do banco" : "Selecione a conta antes de importar"} className="px-3 py-2 text-sm rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">{importing ? "Importando…" : "⬆ Importar OFX"}</button>
        <button onClick={abrirBbApi} disabled={importing} title={account ? "Puxar o extrato direto do Banco do Brasil (traz contraparte, CPF/CNPJ e hora)" : "Selecione a conta antes de importar"} className="px-3 py-2 text-sm rounded border border-yellow-500 text-yellow-800 bg-yellow-50 hover:bg-yellow-100 disabled:opacity-50">🏦 Importar via BB API</button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
        <div className="border rounded-lg overflow-hidden">
          <div className="px-4 py-2 border-b bg-gray-50 font-semibold text-sm">Extratos Importados</div>
          <div className="max-h-[74vh] overflow-auto divide-y">
            {loadingList && <div className="p-4 text-sm text-gray-400">Carregando…</div>}
            {!loadingList && statements.length === 0 && <div className="p-4 text-sm text-gray-400">Nenhum extrato.</div>}
            {!loadingList && (
              <button onClick={openLedger} className={`w-full text-left px-4 py-3 hover:bg-green-100 ${selected?.id === "__ledger__" ? "bg-green-100" : "bg-green-50"}`}>
                <div className="text-sm font-medium">📒 Livro da conta — todos os lançamentos</div>
                <div className="text-xs text-gray-500 mt-0.5">Cada lançamento uma única vez, com status (visão fiel do extrato){account ? " da conta selecionada" : " — selecione a conta"}</div>
              </button>
            )}
            {!loadingList && statements.length > 0 && (
              <button onClick={openPendentes} className={`w-full text-left px-4 py-3 hover:bg-amber-100 ${selected?.id === "__pendentes__" ? "bg-amber-100" : "bg-amber-50"}`}>
                <div className="text-sm font-medium">⏳ Pendentes — todos os extratos</div>
                <div className="text-xs text-gray-500 mt-0.5">Tudo que ainda não foi conciliado, de todas as importações{account ? " da conta selecionada" : ""}</div>
              </button>
            )}
            {statements.map((s) => (
              <div key={s.id} className={`relative group ${selected?.id === s.id ? "bg-green-50" : ""}`}>
                <button onClick={() => openStatement(s)} className="w-full text-left px-4 py-3 hover:bg-green-50">
                  <div className="text-sm font-medium truncate pr-6">📄 {s.file_name || s.id}</div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {fmtDate(s.start_date)} → {fmtDate(s.end_date)} · {s.items} itens · <span className="text-green-600">{s.reconciled} conciliados</span>
                    {s.ignored ? <span className="text-gray-400"> · {s.ignored} ignorados</span> : null}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-0.5">{s.account_name || ""}{s.omie_instance_id ? ` · ${s.omie_instance_id}` : ""}{s.source ? ` · ${s.source}` : ""}</div>
                </button>
                <button onClick={(e) => doDeleteStatement(s, e)} disabled={busy === "stmt:" + s.id} title={(s.reconciled || 0) > 0 ? "Desfaça as conciliações antes de remover" : "Remover extrato importado"} className="absolute top-2 right-2 text-gray-300 hover:text-red-600 text-sm disabled:opacity-40">🗑</button>
              </div>
            ))}
            <CieloLista c={cielo} ativo={cieloView} onOpen={openCielo} onDelete={doDeleteCielo} />
          </div>
        </div>

        <div className="border rounded-lg overflow-hidden">
          <div className="px-4 py-2 border-b bg-gray-50 flex flex-wrap items-center gap-2">
            <span className="font-semibold text-sm">{cieloView ? (cieloView === "__all__" ? "Repasses Cielo — todos os arquivos" : `Extrato Cielo — ${cielo.arquivos.find((a: any) => a.id === cieloView)?.file_name || ""}`) : selected ? `${selected.file_name || "Extrato"}` : "Selecione um extrato"}</span>
            {selected && <span className="text-xs text-gray-500">{viewItems.length} lançamentos · <span className="text-amber-600">{pend} pend.</span> · <span className="text-green-600">{conc} conc.</span></span>}
            <div className="flex-1" />
            {selected && (
              <>
                {selectedIds.size >= 2 && (
                  <button onClick={openGroupModal} disabled={busy === "batch" || !canGroup}
                    title={canGroup ? `Concilia os ${groupSel.length} lançamentos selecionados juntos contra um mesmo título (soma ${fmtMoney(groupSum)})` : groupTipos.size > 1 ? "Selecione lançamentos do mesmo sentido (só créditos ou só débitos)" : groupSel.length !== selectedIds.size ? "Só lançamentos pendentes entram no conjunto" : "Selecione de 2 a 20 lançamentos pendentes"}
                    className="px-2.5 py-1 rounded bg-green-600 hover:bg-green-700 text-white text-xs font-medium disabled:opacity-50">
                    🔗 Conciliar em conjunto ({selectedIds.size}{canGroup ? ` · ${fmtMoney(groupSum)}` : ""})
                  </button>
                )}
                {selectedIds.size > 0 && (
                  <button onClick={doIgnoreBatch} disabled={busy === "batch"} className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-600 text-white text-xs font-medium disabled:opacity-50">
                    {busy === "batch" ? "Ignorando…" : `Ignorar selecionados (${selectedIds.size})`}
                  </button>
                )}
                <input value={fNome} onChange={(e) => setFNome(e.target.value)} placeholder="Nome…" className="border rounded px-2 py-1 text-xs w-40" />
                <input value={fValor} onChange={(e) => setFValor(e.target.value)} placeholder="Valor…" inputMode="decimal" className="border rounded px-2 py-1 text-xs w-24" />
                <input type="date" value={fData} onChange={(e) => setFData(e.target.value)} className="border rounded px-2 py-1 text-xs" title="Filtrar por data" />
                <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className="border rounded px-2 py-1 text-xs">
                  <option value="">Todas as situações</option>
                  <option value="pending">Pendentes</option>
                  <option value="reconciled">Conciliados</option>
                  <option value="ignored">Ignorados</option>
                </select>
                <input value={filterText} onChange={(e) => setFilterText(e.target.value)} placeholder="Busca geral (título, doc)…" className="border rounded px-2 py-1 text-xs w-40" />
                {(fNome || fValor || fData || filterStatus || filterText) && (
                  <button onClick={() => { setFNome(""); setFValor(""); setFData(""); setFilterStatus(""); setFilterText(""); }} className="text-xs text-gray-500 underline">limpar</button>
                )}
              </>
            )}
          </div>
          {cieloView && <CieloPainel c={cielo} arquivoId={cieloView} accounts={accounts} onIrParaItem={irParaItem} />}
          {!selected && !cieloView && <div className="p-8 text-center text-gray-400">Selecione um extrato na lista ao lado</div>}
          {selected && loadingDetail && <div className="p-8 text-center text-gray-400">Carregando itens…</div>}
          {selected && !loadingDetail && (
            <>
              <div className="max-h-[64vh] overflow-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white border-b z-10">
                    <tr className="text-left text-xs text-gray-500">
                      <th className="px-2 py-2 w-8"><input type="checkbox" checked={allEligibleSelected} onChange={toggleAll} title="Selecionar todos os elegíveis (não conciliados)" /></th>
                      <th className="px-3 py-2 cursor-pointer select-none" onClick={() => setSort("date")}>Data<Arrow k="date" /></th>
                      <th className="px-3 py-2 text-right cursor-pointer select-none" onClick={() => setSort("amount")}>Valor<Arrow k="amount" /></th>
                      <th className="px-3 py-2 cursor-pointer select-none" onClick={() => setSort("name")}>Nome / Descrição<Arrow k="name" /></th>
                      <th className="px-3 py-2 cursor-pointer select-none" onClick={() => setSort("status")}>Situação<Arrow k="status" /></th>
                      <th className="px-3 py-2 cursor-pointer select-none" onClick={() => setSort("title")}>Título / Sugestão<Arrow k="title" /></th>
                      <th className="px-3 py-2">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {pageItems.map((it) => {
                      const ms = matchesByItem[it.id] || [];
                      const sg = suggestions[it.id];
                      const isBusy = busy === it.id;
                      const st = it.reconciliation_status || "pending";
                      return (
                        <React.Fragment key={it.id}>
                        <tr className={`align-top ${selectedIds.has(it.id) ? "bg-amber-50" : ""}`}>
                          <td className="px-2 py-2">{canIgnore(it) && <input type="checkbox" checked={selectedIds.has(it.id)} onChange={() => toggleOne(it.id)} />}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{fmtDate(it.transaction_date)}</td>
                          <td className={`px-3 py-2 text-right whitespace-nowrap font-medium ${it.type === "C" ? "text-green-600" : "text-red-600"}`}>{it.type === "C" ? "+" : "−"}{fmtMoney(it.amount)}</td>
                          <td className="px-3 py-2 max-w-[320px]">
                            {(() => {
                              const L = parseLanc(it);
                              // linha 1 = CONTRAPARTE (quem pagou / quem recebeu); linha 2 = tipo do
                              // lancamento no banco + CPF/CNPJ + data/hora; linha 3 = nº do documento.
                              const l1 = L.contraparte || L.tipo || L.memo || "—";
                              const p2: string[] = [];
                              if (L.contraparte && L.tipo && L.contraparte.toLowerCase() !== L.tipo.toLowerCase()) p2.push(L.tipo);
                              else if (!L.contraparte && L.memo && L.memo.toLowerCase() !== L.tipo.toLowerCase()) p2.push(L.memo);
                              if (L.doc) p2.push(fmtDoc(L.doc));
                              const dh = [L.dia, L.hora].filter(Boolean).join(" ");
                              if (dh) p2.push(dh);
                              const full = [L.tipo, L.memo].filter(Boolean).join(" — ");
                              return (
                                <>
                                  <div className="truncate font-medium text-gray-800" title={full}>{l1}</div>
                                  {p2.length ? <div className="text-[11px] text-gray-500 truncate" title={full}>{p2.join(" · ")}</div> : null}
                                  {L.docBanco ? <div className="text-[10px] text-gray-400 truncate">Doc. {L.docBanco}</div> : null}
                                  <button onClick={() => toggleDetalhe(it)} className="mt-0.5 text-[11px] text-blue-600 hover:underline" title="Ver todos os dados deste lançamento">
                                    {detId === it.id ? "▾ ocultar detalhes" : "▸ detalhes"}
                                  </button>
                                </>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap"><StatusBadge s={st} /></td>
                          <td className="px-3 py-2">
                            {ms.length > 0 && (
                              <div className="space-y-1">
                                {it.reconciliation_group_id && (
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 text-[10px] font-medium" title="Conciliado em conjunto com outro(s) lançamento(s): o valor abaixo é a fatia deste lançamento no título. Desfazer reverte o conjunto inteiro.">🔗 em conjunto</span>
                                )}
                                {ms.map((m, idx) => (
                                  <div key={idx} className="text-xs">
                                    <span className="text-gray-500">{m.receivable_id ? "Receber" : "Pagar"} </span>
                                    <span className="font-medium">{m.r_title || m.p_title || "—"}</span>{" "}
                                    <span className="text-gray-600">{m.r_name || m.p_name || ""}</span>{" "}
                                    <span className="text-gray-400">({fmtMoney(m.title_amount_settled || m.amount)})</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {cielo.sugPorItem[it.id] && <CieloChip s={cielo.sugPorItem[it.id]} />}
                            {ms.length === 0 && sg && sg.counterparty && (
                              <div className="text-xs">
                                <span className="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 mr-1">sugestão</span>
                                <span className="font-medium">{sg.counterparty.name}</span>
                                {sg.counterparty.category ? <span className="text-gray-500"> · {sg.counterparty.category}</span> : null}
                                <span className="text-gray-400"> · {sg.counterparty.via === "cpf_cnpj" ? "por doc" : "por descr"} ({sg.counterparty.matchCount}×)</span>
                              </div>
                            )}
                            {ms.length === 0 && sg && (sg.titles || []).length > 0 && (() => {
                              const t0 = sg.titles[0];
                              const chip = (t0.score ?? 0) >= 80 ? "bg-emerald-100 text-emerald-700" : (t0.score ?? 0) >= 60 ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600";
                              return (
                                <div className="text-[11px] text-gray-600 mt-0.5">
                                  <span className={`inline-block px-1.5 py-0.5 rounded font-medium mr-1 ${chip}`}>{t0.score ?? 0}%</span>
                                  <b>{t0.title || "—"}</b> {t0.name || ""}
                                  {(t0.motivos || []).length > 0 && <span className="text-gray-400"> · {(t0.motivos || []).join(", ")}</span>}
                                  {sg.titles.length > 1 && <span className="text-gray-400"> · +{sg.titles.length - 1} opção(ões)</span>}
                                </div>
                              );
                            })()}
                            {ms.length === 0 && sg && sg.pix && (
                              <div className="text-[11px] text-sky-700 mt-0.5">PIX recebido via webhook{sg.pix.pagador ? ` · pagador: ${sg.pix.pagador}` : ""}</div>
                            )}
                            {ms.length === 0 && !sg && !cielo.sugPorItem[it.id] && st === "pending" && <span className="text-xs text-gray-300">sem sugestão</span>}
                            {st === "ignored" && it.notes && <span className="text-[11px] text-gray-400">{it.notes.split("|")[0]}</span>}
                            {st === "reconciled" && (it.observacao_conciliacao ? (
                              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mt-0.5 whitespace-pre-wrap" data-testid="obs-conciliacao-linha">
                                📝 {it.observacao_conciliacao}
                                <button onClick={() => editarObs(it)} className="ml-1 text-amber-600 hover:underline">editar</button>
                              </div>
                            ) : (
                              <button onClick={() => editarObs(it)} className="block text-[11px] text-gray-400 hover:text-gray-600 mt-0.5">📝 + observação</button>
                            ))}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {it.is_mirror ? (
                              <span className="text-[11px] text-gray-400" title={it.mirror_from ? `Já importado em ${it.mirror_from}` : "Já importado em outro extrato"}>já importado{it.mirror_from ? ` · ${it.mirror_from}` : ""}</span>
                            ) : (<>
                              {st === "pending" && (
                                <div className="flex gap-1">
                                  <button disabled={isBusy} onClick={() => openModal(it)} className="px-2 py-0.5 rounded bg-green-600 text-white text-[11px] disabled:opacity-50">Conciliar</button>
                                  <button disabled={isBusy} onClick={() => doIgnore(it)} className="px-2 py-0.5 rounded border text-gray-600 text-[11px] disabled:opacity-50">Ignorar</button>
                                </div>
                              )}
                              {(st === "reconciled" || st === "ignored") && (
                                <button disabled={isBusy} onClick={() => doUndo(it)} className="px-2 py-0.5 rounded border border-red-300 text-red-600 text-[11px] disabled:opacity-50">Desfazer</button>
                              )}
                              {isBusy && <span className="text-[11px] text-gray-400 ml-1">…</span>}
                            </>)}
                          </td>
                        </tr>
                        {detId === it.id && (
                          <tr className="bg-slate-50">
                            <td colSpan={7} className="px-4 py-3 border-b">
                              {detLoading ? <div className="text-xs text-gray-500">Carregando detalhes…</div> : <DetalhePanel d={detData} />}
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    })}
                    {pageItems.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400 text-sm">Nenhum lançamento.</td></tr>}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="flex items-center justify-between px-4 py-2 border-t bg-gray-50 text-xs text-gray-600">
                  <span>Página {curPage + 1} de {totalPages} · {viewItems.length} lançamentos</span>
                  <div className="flex gap-1">
                    <button disabled={curPage === 0} onClick={() => setPage(0)} className="px-2 py-1 rounded border disabled:opacity-40">« Início</button>
                    <button disabled={curPage === 0} onClick={() => setPage(curPage - 1)} className="px-2 py-1 rounded border disabled:opacity-40">‹ Anterior</button>
                    <button disabled={curPage >= totalPages - 1} onClick={() => setPage(curPage + 1)} className="px-2 py-1 rounded border disabled:opacity-40">Próxima ›</button>
                    <button disabled={curPage >= totalPages - 1} onClick={() => setPage(totalPages - 1)} className="px-2 py-1 rounded border disabled:opacity-40">Fim »</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      </>
      )}

      {/* MODAL Importar via API de Extratos do BB */}
      {bbOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-3 border-b flex items-start justify-between">
              <div>
                <div className="font-bold text-gray-800">🏦 Importar extrato via API do BB</div>
                <div className="text-xs text-gray-500 mt-0.5">Conta: <span className="font-medium">{accounts.find((a) => a.id === account)?.name || "—"}</span> · sem arquivo, direto do banco</div>
              </div>
              <button onClick={() => setBbOpen(false)} disabled={importing} className="text-gray-400 hover:text-gray-700 text-xl leading-none disabled:opacity-40">×</button>
            </div>
            <div className="p-5 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-600 mb-1">De</label>
                  <input type="date" value={bbDe} onChange={(e) => setBbDe(e.target.value)} className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-600 mb-1">Até</label>
                  <input type="date" value={bbAte} onChange={(e) => setBbAte(e.target.value)} className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
              </div>
              <div className="text-[11px] text-gray-500">
                O extrato da API traz mais informação que o arquivo OFX: contraparte, CPF/CNPJ e data/hora do lançamento.
                Lançamentos já importados entram como “já importado” (espelho) — não duplica nem dá baixa.
              </div>
              {bbMsg ? <div className="text-xs whitespace-pre-wrap border rounded px-3 py-2 bg-gray-50 text-gray-700">{bbMsg}</div> : null}
            </div>
            <div className="px-5 py-3 border-t flex items-center justify-between gap-2">
              <button onClick={bbDiag} disabled={importing || !bbDe || !bbAte} className="px-3 py-1.5 text-sm rounded border disabled:opacity-40">Testar conexão</button>
              <div className="flex gap-2">
                <button onClick={() => setBbOpen(false)} disabled={importing} className="px-3 py-1.5 text-sm rounded border disabled:opacity-40">Cancelar</button>
                <button onClick={bbImportar} disabled={importing || !bbDe || !bbAte} className="px-4 py-1.5 text-sm rounded bg-yellow-600 text-white hover:bg-yellow-700 disabled:opacity-50">{importing ? "Importando…" : "Importar"}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL Conciliar Transação */}
      {modalItem && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-3 border-b flex items-start justify-between">
              <div>
                <div className="font-bold text-gray-800">{isGroupModal ? `Conciliar em Conjunto — ${modalGroup.length} lançamentos` : "Conciliar Transação"}</div>
                {isGroupModal ? (
                  <div className="text-xs text-gray-600 mt-0.5 space-y-0.5">
                    <div>{modalItem.type === "C" ? "Créditos" : "Débitos"} somados: <span className="font-medium">{fmtMoney(itemAmt)}</span> · o título será baixado UMA vez pelo total</div>
                    {modalGroup.map((g) => { const L = parseLanc(g); return (
                      <div key={g.id} className="text-[11px] text-gray-500 truncate">• {fmtDate(g.transaction_date)} · <b>{fmtMoney(g.amount)}</b> · {L.contraparte || L.tipo || L.memo || "—"}{L.doc ? ` · ${fmtDoc(L.doc)}` : ""}</div>
                    ); })}
                  </div>
                ) : (
                <div className="text-xs text-gray-500 mt-0.5">
                  {modalItem.type === "C" ? "Crédito" : "Débito"}: <span className="font-medium">{fmtMoney(modalItem.amount)}</span> em {fmtDate(modalItem.transaction_date)}
                  {(() => {
                    const L = parseLanc(modalItem);
                    const p: string[] = [];
                    if (L.contraparte) p.push(L.contraparte);
                    if (L.tipo && L.contraparte.toLowerCase() !== L.tipo.toLowerCase()) p.push(L.tipo);
                    if (L.doc) p.push(fmtDoc(L.doc));
                    const dh = [L.dia, L.hora].filter(Boolean).join(" ");
                    if (dh) p.push(dh);
                    if (L.docBanco) p.push("Doc. " + L.docBanco);
                    if (!p.length) p.push(L.memo);
                    return <> — <span className="text-gray-700">{p.join(" · ")}</span></>;
                  })()}
                </div>
                )}
              </div>
              <button onClick={closeModal} className="text-gray-400 hover:text-gray-700 text-xl leading-none">×</button>
            </div>

            {/* carrinho */}
            <div className="px-5 py-3 border-b bg-gray-50">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-semibold text-gray-600">🛒 Carrinho de Conciliação</span>
                <span>{isGroupModal ? "Lançamentos (soma)" : "Extrato"}: <b>{fmtMoney(itemAmt)}</b> · Carrinho: <b className={cartTotal ? "" : "text-gray-400"}>{fmtMoney(cartTotal)}</b> · Δ <b className={Math.abs(delta) < 0.01 ? "text-green-600" : "text-red-600"}>{fmtMoney(delta)}</b></span>
              </div>
              {cart.length === 0 && <div className="text-xs text-gray-400 italic">Adicione um ou mais títulos abaixo. Você pode informar juros e desconto; o total (principal + juros − desconto) deve igualar o valor do extrato.</div>}
              {cart.map((c, idx) => (
                <div key={idx} className="py-1 border-t first:border-t-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="flex-1 truncate"><b>{c.title || "—"}</b> · {c.name || ""} <span className="text-gray-400">({c.kind === "receivable" ? "Receber" : "Pagar"})</span></span>
                    <label className="text-gray-400">R$<input type="number" step="0.01" value={c.amount} onChange={(e) => setCartField(idx, "amount", e.target.value)} className="w-20 border rounded px-1 py-0.5 ml-0.5" /></label>
                    <label className="text-gray-400">juros<input type="number" step="0.01" value={c.interest} onChange={(e) => setCartField(idx, "interest", e.target.value)} className="w-16 border rounded px-1 py-0.5 ml-0.5" /></label>
                    <label className="text-gray-400">desc<input type="number" step="0.01" value={c.discount} onChange={(e) => setCartField(idx, "discount", e.target.value)} className="w-16 border rounded px-1 py-0.5 ml-0.5" /></label>
                    <button onClick={() => removeCart(idx)} className="text-red-500 hover:text-red-700">✕</button>
                  </div>
                  <div className="flex items-center gap-2 text-xs mt-1">
                    <span className="text-gray-400 whitespace-nowrap">Categoria (DRE):</span>
                    <div className="relative flex-1">
                      <input
                        value={c.chartLabel}
                        onChange={(e) => { const v = e.target.value; setCart((prev) => prev.map((x, i) => (i === idx ? { ...x, chartLabel: v, chartAccountId: "" } : x))); buscarCatCarrinho(idx, v); }}
                        onFocus={() => buscarCatCarrinho(idx, c.chartLabel || "")}
                        className={`w-full border rounded px-2 py-0.5 ${c.chartAccountId ? "border-gray-200" : "border-red-300 bg-red-50"}`}
                        placeholder={c.kind === "payable" ? "Obrigatório — clique para listar / digite para buscar…" : "Opcional — padrão: Receita Bruta"}
                        autoComplete="off"
                      />
                      {cartCatSug && cartCatSug.idx === idx && cartCatSug.list.length > 0 && (
                        <div className="absolute z-30 left-0 right-0 top-full mt-0.5 bg-white border rounded shadow max-h-40 overflow-auto">
                          {cartCatSug.list.map((cat: any) => (
                            <button key={cat.id} onClick={() => { setCart((prev) => prev.map((x, i) => (i === idx ? { ...x, chartLabel: `${cat.code} ${cat.name}`, chartAccountId: cat.id } : x))); setCartCatSug(null); }} className="block w-full text-left px-2 py-1 hover:bg-green-50">
                              <span className="font-mono text-gray-500">{cat.code}</span> {cat.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {c.chartAccountId ? <span className="text-green-600">✓</span> : c.kind === "payable" ? <span className="text-red-500 whitespace-nowrap">obrigatória p/ baixar</span> : null}
                  </div>
                </div>
              ))}
            </div>

            {/* abas */}
            <div className="px-5 pt-2 flex gap-4 text-sm border-b">
              <button onClick={() => setTab("sug")} className={`pb-2 ${tab === "sug" ? "border-b-2 border-green-600 text-green-700 font-medium" : "text-gray-500"}`}>✨ Sugestões</button>
              <button onClick={() => { setTab("search"); if (!searchResults.length) searchTitles(""); }} className={`pb-2 ${tab === "search" ? "border-b-2 border-green-600 text-green-700 font-medium" : "text-gray-500"}`}>🔎 Buscar Título</button>
              {!isGroupModal && <button onClick={() => { setTab("novo"); setCustSug([]); initNovo(); }} className={`pb-2 ${tab === "novo" ? "border-b-2 border-green-600 text-green-700 font-medium" : "text-gray-500"}`}>➕ Criar Novo</button>}
            </div>

            <div className="px-5 py-3 overflow-auto flex-1">
              {tab === "sug" && (
                <div className="space-y-2">
                  {(() => {
                    const sg = isGroupModal ? groupSuggestion : suggestions[modalItem.id];
                    const titles: Title[] = (sg?.titles || []);
                    const pixBox = sg?.pix ? (
                      <div className="border border-sky-200 bg-sky-50 text-sky-800 rounded px-3 py-2 text-xs">
                        <b>PIX recebido via webhook</b>{sg.pix.pagador ? <> · pagador: <b>{sg.pix.pagador}</b></> : null}
                        <div className="text-sky-600">{fmtMoney(sg.pix.valor)} · {fmtDate(sg.pix.horario)}{sg.pix.e2e ? ` · e2e ${String(sg.pix.e2e).slice(0, 20)}…` : ""}</div>
                      </div>
                    ) : null;
                    const cp = sg?.counterparty;
                    const usarPadrao = () => {
                      if (!cp || !modalItem) return;
                      const d = (() => { try { return new Date(modalItem.transaction_date).toISOString().slice(0, 10); } catch { return ""; } })();
                      setNovo({
                        tipo: modalItem.type === "C" ? "receber" : "pagar",
                        name: cp.name || "",
                        document: cp.document || "",
                        amount: Math.abs(num(modalItem.amount)),
                        issueDate: d, dueDate: d,
                        description: modalItem.description || "",
                        category: cp.category || "",
                        chartAccountId: "",
                        omieInstanceId: instance || "",
                      });
                      setSupSug([]); setSupNovo(false); setCatSug([]);
                      setTab("novo");
                      if (cp.category) buscarCategorias(cp.category);
                    };
                    const cpBox = cp ? (
                      <div className="border border-indigo-200 bg-indigo-50 text-indigo-900 rounded px-3 py-2 text-xs flex items-center gap-2">
                        <div className="flex-1">
                          <b>Padrão aprendido:</b> {cp.name}{cp.category ? <span className="text-indigo-700"> · {cp.category}</span> : null}
                          <span className="text-indigo-400"> · {cp.via === "cpf_cnpj" ? "por documento" : "por descrição"} ({cp.matchCount}×)</span>
                        </div>
                        {!isGroupModal && <button onClick={usarPadrao} className="px-2 py-1 rounded bg-indigo-600 text-white text-xs whitespace-nowrap">➕ Usar no Criar Novo</button>}
                      </div>
                    ) : null;
                    if (!titles.length) return <>{pixBox}{cpBox}<div className="text-sm text-gray-400 mt-2">{isGroupModal ? "Sem sugestão automática para o conjunto. Use “Buscar Título” e adicione o título até o Δ zerar." : cp ? "Nenhum título em aberto casa com este lançamento — use o padrão acima para criar a conta (com nome e categoria já preenchidos) e conciliar." : "Sem sugestão automática. Use “Buscar Título” ou “Criar Novo”."}</div></>;
                    return (
                      <>
                        {pixBox}
                        {cpBox}
                        {titles.map((t, idx) => {
                          const chip = (t.score ?? 0) >= 80 ? "bg-emerald-100 text-emerald-700" : (t.score ?? 0) >= 60 ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600";
                          return (
                            <div key={idx} className="flex items-center gap-2 border rounded px-3 py-2">
                              <div className="flex-1 text-sm">
                                <div>
                                  {typeof t.score === "number" && <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-medium mr-1.5 ${chip}`}>{t.score}%</span>}
                                  <b>{t.title || "—"}</b> · {t.name || ""} <span className="text-gray-400">({t.kind === "receivable" ? "Receber" : "Pagar"})</span>
                                </div>
                                <div className="text-xs text-gray-500">{fmtMoney(t.amount)}{t.restante != null && num(t.restante) !== num(t.amount) ? ` (restante ${fmtMoney(t.restante)})` : ""} · venc {fmtDate(t.due)}{t.instance ? ` · ${t.instance}` : ""}</div>
                                {(t.motivos || []).length > 0 && <div className="text-[11px] text-emerald-700">{(t.motivos || []).join(" · ")}</div>}
                              </div>
                              <button onClick={() => addToCart(t)} disabled={cart.some((c) => c.id === t.id)} className="px-2 py-1 rounded bg-blue-600 text-white text-xs disabled:opacity-40">+ Adicionar</button>
                            </div>
                          );
                        })}
                      </>
                    );
                  })()}
                </div>
              )}
              {tab === "search" && (
                <div>
                  <div className="flex gap-2 mb-3">
                    <input value={searchQ} onChange={(e) => setSearchQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") searchTitles(searchQ); }} placeholder="Buscar por nº do título, nome, documento ou valor…" className="flex-1 border rounded px-3 py-1.5 text-sm" />
                    <button onClick={() => searchTitles(searchQ)} className="px-3 py-1.5 rounded bg-green-600 text-white text-sm">Buscar</button>
                  </div>
                  {searchLoading && <div className="text-sm text-gray-400">Buscando…</div>}
                  {!searchLoading && searchResults.length === 0 && <div className="text-sm text-gray-400">Nenhum título em aberto encontrado.</div>}
                  <div className="space-y-2">
                    {searchResults.map((t, idx) => (
                      <div key={idx} className="flex items-center gap-2 border rounded px-3 py-2">
                        <div className="flex-1 text-sm">
                          <div><b>{t.title || "—"}</b> · {t.name || ""}{t.jaBaixado ? <span className="ml-1 px-1 rounded bg-amber-100 text-amber-700 text-[10px] align-middle" title="Título já baixado (pago) mas ainda não conciliado no extrato — conciliar apenas vincula ao banco, sem dar baixa em dobro">já baixado</span> : null}</div>
                          <div className="text-xs text-gray-500">{fmtMoney(t.amount)} · venc {fmtDate(t.due)}{t.instance ? ` · ${t.instance}` : ""}{t.document ? ` · ${t.document}` : ""}</div>
                        </div>
                        <button onClick={() => addToCart(t)} disabled={cart.some((c) => c.id === t.id)} className="px-2 py-1 rounded bg-blue-600 text-white text-xs disabled:opacity-40">+ Adicionar</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {tab === "novo" && (
                <div className="space-y-3 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-gray-500">Tipo:</span>
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${novo.tipo === "receber" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>{novo.tipo === "receber" ? "Conta a Receber" : "Conta a Pagar"}</span>
                  </div>
                  <div className="relative">
                    <label className="block text-xs text-gray-600 mb-1">{novo.tipo === "receber" ? "Cliente" : "Fornecedor"}</label>
                    <input value={novo.name || ""} onChange={(e) => { const v = e.target.value; setNovo({ ...novo, name: v, customerId: novo.tipo === "receber" ? "" : novo.customerId }); if (novo.tipo === "pagar") buscarFornecedores(v); else buscarClientes(v); }} className="w-full border rounded px-3 py-1.5" placeholder={novo.tipo === "pagar" ? "Busque no cadastro de fornecedores…" : "Busque no cadastro de clientes…"} autoComplete="off" />
                    {novo.tipo === "receber" && custSug.length > 0 && (
                      <div className="absolute z-30 left-0 right-0 mt-1 bg-white border rounded shadow max-h-44 overflow-auto">
                        {custSug.map((c: any) => (
                          <button key={c.id} onClick={() => { setNovo({ ...novo, name: c.name || c.company_name || "", document: c.cnpj || c.cpf || novo.document || "", customerId: c.id }); setCustSug([]); }} className="block w-full text-left px-3 py-1.5 text-sm hover:bg-green-50">
                            {c.name || c.company_name}{(c.company_name && c.company_name !== c.name) ? <span className="text-gray-500 text-xs"> · {c.company_name}</span> : null}{(c.cnpj || c.cpf) ? <span className="text-gray-400 text-xs"> · {c.cnpj || c.cpf}</span> : null}
                          </button>
                        ))}
                      </div>
                    )}
                    {novo.tipo === "receber" && novo.customerId && <div className="text-[11px] text-green-700 mt-0.5">Cliente do cadastro selecionado — o título será vinculado a ele.</div>}
                    {novo.tipo === "receber" && !novo.customerId && String(novo.name || "").trim().length >= 3 && custSug.length === 0 && <div className="text-[11px] text-amber-600 mt-0.5">Nenhum cliente do cadastro selecionado — o título será criado só com o nome.</div>}
                    {novo.tipo === "pagar" && supSug.length > 0 && (
                      <div className="absolute z-30 left-0 right-0 mt-1 bg-white border rounded shadow max-h-44 overflow-auto">
                        {supSug.map((s: any) => (
                          <button key={s.id} onClick={() => { setNovo({ ...novo, name: s.name || "", document: s.cnpj || s.cpf || novo.document || "", chartAccountId: s.default_chart_account_id || novo.chartAccountId || "", category: s.default_category || novo.category || "" }); setSupSug([]); setSupNovo(false); }} className="block w-full text-left px-3 py-1.5 text-sm hover:bg-green-50">
                            {s.name}{(s.cnpj || s.cpf) ? <span className="text-gray-400 text-xs"> · {s.cnpj || s.cpf}</span> : null}
                          </button>
                        ))}
                      </div>
                    )}
                    {novo.tipo === "pagar" && supNovo && <div className="text-[11px] text-amber-600 mt-0.5">Fornecedor novo — será cadastrado automaticamente no cadastro de Fornecedores.</div>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Documento (CPF/CNPJ)</label>
                      <input value={novo.document || ""} onChange={(e) => setNovo({ ...novo, document: e.target.value })} className="w-full border rounded px-3 py-1.5" />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Valor</label>
                      <input type="number" step="0.01" value={novo.amount ?? ""} onChange={(e) => setNovo({ ...novo, amount: e.target.value })} className="w-full border rounded px-3 py-1.5" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Data de Emissão</label>
                      <input type="date" value={novo.issueDate || ""} onChange={(e) => setNovo({ ...novo, issueDate: e.target.value })} className="w-full border rounded px-3 py-1.5" />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Data de Vencimento</label>
                      <input type="date" value={novo.dueDate || ""} onChange={(e) => setNovo({ ...novo, dueDate: e.target.value })} className="w-full border rounded px-3 py-1.5" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Instância</label>
                      <select value={novo.omieInstanceId || ""} onChange={(e) => setNovo({ ...novo, omieInstanceId: e.target.value })} className="w-full border rounded px-3 py-1.5">
                        <option value="">(do extrato)</option>
                        {instances.map((i) => <option key={i} value={i}>{i}</option>)}
                      </select>
                    </div>
                    <div className="relative">
                      <label className="block text-xs text-gray-600 mb-1">Categoria (DRE)</label>
                      <input value={novo.category || ""} onChange={(e) => { setNovo({ ...novo, category: e.target.value, chartAccountId: "" }); buscarCategorias(e.target.value); }} onFocus={() => buscarCategorias(novo.category || "")} className="w-full border rounded px-3 py-1.5" placeholder="Clique para listar / digite para buscar…" autoComplete="off" />
                      {catSug.length > 0 && (
                        <div className="absolute z-30 left-0 right-0 mt-1 bg-white border rounded shadow max-h-44 overflow-auto">
                          {catSug.map((c: any) => (
                            <button key={c.id} onClick={() => { setNovo({ ...novo, category: `${c.code} ${c.name}`, chartAccountId: c.id }); setCatSug([]); }} className="block w-full text-left px-3 py-1.5 text-sm hover:bg-green-50">
                              <b>{c.code}</b> {c.name}
                            </button>
                          ))}
                        </div>
                      )}
                      {novo.chartAccountId ? <div className="text-[11px] text-emerald-700 mt-0.5">Título será classificado nesta categoria da DRE.</div> : String(novo.category || "").trim() ? <div className="text-[11px] text-amber-600 mt-0.5">Categoria "{novo.category}" será usada. (Clique na lista para trocar.)</div> : <div className="text-[11px] text-red-600 mt-0.5">Obrigatório: selecione ou preencha uma categoria.</div>}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Descrição</label>
                    <input value={novo.description || ""} onChange={(e) => setNovo({ ...novo, description: e.target.value })} className="w-full border rounded px-3 py-1.5" />
                  </div>
                  <button onClick={createAndReconcile} disabled={busy === modalItem.id || !(novo.chartAccountId || String(novo.category || "").trim())} title={!(novo.chartAccountId || String(novo.category || "").trim()) ? "Preencha ou selecione a categoria DRE para habilitar" : ""} className="w-full mt-1 px-4 py-2 rounded bg-green-600 text-white font-medium disabled:opacity-40">Criar e Conciliar {fmtMoney(num(novo.amount))}</button>
                </div>
              )}
            </div>

            <div className="px-5 pt-3 border-t">
              <label className="block text-xs text-gray-600 mb-1">📝 Observações da conciliação <span className="text-gray-400">(opcional — fica gravada no lançamento e sai no relatório)</span></label>
              <VoiceWrap><textarea
                value={obsConc}
                onChange={(e) => setObsConc(e.target.value.slice(0, 2000))}
                rows={2}
                maxLength={2000}
                placeholder="Ex.: cliente pagou 2 NFs num PIX só; diferença de R$ 0,90 combinada com o vendedor…"
                className="pr-10 w-full border rounded px-3 py-1.5 text-sm resize-y"
                data-testid="obs-conciliacao"
              /></VoiceWrap>
            </div>

            <div className="px-5 py-3 flex items-center justify-between">
              <span className="text-xs text-gray-500">{modalItem.type === "C" ? "Recebimento (títulos a receber)" : "Pagamento (títulos a pagar)"}</span>
              <div className="flex gap-2">
                <button onClick={closeModal} className="px-3 py-1.5 rounded border text-sm">Cancelar</button>
                <button onClick={confirmReconcile} disabled={!cart.length || Math.abs(delta) >= 0.01 || cart.some((c) => c.kind === "payable" && !c.chartAccountId) || busy === modalItem.id} className="px-4 py-1.5 rounded bg-green-600 text-white text-sm font-medium disabled:opacity-40">{isGroupModal ? "Conciliar em conjunto" : "Conciliar"} {cart.length ? `(${fmtMoney(cartTotal)})` : ""}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
