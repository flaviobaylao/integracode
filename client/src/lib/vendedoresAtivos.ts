import { useSyncExternalStore } from "react";

/**
 * VENDEDORES INATIVOS FORA DOS PICKLISTS (dez/2026, pedido do Flavio).
 *
 * Carrega UMA vez GET /api/sellers/status (ativos × inativos) e responde se um
 * id, código Omie ou nome de vendedor é de alguém INATIVO.
 *  - `vendedorInativo(idOuNome)` → por id/código E por nome (para listas montadas
 *    a partir dos nomes que vêm nos relatórios).
 *  - `vendedorInativoPorId(id)` → só por id/código. É o que o SelectItem
 *    (components/ui/select.tsx) usa para esconder sozinho, em qualquer tela, a
 *    opção cujo valor é o id de um vendedor inativo.
 * Nome que não é de vendedor nenhum (ex.: "Sem vendedor") nunca é escondido; e se
 * o mesmo nome também existe num vendedor ATIVO, ele fica.
 * Para quem precisa (Dossiê do Vendedor) continua existindo o "incluir inativos".
 */

type Vend = { id: string; nome: string; codigos?: string[] };
type Estado = { atIds: Set<string>; atNomes: Set<string>; inIds: Set<string>; inNomes: Set<string> };

export const normNomeVendedor = (s: any): string =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();

let estado: Estado | null = null;
let versao = 0;
let carregando = false;
let ultimaTentativa = 0;
const ouvintes = new Set<() => void>();

function montar(d: { ativos?: Vend[]; inativos?: Vend[] }): Estado {
  const e: Estado = { atIds: new Set(), atNomes: new Set(), inIds: new Set(), inNomes: new Set() };
  for (const v of d.ativos || []) {
    e.atIds.add(String(v.id));
    for (const c of v.codigos || []) e.atIds.add(String(c));
    const n = normNomeVendedor(v.nome);
    if (n) e.atNomes.add(n);
  }
  for (const v of d.inativos || []) {
    e.inIds.add(String(v.id));
    for (const c of v.codigos || []) if (!e.atIds.has(String(c))) e.inIds.add(String(c));
    const n = normNomeVendedor(v.nome);
    if (n) e.inNomes.add(n);
  }
  return e;
}

function carregar() {
  if (estado || carregando) return;
  const agora = Date.now();
  if (agora - ultimaTentativa < 15000) return; // sem login (401) ou servidor reiniciando: tenta de novo depois
  ultimaTentativa = agora;
  carregando = true;
  fetch("/api/sellers/status", { credentials: "include" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && (Array.isArray(d.ativos) || Array.isArray(d.inativos))) {
        estado = montar(d);
        versao += 1;
        ouvintes.forEach((f) => f());
      }
    })
    .catch(() => {})
    .finally(() => { carregando = false; });
}

function assinar(f: () => void) {
  ouvintes.add(f);
  carregar();
  return () => { ouvintes.delete(f); };
}
const lerVersao = () => versao;

export function vendedorInativoPorId(id: any): boolean {
  if (!estado) { carregar(); return false; }
  const k = String(id ?? "").trim();
  if (!k || estado.atIds.has(k)) return false;
  return estado.inIds.has(k);
}

export function vendedorInativo(idOuNome: any): boolean {
  if (!estado) { carregar(); return false; }
  const k = String(idOuNome ?? "").trim();
  if (!k || estado.atIds.has(k)) return false;
  if (estado.inIds.has(k)) return true;
  const n = normNomeVendedor(k);
  if (!n || estado.atNomes.has(n)) return false;
  return estado.inNomes.has(n);
}

/** Re-renderiza o componente quando a lista de ativos/inativos chega. */
export function useVendedoresStatus(): { inativo: (idOuNome: any) => boolean; inativoPorId: (id: any) => boolean; pronto: boolean } {
  useSyncExternalStore(assinar, lerVersao, lerVersao);
  return { inativo: vendedorInativo, inativoPorId: vendedorInativoPorId, pronto: !!estado };
}
