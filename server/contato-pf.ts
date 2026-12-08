// CONTATO DO CLIENTE PESSOA FÍSICA (dez/2026, pedido do Flavio)
// "Todos os telefones de pessoa física devem vir com o nome de contato: o primeiro nome da pessoa."
// Regra: cliente PF (customer_type = pessoa_fisica) sem contato preenchido (vazio, "-", ou o
// marcador "informar nome") recebe como contato o PRIMEIRO NOME do cadastro (ex.: "MARIA DA SILVA" → "Maria").
// Contato que já tem um nome de verdade NÃO é trocado.
// Onde vale:
//  - storage.createCustomer / storage.updateCustomer (qualquer tela, importação ou integração);
//  - varredura automática dos Clientes Ativos (90 s após subir o servidor e depois a cada 1 h),
//    que grava cada preenchimento no histórico do cadastro (customer_change_history).
import { db } from "./db";
import { sql } from "drizzle-orm";
import { logCustomerChanges } from "./customerAudit";

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows || []);
const TRATAMENTOS = new Set(["DR", "DRA", "SR", "SRA", "SRTA", "DONA", "DONO", "SEU", "PROF", "PROFA", "PE", "PADRE", "IRMA", "IRMAO"]);
const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** "MARIA DA SILVA" → "Maria"; "Dr. João Souza" → "João"; sem nome com letras → "". */
export function primeiroNomeContato(nome: any): string {
  const palavras = String(nome ?? "")
    .split(/\s+/)
    .map((p) => p.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ'-]/g, ""))
    .filter((p) => p.length > 0);
  for (const p of palavras) {
    const chave = semAcento(p).toUpperCase().replace(/[^A-Z]/g, "");
    if (!chave || TRATAMENTOS.has(chave)) continue;
    if (chave.length < 2) continue;
    const min = p.toLocaleLowerCase("pt-BR");
    return min.charAt(0).toLocaleUpperCase("pt-BR") + min.slice(1);
  }
  return "";
}

// Cadastros PF cujo "nome" é na verdade nome de estabelecimento (ex.: "ACQUA BISTRO"): o 1º nome
// viraria "Acqua", que não é pessoa. Nesses casos o contato fica como está (para o vendedor preencher).
const EMPRESA = /\b(LTDA|EIRELI|EPP|MEI|COMPANY|CIA|RESTAURANTE|LANCHONETE|PADARIA|PANIFICADORA|MERCEARIA|EMPORIO|BAR|DISTRIBUIDORA|SUPERMERCADO|MERCADO|MINIMERCADO|ACAI|CAFE|COFFEE|CAFETERIA|PIZZARIA|ESPETINHO|MARMITEX|MARMITARIA|CONVENIENCIA|LOJA|COMERCIO|HORTIFRUTI|SACOLAO|SORVETERIA|HAMBURGUERIA|BURGER|CENTER|DOCERIA|CONFEITARIA|BISTRO|ACADEMIA|HOTEL|POUSADA|CLUBE|IGREJA|ESCOLA|COLEGIO|GASTRONOMIA|ALIMENTOS|BEBIDAS|CHURRASCARIA|PASTELARIA|BOUTIQUE|STUDIO|ESTUDIO|SALAO|BARBEARIA|FARMACIA|DROGARIA|POSTO|ATACADO|ATACAREJO|ADEGA|CHOPERIA|CERVEJARIA|EMPREENDIMENTOS|SERVICOS|SOLUCOES|GRUPO|ASSOCIACAO|INSTITUTO)\b/;
export function nomePareceEmpresa(nome: any): boolean {
  return EMPRESA.test(semAcento(String(nome ?? "")).toUpperCase());
}

/** Contato que conta como "não preenchido". */
export function contatoVazio(v: any): boolean {
  const s = String(v ?? "").trim();
  if (!s) return true;
  if (/^[-._\s]+$/.test(s)) return true;
  return /informar/i.test(s);
}

const ehPF = (c: any): boolean => String(c?.customerType ?? c?.customer_type ?? "") === "pessoa_fisica";
const nomeBase = (c: any): string => String(c?.name || c?.companyName || c?.company_name || c?.fantasyName || c?.fantasy_name || "");

/** Para o INSERT: devolve o contato a usar (ou undefined = não mexe). */
export function contatoPadraoPF(c: any): string | undefined {
  if (!ehPF(c) || !contatoVazio(c?.contact)) return undefined;
  if (nomePareceEmpresa(nomeBase(c))) return undefined;
  const p = primeiroNomeContato(nomeBase(c));
  return p || undefined;
}

/** Depois de um UPDATE: se o cliente é PF e ficou sem contato, preenche e registra no histórico. */
export async function garantirContatoPF(c: any, origem = "auto-contato-pf"): Promise<string | undefined> {
  try {
    if (!c?.id) return undefined;
    const novo = contatoPadraoPF(c);
    if (!novo) return undefined;
    await db.execute(sql`UPDATE customers SET contact = ${novo} WHERE id = ${String(c.id)}`);
    try {
      await logCustomerChanges({ customerId: String(c.id), before: { contact: c.contact ?? null }, changes: { contact: novo }, actor: { id: null, name: "Sistema (contato PF = 1º nome)" }, source: origem });
    } catch (_e) { /* histórico é best-effort */ }
    return novo;
  } catch (e: any) {
    console.warn("[contato-pf] não preencheu", String(c?.id).slice(0, 12), e?.message);
    return undefined;
  }
}

/** Varre os Clientes Ativos PF sem contato e preenche com o 1º nome. */
export async function varrerContatoPF(): Promise<{ preenchidos: number; semNome: number }> {
  const r = rows(await db.execute(sql`
    SELECT DISTINCT c.id, c.name, c.company_name, c.fantasy_name, c.contact, c.customer_type
      FROM customers c
      JOIN active_customers ac ON ac.customer_id = c.id AND ac.is_active = true
     WHERE c.customer_type = 'pessoa_fisica'
       AND (c.contact IS NULL OR btrim(c.contact) = '' OR c.contact ~* 'informar' OR c.contact ~ '^[-._[:space:]]+$')`));
  let preenchidos = 0;
  let semNome = 0;
  for (const c of r) {
    const ok = await garantirContatoPF(c, "auto-contato-pf");
    if (ok) preenchidos++; else semNome++;
  }
  if (preenchidos || semNome) console.log(`👤 [contato-pf] ${preenchidos} cliente(s) PF com contato = 1º nome; ${semNome} sem nome aproveitável`);
  return { preenchidos, semNome };
}

/**
 * Desfaz o preenchimento automático feito na 1ª varredura (07/dez/2026) em cadastros PF com nome
 * de estabelecimento (ex.: "ACQUA BISTRO" → "Acqua"). Só mexe se o contato ainda é exatamente o
 * que o sistema gravou e se há o registro do sistema no histórico. Volta para vazio e registra.
 */
export async function desfazerContatoEmpresaPF(): Promise<number> {
  const r = rows(await db.execute(sql`
    SELECT DISTINCT c.id, c.name, c.company_name, c.fantasy_name, c.contact, h.old_value
      FROM customers c
      JOIN customer_change_history h ON h.customer_id = c.id AND h.field = 'contact' AND h.source = 'auto-contato-pf'
     WHERE c.customer_type = 'pessoa_fisica' AND c.contact IS NOT NULL AND c.contact = h.new_value`));
  let n = 0;
  for (const c of r) {
    const base = nomeBase(c);
    if (!nomePareceEmpresa(base)) continue;
    if (String(c.contact) !== primeiroNomeContato(base)) continue;
    const volta = c.old_value == null || String(c.old_value).trim() === "" ? null : String(c.old_value);
    await db.execute(sql`UPDATE customers SET contact = ${volta} WHERE id = ${String(c.id)}`);
    try {
      await logCustomerChanges({ customerId: String(c.id), before: { contact: c.contact }, changes: { contact: volta }, actor: { id: null, name: "Sistema (contato PF = 1º nome)" }, source: "auto-contato-pf-desfeito" });
    } catch (_e) { /* best-effort */ }
    n++;
  }
  if (n) console.log(`👤 [contato-pf] ${n} contato(s) automático(s) desfeito(s) em cadastro PF com nome de estabelecimento`);
  return n;
}

/**
 * Troca pedida pelo Flavio em 08/dez/2026: clientes PF com NOME DE PESSOA cujo contato estava com
 * outro texto passam a ter o 1º nome da pessoa. Lista fechada (id → contato que estava); só troca se
 * o contato ainda é o que estava (se alguém já mexeu, respeita). Fica no histórico do cadastro.
 * Os PF com nome de estabelecimento (ex.: "PALOOZA ACAI LTDA → Edna") ficaram como estão: lá o
 * contato já é o nome da pessoa.
 */
const TROCA_08DEZ: Array<[string, string]> = [
  ["14620d2c-a161-4275-9deb-61dd39f1b021", "CHRISTINE"],
  ["omie-client-4486655836", "@coordhonest"],
  ["omie-client-4254744595", "PEDRO PINA"],
  ["omie-client-3972764061", "DUZUITA"],
  ["omie-client-4508526520", "adm"],
  ["omie-client-3885431581", "Eu"],
];
export async function trocarContatoPF08Dez(): Promise<number> {
  let n = 0;
  for (const [id, antes] of TROCA_08DEZ) {
    const c = rows(await db.execute(sql`SELECT id, name, company_name, fantasy_name, contact, customer_type FROM customers WHERE id = ${id} LIMIT 1`))[0];
    if (!c || String(c.customer_type) !== "pessoa_fisica") continue;
    if (String(c.contact ?? "").trim() !== antes) continue; // já trocado ou alguém mexeu
    const novo = primeiroNomeContato(nomeBase(c));
    if (!novo) continue;
    await db.execute(sql`UPDATE customers SET contact = ${novo} WHERE id = ${id}`);
    try {
      await logCustomerChanges({ customerId: id, before: { contact: c.contact }, changes: { contact: novo }, actor: { id: null, name: "Sistema (contato PF = 1º nome, pedido do Flavio)" }, source: "contato-pf-troca" });
    } catch (_e) { /* best-effort */ }
    n++;
  }
  if (n) console.log(`👤 [contato-pf] ${n} contato(s) PF trocado(s) pelo 1º nome (lista de 08/dez)`);
  return n;
}

let iniciado = false;
export function iniciarContatoPF(): void {
  if (iniciado) return;
  iniciado = true;
  const rodar = () => {
    trocarContatoPF08Dez()
      .catch((e) => console.warn("[contato-pf] troca 08/dez:", e?.message))
      .then(() => desfazerContatoEmpresaPF())
      .catch((e) => console.warn("[contato-pf] desfazer:", e?.message))
      .finally(() => { varrerContatoPF().catch((e) => console.warn("[contato-pf] varredura:", e?.message)); });
  };
  setTimeout(rodar, 90 * 1000);
  setInterval(rodar, 60 * 60 * 1000);
}
