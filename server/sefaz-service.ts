import nfeLib from 'node-nfe-nfce';

import { storage } from './storage';
import { db } from './db';
import { sql } from 'drizzle-orm';
import { nowBrazil } from './brazilTimezone';
// Hora oficial do Brasil — ver shared/tempo.ts (regra de ouro: INSTANTE grava UTC,
// DATA DE CALENDARIO grava meia-noite UTC e nunca converte fuso).
import { agora, isoOffsetBR, componentesBR } from '@shared/tempo';
import { isValidFiscalDoc } from './fiscal-doc';
import { normalizeUf, ufFromCep } from './cep-uf';
import { pesosParaNf } from '@shared/logistica-produto';
import type { FiscalInvoice, FiscalInvoiceItem, FiscalScenario } from '@shared/schema';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import https from 'https';
import zlib from 'zlib';
import { aliquotaCreditoParaEmissao } from './simples-aliquota';

// node-nfe-nfce mudou a superficie publica na 1.0.120: os use-cases sairam de
// named exports na raiz e passaram para os namespaces `certificado` e `nf`.
// A 1.0.120 e a primeira que emite o grupo DFeReferenciado por item (NT
// 2025.002-RTC), obrigatorio na NF-e de devolucao. O shim abaixo aceita as
// duas formas para que um rollback de versao nao derrube o boot.
const _nfe: any = (nfeLib as any) ?? {};
const carregaCertificadoBase64: any = _nfe.certificado?.carregaCertificadoBase64 ?? _nfe.carregaCertificadoBase64;
const emitir: any = _nfe.nf?.emitir ?? _nfe.emitir;
const statusServico: any = _nfe.nf?.statusServico ?? _nfe.statusServico;
const cancelar: any = _nfe.nf?.cancelar ?? _nfe.cancelar;
const inutilizarLib: any = _nfe.nf?.inutilizar ?? _nfe.inutilizar;
// cStat de USO DENEGADO (MOC 7.0): a nota fica registrada na SEFAZ como denegada e o
// número é consumido. 302 NÃO entra: virou rejeição comum (não consome número).
export const CSTAT_DENEGACAO = new Set(['110', '205', '301', '303']);

// Formas de pagamento liquidadas NO ATO: indPag=0 e XML SEM bloco <cobr>/<dup>.
// Inclui as variantes de cartao vindas do hotsite ('card'), do link de pagamento do
// vendedor e da maquininha LIO - nesses casos o pedido ja chega PAGO.
// ─── Credenciadora e bandeiras (grupo card / YA04 da NFC-e) ──────────────────
//
// CNPJ da CIELO S.A., a credenciadora da maquininha do balcao. O campo YA05 quer
// o CNPJ de quem CREDENCIA o estabelecimento — nao o banco emissor do cartao do
// cliente. Se um dia a Honest trocar de adquirente, este valor muda junto.
const CNPJ_CIELO = '01027058000191';

// Tabela tBand do MOC. A maquininha devolve o nome da bandeira ("VISA"); a SEFAZ
// quer o codigo. O que nao estiver mapeado vira 99 (Outros), que e valido — bem
// melhor que arriscar um codigo errado ou derrubar a emissao por uma bandeira nova.
const BANDEIRAS: Record<string, string> = {
  VISA: '01', VISAELECTRON: '01',
  MASTERCARD: '02', MASTER: '02', MAESTRO: '02',
  AMEX: '03', AMERICANEXPRESS: '03',
  SOROCRED: '04',
  DINERS: '05', DINERSCLUB: '05',
  ELO: '06',
  HIPERCARD: '07', HIPER: '07',
  AURA: '08',
  CABAL: '09',
};

function codigoBandeira(nome: unknown): string {
  const chave = String(nome || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!chave) return '';
  return BANDEIRAS[chave] || '99';
}

const PAID_AT_ONCE = new Set([
  'a_vista', 'dinheiro', 'pix',
  'cartao', 'cartao_credito', 'card', 'credit_card',
  'cartao_debito', 'debit_card',
]);

// [2.0] objectStorage removido: certificado vem do banco (pfx_data cifrado)

// ─── Ambiente ─────────────────────────────────────────────────────────────────
const SEFAZ_AMBIENTE: Record<string, string> = {
  homologacao: '2',
  producao: '1',
};

// ─── Crédito de ICMS do Simples Nacional (CSOSN 101) ─────────────────────────
// Alíquota efetiva do Simples Nacional usada para conceder crédito de ICMS no
// rodapé da NF-e. Configurável em Cenários Fiscais (system_settings). O default
// reflete a alíquota vigente e é usado quando ainda não houver configuração.
export const SN_CREDIT_ALIQ_KEY = 'simples_nacional_credit_aliquota';
export const SN_CREDIT_ALIQ_DEFAULT = 3.77;

// ─── UF → cUF ────────────────────────────────────────────────────────────────
export const UF_CODES: Record<string, string> = {
  AC: '12', AL: '27', AP: '16', AM: '13', BA: '29',
  CE: '23', DF: '53', ES: '32', GO: '52', MA: '21',
  MT: '51', MS: '50', MG: '31', PA: '15', PB: '25',
  PR: '41', PE: '26', PI: '22', RJ: '33', RN: '24',
  RS: '43', RO: '11', RR: '14', SC: '42', SP: '35',
  SE: '28', TO: '17',
};

// ─── Decryption (mirrors nfe-routes.ts) ──────────────────────────────────────
const CERT_ENCRYPTION_KEY = crypto
  .createHash('sha256')
  .update(process.env.SESSION_SECRET || 'cert-key-fallback')
  .digest();

function decryptPassword(encrypted: string): string {
  const [ivHex, encHex] = encrypted.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', CERT_ENCRYPTION_KEY, iv);
  let decrypted = decipher.update(encHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// ─── Sanitize strings for SEFAZ ──────────────────────────────────────────────
function onlyDigits(s: string): string {
  return (s || '').replace(/\D/g, '');
}

// NCMs conhecidos como INEXISTENTES na tabela da SEFAZ (rejeição "Informado NCM
// inexistente") usados indevidamente nos produtos de suco. Todos remapeiam para
// 2009.90.00 ("misturas de sucos"), o código vigente e aceito (única classe de
// suco com NF-e autorizada no histórico). Ex.: 2009.89.00 (20098900) nunca foi
// autorizado; 2202.90.00 (22029000) foi reclassificado em 2022.
const NCM_SUCO_MISTO = '20099000';
const INVALID_NCM_REMAP: Record<string, string> = {
  '20098900': NCM_SUCO_MISTO,
  '22029000': NCM_SUCO_MISTO,
  '00000000': NCM_SUCO_MISTO,
};

// Normaliza um NCM para 8 dígitos e remapeia códigos sabidamente inexistentes.
// Retorna '' apenas quando a entrada não tem dígito algum (caller decide o que
// fazer com vazio). NÃO inventa NCM para entrada vazia.
export function normalizeNcm(raw: string | null | undefined): string {
  const d = onlyDigits(raw || '');
  if (!d) return '';
  // NCM incompleto completa a DIREITA. O codigo e hierarquico
  // (capitulo 2 + posicao 2 + subposicao 2 + item 1 + subitem 1), entao "3923.90"
  // e a subposicao 3923.90.00 = 39239000. Completar a ESQUERDA (o que se fazia
  // antes) gerava 00392390 — NCM que nao existe, e a SEFAZ devolvia
  // "Rejeicao: Informado NCM inexistente" (caso real: bombonas, set/2026).
  // Excecao: 7 digitos quase sempre e um NCM de capitulo 01-09 digitado sem o
  // zero da frente (ex.: "901.11.10" -> 09011110), ai o zero vai a esquerda.
  const v = (d.length === 7 ? d.padStart(8, '0') : d.padEnd(8, '0')).slice(0, 8);
  return INVALID_NCM_REMAP[v] || v;
}

// ─── Reforma Tributária do Consumo (NT 2025.002) — IBS / CBS ─────────────────
// 2026 é o ANO-TESTE: alíquotas simbólicas, apuração meramente informativa e SEM
// recolhimento (Ato Conjunto RFB/CGIBS nº 1/2025). Os valores são "por fora" —
// NÃO entram em vProd nem em vNF, então nada muda no recebível/boleto/cobrança.
//
// A partir de 03/08/2026 a SEFAZ REJEITA (rejeição 1115) NF-e de emitente do
// REGIME REGULAR (CRT=3) sem estes grupos. No INTEGRA isso é só o PURO SERVIÇOS
// (52921727000105). Simples Nacional (CRT 1/2/4) só entra em jan/2027 — por isso
// o default é 'crt3': ligar para o Simples agora exigiria CST/cClassTrib
// próprios (a confirmar com o contador) e arriscaria os 3 CNPJs que hoje emitem
// sem problema (GYN sozinho fez 811 notas em julho).
//
// Override SEM DEPLOY pela env RT_IBSCBS_MODE:
//   'crt3' (default) = só regime normal · 'all' = todos · 'off' = desliga tudo
// Alíquotas NOMINAIS do ano-teste. Com redução, o XSD manda informar a NOMINAL em
// pIBSUF/pIBSMun/pCBS e a redução no grupo gRed (pRedAliq + pAliqEfet); o valor do
// tributo é calculado sobre a pAliqEfet ("alíquota efetiva que será aplicada à base
// de cálculo", conforme a documentação do próprio XSD).
const RT_ALIQ_2026 = { pIBSUF: '0.1000', pIBSMun: '0.0000', pCBS: '0.9000' };
const RT_PCT_2026 = { ibsUf: 0.1, ibsMun: 0, cbs: 0.9 };

// Classificação tributária dos produtos da Honest — DEFINIDA PELO CONTADOR (31/jul/2026):
// sucos = alimentos destinados ao consumo humano, Anexo VII da LC 214/2025, art. 135,
// com redução de 60% das alíquotas de IBS e CBS.
//   CST 200        = alíquota reduzida
//   cClassTrib 200034 = "Fornecimento dos alimentos destinados ao consumo humano (Anexo VII)"
// ⚠️ Itens do Anexo I (alíquota zero, cesta básica) usariam 200003 — NÃO é o caso aqui.
const RT_CST_PADRAO = '200';           // 200 = alíquota reduzida
const RT_CCLASSTRIB_PADRAO = '200034'; // Anexo VII — alimentos p/ consumo humano
const RT_RED_PADRAO = 60;              // % de redução (art. 135 da LC 214/2025)

export function rtIbsCbsAtivo(crt: string | null | undefined): boolean {
  const modo = String(process.env.RT_IBSCBS_MODE || 'crt3').trim().toLowerCase();
  if (modo === 'off') return false;
  if (modo === 'all') return true;
  return String(crt || '') === '3';
}

// Arredonda para 2 casas sem o erro de ponto flutuante do toFixed cru.
function rt2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// Idem para 4 casas (alíquotas efetivas).
function rt4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

// Substituição tributária da filial BSB (CNPJ 28295493000315, PURO IND COM
// PROD NATURAIS LTDA DF, Simples Nacional CRT=1). Toda VENDA onerosa de
// mercadoria dessa emissora sai como contribuinte substituído: CFOP 5405
// (interno DF) / 6404 (interestadual) e CSOSN 500 (ICMS-ST já recolhido pelo
// fornecedor). Diferente de _defaultCfop/_defaultCsosn (que só agem como
// fallback), esta regra é AUTORITATIVA: corrige CFOP/CSOSN de venda vindos de
// item ou cenário fiscal mal configurado (ex.: 5102/102). Só atua em CFOP de
// venda onerosa (5101-5129 / 6101-6129) — NÃO em devolução (52xx), bonificação
// (591x), amostra (591x), troca (594x) nem transferência (515x).
export function bsbStSaleOverride(
  issuerCnpj: string | null | undefined,
  cfop: string | null | undefined,
  isInterstate: boolean,
): { cfop: string; csosn: string } | null {
  if (onlyDigits(issuerCnpj || '') !== '28295493000315') return null;
  if (!/^[56]1(0[1-9]|1\d|2\d)$/.test(cfop || '')) return null;
  return { cfop: isInterstate ? '6404' : '5405', csosn: '500' };
}

// CFOP DE VENDA PADRÃO (set/2026): por decisão do Flavio, toda venda que saía
// em 5102/6102 (revenda de mercadoria adquirida) passa a sair em 5101/6101
// (venda de produção do estabelecimento). Aplicado na emissão (XML + registro
// gravado), então vale também para rascunhos/retentativas criados antes da
// mudança. Não mexe em ST (5405/6404), bonificação, troca, amostra nem transferência.
//
// EXCEÇÃO PURO SERVIÇOS (instância SERV, CNPJ 52.921.727/0001-05) — Flavio
// 30/nov e 01/dez/2026: venda EMITIDA pela Puro Serviços (revenda) e venda
// DESTINADA à Puro Serviços (GYN → SERV, abastecimento a CMV) saem em 5102/6102
// — qualquer 5101/6101 gravado nessas NFs é convertido para 5102/6102.
export const CNPJ_PURO_SERVICOS = '52921727000105';
export function isEmitentePuroServicos(issuerCnpj: string | null | undefined): boolean {
  return String(issuerCnpj || '').replace(/\D/g, '') === CNPJ_PURO_SERVICOS;
}
export function cfopVendaPadrao(cfop: string | null | undefined, issuerCnpj?: string | null, destCnpj?: string | null): string | null {
  const c = String(cfop || '').replace(/\D/g, '');
  if (isEmitentePuroServicos(issuerCnpj) || isEmitentePuroServicos(destCnpj)) {
    if (c === '5101') return '5102';
    if (c === '6101') return '6102';
    return null;
  }
  if (c === '5102') return '5101';
  if (c === '6102') return '6101';
  return null;
}
// Natureza da operação coerente com o CFOP da SERV: "Venda de produção do
// estabelecimento" (texto do 5101) vira "Venda de mercadoria adquirida de terceiros".
export function naturezaVendaPadrao(natureza: string | null | undefined, issuerCnpj?: string | null, destCnpj?: string | null): string | null {
  if (!isEmitentePuroServicos(issuerCnpj) && !isEmitentePuroServicos(destCnpj)) return null;
  if (/produ[çc][ãa]o\s+do\s+estabelecimento/i.test(String(natureza || ''))) return 'Venda de mercadoria adquirida de terceiros';
  return null;
}

// Recalcula a DIREÇÃO do CFOP (interno x interestadual) preservando a natureza
// da operação: troca só o 1º dígito (5↔6 saídas, 1↔2 entradas/devolução), com o
// par de ST 5405↔6404 como exceção (não é troca simples de dígito). Retorna
// null quando o CFOP já está coerente com a operação (ou é exterior 3xxx/7xxx,
// ou não é um CFOP de 4 dígitos). Caso "Casa de Marias" (NF 104152, 10/jul/2026):
// NF nasceu 6102 porque o cliente estava sem UF; corrigida a UF (DF=DF), o
// retentar mantinha o 6102 gravado → SEFAZ 772.
export function cfopForOperation(
  cfop: string | null | undefined,
  isInterstate: boolean,
): string | null {
  const cur = String(cfop || '').trim();
  if (!/^\d{4}$/.test(cur)) return null;
  if (cur === '5405' && isInterstate) return '6404';
  if (cur === '6404' && !isInterstate) return '5405';
  const d = cur.charAt(0);
  if (isInterstate) {
    if (d === '5') return '6' + cur.slice(1);
    if (d === '1') return '2' + cur.slice(1);
  } else {
    if (d === '6') return '5' + cur.slice(1);
    if (d === '2') return '1' + cur.slice(1);
  }
  return null;
}

function sanitizeStr(s: string, maxLen = 60): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 !@#$%^&*()_+\-=[\]{};':"\\|,.<>\/?]/g, ' ')
    .substring(0, maxLen)
    .trim() || 'N/A';
}

// ─── NF-e access key computation ─────────────────────────────────────────────
// Key = cUF(2) + AAMM(4) + CNPJ(14) + mod(2) + serie(3) + nNF(9) + tpEmis(1) + cNF(8) + cDV(1)
export function computeNFeCheckDigit(key43: string): string {
  let sum = 0;
  let weight = 2;
  for (let i = key43.length - 1; i >= 0; i--) {
    sum += parseInt(key43[i], 10) * weight;
    weight = weight >= 9 ? 2 : weight + 1;
  }
  const remainder = sum % 11;
  return String(remainder < 2 ? 0 : 11 - remainder);
}

export function computeNFeAccessKey(params: {
  cUF: string;
  emissionDate: Date;
  cnpj: string;
  serie: string;
  nNF: string;
  tpEmis?: string;
  cNF: string;
  modelo?: string;
}): string {
  const { cUF, emissionDate, cnpj, serie, nNF, tpEmis = '1', cNF, modelo = '55' } = params;
  // AAMM da chave = ano/mes da emissao NO FUSO DO BRASIL, o mesmo que vai no dhEmi.
  // Antes usava getFullYear()/getMonth() (fuso do processo, que na Railway e UTC):
  // numa emissao entre 21:00 e 23:59 BRT do ultimo dia do mes a chave saia com o mes
  // SEGUINTE e discordava do dhEmi -> rejeicao na SEFAZ.
  const _emiBR = componentesBR(emissionDate);
  const year = String(_emiBR.ano).slice(-2);
  const month = String(_emiBR.mes).padStart(2, '0');
  const AAMM = year + month;
  const key43 = [
    cUF.padStart(2, '0'),
    AAMM,
    onlyDigits(cnpj).padStart(14, '0'),
    modelo,
    serie.padStart(3, '0'),
    String(nNF).padStart(9, '0'),
    tpEmis,
    cNF.padStart(8, '0'),
  ].join('');
  return key43 + computeNFeCheckDigit(key43);
}

// ─── Parse customer address into street / number / complement ─────────────────
// Input: "Rua das Flores, nº 123 - Apto 45" or "Rua X, 100" or plain "Rua X"
function parseCustomerAddress(full: string): { xLgr: string; nro: string; xCompl?: string } {
  if (!full) return { xLgr: 'N/I', nro: 'S/N' };
  const ensureXLgr = (s: string) => {
    if (!s || s.length < 2) return 'N/I';
    return s.replace(/\s+$/, '') || 'N/I';
  };

  // Pattern 1: "Street, nº NUMBER" (optionally followed by complement)
  let m = full.match(/^(.+?),\s*n[º°]?\s*([A-Za-z0-9/\-]+)([\s,\-–]+(.+))?$/i);
  if (m) {
    const xCompl = m[4] ? sanitizeStr(m[4].trim(), 60) : undefined;
    return { xLgr: ensureXLgr(sanitizeStr(m[1].trim(), 60)), nro: sanitizeStr(m[2].trim(), 10) || 'S/N', ...(xCompl ? { xCompl } : {}) };
  }

  // Pattern 2: "Street, NUMBER" (number is purely numeric, optionally with complement)
  m = full.match(/^(.+?),\s*(\d+[A-Za-z]?)([\s,\-–]+(.+))?$/);
  if (m) {
    const xCompl = m[4] ? sanitizeStr(m[4].trim(), 60) : undefined;
    return { xLgr: ensureXLgr(sanitizeStr(m[1].trim(), 60)), nro: sanitizeStr(m[2].trim(), 10) || 'S/N', ...(xCompl ? { xCompl } : {}) };
  }

  // No number found — put everything in xLgr
  return { xLgr: ensureXLgr(sanitizeStr(full, 60)), nro: 'S/N' };
}

// ─── IBGE city code lookup for common cities ──────────────────────────────────
// IBGE city codes always start with a 2-digit UF code. Mismatch causes
// SEFAZ rejection: "Código Município do Destinatário difere do da UF do Destinatário".
const UF_IBGE_PREFIX: Record<string, string> = {
  'AC': '12', 'AL': '27', 'AP': '16', 'AM': '13', 'BA': '29', 'CE': '23',
  'DF': '53', 'ES': '32', 'GO': '52', 'MA': '21', 'MT': '51', 'MS': '50',
  'MG': '31', 'PA': '15', 'PB': '25', 'PR': '41', 'PE': '26', 'PI': '22',
  'RJ': '33', 'RN': '24', 'RS': '43', 'RO': '11', 'RR': '14', 'SC': '42',
  'SP': '35', 'SE': '28', 'TO': '17',
};

// Capital city IBGE code per UF — used as a safe fallback when the city
// is unknown but UF is known. This guarantees the cMun matches the UF.
const UF_CAPITAL_IBGE: Record<string, string> = {
  'AC': '1200401', // Rio Branco
  'AL': '2704302', // Maceió
  'AP': '1600303', // Macapá
  'AM': '1302603', // Manaus
  'BA': '2927408', // Salvador
  'CE': '2304400', // Fortaleza
  'DF': '5300108', // Brasília
  'ES': '3205309', // Vitória
  'GO': '5208707', // Goiânia
  'MA': '2111300', // São Luís
  'MT': '5103403', // Cuiabá
  'MS': '5002704', // Campo Grande
  'MG': '3106200', // Belo Horizonte
  'PA': '1501402', // Belém
  'PB': '2507507', // João Pessoa
  'PR': '4106902', // Curitiba
  'PE': '2611606', // Recife
  'PI': '2211001', // Teresina
  'RJ': '3304557', // Rio de Janeiro
  'RN': '2408102', // Natal
  'RS': '4314902', // Porto Alegre
  'RO': '1100205', // Porto Velho
  'RR': '1400100', // Boa Vista
  'SC': '4205407', // Florianópolis
  'SP': '3550308', // São Paulo
  'SE': '2800308', // Aracaju
  'TO': '1721000', // Palmas
};

// Nome da capital por UF — fallback de xMun quando a cidade do destinatário não
// está cadastrada. O fallback anterior era fixo "Goiania", o que gerava xMun de
// GO com cMun de outra UF (incoerente na DANFE).
const UF_CAPITAL_NAME: Record<string, string> = {
  'AC': 'Rio Branco', 'AL': 'Maceio', 'AP': 'Macapa', 'AM': 'Manaus',
  'BA': 'Salvador', 'CE': 'Fortaleza', 'DF': 'Brasilia', 'ES': 'Vitoria',
  'GO': 'Goiania', 'MA': 'Sao Luis', 'MT': 'Cuiaba', 'MS': 'Campo Grande',
  'MG': 'Belo Horizonte', 'PA': 'Belem', 'PB': 'Joao Pessoa', 'PR': 'Curitiba',
  'PE': 'Recife', 'PI': 'Teresina', 'RJ': 'Rio de Janeiro', 'RN': 'Natal',
  'RS': 'Porto Alegre', 'RO': 'Porto Velho', 'RR': 'Boa Vista',
  'SC': 'Florianopolis', 'SP': 'Sao Paulo', 'SE': 'Aracaju', 'TO': 'Palmas',
};

// ─── Erros TRANSITÓRIOS de rede/SEFAZ ────────────────────────────────────────
// Queda de conexão com o webservice (ECONNRESET no WSDL da SEFAZ-GO, timeout,
// DNS, 5xx do servidor) NÃO é rejeição: a NF-e pode inclusive ter sido
// autorizada do outro lado. Nesses casos a nota NÃO é marcada como 'rejected' e
// NUNCA se reemite uma NF-e nova — era isso que gerava NF-e DUPLICADA.
export const NETWORK_ERROR_CODE = 'NETWORK_ERROR';

// Idade máxima da data de emissão de uma NF-e ainda NÃO autorizada antes de ela
// ser redatada na (re)transmissão. A SEFAZ recusa com a Rejeição 228 ("Data de
// Emissão muito atrasada") notas com dhEmi de mais de 30 dias; 12 h dá margem
// larga e mantém o dhEmi coerente com o dia em que a nota é de fato autorizada.
export const STALE_EMISSION_MS = 12 * 60 * 60 * 1000;

// NFC-e nao tem essa folga. Ela e documento de BALCAO: a SEFAZ espera que a nota
// seja transmitida praticamente junto com a venda, e recusa com a Rejeicao 704
// ("NFC-e ou NF-e com DANFE Simplificado Tipo 2 com Data-Hora de emissao
// atrasada") um dhEmi de poucos minutos atras. Foi o que aconteceu na segunda
// tentativa da NFC-e n. 1: a primeira transmissao redatou a nota (ela era de
// ontem), a segunda veio 11 minutos depois e o limite de 12 h nao disparou —
// entao ela reenviou o dhEmi ja vencido.
//
// Dois minutos cobrem a ida e volta da SEFAZ com sobra e mantem o dhEmi colado no
// instante da autorizacao. Redatar e legitimo: nota nao autorizada nao tem
// existencia fiscal.
export const STALE_EMISSION_NFCE_MS = 2 * 60 * 1000;

export function isTransientNetworkError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_SOCKET_CONNECTION_TIMEOUT'].includes(code)) return true;
  return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|EHOSTUNREACH|ENETUNREACH|socket hang up|network timeout|Client network socket disconnected|Timeout consultando SEFAZ|failed, reason:|HTTP 5\d\d|Status:\s*5\d\d|Service Unavailable|Bad Gateway|Gateway Time-?out/i.test(msg);
}

// Resumo legível de uma falha de comunicação: a SEFAZ às vezes devolve uma página HTML
// inteira (ex.: "Error 503--Service Unavailable" do WebLogic) que ia parar crua no card
// do pipeline. Extrai o status HTTP e corta o HTML.
export function resumoFalhaComunicacao(err: any): string {
  const raw = String(err?.message || err || '');
  const st = raw.match(/Status:\s*(\d{3})|HTTP\s*(\d{3})|Error\s*(\d{3})/i);
  const code = st ? (st[1] || st[2] || st[3]) : '';
  const semHtml = raw.replace(/Retorno:[\s\S]*$/i, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const base = code ? `SEFAZ indisponível (HTTP ${code})` : `Falha de comunicação com a SEFAZ (${semHtml.slice(0, 120)})`;
  return `${base}. A NF-e NÃO foi rejeitada — clique em "Re-tentar faturamento" em alguns minutos (reaproveita o mesmo número).`;
}

const IBGE_CITY_CODES: Record<string, string> = {
  // GO
  'goiania': '5208707', 'goiânia': '5208707',
  'anapolis': '5201108', 'anápolis': '5201108',
  'aparecida de goiania': '5201405', 'aparecida de goiânia': '5201405',
  'rio verde': '5218805',
  'luziania': '5212501', 'luziânia': '5212501',
  'catalao': '5205109', 'catalão': '5205109',
  'jatai': '5211909', 'jataí': '5211909',
  'itumbiara': '5211503',
  'caldas novas': '5204508',
  'inhumas': '5210000',
  'senador canedo': '5220454',
  'trindade': '5221403',
  'bela vista de goias': '5203302', 'bela vista de goiás': '5203302',
  'piracanjuba': '5217104',
  'morrinhos': '5213806',
  'pires do rio': '5217203',
  'cristalina': '5206206',
  'planaltina': '5217609',
  'formosa': '5208004',
  'valparaiso de goias': '5221858', 'valparaíso de goiás': '5221858',
  'novo gama': '5215231',
  'hidrolandia': '5209705', 'hidrolândia': '5209705',
  'goiatuba': '5209200',
  'ipameri': '5210109',
  'mineiros': '5213103',
  'quirinopolis': '5218300', 'quirinópolis': '5218300',
  'sao luis de montes belos': '5220058',
  'uruacu': '5221403', 'uruaçu': '5221403',
  'itapaci': '5210802',
  'acreuna': '5200050', 'acreúna': '5200050',
  'goias': '5208509', 'goiás': '5208509',
  'ceres': '5205109',
  // DF
  'brasilia': '5300108', 'brasília': '5300108',
  'taguatinga': '5300108',
  'ceilandia': '5300108', 'ceilândia': '5300108',
  'samambaia': '5300108',
  'gama': '5300108',
  // SP
  'sao paulo': '3550308', 'são paulo': '3550308',
  'campinas': '3509502',
  'guarulhos': '3518800',
  'santos': '3548100',
  // RJ
  'rio de janeiro': '3304557',
  // MG
  'belo horizonte': '3106200',
  // BA
  'salvador': '2927408',
  // PE
  'recife': '2611606',
  'olinda': '2609600',
  'jaboatao dos guararapes': '2607901', 'jaboatão dos guararapes': '2607901',
  'caruaru': '2604106',
  'paulista': '2610707',
  // PR
  'curitiba': '4106902',
  // RS
  'porto alegre': '4314902',
  // SC
  'florianopolis': '4205407', 'florianópolis': '4205407',
  // CE
  'fortaleza': '2304400',
  // PA
  'belem': '1501402', 'belém': '1501402',
  // MA
  'sao luis': '2111300', 'são luís': '2111300',
  // ES
  'vitoria': '3205309', 'vitória': '3205309',
  // MT
  'cuiaba': '5103403', 'cuiabá': '5103403',
  // MS
  'campo grande': '5002704',
};

/**
 * Resolve um código IBGE de município de forma "UF-segura":
 * - Procura pelo nome no dicionário; ignora resultado se não bater com a UF.
 * - Fallback: capital da UF informada (garante que cMun e UF combinem).
 * - Se UF for desconhecida, último recurso é Goiânia.
 */
function lookupCityCode(cityName: string, uf?: string): string {
  const ufKey = (uf || '').toUpperCase().trim();
  const ufPrefix = UF_IBGE_PREFIX[ufKey];
  const capital = UF_CAPITAL_IBGE[ufKey];

  if (!cityName) {
    return capital || UF_CAPITAL_IBGE['GO'];
  }

  const key = cityName.toLowerCase().trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const candidate = IBGE_CITY_CODES[key] || IBGE_CITY_CODES[cityName.toLowerCase().trim()];

  // Só aceita o candidato se o prefixo bater com a UF informada (ou se a UF for desconhecida).
  if (candidate && (!ufPrefix || candidate.startsWith(ufPrefix))) {
    return candidate;
  }

  // Cidade não encontrada (ou bate em outra UF). Usa a capital da UF — sempre válido com a UF.
  if (capital) return capital;
  return UF_CAPITAL_IBGE['GO'];
}

/**
 * Garante que um código IBGE existente seja compatível com a UF informada.
 * Se não for, retorna o código da capital da UF (ou faz lookup pelo nome).
 */
function ensureCityCodeMatchesUf(cityCode: string | null | undefined, uf: string | null | undefined, cityName?: string | null): string {
  const ufKey = (uf || '').toUpperCase().trim();
  const ufPrefix = UF_IBGE_PREFIX[ufKey];
  const cleanCode = (cityCode || '').toString().trim();

  // Sem UF para validar — devolve o que tiver (ou faz lookup).
  if (!ufPrefix) {
    return cleanCode || lookupCityCode(cityName || '', ufKey);
  }

  // Código presente E compatível com a UF — usa direto.
  if (cleanCode && /^\d{7}$/.test(cleanCode) && cleanCode.startsWith(ufPrefix)) {
    return cleanCode;
  }

  // Código ausente ou inconsistente — refaz lookup pelo nome dentro da UF.
  return lookupCityCode(cityName || '', ufKey);
}

// ─── Interfaces ───────────────────────────────────────────────────────────────
export interface EmitNfeResult {
  success: boolean;
  accessKey?: string;
  protocolNumber?: string;
  xmlAutorizado?: string;
  xmlEnvio?: string;
  xmlRetorno?: string;
  danfeUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface CancelNfeResult {
  success: boolean;
  protocolNumber?: string;
  xmlRequest?: string;
  xmlResponse?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface StatusResult {
  success: boolean;
  status?: string;
  description?: string;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Versão do consultor SEFAZ. Incrementar quando o parser de respostas mudar
 * de forma incompatível, para que o frontend possa exibir um selo de
 * "verificada com a versão atual" e o backend possa identificar registros
 * que foram consultados pelo stub antigo (somente outer cStat) e precisam
 * ser reverificados.
 *
 *   v2-eventos → consultNfe usa NfeConsultaProtocolo4 real e detecta
 *                cancelamentos via Evento (tpEvento=110111/110112), validando
 *                o cStat dentro de <retEvento> (101/135/155).
 */
export const SEFAZ_VERIFIER_VERSION = 'v2-eventos';

// ─── Load certificate from Object Storage ─────────────────────────────────────
async function loadCertFromStorage(certificateId: string): Promise<{
  pem: string;
  key: string;
  password: string;
  csc?: string;
  idCsc?: string;
} | null> {
  try {
    const cert = await storage.getDigitalCertificate(certificateId);
    if (!cert) {
      console.error('[SEFAZ] Certificado não encontrado:', certificateId);
      return null;
    }
    if (!cert.isActive) {
      console.error('[SEFAZ] Certificado inativo:', certificateId);
      return null;
    }
    if (cert.validUntil && new Date(cert.validUntil) < new Date()) {
      console.error('[SEFAZ] Certificado expirado:', cert.validUntil);
      return null;
    }

    const rawPassword = cert.certificatePassword ? decryptPassword(cert.certificatePassword) : '';
    const base64 = (cert as any).pfxData ? decryptPassword((cert as any).pfxData) : '';
    if (!base64) {
      console.error('[SEFAZ] Certificado sem binario (pfx_data) no banco:', certificateId);
      return null;
    }

    console.log(`[SEFAZ] Carregando certificado ${certificateId} (${cert.companyName})...`);
    const certData = carregaCertificadoBase64({ password: rawPassword, base64 });

    if (!certData?.pem || !certData?.key) {
      console.error('[SEFAZ] carregaCertificadoBase64 não retornou pem/key');
      return null;
    }

    // CSC / ID CSC por SQL cru pelo mesmo motivo do invoice_model: as colunas
    // nascem por ensure (server/ensure-nfce.ts) e nao estao no schema Drizzle,
    // para que uma falha nelas jamais quebre a leitura de certificado da NF-e 55.
    // Banco sem as colunas => sem CSC => a NFC-e para em MISSING_CSC com mensagem
    // clara, e a NF-e 55 segue intacta.
    let csc: string | undefined;
    let idCsc: string | undefined;
    try {
      const r: any = await db.execute(
        sql`SELECT csc, id_csc FROM digital_certificates WHERE id = ${certificateId} LIMIT 1`
      );
      const row = ((r.rows || r) as any[])[0] || {};
      csc = row.csc ? String(row.csc) : undefined;
      idCsc = row.id_csc ? String(row.id_csc) : undefined;
    } catch { /* coluna ausente: segue sem CSC */ }

    return {
      pem: certData.pem,
      key: certData.key,
      password: rawPassword,
      csc,
      idCsc,
    };
  } catch (err: any) {
    console.error('[SEFAZ] Erro ao carregar certificado do Object Storage:', err.message);
    return null;
  }
}

// ─── Find active certificate for a CNPJ ──────────────────────────────────────
export function extractCnpjFromCertName(companyName: string): string | null {
  const match = (companyName || '').match(/\d{14}/);
  return match ? match[0] : null;
}

// CNPJ real do certificado. O CNPJ vem embutido no CN do e-CNPJ ("RAZAO
// SOCIAL:CNPJ"), que é extraído do próprio arquivo e é a fonte de verdade.
// O campo `cnpj` pode ter sido gravado errado no upload (ex.: pegou o número
// do issuer/serial ou um valor digitado à mão), então só serve de fallback.
export function getCertificateCnpj(cert: { companyName?: string | null; cnpj?: string | null }): string {
  const fromName = extractCnpjFromCertName(cert.companyName || '');
  if (fromName && fromName.length === 14) return fromName;
  return onlyDigits(cert.cnpj || '');
}

async function findCertificateForCnpj(cnpj: string): Promise<string | null> {
  try {
    const certs = await storage.getDigitalCertificates();
    const clean = onlyDigits(cnpj);
    const cnpjRoot = clean.substring(0, 8);

    const validCerts = certs.filter(
      (c) => c.isActive && (!c.validUntil || new Date(c.validUntil) >= new Date()),
    );

    console.log(`[SEFAZ] Buscando certificado para CNPJ ${clean}. ${validCerts.length} certificados ativos.`);

    // Autocorreção: alinha o campo `cnpj` ao CNPJ real (do CN) quando divergem,
    // para que a lista e o painel do radar reflitam o dono correto do arquivo.
    for (const c of validCerts) {
      const real = getCertificateCnpj(c);
      if (real && real.length === 14 && onlyDigits(c.cnpj || '') !== real) {
        try {
          await storage.updateDigitalCertificate(c.id, { cnpj: real });
          (c as any).cnpj = real;
          console.log(`[SEFAZ] CNPJ do certificado "${c.companyName}" corrigido para ${real} (campo divergia do CN)`);
        } catch (e: any) {
          console.warn(`[SEFAZ] Falha ao corrigir CNPJ do certificado ${c.id}: ${e.message}`);
        }
      }
    }

    // Preferir certificado COM binario (pfx_data) no banco; entre iguais, o de maior validade.
    // Evita escolher um cert-cadastro paralelo sem PFX (que faria loadCertFromStorage falhar).
    const hasPfx = (c: any) => !!c.pfxData;
    const preferBest = (a: any, b: any) =>
      ((hasPfx(b) ? 1 : 0) - (hasPfx(a) ? 1 : 0)) ||
      (new Date(b.validUntil || 0).getTime() - new Date(a.validUntil || 0).getTime());

    const exactMatches = validCerts
      .filter((c) => getCertificateCnpj(c) === clean)
      .sort(preferBest);
    if (exactMatches.length) {
      const chosen = exactMatches[0];
      console.log(`[SEFAZ] Certificado encontrado por CNPJ exato: ${chosen.companyName} (pfx=${hasPfx(chosen)})`);
      return chosen.id;
    }

    const rootMatches = validCerts
      .filter((c) => getCertificateCnpj(c).substring(0, 8) === cnpjRoot && cnpjRoot.length === 8)
      .sort(preferBest);
    if (rootMatches.length) {
      const chosen = rootMatches[0];
      console.log(`[SEFAZ] Certificado encontrado por CNPJ raiz: ${chosen.companyName} (pfx=${hasPfx(chosen)})`);
      return chosen.id;
    }

    // ATENÇÃO: NÃO usar fallback para "único certificado disponível" — a SEFAZ
    // valida o CNPJ-Base do emitente vs o CNPJ-Base do certificado e rejeita
    // (cStat=213) se forem diferentes. Melhor falhar cedo com mensagem clara.
    console.warn(`[SEFAZ] Nenhum certificado encontrado para CNPJ ${clean}. Certificados disponíveis: ${validCerts.map(c => `${c.companyName}(cnpj=${getCertificateCnpj(c)})`).join(', ')}`);
    return null;
  } catch (err: any) {
    console.error(`[SEFAZ] Erro ao buscar certificado: ${err.message}`);
    return null;
  }
}

// ─── Build documento ──────────────────────────────────────────────────────────
// ── FATURA/DUPLICATA espelhada nos TITULOS (Contas a Receber) ─────────────
// Regra (Flavio, 22/ago/2026): o <cobr> da NF-e (fat/dup) deve ser EXATAMENTE o que
// vai para o boleto: mesmo valor e mesmo vencimento, uma <dup> por parcela. A fonte de
// verdade e a tabela receivables (fiscal_invoice_id = NF): cada titulo vira uma duplicata
// (o boleto e gerado do proprio titulo, logo NF, DANFE e boleto ficam iguais por construcao).
// Retorna null quando nao ha titulos ligados (fallback antigo) ou quando a soma dos
// titulos nao fecha com o vLiq da nota (a SEFAZ rejeita soma(vDup) != vLiq).
export interface NfeDuplicata { nDup: string; dVenc: string; vDup: number; paymentMethod?: string | null }
export async function loadDuplicatasDaNf(invoiceId: string, totalInvoice: number): Promise<NfeDuplicata[] | null> {
  try {
    const rs: any = await db.execute(sql`SELECT due_date, amount, payment_method, title_number FROM receivables WHERE fiscal_invoice_id = ${invoiceId} AND deleted_at IS NULL AND COALESCE(status::text,'') <> 'cancelada' ORDER BY due_date ASC, title_number ASC`);
    const rows: any[] = rs?.rows ?? rs ?? [];
    if (!rows.length) return null;
    const dups: NfeDuplicata[] = rows.map((r: any, i: number) => {
      const d = r.due_date ? new Date(r.due_date) : null;
      // due_date e DATA DE CALENDARIO gravada como meia-noite UTC -> ler em UTC (mesmo dia que a tela mostra)
      const dVenc = d ? d.toISOString().slice(0, 10) : '';
      return { nDup: String(i + 1).padStart(3, '0'), dVenc, vDup: Math.round(parseFloat(String(r.amount || '0')) * 100) / 100, paymentMethod: r.payment_method || null };
    }).filter(x => x.dVenc && x.vDup > 0);
    if (!dups.length) return null;
    const soma = Math.round(dups.reduce((a, x) => a + x.vDup, 0) * 100) / 100;
    if (Math.abs(soma - Math.round(totalInvoice * 100) / 100) > 0.009) {
      console.warn(`[SEFAZ] duplicatas (${soma.toFixed(2)}) nao fecham com vLiq (${totalInvoice.toFixed(2)}) p/ NF ${invoiceId} - usando fallback`);
      return null;
    }
    return dups;
  } catch (e: any) {
    console.warn('[SEFAZ] loadDuplicatasDaNf falhou:', e?.message);
    return null;
  }
}

// ── VOLUMES TRANSPORTADOS (set/2026) ─────────────────────────────────────────
// <transp><vol> com quantidade de fardos, espécie e pesos TOTALIZADOS, a partir
// do cadastro logístico de cada produto (peso da unidade × quantidade vendida;
// fardos arredondados para cima por produto). Se algum item da nota não tem
// peso cadastrado, a nota sai SEM <vol> (o grupo é opcional na NF-e) e o log
// diz qual produto falta — peso parcial na nota seria informação errada.
export interface NfeVolumes { qVol: number; esp: string; pesoL: number; pesoB: number }
export async function loadVolumesDaNf(items: FiscalInvoiceItem[]): Promise<NfeVolumes | null> {
  try {
    const ids = Array.from(new Set(items.map(i => i.productId).filter(Boolean))) as string[];
    if (!ids.length) return null;
    const r: any = await db.execute(sql`
      SELECT id, name, peso_bruto_g, peso_embalagem_g, diametro_cm, altura_cm,
             fardo_filas, fardo_por_fila, fardo_filme_g
      FROM products WHERE id = ANY(string_to_array(${ids.join(',')}, ','))`);
    const porId = new Map<string, any>();
    for (const row of r.rows || []) {
      porId.set(String(row.id), {
        pesoBrutoG: row.peso_bruto_g, pesoEmbalagemG: row.peso_embalagem_g,
        diametroCm: row.diametro_cm, alturaCm: row.altura_cm,
        fardoFilas: row.fardo_filas, fardoPorFila: row.fardo_por_fila, fardoFilmeG: row.fardo_filme_g,
      });
    }
    const tot = pesosParaNf(items.map(i => ({
      quantidade: i.quantity as any,
      produto: i.productId ? porId.get(String(i.productId)) : null,
      nome: i.productName,
    })));
    if (!tot.completo) {
      if (tot.semCadastro.length) console.warn(`[SEFAZ] <vol> omitido: sem peso cadastrado em ${tot.semCadastro.join(', ')}`);
      return null;
    }
    return { qVol: tot.volumes, esp: tot.especie, pesoL: tot.pesoLiquidoKg, pesoB: tot.pesoBrutoKg };
  } catch (e: any) {
    console.warn('[SEFAZ] loadVolumesDaNf falhou (nota segue sem <vol>):', e?.message);
    return null;
  }
}

function buildDocumento(
  invoice: FiscalInvoice,
  items: FiscalInvoiceItem[],
  scenario: FiscalScenario | null,
  ambiente: string,
  crt: string,
  allScenarios?: any[],
  snCreditAliq: number = 0,
  duplicatas: NfeDuplicata[] | null = null,
  volumes: NfeVolumes | null = null,
  destEmail: string | null = null,
): { documento: Record<string, any>; cNF: string; cUF: string; modelo: string } {
  const modelo = (invoice as any).invoiceModel || '55';
  const isNFCe = modelo === '65';
  // DEVOLUÇÃO DE COMPRA (out/2026) — NF de SAÍDA (tpNF=1, finNFe=4) para o
  // FORNECEDOR, referenciando a NF de entrada dele. Tudo que muda no XML por
  // causa dela está amarrado a esta flag, para nenhuma outra nota mudar.
  const isDevolucaoCompra = !isNFCe && String(invoice.operationType || '') === 'devolucao_compra';
  const emissionDate = invoice.emissionDate ? new Date(invoice.emissionDate) : new Date();
  const uf = (invoice.issuerUf || 'GO').toUpperCase();
  const cUF = UF_CODES[uf] || '52';
  const cNF = crypto.randomInt(10000000, 99999999).toString().padStart(8, '0');

  const custDoc = onlyDigits(invoice.customerCnpjCpf || '');

  // UF do destinatário resolvida do estado cadastrado ou, em falta dele, do CEP.
  // NUNCA assume a UF do emitente: isso fazia venda interestadual sair como
  // interna (CFOP 5xxx em vez de 6xxx). Sem UF confiável, bloqueia a emissão da
  // NF-e. NFC-e (modelo 65) é sempre operação interna de consumidor final no
  // balcão, então pode usar a UF do emitente.
  let destUf = normalizeUf(invoice.customerUf) || ufFromCep(invoice.customerCep);
  if (!destUf) {
    if (!isNFCe) {
      throw new Error(
        `UF do destinatário não informada para o cliente "${invoice.customerName || ''}". ` +
        `Preencha o estado (UF) ou o CEP no cadastro do cliente antes de emitir a NF-e ` +
        `(sem a UF a nota sairia com CFOP incorreto).`
      );
    }
    destUf = (invoice.issuerUf || 'GO').toUpperCase();
  }
  const issuerCnpj = onlyDigits(invoice.issuerCnpj || '');
  const issuerCep = onlyDigits(invoice.issuerCep || '74335102').padStart(8, '0');

  // dhEmi/dhSaiEnt: hora oficial do Brasil com offset -03:00, derivada do INSTANTE
  // gravado em emission_date (UTC). NAO subtrair 3h na mao: emission_date passou a ser
  // gravado com `agora()` (UTC real) e isoOffsetBR() ja faz a conversao para BRT.
  // O codigo antigo fazia `emissionDate.getTime() - 3h` sobre um valor que JA era hora
  // de parede de Brasilia (gravado por nowBrazil()), aplicando um SEGUNDO deslocamento:
  // o dhEmi saia 3h antes da emissao real e, entre 00:00 e 02:59 BRT, caia no DIA
  // ANTERIOR — divergindo do AAMM da chave de acesso (candidato a Rejeicao 228 e a
  // DANFE com data errada). Ver shared/tempo.ts.
  const dhEmi = isoOffsetBR(emissionDate);
  const dhSaiEnt = dhEmi;

  const rawIe = (invoice.customerIe || '').trim();
  const ieClean = rawIe.toUpperCase() === 'NULL' || rawIe.toUpperCase() === 'ISENTO' || rawIe === '' ? '' : rawIe;
  const ieDigits = onlyDigits(ieClean);
  const isCpf = custDoc.length === 11;

  const IE_LENGTH_BY_UF: Record<string, number[]> = {
    'AC': [13], 'AL': [9], 'AP': [9], 'AM': [9], 'BA': [8,9], 'CE': [9], 'DF': [13],
    'ES': [9], 'GO': [9], 'MA': [9], 'MT': [11], 'MS': [9], 'MG': [13], 'PA': [9],
    'PB': [9], 'PR': [10], 'PE': [14], 'PI': [9], 'RJ': [8], 'RN': [9,10], 'RS': [10],
    'RO': [14], 'RR': [9], 'SC': [9], 'SP': [12], 'SE': [9], 'TO': [11],
  };
  const customerUfUpper = destUf;
  let ieValid = ieDigits.length > 0;
  if (ieValid && customerUfUpper && IE_LENGTH_BY_UF[customerUfUpper]) {
    const validLengths = IE_LENGTH_BY_UF[customerUfUpper];
    if (!validLengths.includes(ieDigits.length)) {
      console.warn(`⚠️ [NFE-XML] IE "${ieDigits}" (${ieDigits.length} dígitos) inválida para UF ${customerUfUpper} (esperado: ${validLengths.join('/')} dígitos). Enviando como não-contribuinte.`);
      ieValid = false;
    }
  }
  if (ieValid && !customerUfUpper) {
    console.warn(`⚠️ [NFE-XML] IE presente mas UF do destinatário desconhecida. Enviando como não-contribuinte.`);
    ieValid = false;
  }

  // NF-e de ENTRADA própria (compra de produtor rural, finNFe=1): o remetente vai
  // no <dest> e pode ser PESSOA FÍSICA COM Inscrição Estadual (produtor rural).
  // Só nesse caso o CPF leva IE/indIEDest=1; venda a CPF segue sempre como 9.
  const isEntradaPropria = invoice.operationType === 'entrada' && String((invoice as any).finNFe || '1') === '1';
  const hasIe = (!isCpf || isEntradaPropria) && ieValid;
  console.log(`📋 [NFE-XML] dest: doc=${custDoc} (${isCpf ? 'CPF' : 'CNPJ'}), rawIe="${rawIe}", ieClean="${ieClean}", hasIe=${hasIe}, indIEDest=${hasIe ? '1' : '9'}`);

  let dest: Record<string, any> | undefined;

  // Só incluímos CPF/CNPJ no XML se os dígitos verificadores forem válidos. Um doc
  // com comprimento certo mas DV errado seria rejeitado pela SEFAZ. Para NFC-e
  // (modelo 65), sem doc válido emitimos como consumidor não identificado.
  const docIsValid = isValidFiscalDoc(custDoc);

  if (isNFCe) {
    if (docIsValid && isCpf) {
      dest = {
        CPF: custDoc,
        xNome: ambiente === '2'
          ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
          : sanitizeStr(invoice.customerName || 'CONSUMIDOR', 60),
        indIEDest: '9',
      };
    } else if (docIsValid && custDoc.length === 14) {
      dest = {
        CNPJ: custDoc,
        xNome: ambiente === '2'
          ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
          : sanitizeStr(invoice.customerName || 'CONSUMIDOR', 60),
        indIEDest: '9',
      };
    }
  } else {
    const destName = ambiente === '2'
      ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
      : sanitizeStr(invoice.customerName || 'DESTINATARIO', 60);

    if (docIsValid && custDoc.length === 14) {
      dest = { CNPJ: custDoc, xNome: destName, indIEDest: hasIe ? '1' : '9' };
      if (hasIe) dest.IE = ieDigits;
    } else if (docIsValid && isCpf) {
      dest = { CPF: custDoc, xNome: destName, indIEDest: hasIe ? '1' : '9' };
      if (hasIe) dest.IE = ieDigits;
    } else {
      dest = { idEstrangeiro: '', xNome: destName, indIEDest: '9' };
    }
  }

  // E-mail do destinatário (cadastro do cliente): vai no <dest><email> — a SEFAZ
  // usa para o envio automático do XML — e repetido nas informações complementares.
  if (dest && destEmail) dest.email = sanitizeStr(destEmail, 60);

  // O grupo enderDest é OBRIGATÓRIO na NF-e (modelo 55). Antes ele só era emitido
  // quando a nota tinha endereço OU cidade — cliente cadastrado sem nenhum dos
  // dois saía com <dest> SEM <enderDest> e a SEFAZ recusava com a Rejeição 726
  // ("NF-e sem a informação de endereço do destinatário"). Agora, para o modelo
  // 55, o grupo é SEMPRE emitido usando os fallbacks já existentes (xLgr "N/I",
  // nro "S/N", cMun/xMun da capital da UF do destinatário — a UF é garantida
  // acima, que lança erro claro quando não há UF nem CEP no cadastro).
  // NFC-e (modelo 65) segue SEM enderDest, exatamente como antes.
  if (!isNFCe && dest) {
    // Parse address into logradouro + number + complement
    const fullAddr = invoice.customerAddress || '';
    const { xLgr, nro, xCompl } = parseCustomerAddress(fullAddr);
    // If form already provides a separate number, prefer it; treat "0"/"00" placeholders as "S/N"
    const rawNro = invoice.customerAddressNumber
      ? sanitizeStr(invoice.customerAddressNumber, 10)
      : nro;
    const nroFinal = /^0+$/.test(rawNro) ? 'S/N' : (rawNro || 'S/N');

    const finalCompl = (invoice as any).customerAddressComplement
      ? sanitizeStr((invoice as any).customerAddressComplement, 60)
      : xCompl;

    // City code: use stored value or look up from city name.
    // CRÍTICO: SEFAZ rejeita se cMun não bater com a UF (os 2 primeiros dígitos).
    const cleanedCity = (invoice.customerCity || '').replace(/\s*\([A-Z]{2}\)\s*$/, '');
    const cityCode = ensureCityCodeMatchesUf(invoice.customerCityCode, destUf, cleanedCity);
    if (invoice.customerCityCode && cityCode !== invoice.customerCityCode) {
      console.warn(`⚠️ [NFE-XML] cMun corrigido: ${invoice.customerCityCode} → ${cityCode} (cidade="${cleanedCity}", UF=${destUf})`);
    }

    const rawPhone = onlyDigits(invoice.customerPhone || '').slice(0, 14);
    const validPhone = rawPhone.length >= 6 && rawPhone.length <= 14 && !/^0+$/.test(rawPhone) ? rawPhone : null;

    const rawBairro = invoice.customerBairro && invoice.customerBairro.toLowerCase() !== 'null' ? invoice.customerBairro : '';
    const xBairro = sanitizeStr(rawBairro || 'N/I', 60);

    // CEP é OPCIONAL em enderDest (obrigatório só no emitente). Antes um cadastro
    // sem CEP virava "00000000" no XML — CEP inválido é motivo de rejeição.
    // Agora: envia só quando tem 8 dígitos e não é tudo zero; senão, omite.
    const cepDigits = onlyDigits(invoice.customerCep || '');
    const cepValido = cepDigits.length === 8 && !/^0+$/.test(cepDigits) ? cepDigits : null;

    const xMunFallback = UF_CAPITAL_NAME[destUf] || 'Goiania';

    dest.enderDest = {
      xLgr: (!xLgr || xLgr.length < 2) ? 'N/I' : xLgr.replace(/\s+$/, '') || 'N/I',
      nro: nroFinal,
      ...(finalCompl ? { xCompl: finalCompl } : {}),
      xBairro,
      cMun: cityCode,
      xMun: sanitizeStr(cleanedCity || xMunFallback, 60),
      UF: destUf,
      ...(cepValido ? { CEP: cepValido } : {}),
      cPais: '1058',
      xPais: 'BRASIL',
      ...(validPhone ? { fone: validPhone } : {}),
    };
  }

  // Detecta operação interestadual a partir do emissor vs destinatário.
  // Importante: não aplicar fallbacks de tributação INTERNA de GO (CST 20 com
  // benefício GO821005, alíquota 19%, redução 42,105%) em saídas interestaduais.
  const _issuerUfNorm = (invoice.issuerUf || 'GO').toUpperCase();
  const _customerUfNorm = destUf;
  const isInterstateOp = !!_customerUfNorm && _customerUfNorm !== _issuerUfNorm;

  // Defaults de CFOP/CSOSN por instância emissora. BSB (CNPJ 28295493000315,
  // PURO IND COM PROD NATURAIS LTDA filial DF, Simples Nacional) opera sob
  // substituição tributária: CFOP 5405 (interno DF) / 6404 (interestadual)
  // e CSOSN 500 (ICMS cobrado anteriormente por ST). Demais instâncias
  // mantêm 5102/102 como antes.
  const _issuerCnpjDigits = onlyDigits(invoice.issuerCnpj || '');
  const _isBsbIssuer = _issuerCnpjDigits === '28295493000315';
  const _destCnpjDigits = onlyDigits(invoice.customerCnpjCpf || '');
  const _isServIssuer = isEmitentePuroServicos(_issuerCnpjDigits) || isEmitentePuroServicos(_destCnpjDigits);
  const _defaultCfop = _isBsbIssuer
    ? (isInterstateOp ? '6404' : '5405')
    : '5101';
  const _defaultCsosn = _isBsbIssuer ? '500' : '102';

  const primaryCfopCandidates = [items[0]?.cfop, invoice.cfop, scenario?.cfop, _defaultCfop];
  const _primaryRaw = primaryCfopCandidates.find(c => c && /^\d{4}$/.test(c)) || _defaultCfop;
  const primaryCfop = cfopVendaPadrao(_primaryRaw, _issuerCnpjDigits, _destCnpjDigits) || _primaryRaw;
  const cfopFirstDigit = primaryCfop.charAt(0);
  // idDest pela COMPARAÇÃO REAL de UFs (emitente x destinatário), não pelo 1º
  // dígito do CFOP gravado: um CFOP desatualizado na NF/itens não pode mais
  // contradizer a UF do destinatário (rejeição 772 — "Operação interestadual e
  // UF destinatário igual a UF de origem"). Exterior (3xxx/7xxx) segue o CFOP.
  const derivedIdDest =
    (cfopFirstDigit === '3' || cfopFirstDigit === '7') ? '3' :
    isInterstateOp ? '2' : '1';
  console.log(`📋 [NFE-XML] CFOP resolução: invoice.cfop=${invoice.cfop}, scenario.cfop=${scenario?.cfop}, primaryCfop=${primaryCfop}, idDest=${derivedIdDest}, scenario.stateScope=${scenario?.stateScope}, issuerCnpj=${_issuerCnpjDigits}, isBsb=${_isBsbIssuer}, defaultCfop=${_defaultCfop}, defaultCsosn=${_defaultCsosn}`);

  // NF-e interestadual (idDest=2) de emitente Regime Normal (CRT 3) para um
  // destinatário PESSOA JURÍDICA SEM Inscrição Estadual: a SEFAZ trata como
  // não contribuinte (indIEDest=9) e exige o grupo ICMSUFDest (DIFAL EC 87/2015),
  // rejeitando a nota (rejeição 871 "Não informado o grupo de ICMS para a UF de
  // destino"). Para o Simples Nacional (CRT 1/2) não há partilha (a nota é aceita
  // sem o grupo), por isso o bloqueio se limita ao CRT 3. Decisão do negócio: são
  // lojas que revendem (contribuintes) cuja IE está faltando no cadastro — então
  // bloqueamos e pedimos a IE em vez de calcular DIFAL.
  if (!isNFCe && derivedIdDest === '2' && crt === '3' && !isCpf && !hasIe) {
    throw new Error(
      `Cliente PJ "${invoice.customerName || ''}" sem Inscrição Estadual em venda ` +
      `interestadual (${_issuerUfNorm}→${_customerUfNorm}). Preencha a Inscrição ` +
      `Estadual no cadastro do cliente antes de emitir a NF-e (a SEFAZ exige o ICMS ` +
      `do estado de destino — DIFAL — quando o destinatário não é contribuinte).`
    );
  }

  let sumVbcIcms = 0;
  let sumVicms = 0;
  let sumVicmsDeson = 0;
  let sumVPis = 0;
  let sumVCofins = 0;
  // Reforma Tributária: acumuladores do grupo de totais IBSCBSTot (W03).
  const rtAtivo = rtIbsCbsAtivo(crt);
  let sumRtBc = 0;
  let sumRtIbsUf = 0;
  let sumRtIbsMun = 0;
  let sumRtCbs = 0;
  let usedRcteRedBc = false;
  // Crédito de ICMS do Simples Nacional (CSOSN 101) acumulado para a legenda
  // do rodapé (infCpl), nos termos do art. 23 da LC 123/2006.
  let sumVCredSN = 0;
  let snCredAliqUsed = 0;
  // Alíquotas interestaduais: 7% para origem GO destino Sul/Sudeste (exceto ES);
  // 12% para os demais estados. (Mercadoria nacional, sem ICMS-ST.)
  function defaultInterstateIcmsFromGo(destUf: string): string {
    const sulSudeste7 = new Set(['SP', 'RJ', 'MG', 'PR', 'SC', 'RS']);
    return sulSudeste7.has(destUf) ? '7' : '12';
  }
  function defaultGoIcmsAliq(): string {
    if (_issuerUfNorm !== 'GO') return '0';
    return isInterstateOp ? defaultInterstateIcmsFromGo(_customerUfNorm) : '19';
  }

  function safeDecimal(val: any, decimals: number, fallback = '0'): string {
    const n = parseFloat(val?.toString() || fallback);
    return (isNaN(n) || n < 0 ? 0 : n).toFixed(decimals);
  }

  const detList = items.map((item, idx) => {
    const cfopCandidates = [item.cfop, invoice.cfop, scenario?.cfop, _defaultCfop];
    let cfop = cfopCandidates.find(c => c && /^\d{4}$/.test(c)) || _defaultCfop;
    const _vendaPadrao = cfopVendaPadrao(cfop, _issuerCnpjDigits, _destCnpjDigits);
    if (_vendaPadrao) {
      console.log(`🔧 [NFE-XML] CFOP ${cfop} → ${_vendaPadrao} (venda padrão ${_isServIssuer ? '5102/6102 Puro Serviços' : '5101/6101'})`);
      cfop = _vendaPadrao;
    }
    // Direção do CFOP sempre coerente com a operação REAL (UF emitente x UF
    // destinatário) — proteção final contra CFOP desatualizado gravado na
    // NF/itens/cenário (o recálculo persistente acontece no _doEmitNfe).
    const _dirFix = cfopForOperation(cfop, isInterstateOp);
    if (_dirFix) {
      console.log(`🔧 [NFE-XML] CFOP ${cfop} → ${_dirFix} (operação ${isInterstateOp ? 'interestadual' : 'interna'} ${_issuerUfNorm}→${_customerUfNorm})`);
      cfop = _dirFix;
    }
    const qty = parseFloat(item.quantity?.toString() || '1').toFixed(4);
    const unitPrc = parseFloat(item.unitPrice?.toString() || '0').toFixed(10);
    const totPrc = parseFloat(item.totalPrice?.toString() || '0').toFixed(2);
    const descVal = parseFloat(item.discount?.toString() || '0');

    const imposto: Record<string, any> = {
      ICMS: {},
      PIS: {},
      COFINS: {},
    };

    // ICMS
    const CSOSN_VALUES = ['101', '102', '103', '200', '201', '202', '203', '300', '400', '500', '900'];
    const rawCstIcms = item.cstIcms;
    const isCsosnInCst = rawCstIcms && CSOSN_VALUES.includes(rawCstIcms);
    let csosn = item.csosn || (isCsosnInCst ? rawCstIcms : null) || scenario?.csosn || _defaultCsosn;
    let cstIcms = isCsosnInCst ? null : rawCstIcms;

    // BSB (Simples Nacional sob ST): venda onerosa sempre como contribuinte
    // substituído (5405/6404 + CSOSN 500), sobrepondo CFOP/CSOSN de venda
    // herdados de item/cenário mal configurado (ex.: 5102/102→101).
    // Só vale para NF-e modelo 55; NFC-e (consumidor final) não é alterada.
    const _bsbStOv = !isNFCe ? bsbStSaleOverride(invoice.issuerCnpj, cfop, isInterstateOp) : null;
    if (_bsbStOv) {
      cfop = _bsbStOv.cfop;
      csosn = _bsbStOv.csosn;
      cstIcms = null;
    }

    const icmsOrig = item.icmsOrigem || scenario?.icmsOrigem || '0';
    // cBenef interno (GO821005) só pode ser usado em operação interna em GO.
    // Em saída interestadual, ignorar qualquer cBenef herdado de cenário irmão.
    let cBenef = (item.cBenef || scenario?.cBenef || '');
    if (cBenef && isInterstateOp) {
      console.log(`🔧 [NFE-XML] cBenef "${cBenef}" descartado (operação interestadual ${_issuerUfNorm}→${_customerUfNorm})`);
      cBenef = '';
    }
    if (!cBenef && cstIcms === '20' && !isInterstateOp && allScenarios) {
      console.warn(`⚠️ [NFE-XML] CST 20 sem cBenef no item ${item.productName} e cenário ${scenario?.name || 'N/A'}. Buscando em cenários irmãos...`);
      const sameInstanceWithBenef = allScenarios.find((s: any) =>
        s.cBenef && s.cstIcms === '20' &&
        s.omieInstanceId === scenario?.omieInstanceId &&
        s.operationType === scenario?.operationType
      );
      if (sameInstanceWithBenef) {
        cBenef = sameInstanceWithBenef.cBenef!;
        console.log(`✅ [NFE-XML] cBenef encontrado em cenário irmão "${sameInstanceWithBenef.name}": ${cBenef}`);
      }
    }

    if (crt === '1' || crt === '2') {
      // Simples Nacional: SEFAZ rejeita CST. Se um CST veio do cenário/item
      // e nenhum CSOSN explícito foi configurado, mapeia para o CSOSN equivalente.
      let snCsosn = csosn;
      if (cstIcms && !item.csosn && !scenario?.csosn) {
        const cstToCsosn: Record<string, string> = {
          '00': '102', // tributada integralmente → sem permissão de crédito
          '10': '201',
          '20': '900', // com redução BC → outros (mantém destaque de BC/aliq)
          '30': '102',
          '40': '102', // isenta
          '41': '102', // não tributada
          '50': '102',
          '51': '900',
          '60': '500', // ICMS-ST cobrado anteriormente
          '70': '900',
          '90': '900',
        };
        snCsosn = cstToCsosn[cstIcms] || '102';
      }
      // Crédito de ICMS no Simples Nacional: quando há alíquota configurada e a
      // operação é VENDA onerosa, emite com permissão de crédito (CSOSN 101) em
      // vez de 102. Elegibilidade restrita a:
      //   - CFOP de venda onerosa (5101-5129 / 6101-6129) — exclui transferência
      //     (515x), bonificação (591x), amostra (591x), troca (594x), devolução (52xx);
      //   - operação do tipo 'venda' (quando o cenário informa o operationType);
      //   - NF-e modelo 55 (NUNCA NFC-e / consumidor final);
      //   - destinatário CONTRIBUINTE do ICMS (indIEDest '1' = hasIe). SEFAZ
      //     rejeita CSOSN 101 para Não Contribuinte (rejeição 600 "CSOSN
      //     incompatível na operação com Não Contribuinte"): o crédito só pode
      //     ser aproveitado por quem é contribuinte;
      //   - sem CSOSN explícito em item/cenário (não sobrescreve config manual).
      // BSB e demais cenários com CSOSN/ST (ex.: 500) não entram aqui pois só
      // alteramos quando o CSOSN resolvido seria 102.
      const isSaleCfop = /^[56]1(0[1-9]|1\d|2\d)$/.test(cfop);
      const isVendaOp = scenario?.operationType ? scenario.operationType === 'venda' : true;
      const eligibleForSnCredit = isSaleCfop && isVendaOp && !isNFCe && hasIe;
      if (
        snCsosn === '102' &&
        snCreditAliq > 0 &&
        eligibleForSnCredit &&
        !item.csosn &&
        !scenario?.csosn
      ) {
        snCsosn = '101';
      }
      if (snCsosn === '101') {
        // A alíquota do crédito é SEMPRE a do Simples do mês (art. 60 § 1º da Res. CGSN
        // 140) — nunca a alíquota "cheia" de ICMS do item/cenário. Antes lia-se primeiro
        // item.aliqIcms: o pipeline grava '0' em todo item (a string '0' é truthy), o que
        // zerava o crédito e o rodapé saía sem valor; e um cenário com 12% concederia
        // crédito de 12%, muito acima do que a empresa recolhe.
        const pCredSN = Math.max(0, snCreditAliq);
        const vCredICMSSN = parseFloat(totPrc) * (pCredSN / 100);
        imposto.ICMS.ICMSSN101 = {
          orig: icmsOrig,
          CSOSN: '101',
          pCredSN: pCredSN.toFixed(2),
          vCredICMSSN: Math.max(0, vCredICMSSN).toFixed(2),
        };
        // Só alimenta a legenda do art. 23 (rodapé) em NF-e modelo 55. Em NFC-e
        // (consumidor final) o crédito não é aproveitável pelo destinatário.
        if (pCredSN > 0 && !isNFCe) {
          sumVCredSN += Math.max(0, vCredICMSSN);
          snCredAliqUsed = pCredSN;
        }
      } else if (snCsosn === '201') {
        const pCredSN201 = Math.max(0, parseFloat(item.aliqIcms?.toString() || scenario?.aliqIcms?.toString() || '0'));
        const vCredICMSSN201 = parseFloat(totPrc) * (pCredSN201 / 100);
        imposto.ICMS.ICMSSN201 = {
          orig: icmsOrig,
          CSOSN: '201',
          modBCST: '4',
          pMVAST: '0.00',
          pRedBCST: '0.00',
          vBCST: '0.00',
          pICMSST: '0.00',
          vICMSST: '0.00',
          pCredSN: pCredSN201.toFixed(2),
          vCredICMSSN: Math.max(0, vCredICMSSN201).toFixed(2),
        };
      } else if (snCsosn === '202' || snCsosn === '203') {
        imposto.ICMS.ICMSSN202 = {
          orig: icmsOrig,
          CSOSN: snCsosn,
          modBCST: '4',
          pMVAST: '0.00',
          pRedBCST: '0.00',
          vBCST: '0.00',
          pICMSST: '0.00',
          vICMSST: '0.00',
        };
      } else if (snCsosn === '400' || snCsosn === '102' || snCsosn === '103' || snCsosn === '300') {
        imposto.ICMS.ICMSSN102 = { orig: icmsOrig, CSOSN: snCsosn };
      } else if (snCsosn === '500') {
        imposto.ICMS.ICMSSN500 = {
          orig: icmsOrig,
          CSOSN: '500',
          vBCSTRet: '0.00',
          pST: '0.00',
          vICMSSTRet: '0.00',
        };
      } else if (snCsosn === '900') {
        imposto.ICMS.ICMSSN900 = {
          orig: icmsOrig,
          CSOSN: '900',
        };
        // Devolução de compra a fornecedor NÃO optante: a ME/EPP informa a base e
        // o ICMS destacados na NF de origem (proporcionais à quantidade devolvida),
        // para o fornecedor estornar o débito (Res. CGSN 140/2018, art. 59).
        const _vbc900 = parseFloat(item.baseIcms?.toString() || '0');
        const _vicms900 = parseFloat(item.valorIcms?.toString() || '0');
        const _picms900 = parseFloat(item.aliqIcms?.toString() || '0');
        if (isDevolucaoCompra && _vbc900 > 0 && _vicms900 > 0) {
          imposto.ICMS.ICMSSN900 = {
            orig: icmsOrig,
            CSOSN: '900',
            modBC: '3',
            vBC: _vbc900.toFixed(2),
            pICMS: _picms900.toFixed(2),
            vICMS: _vicms900.toFixed(2),
          };
          sumVbcIcms += _vbc900;
          sumVicms += _vicms900;
        }
      } else {
        imposto.ICMS.ICMSSN102 = { orig: icmsOrig, CSOSN: '102' };
      }
    } else {
      // CRT 3 (Lucro Real) — sem CST definido:
      //  - Saída INTERNA em GO: CST 20 (redução de BC com benefício GO821005, alíq 19%)
      //  - Saída INTERESTADUAL: CST 00 (tributação normal interestadual, sem benefício)
      let resolvedCstIcmsCrt3 = cstIcms;
      if (!resolvedCstIcmsCrt3 && _issuerUfNorm === 'GO') {
        resolvedCstIcmsCrt3 = isInterstateOp ? '00' : '20';
      }
      if (resolvedCstIcmsCrt3 === '00') {
        // CRT 3 + CST 00 — tributação normal. Sempre computa quando os valores
        // do item estão zerados/ausentes para evitar destaques zerados na DANFE.
        // FASE 3.4q: um aliqIcms=0 gravado no item (o pipeline persiste '0' para todo
        // emitente) NAO pode zerar o destaque. Regime Normal (SERV) em venda
        // interestadual usa a aliquota interestadual padrao (GO->DF=12%, GO->Sul/Sudeste=7%)
        // quando item/cenario nao trazem uma aliquota positiva.
        const _aliqItem00 = parseFloat(item.aliqIcms?.toString() || '0');
        const _aliqScen00 = parseFloat(scenario?.aliqIcms?.toString() || '0');
        const aliqIcmsRaw = _aliqItem00 > 0 ? _aliqItem00 : (_aliqScen00 > 0 ? _aliqScen00 : parseFloat(defaultGoIcmsAliq()));
        const itemVbc = parseFloat(item.baseIcms?.toString() || '0');
        const vbc00b = itemVbc > 0 ? itemVbc : parseFloat(totPrc);
        const itemVicms = parseFloat(item.valorIcms?.toString() || '0');
        const vicms00b = itemVicms > 0 ? itemVicms : Math.round(vbc00b * (aliqIcmsRaw / 100) * 100) / 100;
        imposto.ICMS.ICMS00 = {
          orig: icmsOrig,
          CST: '00',
          modBC: item.modalidadeBcIcms || scenario?.modalidadeBcIcms || '3',
          vBC: Math.max(0, vbc00b).toFixed(2),
          pICMS: Math.max(0, aliqIcmsRaw).toFixed(2),
          vICMS: Math.max(0, vicms00b).toFixed(2),
        };
        sumVbcIcms += vbc00b;
        sumVicms += vicms00b;
      } else if (resolvedCstIcmsCrt3 === '20') {
        // Defaults internos GO (CST 20 com benefício GO821005). Para
        // operações interestaduais NÃO aplicar redução BC nem 19% — usar a
        // alíquota interestadual padrão e redBC 0.
        const isGoServ = _issuerUfNorm === 'GO' && !isInterstateOp;
        const defaultRedBc = isGoServ ? '42.105' : '0';
        const defaultAliqIcms = isGoServ ? '19' : (isInterstateOp ? defaultGoIcmsAliq() : '0');
        let redBc = parseFloat(item.redBcIcms?.toString() || scenario?.redBcIcms?.toString() || defaultRedBc);
        let aliqIcms20 = parseFloat(item.aliqIcms?.toString() || scenario?.aliqIcms?.toString() || defaultAliqIcms);
        // SERV (instância PURO SERVICOS, GO, Regime Normal) — venda interna com
        // CST 20: o benefício GO821005 do RCTE exige redução de base 42,105%
        // (base = 57,895% do valor) e alíquota 19%, resultando em alíquota
        // EFETIVA de 11%. Itens/cenários gravados com aliqIcms/redBcIcms = 0
        // (herdados da venda e repersistidos a cada emissão) zeravam o ICMS.
        // Quando o valor resolvido não é positivo, força o padrão do benefício.
        if (isGoServ) {
          if (!(aliqIcms20 > 0)) aliqIcms20 = 19;
          if (!(redBc > 0)) redBc = 42.105;
        }
        const baseCalc = parseFloat(totPrc) * (1 - redBc / 100);
        const valorIcms20 = baseCalc * (aliqIcms20 / 100);
        const vDesonerado2 = parseFloat(item.valorIcmsDesonerado?.toString() || scenario?.valorIcmsDesonerado?.toString() || '0');
        const motDesoneracao2 = item.motivoDesoneracaoIcms || scenario?.motivoDesoneracaoIcms || '9';
        const icms20: Record<string, any> = {
          orig: icmsOrig,
          CST: '20',
          modBC: item.modalidadeBcIcms || scenario?.modalidadeBcIcms || '3',
          pRedBC: Math.max(0, redBc).toFixed(2),
          vBC: Math.max(0, baseCalc).toFixed(2),
          pICMS: Math.max(0, aliqIcms20).toFixed(2),
          vICMS: Math.max(0, valorIcms20).toFixed(2),
        };
        if (vDesonerado2 > 0) {
          icms20.vICMSDeson = vDesonerado2.toFixed(2);
          icms20.motDesICMS = motDesoneracao2;
          sumVicmsDeson += vDesonerado2;
        }
        imposto.ICMS.ICMS20 = icms20;
        sumVbcIcms += baseCalc;
        sumVicms += valorIcms20;
        if (redBc > 0 && crt === '3' && (invoice.issuerUf || 'GO').toUpperCase() === 'GO') {
          usedRcteRedBc = true;
        }
      } else if (resolvedCstIcmsCrt3 === '60') {
        imposto.ICMS.ICMS60 = {
          orig: icmsOrig,
          CST: '60',
          vBCSTRet: '0.00',
          pST: '0.00',
          vICMSSubstituto: '0.00',
          vICMSSTRet: '0.00',
        };
      } else {
        const csosnToCstMap: Record<string, string> = { '400': '41', '102': '41', '103': '41', '300': '41', '500': '60', '101': '00', '900': '41' };
        let resolvedCst = (resolvedCstIcmsCrt3 && !CSOSN_VALUES.includes(resolvedCstIcmsCrt3)) ? resolvedCstIcmsCrt3 : (csosnToCstMap[csosn] || '41');
        const cstRequiresBenef = ['40', '41', '50'].includes(resolvedCst);
        if (cstRequiresBenef && !cBenef && !isInterstateOp && allScenarios) {
          const issuerCnpjClean = onlyDigits(invoice.issuerCnpj || '');
          const crtMapForLookup: Record<string, string> = {
            '28295493000315': '1', '28295493000234': '1',
            '28295493000153': '1', '52921727000105': '3',
          };
          const issuerCrt = crtMapForLookup[issuerCnpjClean] || crt;
          const scenarioWithBenef = allScenarios.find((s: any) =>
            s.cBenef && s.cstIcms && !CSOSN_VALUES.includes(s.cstIcms)
          );
          if (scenarioWithBenef) {
            console.log(`🔧 [NFE-XML] CRT ${issuerCrt}, CST ${resolvedCst} sem cBenef → usando cenário "${scenarioWithBenef.name}" (CST=${scenarioWithBenef.cstIcms}, cBenef=${scenarioWithBenef.cBenef})`);
            cBenef = scenarioWithBenef.cBenef!;
            resolvedCst = scenarioWithBenef.cstIcms;
          }
        }
        if (resolvedCst === '20') {
          // Defaults internos GO só valem em operação interna; em interestadual
          // usar redBC 0 e alíquota interestadual padrão (7/12% conforme UF destino).
          const isGoFb = _issuerUfNorm === 'GO' && !isInterstateOp;
          let redBcFb = parseFloat(item.redBcIcms?.toString() || scenario?.redBcIcms?.toString() || (isGoFb ? '42.105' : '0'));
          let aliqFb = parseFloat(item.aliqIcms?.toString() || scenario?.aliqIcms?.toString() || (isGoFb ? '19' : (isInterstateOp ? defaultGoIcmsAliq() : '0')));
          // SERV interna (CST 20): mesma regra do ramo principal — força
          // redução 42,105% e alíquota 19% (efetiva 11%) quando o valor
          // resolvido não é positivo, evitando ICMS zerado.
          if (isGoFb) {
            if (!(aliqFb > 0)) aliqFb = 19;
            if (!(redBcFb > 0)) redBcFb = 42.105;
          }
          const baseCalcFb = parseFloat(totPrc) * (1 - redBcFb / 100);
          const valorIcmsFb = baseCalcFb * (aliqFb / 100);
          imposto.ICMS.ICMS20 = {
            orig: icmsOrig,
            CST: '20',
            modBC: item.modalidadeBcIcms || scenario?.modalidadeBcIcms || '3',
            pRedBC: Math.max(0, redBcFb).toFixed(2),
            vBC: Math.max(0, baseCalcFb).toFixed(2),
            pICMS: Math.max(0, aliqFb).toFixed(2),
            vICMS: Math.max(0, valorIcmsFb).toFixed(2),
          };
          sumVbcIcms += baseCalcFb;
          sumVicms += valorIcmsFb;
          if (redBcFb > 0 && crt === '3' && isGoFb) {
            usedRcteRedBc = true;
          }
        } else {
          imposto.ICMS.ICMS40 = { orig: icmsOrig, CST: resolvedCst };
        }
      }
    }

    // Benefício fiscal (GO) — cBenef obrigatório com CST de benefício:
    // quando o ICMS sai com CST 20 (redução de base = benefício fiscal), a
    // SEFAZ-GO REJEITA a NF-e se o código do benefício (cBenef) não vier
    // informado ("CST com benefício fiscal e não informado o código de
    // benefício fiscal"). Em saída INTERNA de GO com CST 20, aplica o cBenef
    // GO821005 (RCTE, redução 42,105% / alíq. 19%) quando nenhum cBenef foi
    // informado no item/cenário. NÃO vale para operação interestadual (o cBenef
    // interno já é descartado acima) nem para CST 00 / CSOSN (sem benefício).
    if (!cBenef && !isInterstateOp && _issuerUfNorm === 'GO' && imposto.ICMS && imposto.ICMS.ICMS20) {
      cBenef = 'GO821005';
    }

    // PIS — Regime Normal (CRT 3) precisa de vBC, pPIS e vPIS preenchidos.
    // Default da alíquota varia conforme o regime de apuração:
    //  - Lucro Real (não-cumulativo): 1,65%
    //  - Lucro Presumido (cumulativo): 0,65%
    const _pisCofinsDefaults = defaultPisCofinsRates(invoice.issuerCnpj);
    const cstPis = item.cstPis || scenario?.cstPis || (crt === '3' ? '01' : '99');
    const pisNtCsts = ['04', '05', '06', '07', '08', '09'];
    if (cstPis === '01' || cstPis === '02') {
      const itemBasePis = parseFloat(item.basePis?.toString() || '0');
      const scenBcPis = parseFloat(scenario?.bcPis?.toString() || '0');
      const basePisNum = itemBasePis > 0 ? itemBasePis : (scenBcPis > 0 ? scenBcPis : parseFloat(totPrc));
      const aliqPisNum = parseFloat(item.aliqPis?.toString() || scenario?.aliqPis?.toString() || (crt === '3' ? _pisCofinsDefaults.pis : '0'));
      const itemValorPis = parseFloat(item.valorPis?.toString() || '0');
      const valorPisNum = itemValorPis > 0 ? itemValorPis : Math.round(basePisNum * (aliqPisNum / 100) * 100) / 100;
      imposto.PIS.PISAliq = {
        CST: cstPis,
        vBC: Math.max(0, basePisNum).toFixed(2),
        pPIS: Math.max(0, aliqPisNum).toFixed(4),
        vPIS: Math.max(0, valorPisNum).toFixed(2),
      };
      sumVPis += Math.max(0, valorPisNum);
    } else if (cstPis === '03') {
      imposto.PIS.PISQtde = {
        CST: '03',
        qBCProd: safeDecimal(item.basePis, 4),
        vAliqProd: safeDecimal(item.aliqPis, 4),
        vPIS: safeDecimal(item.valorPis, 2),
      };
    } else if (pisNtCsts.includes(cstPis)) {
      imposto.PIS.PISNT = {
        CST: cstPis,
      };
    } else {
      imposto.PIS.PISOutr = {
        CST: cstPis,
        vBC: 0,
        pPIS: 0,
        vPIS: 0,
      };
    }

    // COFINS — Lucro Real (CRT 3) precisa de vBC, pCOFINS e vCOFINS preenchidos
    const cstCofins = item.cstCofins || scenario?.cstCofins || (crt === '3' ? '01' : '99');
    const cofinsNtCsts = ['04', '05', '06', '07', '08', '09'];
    if (cstCofins === '01' || cstCofins === '02') {
      const itemBaseCofins = parseFloat(item.baseCofins?.toString() || '0');
      const scenBcCofins = parseFloat(scenario?.bcCofins?.toString() || '0');
      const baseCofinsNum = itemBaseCofins > 0 ? itemBaseCofins : (scenBcCofins > 0 ? scenBcCofins : parseFloat(totPrc));
      const aliqCofinsNum = parseFloat(item.aliqCofins?.toString() || scenario?.aliqCofins?.toString() || (crt === '3' ? _pisCofinsDefaults.cofins : '0'));
      const itemValorCofins = parseFloat(item.valorCofins?.toString() || '0');
      const valorCofinsNum = itemValorCofins > 0 ? itemValorCofins : Math.round(baseCofinsNum * (aliqCofinsNum / 100) * 100) / 100;
      sumVCofins += Math.max(0, valorCofinsNum);
      imposto.COFINS.COFINSAliq = {
        CST: cstCofins,
        vBC: Math.max(0, baseCofinsNum).toFixed(2),
        pCOFINS: Math.max(0, aliqCofinsNum).toFixed(4),
        vCOFINS: Math.max(0, valorCofinsNum).toFixed(2),
      };
    } else if (cstCofins === '03') {
      imposto.COFINS.COFINSQtde = {
        CST: '03',
        qBCProd: safeDecimal(item.baseCofins, 4),
        vAliqProd: safeDecimal(item.aliqCofins, 4),
        vCOFINS: safeDecimal(item.valorCofins, 2),
      };
    } else if (cofinsNtCsts.includes(cstCofins)) {
      imposto.COFINS.COFINSNT = {
        CST: cstCofins,
      };
    } else {
      imposto.COFINS.COFINSOutr = {
        CST: cstCofins,
        vBC: 0,
        pCOFINS: 0,
        vCOFINS: 0,
      };
    }

    // ── IBS / CBS por item (NT 2025.002) ────────────────────────────────────
    // ATENÇÃO: no XSD o IBSCBS é o ÚLTIMO filho de <imposto> (depois de ICMS,
    // PIS, COFINS, ICMSUFDest e IS). Manter esta atribuição no fim do bloco.
    if (rtAtivo) {
      const freteItem = parseFloat((item as any).valorFrete || '0') || 0;
      const rtBc = Math.max(0, parseFloat(totPrc) - (descVal > 0 ? descVal : 0) + (freteItem > 0 ? freteItem : 0));
      // Redução de alíquota (0 = sem redução). Override futuro por item.
      const redPct = Math.min(100, Math.max(0, Number((item as any).rtPRedAliq ?? RT_RED_PADRAO)));
      const fatorEfet = (100 - redPct) / 100;
      // Alíquotas EFETIVAS = nominal × (1 − redução). 4 casas, como o XSD pede.
      const efetUf = rt4(RT_PCT_2026.ibsUf * fatorEfet);
      const efetMun = rt4(RT_PCT_2026.ibsMun * fatorEfet);
      const efetCbs = rt4(RT_PCT_2026.cbs * fatorEfet);
      // O tributo incide sobre a alíquota EFETIVA, não sobre a nominal.
      const vIbsUf = rt2((rtBc * efetUf) / 100);
      const vIbsMun = rt2((rtBc * efetMun) / 100);
      const vCbs = rt2((rtBc * efetCbs) / 100);
      sumRtBc += rtBc;
      sumRtIbsUf += vIbsUf;
      sumRtIbsMun += vIbsMun;
      sumRtCbs += vCbs;
      // gRed só existe quando há redução; e no XSD ele vem ANTES do valor (v*).
      const gRed = (p: number) => (redPct > 0
        ? { gRed: { pRedAliq: redPct.toFixed(4), pAliqEfet: p.toFixed(4) } }
        : {});
      imposto.IBSCBS = {
        CST: String((item as any).cstIbsCbs || RT_CST_PADRAO),
        cClassTrib: String((item as any).cClassTrib || RT_CCLASSTRIB_PADRAO),
        gIBSCBS: {
          vBC: rtBc.toFixed(2),
          gIBSUF: { pIBSUF: RT_ALIQ_2026.pIBSUF, ...gRed(efetUf), vIBSUF: vIbsUf.toFixed(2) },
          gIBSMun: { pIBSMun: RT_ALIQ_2026.pIBSMun, ...gRed(efetMun), vIBSMun: vIbsMun.toFixed(2) },
          vIBS: rt2(vIbsUf + vIbsMun).toFixed(2),
          gCBS: { pCBS: RT_ALIQ_2026.pCBS, ...gRed(efetCbs), vCBS: vCbs.toFixed(2) },
        },
      };
    }

    let lotInfo = '';
    if (item.lotNumber) {
      lotInfo = sanitizeStr(`Lote: ${item.lotNumber}`, 500);
    } else {
      const lotMatch = (item.productName || '').match(/(?:\s*-\s*)?Lote:\s*(.+)$/i);
      if (lotMatch) lotInfo = sanitizeStr(`Lote: ${lotMatch[1].trim()}`, 500);
    }

    const prodName = item.productName || 'Produto';
    const baseName = prodName.replace(/\s*[-–]\s*Lote:.*$/i, '').replace(/\s*Lote:.*$/i, '').trim() || prodName;

    const det: Record<string, any> = {
      $: { nItem: String(idx + 1) },
      prod: {
        cProd: sanitizeStr(item.productCode || String(idx + 1), 60),
        cEAN: 'SEM GTIN',
        xProd: sanitizeStr(baseName, 120),
        NCM: (() => {
          const ncmVal = normalizeNcm(item.ncm);
          if (!ncmVal) throw new Error(`Item ${idx + 1} (${item.productName || 'Produto'}) sem NCM. O NCM é obrigatório para emissão de NF-e.`);
          return ncmVal;
        })(),
        CFOP: cfop,
        uCom: item.unit || 'UN',
        qCom: qty,
        vUnCom: unitPrc,
        vProd: totPrc,
        cEANTrib: 'SEM GTIN',
        uTrib: item.unit || 'UN',
        qTrib: qty,
        vUnTrib: unitPrc,
        indTot: '1',
        ...(item.cest ? { CEST: item.cest } : {}),
        ...(cBenef ? { cBenef } : {}),
        ...(descVal > 0 ? { vDesc: descVal.toFixed(2) } : {}),
        // vFrete do item: devolucao de compra (frete da NF de entrada) e, desde nov/2026,
        // a taxa de entrega da loja rateada pelo pipeline. Soma dos itens = vFrete do <ICMSTot>.
        ...(parseFloat((item as any).valorFrete || '0') > 0 ? { vFrete: parseFloat((item as any).valorFrete).toFixed(2) } : {}),
        ...(isDevolucaoCompra && parseFloat((item as any).valorSeguro || '0') > 0 ? { vSeg: parseFloat((item as any).valorSeguro).toFixed(2) } : {}),
        ...(isDevolucaoCompra && parseFloat((item as any).valorOutras || '0') > 0 ? { vOutro: parseFloat((item as any).valorOutras).toFixed(2) } : {}),
      },
      imposto,
      // IPI destacado pelo fornecedor, devolvido na proporção da quantidade.
      ...(isDevolucaoCompra && parseFloat((item as any).ipiDevolValor || '0') > 0 ? {
        impostoDevol: {
          pDevol: Math.min(100, Math.max(0, parseFloat((item as any).ipiDevolPercent || '100'))).toFixed(2),
          IPI: { vIPIDevol: parseFloat((item as any).ipiDevolValor).toFixed(2) },
        },
      } : {}),
      ...(lotInfo ? { infAdProd: lotInfo } : {}), ...(!isNFCe && invoice.finNFe === '4' && invoice.referencedAccessKey ? { DFeReferenciado: { chaveAcesso: String(invoice.referencedAccessKey).replace(/\D/g, ''), nItem: String((item as any).itemNumber || idx + 1) } } : {}),
    };

    return det;
  });

  const totalProducts = parseFloat(invoice.totalProducts?.toString() || '0');
  const totalFreight = parseFloat(invoice.totalFreight?.toString() || '0');
  const totalInsurance = parseFloat(invoice.totalInsurance?.toString() || '0');
  const totalDiscount = parseFloat(invoice.totalDiscount?.toString() || '0');
  const totalOther = parseFloat(invoice.totalOtherExpenses?.toString() || '0');
  const totalInvoice = parseFloat(invoice.totalInvoice?.toString() || '0');
  const totalIcms = parseFloat(invoice.totalIcms?.toString() || '0');
  const totalPis = parseFloat(invoice.totalPis?.toString() || '0');
  const totalCofins = parseFloat(invoice.totalCofins?.toString() || '0');
  const totalIpi = parseFloat(invoice.totalIpi?.toString() || '0');

  // ── LOCAL DE ENTREGA (grupo <entrega>) ─────────────────────────────────────
  // Rede de clientes: a nota sai no CNPJ do destinatario (ja montado acima) e a
  // mercadoria desce no endereco abaixo. Nota comum tem delivery_* NULL e este
  // bloco nao produz nada — o XML fica identico ao de sempre.
  // NFC-e (modelo 65) nao leva <entrega>.
  let entrega: Record<string, any> | null = null;
  if (!isNFCe && invoice.deliveryCnpjCpf && invoice.deliveryUf) {
    const entDoc = onlyDigits(invoice.deliveryCnpjCpf);
    const entUf = String(invoice.deliveryUf).toUpperCase().slice(0, 2);
    const entCidade = String(invoice.deliveryCity || '').replace(/\s*\([A-Z]{2}\)\s*$/, '');
    const { xLgr: entLgr, nro: entNro, xCompl: entCompl } = parseCustomerAddress(invoice.deliveryAddress || '');
    const entNroBruto = invoice.deliveryNumber ? sanitizeStr(invoice.deliveryNumber, 10) : entNro;
    const entCep = onlyDigits(invoice.deliveryCep || '');
    const entFone = onlyDigits(invoice.deliveryPhone || '').slice(0, 14);
    entrega = {
      ...(entDoc.length === 14 ? { CNPJ: entDoc } : entDoc.length === 11 ? { CPF: entDoc } : {}),
      ...(invoice.deliveryName ? { xNome: sanitizeStr(invoice.deliveryName, 60) } : {}),
      xLgr: (!entLgr || entLgr.length < 2) ? 'N/I' : entLgr.replace(/\s+$/, ''),
      nro: /^0+$/.test(entNroBruto) ? 'S/N' : (entNroBruto || 'S/N'),
      ...(entCompl ? { xCpl: entCompl } : {}),
      xBairro: sanitizeStr(invoice.deliveryBairro || 'N/I', 60),
      cMun: ensureCityCodeMatchesUf(invoice.deliveryCityCode, entUf, entCidade),
      xMun: sanitizeStr(entCidade || UF_CAPITAL_NAME[entUf] || 'Goiania', 60),
      UF: entUf,
      ...(entCep.length === 8 && !/^0+$/.test(entCep) ? { CEP: entCep } : {}),
      cPais: '1058',
      xPais: 'BRASIL',
      ...(entFone.length >= 6 && !/^0+$/.test(entFone) ? { fone: entFone } : {}),
      ...(invoice.deliveryIe ? { IE: onlyDigits(invoice.deliveryIe) } : {}),
    };
    console.log(`📍 [NFE-XML] Local de entrega: ${invoice.deliveryName || entDoc} — ${entrega.xMun}/${entUf}`);
  }

  const documento: Record<string, any> = {
    ide: {
      cUF,
      cNF,
      natOp: sanitizeStr((() => { const n = invoice.natureOfOperation || scenario?.description || 'Venda de Mercadoria'; return naturezaVendaPadrao(n, invoice.issuerCnpj, invoice.customerCnpjCpf) || n; })(), 60),
      mod: modelo,
      serie: String(parseInt(invoice.series || (isNFCe ? '1' : '1'), 10)),
      nNF: String(invoice.invoiceNumber || 1),
      dhEmi,
      ...(!isNFCe && invoice.operationType !== 'entrada' ? { dhSaiEnt } : {}),
      tpNF: invoice.operationType === 'entrada' ? '0' : '1',
      idDest: isNFCe ? '1' : derivedIdDest,
      cMunFG: invoice.issuerCityCode || '5208707', ...(!isNFCe && invoice.referencedAccessKey && invoice.finNFe !== '4' ? { NFref: { refNFe: String(invoice.referencedAccessKey).replace(/\D/g, '') } } : {}),
      tpImp: isNFCe ? '4' : '1',
      tpEmis: '1',
      cDV: '0',
      tpAmb: ambiente,
      finNFe: isNFCe ? '1' : (invoice.finNFe || '1'),
      // Devolução de compra vai a um contribuinte (o fornecedor), não a consumidor final.
      indFinal: isDevolucaoCompra ? '0' : '1',
      indPres: isNFCe ? '1' : '1',
      procEmi: '0',
      verProc: 'SistemaIntegra 1.0',
    },
    emit: {
      CNPJ: issuerCnpj,
      xNome: sanitizeStr(invoice.issuerName || 'EMITENTE', 60),
      xFant: sanitizeStr(invoice.issuerName || '', 60),
      enderEmit: {
        xLgr: (() => { const s = sanitizeStr(invoice.issuerStreet || invoice.issuerAddress || 'N/I', 60); return (!s || s.length < 2) ? 'N/I' : s.replace(/\s+$/, '') || 'N/I'; })(),
        nro: sanitizeStr(invoice.issuerNumber || 'S/N', 60),
        xBairro: sanitizeStr(invoice.issuerBairro || 'N/I', 60),
        cMun: invoice.issuerCityCode || '5208707',
        xMun: sanitizeStr(invoice.issuerCity || 'Goiania', 60),
        UF: uf,
        CEP: issuerCep,
        cPais: '1058',
        xPais: 'BRASIL',
        ...(invoice.issuerPhone ? { fone: onlyDigits(invoice.issuerPhone).slice(0, 14) } : {}),
      },
      IE: onlyDigits(invoice.issuerIe || ''),
      CRT: crt,
    },
    ...(dest ? { dest } : {}),
    ...(entrega ? { entrega } : {}),
    det_list: detList,
    total: {
      ICMSTot: {
        vBC: sumVbcIcms.toFixed(2),
        vICMS: sumVicms.toFixed(2),
        vICMSDeson: sumVicmsDeson.toFixed(2),
        vFCPUFDest: '0.00',
        vICMSUFDest: '0.00',
        vICMSUFRemet: '0.00',
        vFCP: '0.00',
        vBCST: '0.00',
        vST: '0.00',
        vFCPST: '0.00',
        vFCPSTRet: '0.00',
        vProd: totalProducts.toFixed(2),
        vFrete: totalFreight.toFixed(2),
        vSeg: totalInsurance.toFixed(2),
        vDesc: totalDiscount.toFixed(2),
        vII: '0.00',
        vIPI: totalIpi.toFixed(2),
        vIPIDevol: (isDevolucaoCompra ? parseFloat((invoice as any).totalIpiDevol?.toString() || '0') : 0).toFixed(2),
        vPIS: (sumVPis > 0 ? sumVPis : totalPis).toFixed(2),
        vCOFINS: (sumVCofins > 0 ? sumVCofins : totalCofins).toFixed(2),
        vOutro: totalOther.toFixed(2),
        vNF: totalInvoice.toFixed(2),
      },
      // Reforma Tributária: totais de IBS/CBS. Ficam FORA de vNF (por fora).
      // gMono/gEstornoCred omitidos de propósito (sem monofasia na operação).
      ...(rtAtivo ? {
        IBSCBSTot: {
          vBCIBSCBS: sumRtBc.toFixed(2),
          gIBS: {
            gIBSUF: { vDif: '0.00', vDevTrib: '0.00', vIBSUF: sumRtIbsUf.toFixed(2) },
            gIBSMun: { vDif: '0.00', vDevTrib: '0.00', vIBSMun: sumRtIbsMun.toFixed(2) },
            vIBS: rt2(sumRtIbsUf + sumRtIbsMun).toFixed(2),
            vCredPres: '0.00',
            vCredPresCondSus: '0.00',
          },
          gCBS: {
            vDif: '0.00',
            vDevTrib: '0.00',
            vCBS: sumRtCbs.toFixed(2),
            vCredPres: '0.00',
            vCredPresCondSus: '0.00',
          },
        },
      } : {}),
    },
    transp: {
      // 0 = frete por conta do remetente (CIF): a loja entrega e cobra a taxa na nota.
      // Sem frete continua 9 (sem ocorrencia de transporte), como sempre foi.
      modFrete: totalFreight > 0 ? '0' : '9',
      // Volumes transportados (fardos) com peso bruto/líquido totalizados — só na
      // NF-e (modelo 55) e só quando todos os itens têm peso cadastrado.
      ...(!isNFCe && volumes && volumes.qVol > 0 ? {
        vol: [{
          qVol: String(volumes.qVol),
          esp: sanitizeStr(volumes.esp || 'FARDO', 60),
          pesoL: volumes.pesoL.toFixed(3),
          pesoB: volumes.pesoB.toFixed(3),
        }],
      } : {}),
    },
    ...(!isNFCe ? (() => {
      const pm = String(invoice.paymentMethod || 'a_prazo').trim().toLowerCase();
      // 25/ago/2026 - Cartao (credito/debito) e pagamento liquidado NO ATO (hotsite,
      // Google Pay, link de pagamento, maquininha). A SEFAZ rejeita <cobr>/<dup> quando
      // o pagamento e a vista (tPag 03/04). Fonte unica: PAID_AT_ONCE.
      const isAVista = PAID_AT_ONCE.has(pm);
      // ESPELHO NF <-> BOLETO: se ha titulos ligados a esta NF, as duplicatas saem deles
      // (uma por parcela, mesmo valor e vencimento do boleto), independente da forma
      // gravada na nota — o titulo e a fonte de verdade da cobranca.
      if (duplicatas && duplicatas.length) {
        const algumBoleto = duplicatas.some(d => String(d.paymentMethod || '').toLowerCase() === 'boleto');
        if (!algumBoleto && isAVista) return {};
        return {
          cobr: {
            fat: {
              nFat: String(invoice.invoiceNumber || '1'),
              vOrig: (totalInvoice + totalDiscount).toFixed(2),
              vDesc: totalDiscount.toFixed(2),
              vLiq: totalInvoice.toFixed(2),
            },
            dup: duplicatas.map(d => ({ nDup: d.nDup, dVenc: d.dVenc, vDup: d.vDup.toFixed(2) })),
          },
        };
      }
      if (isAVista || pm === 'sem_pagamento') return {};
      const dVencDate = (() => {
        let d = invoice.dueDate ? new Date(invoice.dueDate) : null;
        if (!d || d.getTime() <= emissionDate.getTime()) {
          d = new Date(emissionDate);
          d.setDate(d.getDate() + 30);
        }
        return d;
      })();
      const dVencStr = `${dVencDate.getFullYear()}-${String(dVencDate.getMonth() + 1).padStart(2, '0')}-${String(dVencDate.getDate()).padStart(2, '0')}`;
      return {
        cobr: {
          fat: {
            nFat: String(invoice.invoiceNumber || '1'),
            vOrig: (totalInvoice + totalDiscount).toFixed(2),
            vDesc: totalDiscount.toFixed(2),
            vLiq: totalInvoice.toFixed(2),
          },
          dup: [
            {
              nDup: '001',
              dVenc: dVencStr,
              vDup: totalInvoice.toFixed(2),
            },
          ],
        },
      };
    })() : {}),
    pag: {
      detPag: [
        {
          ...(!isNFCe ? {
            indPag: (() => {
              const pm = String(invoice.paymentMethod || 'a_prazo').trim().toLowerCase();
              if (pm === 'sem_pagamento') return '0';
              if (PAID_AT_ONCE.has(pm)) return '0';
              return '1';
            })(),
          } : {}),
          tPag: (() => {
            const pm = String(invoice.paymentMethod || 'a_prazo').trim().toLowerCase();
            if (pm === 'sem_pagamento') return '90';
            if (pm === 'a_vista' || pm === 'dinheiro') return '01';
            if (pm === 'pix') return '17';
            // Aceita variantes em inglês/PT do hotsite ('card') e do legado.
            if (pm === 'cartao' || pm === 'cartao_credito' || pm === 'card' || pm === 'credit_card') return '03';
            if (pm === 'cartao_debito' || pm === 'debit_card') return '04';
            if (pm === 'boleto' || pm === 'a_prazo') return '15';
            if (pm === 'transferencia' || pm === 'deposito' || pm === 'transfer') return '18';
            if (pm === 'cheque') return '02';
            return '99';
          })(),
          vPag: (() => {
            const pm = String(invoice.paymentMethod || 'a_prazo').trim().toLowerCase();
            if (pm === 'sem_pagamento') return '0.00';
            return totalInvoice.toFixed(2);
          })(),
          // SEFAZ exige <xPag> quando tPag=99 (Outros). Inclui descrição
          // sanitizada do método informado para evitar rejeição 441.
          ...((() => {
            const pm = String(invoice.paymentMethod || 'a_prazo').trim().toLowerCase();
            const isOther = !['sem_pagamento','a_vista','dinheiro','pix','cartao','cartao_credito','card','credit_card','cartao_debito','debit_card','boleto','a_prazo','transferencia','deposito','transfer','cheque'].includes(pm);
            return isOther ? { xPag: sanitizeStr(String(pm).slice(0, 60), 60) } : {};
          })()),

          // ── GRUPO card (YA04) — obrigatorio quando o pagamento e por cartao ──
          //
          // SEFAZ-GO devolveu Rejeicao 391 ("Nao informados os dados do cartao de
          // credito / debito nas Formas de Pagamento") na PRIMEIRA NFC-e do balcao.
          // O grupo <card> e exigido para tPag 03 (credito), 04 (debito) e 17 (Pix).
          // Nao e capricho do estado: e a contrapartida tecnica da IN 1.608/2025-GSE,
          // que manda vincular toda transacao de pagamento eletronico ao documento
          // fiscal. Sem este grupo a venda de balcao simplesmente nao emite.
          //
          // tpIntegra diz a VERDADE sobre a arquitetura, e a verdade importa:
          //   1 = pagamento integrado ao sistema de automacao. E o nosso caso — o PDV
          //       roda DENTRO da L400, manda o valor para a Cielo e recebe de volta
          //       NSU, autorizacao e bandeira. Exige CNPJ da credenciadora, bandeira
          //       e codigo de autorizacao.
          //   2 = pagamento nao integrado (POS separado, operador digita o valor na
          //       maquininha). Dispensa os demais campos.
          //
          // Quando falta qualquer um dos tres dados, caimos para tpIntegra=2 em vez de
          // inventar valor: declarar integracao e nao entregar os campos e rejeicao na
          // certa, e preencher CNPJ/bandeira "no chute" e informacao falsa em documento
          // fiscal. Melhor uma declaracao mais pobre e verdadeira que uma rica e errada.
          //
          // SO PARA NFC-e por enquanto. A NF-e 55 do hotsite tambem paga com cartao e
          // um dia vai esbarrar na 391, mas hoje ela emite; mexer nela junto seria
          // arriscar 938 notas que funcionam para consertar uma que nao existe ainda.
          ...((() => {
            if (!isNFCe) return {};
            const pm = String(invoice.paymentMethod || '').trim().toLowerCase();
            const ehCartao = ['cartao', 'cartao_credito', 'card', 'credit_card', 'cartao_debito', 'debit_card'].includes(pm);
            const ehPix = pm === 'pix';
            if (!ehCartao && !ehPix) return {};

            const pag: any = (invoice as any).pagamentoCartao || {};
            // cAut e ALFANUMERICO (ate 20 caracteres). Passar onlyDigits aqui
            // destruia o codigo: a autorizacao "EMPV0E" da Cielo virava "0", e a
            // nota ia para a SEFAZ afirmando que a transacao fora autorizada sob
            // o codigo zero. So o CNPJ e numerico.
            const cAut = sanitizeStr(String(pag.autorizacao || '').trim(), 20);
            const cnpjCred = onlyDigits(String(pag.cnpjCredenciadora || ''));
            const tBand = String(pag.bandeira || '').trim();

            // Pix nao tem bandeira. Declaramos nao integrado: o codigo do Pix nao e
            // "autorizacao de cartao", e forcar o grupo completo aqui seria afirmar o
            // que a norma nao pediu.
            if (ehPix) return { card: { tpIntegra: '2' } };

            if (cAut && cnpjCred.length === 14 && tBand) {
              return { card: { tpIntegra: '1', CNPJ: cnpjCred, tBand, cAut: sanitizeStr(cAut, 20) } };
            }
            return { card: { tpIntegra: '2' } };
          })()),
        },
      ],
      ...(isNFCe ? { vTroco: '0.00' } : {}),
    },
    ...((() => {
      // RODAPÉ (infCpl) — nov/2026. Ordem: primeiro as legendas FISCAIS obrigatórias,
      // depois e-mail e observações do pedido. Antes as observações vinham na frente e o
      // texto era cortado em 500 caracteres, o que podia decepar a legenda do Simples;
      // o leiaute da NF-e aceita até 5.000 em infCpl.
      const fmtBR = (n: number, d = 2) => n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
      const fiscal: string[] = [];
      if (crt === '1' || crt === '2') {
        // Res. CGSN 140/2018, art. 60 (LC 123/2006, art. 23): texto LITERAL da norma.
        let snTxt = 'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.';
        if (sumVCredSN > 0 && snCredAliqUsed > 0) {
          snTxt += ` PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$ ${fmtBR(sumVCredSN)}; CORRESPONDENTE A ALIQUOTA DE ${fmtBR(snCredAliqUsed)}%, NOS TERMOS DO ART. 23 DA LEI COMPLEMENTAR N 123, DE 2006.`;
        }
        fiscal.push(snTxt);
      } else {
        // Regime Normal (SERV): resumo do ICMS destacado, por alíquota — mesmo número dos
        // campos vBC/pICMS/vICMS dos itens (não cria imposto novo, só o explicita no rodapé).
        const grupos = new Map<string, { p: number; red: number; vProd: number; bc: number; v: number }>();
        for (const d of detList as any[]) {
          const g: any = Object.values(d?.imposto?.ICMS || {})[0] || {};
          const v = parseFloat(g.vICMS || '0');
          if (!(v > 0)) continue;
          const p = parseFloat(g.pICMS || '0');
          const red = parseFloat(g.pRedBC || '0');
          const k = `${p}|${red}`;
          const cur = grupos.get(k) || { p, red, vProd: 0, bc: 0, v: 0 };
          cur.vProd += parseFloat(d?.prod?.vProd || '0');
          cur.bc += parseFloat(g.vBC || '0');
          cur.v += v;
          grupos.set(k, cur);
        }
        if (grupos.size) {
          const linhas = Array.from(grupos.values()).map(g => {
            const efetiva = g.vProd > 0 ? (g.v / g.vProd) * 100 : g.p;
            let t = `BC R$ ${fmtBR(g.bc)} x ALIQUOTA ${fmtBR(g.p)}% = ICMS R$ ${fmtBR(g.v)}`;
            if (g.red > 0) t += ` (REDUCAO DE BC ${fmtBR(g.red, 3)}%, CARGA EFETIVA ${fmtBR(efetiva)}%)`;
            return t;
          });
          fiscal.push(`ICMS DESTACADO: ${linhas.join('; ')}.`);
        }
        if (usedRcteRedBc) fiscal.push('Reducao de base de calculo conforme: Artigo 8o, inciso VIII, do Anexo IX do RCTE/GO');
      }
      const parts: string[] = [...fiscal];
      if (destEmail) parts.push(`Email do Destinatario: ${sanitizeStr(destEmail, 60)}`);
      if (invoice.notes) {
        const n = String(invoice.notes).trim();
        // Não repete legenda que alguém já tenha colado nas observações.
        const nl = n.toLowerCase();
        if (n && !(fiscal.length && (nl.includes('simples nacional') && nl.includes('art. 23')))) parts.push(n);
      }
      const cpl = parts.filter(Boolean).join(' | ').trim();
      return cpl ? { infAdic: { infCpl: sanitizeStr(cpl, 5000), obsCont: [], obsFisco: [], procRef: [] } } : {};
    })()),
  };

  return { documento, cNF, cUF, modelo };
}

// ─── Determine CRT for issuer CNPJ ────────────────────────────────────────────
export function crtForCnpj(cnpj: string): string {
  const clean = onlyDigits(cnpj);
  const CRT_MAP: Record<string, string> = {
    '28295493000315': '1', // BSB - Simples Nacional
    '28295493000234': '1', // GYN - Simples Nacional
    '28295493000153': '1', // IND - Simples Nacional
    '52921727000105': '3', // SERV (PURO SERVICOS) - Regime Normal (Lucro Presumido)
  };
  return CRT_MAP[clean] || '1';
}

// CNPJs cujo regime PIS/COFINS é CUMULATIVO (Lucro Presumido):
// PIS 0,65% e COFINS 3,00%. Não-cumulativo (Lucro Real) = 1,65% / 7,60%.
// CRT 3 (Regime Normal) abrange tanto Lucro Real quanto Presumido — o CRT
// sozinho não diferencia, então mapeamos por CNPJ.
const LUCRO_PRESUMIDO_CNPJS = new Set<string>([
  '52921727000105', // PURO SERVICOS E CONSULTORIA EMPRESARIAL LTDA
]);
function isLucroPresumido(cnpj: string | null | undefined): boolean {
  return LUCRO_PRESUMIDO_CNPJS.has(onlyDigits(cnpj || ''));
}
export function defaultPisCofinsRates(issuerCnpj: string | null | undefined): { pis: string; cofins: string } {
  return isLucroPresumido(issuerCnpj)
    ? { pis: '0.65', cofins: '3' }       // Cumulativo (Lucro Presumido)
    : { pis: '1.65', cofins: '7.6' };    // Não-cumulativo (Lucro Real)
}

// ─── SefazService ─────────────────────────────────────────────────────────────
export class SefazService {

  async checkServiceStatus(
    uf: string = 'GO',
    environment: 'homologacao' | 'producao' = 'producao',
    certificateId?: string,
  ): Promise<StatusResult> {
    try {
      const cUF = UF_CODES[uf] || '52';
      const ambiente = SEFAZ_AMBIENTE[environment];

      let certData: { pem: string; key: string; password: string; csc?: string; idCsc?: string } | null = null;
      if (certificateId) {
        certData = await loadCertFromStorage(certificateId);
      }

      if (!certData) {
        if (environment === 'producao') {
          return {
            success: false,
            errorCode: 'NO_CERTIFICATE',
            errorMessage: 'Certificado digital necessário para consultar status em produção.',
          };
        }
        return {
          success: true,
          status: 'online',
          description: `SEFAZ ${environment} UF ${uf} — status não verificado (sem certificado carregado)`,
        };
      }

      const configuracoes = {
        empresa: {
          pem: certData.pem,
          key: certData.key,
          password: certData.password,
        },
        geral: {
          versao: '4.00',
          ambiente,
          modelo: '55',
        },
      };

      console.log(`[SEFAZ] Consultando status - UF: ${uf}, Ambiente: ${environment}`);
      const result = await statusServico(configuracoes as any, cUF);
      console.log(`[SEFAZ] Status: ${result.status} - ${result.mensagem}`);

      return {
        success: result.status === '107',
        status: result.status,
        description: result.mensagem,
      };
    } catch (error: any) {
      console.error('[SEFAZ] Erro ao consultar status:', error.message);
      return {
        success: false,
        errorCode: 'SEFAZ_STATUS_ERROR',
        errorMessage: error.message || 'Erro ao consultar status SEFAZ',
      };
    }
  }

  private static _emitLocks: Map<string, Promise<EmitNfeResult>> = new Map();

  async emitNfe(invoiceId: string): Promise<EmitNfeResult> {
    // Anti-concorrência: se já existe uma emissão em andamento para este invoiceId,
    // aguarda e retorna o resultado dela em vez de iniciar uma nova (que geraria
    // novo cNF e cairia em rejeição 539 - Duplicidade).
    const existing = SefazService._emitLocks.get(invoiceId);
    if (existing) {
      console.warn(`[SEFAZ] 🔒 Emissão já em andamento para ${invoiceId} — aguardando resultado`);
      return existing;
    }
    const promise = this._doEmitNfe(invoiceId).finally(() => {
      SefazService._emitLocks.delete(invoiceId);
    });
    SefazService._emitLocks.set(invoiceId, promise);
    return promise;
  }

  private async _doEmitNfe(invoiceId: string): Promise<EmitNfeResult> {
    try {
      let invoice = await storage.getFiscalInvoice(invoiceId);
      if (!invoice) {
        return { success: false, errorCode: 'NOT_FOUND', errorMessage: 'Nota fiscal não encontrada' };
      }

      if (invoice.status !== 'draft' && invoice.status !== 'rejected') {
        return {
          success: false,
          errorCode: 'INVALID_STATUS',
          errorMessage: `NF-e com status '${invoice.status}' não pode ser emitida`,
        };
      }

      const items = await storage.getFiscalInvoiceItems(invoiceId);
      if (!items || items.length === 0) {
        return { success: false, errorCode: 'NO_ITEMS', errorMessage: 'Nota fiscal não possui itens' };
      }

      // 🚫 TRAVA FINAL — item com qCom = 0 nao vai para a SEFAZ.
      // Em 31/ago/2026 as NF 104366 e 104367 foram autorizadas com itens em
      // QUANT 0,0000 (linhas fantasma do pedido, que nem entravam no total).
      // Item de quantidade zero e irregular; esta guarda esta no ponto por onde
      // TODA transmissao passa (auto-emissao, botao Transmitir, retentativa).
      const itensZerados = (items as any[]).filter((it) => {
        const q = parseFloat(String(it?.quantity ?? '0').replace(',', '.'));
        return !Number.isFinite(q) || q <= 0;
      });
      if (itensZerados.length > 0) {
        const nomes = itensZerados.map((it: any) => it?.productName || it?.productCode || 'item sem nome').join(', ');
        const msg = `NF-e com ${itensZerados.length} item(ns) sem quantidade: ${nomes}. Corrija o pedido (remova a linha ou informe a quantidade) e fature de novo.`;
        console.error(`🚫 [SEFAZ] Transmissao bloqueada — NF ${invoice.invoiceNumber}: ${msg}`);
        try {
          await storage.createFiscalInvoiceEvent({
            invoiceId,
            eventType: 'erro',
            status: 'error',
            description: msg,
            errorMessage: msg,
          } as any);
        } catch {}
        return { success: false, errorCode: 'ZERO_QTY_ITEM', errorMessage: msg };
      }

      const scenario = invoice.fiscalScenarioId
        ? await storage.getFiscalScenario(invoice.fiscalScenarioId)
        : null;

      const environment = (invoice.environment || 'producao') as 'homologacao' | 'producao';
      const ambiente = SEFAZ_AMBIENTE[environment];
      let issuerCnpj = onlyDigits(invoice.issuerCnpj || '');

      // CNPJ alias rewrite: corrige NFs em rascunho que foram criadas com CNPJ
      // antigo/errado do emitente antes de o cadastro ter sido normalizado.
      // Sem isso, "Retentar" mantém o CNPJ errado gravado, não acha
      // certificado e a NF nunca emite. Aplica também ao registro persistido
      // para que próximas tentativas usem o CNPJ correto.
      const CNPJ_ALIAS_MAP: Record<string, string> = {
        '52521727000195': '52921727000105', // PURO SERVICOS — CNPJ antigo (typo) → CNPJ real do cartão CNPJ/certificado
      };
      const aliasTarget = CNPJ_ALIAS_MAP[issuerCnpj];
      if (aliasTarget) {
        console.log(`[SEFAZ] 🔧 issuerCnpj ${issuerCnpj} reescrito para ${aliasTarget} (alias) — NF ${invoice.invoiceNumber}`);
        try {
          await storage.updateFiscalInvoice(invoiceId, { issuerCnpj: aliasTarget } as any);
          invoice = await storage.getFiscalInvoice(invoiceId) || invoice;
        } catch (_e) { /* noop — segue mesmo se update falhar */ }
        issuerCnpj = aliasTarget;
      }

      const crt = crtForCnpj(issuerCnpj);

      // ── DADOS DO CARTAO PARA O GRUPO card (YA04) ───────────────────────────
      //
      // A nota fiscal nao guarda NSU, autorizacao nem bandeira — mas a maquininha
      // guardou tudo em lio_pedidos quando a Cielo aprovou. Buscamos aqui, pelo
      // sales_card_id, e penduramos no objeto da nota para o montador do XML usar.
      //
      // Fica fora de fiscal_invoices de proposito: sao dados da TRANSACAO de
      // pagamento, nao do documento fiscal. Duplicar levaria os dois a divergirem —
      // e numa auditoria a pergunta "qual dos dois esta certo?" nao tem resposta boa.
      // A fonte e uma so: o retorno da maquininha.
      //
      // GUARDADO NUMA VARIAVEL, NAO SO PENDURADO NA NOTA. Entre este ponto e a
      // montagem do XML o objeto `invoice` e RECARREGADO do banco mais de uma vez
      // (alias de CNPJ, auto-preenchimento de documento, redata da emissao) — e
      // cada recarga descarta qualquer campo pendurado. Foi assim que a primeira
      // NFC-e autorizada saiu com tpIntegra=2: a redata do dhEmi recarregou a nota
      // e levou junto os dados do cartao. A variavel sobrevive as recargas; a
      // nota e re-carimbada logo antes de montar o XML.
      let pagamentoCartao: any = null;
      try {
        if (invoice.salesCardId) {
          const p: any = await db.execute(sql`SELECT card_brand, authorization_code, cielo_code, forma_pagamento
            FROM lio_pedidos WHERE sales_card_id = ${invoice.salesCardId} AND liquidado = true
            ORDER BY paid_at DESC LIMIT 1`);
          const row = ((p.rows || p) as any[])[0];
          if (row) {
            pagamentoCartao = {
              cnpjCredenciadora: CNPJ_CIELO,
              bandeira: codigoBandeira(row.card_brand),
              // A autorizacao e o que amarra a nota a transacao no extrato da
              // credenciadora. Sem ela nao ha vinculo e o grupo cai para "nao
              // integrado". O NSU serve de reserva porque tambem identifica a
              // transacao de forma unica no dia.
              autorizacao: row.authorization_code || row.cielo_code || '',
            };
          }
        }
      } catch (e: any) {
        // Sem os dados, o XML sai com tpIntegra=2. Nota emitida vale mais que nota
        // perfeita que nao sai — e o log deixa o rastro para investigar depois.
        console.warn(`[SEFAZ] ⚠️ Nao foi possivel ler os dados do cartao de ${invoiceId}: ${e?.message || e}`);
      }

      // ── Carrega certificado ────────────────────────────────────────────────
      let certData: { pem: string; key: string; password: string; csc?: string; idCsc?: string } | null = null;

      const certId =
        invoice.certificateId ||
        (await findCertificateForCnpj(issuerCnpj));

      if (certId) {
        certData = await loadCertFromStorage(certId);
      }

      if (!certData) {
        const issuerCnpjClean = onlyDigits(issuerCnpj || '');
        const issuerCnpjFormatted = issuerCnpjClean.length === 14
          ? `${issuerCnpjClean.slice(0,2)}.${issuerCnpjClean.slice(2,5)}.${issuerCnpjClean.slice(5,8)}/${issuerCnpjClean.slice(8,12)}-${issuerCnpjClean.slice(12)}`
          : (issuerCnpj || 'desconhecido');
        const issuerLabel = invoice.issuerName ? ` (${invoice.issuerName})` : '';
        return {
          success: false,
          errorCode: 'NO_CERTIFICATE',
          errorMessage:
            `Não há certificado digital A1 cadastrado para o CNPJ emitente ${issuerCnpjFormatted}${issuerLabel}. ` +
            `Acesse Notas Fiscais > Certificados Digitais e faça upload de um certificado A1 (.pfx/.p12) válido para esse CNPJ.`,
        };
      }

      // ── Validação: cliente deve ter CNPJ ou CPF VÁLIDO para NF-e modelo 55 ─────
      // Validamos os dígitos verificadores (não só o comprimento): um documento com
      // 14 dígitos mas DV errado passava na checagem antiga e era rejeitado pela
      // SEFAZ. Aqui, se o documento do espelho for inválido, tentamos auto-corrigir a
      // partir do cadastro (fonte de verdade) e, por último, de active_customers —
      // sempre exigindo que o documento seja VÁLIDO antes de usar/gravar.
      let custDocCheck = onlyDigits(invoice.customerCnpjCpf || '');
      const invoiceModel = (invoice as any).invoiceModel || '55';
      if (invoiceModel === '55' && !isValidFiscalDoc(custDocCheck)) {
        if (invoice.customerId) {
          try {
            const customer = await storage.getCustomer(invoice.customerId);
            let freshDoc = '';
            if (customer) {
              freshDoc = onlyDigits((customer as any).cnpj || (customer as any).cpf || '');
              if (isValidFiscalDoc(freshDoc)) {
                console.log(`[SEFAZ] 🔧 Auto-preenchendo CNPJ/CPF da NF-e #${invoice.invoiceNumber} a partir do cadastro: ${freshDoc}`);
                const custUf = ((customer as any).state || invoice.issuerUf || 'GO').toUpperCase();
                const custCep = onlyDigits((customer as any).zipCode || (customer as any).zip_code || '') || '00000000';
                const { Pool } = await import('@neondatabase/serverless');
                const pool = new Pool({ connectionString: process.env.DATABASE_URL });
                await pool.query(
                  `UPDATE fiscal_invoices SET
                    customer_cnpj_cpf = $1, customer_uf = COALESCE(NULLIF(customer_uf,''), $2),
                    customer_cep = COALESCE(NULLIF(customer_cep,'00000000'), $3),
                    customer_city = COALESCE(NULLIF(customer_city,''), $4),
                    customer_bairro = COALESCE(NULLIF(customer_bairro,''), $5),
                    customer_address = COALESCE(NULLIF(customer_address,''), $6),
                    customer_address_number = COALESCE(NULLIF(customer_address_number,''), $7),
                    customer_ie = COALESCE(NULLIF(customer_ie,''), $8)
                   WHERE id = $9`,
                  [freshDoc, custUf, custCep, (customer as any).city || '', (customer as any).neighborhood || '',
                   (customer as any).address || '', (customer as any).addressNumber || (customer as any).address_number || 'S/N',
                   (customer as any).stateRegistration || (customer as any).state_registration || '', invoiceId]
                );
                await pool.end();
                invoice = await storage.getFiscalInvoice(invoiceId);
                if (!invoice) throw new Error('NF-e não encontrada após atualização');
                custDocCheck = freshDoc;
              }
            }
            if (!isValidFiscalDoc(freshDoc)) {
              const { Pool } = await import('@neondatabase/serverless');
              const pool2 = new Pool({ connectionString: process.env.DATABASE_URL });
              const acResult = await pool2.query(
                `SELECT document, document_type FROM active_customers WHERE customer_id = $1 AND document IS NOT NULL AND document != '' LIMIT 1`,
                [invoice.customerId]
              );
              if (acResult.rows.length > 0) {
                const acDoc = onlyDigits(acResult.rows[0].document || '');
                // active_customers vem de importação de planilha e já trouxe CNPJ
                // com dígito trocado. Só usamos/gravamos se o documento for VÁLIDO.
                if (isValidFiscalDoc(acDoc)) {
                  freshDoc = acDoc;
                  console.log(`[SEFAZ] 🔧 CNPJ/CPF válido obtido de active_customers para NF-e #${invoice.invoiceNumber}: ${freshDoc}`);
                  const custUf = (invoice.issuerUf || 'GO').toUpperCase();
                  await pool2.query(
                    `UPDATE fiscal_invoices SET customer_cnpj_cpf = $1, customer_uf = COALESCE(NULLIF(customer_uf,''), $2) WHERE id = $3`,
                    [freshDoc, custUf, invoiceId]
                  );
                  const isDocCnpj = freshDoc.length === 14;
                  await pool2.query(
                    `UPDATE customers SET ${isDocCnpj ? 'cnpj' : 'cpf'} = $1 WHERE id = $2 AND (${isDocCnpj ? 'cnpj' : 'cpf'} IS NULL OR ${isDocCnpj ? 'cnpj' : 'cpf'} = '')`,
                    [freshDoc, invoice.customerId]
                  );
                  invoice = await storage.getFiscalInvoice(invoiceId);
                  if (!invoice) throw new Error('NF-e não encontrada após atualização');
                  custDocCheck = freshDoc;
                } else if (acDoc) {
                  console.warn(`[SEFAZ] ⚠️ Documento de active_customers inválido (DV) ignorado para NF-e #${invoice.invoiceNumber}: ${acDoc}`);
                }
              }
              await pool2.end();
            }
          } catch (autoFixErr: any) {
            console.error(`[SEFAZ] ❌ Erro ao auto-preencher dados do cliente:`, autoFixErr.message);
          }
        }
        if (!isValidFiscalDoc(custDocCheck)) {
          console.log(`[SEFAZ] ❌ Cliente "${invoice.customerName}" sem CNPJ/CPF válido para NF-e`);
          return {
            success: false,
            errorCode: 'MISSING_CUSTOMER_DOC',
            errorMessage: `Cliente "${invoice.customerName}" não possui CNPJ/CPF válido cadastrado (verifique os dígitos). Corrija o cadastro do cliente antes de emitir a NF-e.`,
          };
        }
      }

      // ── CFOP DE VENDA PADRÃO: 5102/6102 gravados → 5101/6101 (NF-e e NFC-e) ──
      try {
        const _invUpdV: Record<string, any> = {};
        const _novoInvCfop = cfopVendaPadrao(invoice.cfop, invoice.issuerCnpj, invoice.customerCnpjCpf);
        if (_novoInvCfop) _invUpdV.cfop = _novoInvCfop;
        const _novaNatureza = naturezaVendaPadrao(invoice.natureOfOperation, invoice.issuerCnpj, invoice.customerCnpjCpf);
        if (_novaNatureza) _invUpdV.natureOfOperation = _novaNatureza;
        let _itensV = 0;
        for (const it of items) {
          const to = cfopVendaPadrao((it as any).cfop, invoice.issuerCnpj, invoice.customerCnpjCpf);
          if (to) { await storage.updateFiscalInvoiceItem((it as any).id, { cfop: to } as any); _itensV++; }
        }
        if (Object.keys(_invUpdV).length > 0) await storage.updateFiscalInvoice(invoiceId, _invUpdV as any);
        if (_novoInvCfop || _novaNatureza || _itensV > 0) {
          console.log(`[SEFAZ] 🔁 NF #${invoice.invoiceNumber}: CFOP de venda ${invoice.cfop || ''} → ${_novoInvCfop || '(itens)'}; ${_itensV} item(ns)`);
          invoice = (await storage.getFiscalInvoice(invoiceId)) || invoice;
          const _recarregados = await storage.getFiscalInvoiceItems(invoiceId);
          if (_recarregados && _recarregados.length > 0) { items.length = 0; items.push(..._recarregados); }
        }
      } catch (e: any) { console.warn('[SEFAZ] ajuste CFOP venda padrão falhou (segue; XML já força 5101/6101):', e?.message); }

      // ── REVISITA o cadastro do cliente e RECALCULA o CFOP (toda tentativa) ──
      // Caso "Casa de Marias" (NF 104152, 10/jul/2026): a NF nasceu com CFOP
      // 6102 porque o cliente estava SEM UF no cadastro; corrigida a UF (DF),
      // o Retentar continuava emitindo com o CFOP interestadual GRAVADO na
      // NF/itens → SEFAZ cStat 772 (idDest=2 com UF destino == UF origem).
      // Regra do negócio: a CADA emissão/retentativa o CADASTRO do cliente é a
      // fonte de verdade — refresca a UF do destinatário e ajusta a DIREÇÃO do
      // CFOP (5xxx interno / 6xxx interestadual; par ST 5405↔6404), persistindo
      // na NF e nos itens. Nunca muda a natureza (venda/bonif/troca/amostra).
      // NFC-e (modelo 65) é sempre operação interna — não precisa.
      try {
        if (invoiceModel === '55') {
          let freshCust: any = null;
          if (invoice.customerId) {
            try { freshCust = await storage.getCustomer(invoice.customerId); } catch { /* segue com dados da NF */ }
          }
          const custUfCad = normalizeUf(freshCust?.state) || ufFromCep(onlyDigits(String(freshCust?.zipCode || freshCust?.zip_code || '')));
          const destUfNow = custUfCad || normalizeUf(invoice.customerUf) || ufFromCep(invoice.customerCep);
          if (destUfNow) {
            const issuerUfNow = (invoice.issuerUf || 'GO').toUpperCase();
            const isInterNow = destUfNow !== issuerUfNow;
            const invUpd: Record<string, any> = {};
            if (custUfCad && normalizeUf(invoice.customerUf) !== custUfCad) invUpd.customerUf = custUfCad;
            const oldInvCfop = invoice.cfop || null;
            const newInvCfop = cfopForOperation(invoice.cfop, isInterNow);
            if (newInvCfop) invUpd.cfop = newInvCfop;
            const itemFixes: Array<{ id: string; from: string; to: string }> = [];
            for (const it of items) {
              const to = cfopForOperation((it as any).cfop, isInterNow);
              if (to) itemFixes.push({ id: (it as any).id, from: String((it as any).cfop || ''), to });
            }
            if (Object.keys(invUpd).length > 0 || itemFixes.length > 0) {
              if (Object.keys(invUpd).length > 0) {
                await storage.updateFiscalInvoice(invoiceId, invUpd as any);
              }
              for (const f of itemFixes) {
                await storage.updateFiscalInvoiceItem(f.id, { cfop: f.to } as any);
              }
              const cfopMsg = newInvCfop
                ? `CFOP ${oldInvCfop || 'N/D'} → ${newInvCfop}`
                : (itemFixes.length > 0 ? `CFOP itens ${itemFixes[0].from} → ${itemFixes[0].to}` : `UF destinatário → ${destUfNow}`);
              console.log(`[SEFAZ] 🔁 Cadastro do cliente revisitado p/ NF-e #${invoice.invoiceNumber}: UF destino=${destUfNow} (emitente ${issuerUfNow}, operação ${isInterNow ? 'INTERESTADUAL' : 'INTERNA'}) — ${cfopMsg}; ${itemFixes.length} item(ns) ajustado(s)`);
              try {
                await storage.createFiscalInvoiceEvent({
                  invoiceId,
                  eventType: 'correcao',
                  status: 'success',
                  description: `CFOP recalculado a partir do cadastro do cliente (UF ${destUfNow}; operação ${isInterNow ? 'interestadual' : 'interna'}): ${cfopMsg}${itemFixes.length ? ` | ${itemFixes.length} item(ns) ajustado(s)` : ''}`,
                  createdBy: invoice.createdBy || undefined,
                });
              } catch { /* evento é cosmético */ }
              // Recarrega NF e itens já corrigidos p/ montar o XML
              invoice = (await storage.getFiscalInvoice(invoiceId)) || invoice;
              const reloadedItems = await storage.getFiscalInvoiceItems(invoiceId);
              if (reloadedItems && reloadedItems.length > 0) {
                items.length = 0;
                items.push(...reloadedItems);
              }
            }
          }
        }
      } catch (cfopErr: any) {
        console.warn(`[SEFAZ] ⚠️ Falha ao recalcular CFOP a partir do cadastro (segue com os dados da NF): ${cfopErr.message}`);
      }

      // ── REDATA a emissão de nota antiga (Rejeição 228) ────────────────────
      // A NF-e em rascunho/rejeitada guarda a data de emissão de QUANDO FOI
      // CRIADA. Ao "Retentar faturamento" semanas depois, o dhEmi continuava o
      // antigo e a SEFAZ recusava com a Rejeição 228 ("Data de Emissão muito
      // atrasada" — limite de 30 dias) para SEMPRE: o card ficava preso no
      // vermelho e nenhuma correção de cadastro resolvia (caso PONTO DO AÇAI,
      // pedido de 28/04 retentado em agosto). Uma NF-e não autorizada não tem
      // existência fiscal, então redatar na retransmissão é o correto — e
      // mantém dhEmi coerente com a data de autorização na DANFE.
      // A chave de acesso (AAMM) é montada depois, a partir deste mesmo campo.
      try {
        const emiAtual = invoice?.emissionDate ? new Date(invoice.emissionDate as any) : null;
        const idadeMs = emiAtual && !isNaN(emiAtual.getTime()) ? Date.now() - emiAtual.getTime() : Infinity;
        // O limite depende do MODELO: a NF-e 55 tolera 30 dias (usamos 12 h de
        // folga), a NFC-e recusa alguns minutos. Ver STALE_EMISSION_NFCE_MS.
        const limiteIdadeMs = ((invoice as any)?.invoiceModel === '65')
          ? STALE_EMISSION_NFCE_MS
          : STALE_EMISSION_MS;
        if (idadeMs > limiteIdadeMs) {
          // INSTANTE -> UTC real. Era nowBrazil(), que gravava hora de parede BR e
          // deslocava dhEmi e AAMM da chave em 3h. Ver shared/tempo.ts.
          const novaEmissao = agora();
          await storage.updateFiscalInvoice(invoiceId, { emissionDate: novaEmissao } as any);
          const recarregada = await storage.getFiscalInvoice(invoiceId);
          if (recarregada) invoice = recarregada;
          const antes = emiAtual ? emiAtual.toISOString().slice(0, 10) : 'N/D';
          const depois = novaEmissao.toISOString().slice(0, 10);
          console.log(`[SEFAZ] 🗓️ Data de emissão redatada na retransmissão da NF-e #${invoice?.invoiceNumber}: ${antes} → ${depois} (evita Rejeição 228)`);
          try {
            await storage.createFiscalInvoiceEvent({
              invoiceId,
              eventType: 'correcao',
              status: 'success',
              description: `Data de emissão atualizada para a retransmissão: ${antes} → ${depois} (nota não autorizada; evita a Rejeição 228 "Data de Emissão muito atrasada").`,
              createdBy: invoice?.createdBy || undefined,
            });
          } catch { /* evento é cosmético */ }
        }
      } catch (dtErr: any) {
        console.warn(`[SEFAZ] ⚠️ Falha ao redatar a emissão (segue com a data gravada): ${dtErr?.message}`);
      }

      // ── Monta documento ───────────────────────────────────────────────────
      let allScenarios: any[] = [];
      try { allScenarios = await storage.getFiscalScenarios(); } catch (e) { /* ignore */ }
      // Alíquota do Simples Nacional usada para conceder crédito de ICMS
      // (CSOSN 101) no rodapé da NF-e. Configurável em Cenários Fiscais.
      // nov/2026: a alíquota passa a ser a do MÊS DA EMISSÃO (tabela simples_aliquota_mensal,
      // calculada do RBT12 do PGDAS-D — Res. CGSN 140/2018, art. 60 § 1º). O setting antigo
      // e o padrão só entram se a tabela ainda não tiver nenhuma linha.
      let snSettingAliq: number | null = null;
      try {
        const row = await storage.getSystemSetting(SN_CREDIT_ALIQ_KEY);
        if (row?.value != null && row.value !== '') {
          const parsed = parseFloat(String(row.value).replace(',', '.'));
          if (!isNaN(parsed) && parsed >= 0) snSettingAliq = parsed;
        }
      } catch (e) { /* usa default */ }
      const _snAliq = await aliquotaCreditoParaEmissao(
        (invoice as any).emissionDate || new Date(),
        { settingValue: snSettingAliq, padrao: SN_CREDIT_ALIQ_DEFAULT },
      );
      // 6ª faixa / acima do sublimite: o ICMS sai do Simples — não há crédito a conceder.
      let snCreditAliq = _snAliq.foraDoSimplesIcms ? 0 : _snAliq.aliq;
      if (_snAliq.desatualizada && (crt === '1' || crt === '2')) {
        console.warn(`[SEFAZ] ⚠️ Alíquota de crédito do Simples para ${_snAliq.mesEmissao} não lançada em Cenários Fiscais — usando ${snCreditAliq}% (${_snAliq.mesUsado || _snAliq.fonte}).`);
      }
      // Duplicatas espelhadas nos titulos do Contas a Receber ligados a esta NF (boleto = titulo).
      const duplicatasNf = await loadDuplicatasDaNf(invoice.id, parseFloat(invoice.totalInvoice?.toString() || '0'));
      if (duplicatasNf) console.log(`[SEFAZ] <cobr> espelhado em ${duplicatasNf.length} titulo(s): ${duplicatasNf.map(d => d.dVenc + '=' + d.vDup.toFixed(2)).join(', ')}`);
      // Re-carimba os dados do cartao AQUI, depois de todas as recargas de
      // `invoice`, para o grupo card (YA04) chegar completo ao XML. Ver a coleta
      // logo apos o carregamento do certificado.
      if (pagamentoCartao) (invoice as any).pagamentoCartao = pagamentoCartao;
      // Volumes (fardos) e pesos totalizados, do cadastro logístico dos produtos.
      const volumesNf = await loadVolumesDaNf(items);
      // E-mail do destinatário, do cadastro do cliente (best-effort; sem e-mail a nota sai como antes).
      let destEmailNf: string | null = null;
      try {
        if (invoice.customerId) {
          const er: any = await db.execute(sql`SELECT email FROM customers WHERE id = ${invoice.customerId}`);
          const em = String(er.rows?.[0]?.email || '').trim();
          if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) destEmailNf = em;
        }
      } catch (e: any) { console.warn('[SEFAZ] e-mail do destinatário não carregado:', e?.message); }
      if (volumesNf) console.log(`[SEFAZ] <vol>: ${volumesNf.qVol} ${volumesNf.esp}, líq. ${volumesNf.pesoL.toFixed(3)} kg, bruto ${volumesNf.pesoB.toFixed(3)} kg`);
      const { documento, cNF, cUF, modelo } = buildDocumento(invoice, items, scenario, ambiente, crt, allScenarios, snCreditAliq, duplicatasNf, volumesNf, destEmailNf);
      const isNFCe = modelo === '65';

      // ── Persiste valores de impostos calculados nos itens e na nota ───────
      // Garante que a DANFE e relatórios futuros leiam vBC/vICMS/vPIS/vCOFINS
      // calculados em tempo de emissão (CRT 3 / CST 20 com redução de BC etc.)
      try {
        const detList: any[] = (documento as any)?.det_list || [];
        let totBaseIcms = 0, totVicms = 0, totVPis = 0, totVCofins = 0;
        for (let i = 0; i < detList.length && i < items.length; i++) {
          const det = detList[i];
          const icms = det?.imposto?.ICMS || {};
          const icmsObj = icms.ICMS00 || icms.ICMS10 || icms.ICMS20 || icms.ICMS30 || icms.ICMS40 || icms.ICMS51 || icms.ICMS60 || icms.ICMS70 || icms.ICMS90 || icms.ICMSSN101 || icms.ICMSSN102 || icms.ICMSSN201 || icms.ICMSSN202 || icms.ICMSSN500 || icms.ICMSSN900 || {};
          const pis = det?.imposto?.PIS?.PISAliq || det?.imposto?.PIS?.PISOutr || {};
          const cofins = det?.imposto?.COFINS?.COFINSAliq || det?.imposto?.COFINS?.COFINSOutr || {};
          const vBC = parseFloat(icmsObj.vBC || '0');
          const vICMS = parseFloat(icmsObj.vICMS || '0');
          const pICMS = parseFloat(icmsObj.pICMS || '0');
          const vBCPis = parseFloat(pis.vBC || '0');
          const pPIS = parseFloat(pis.pPIS || '0');
          const vPIS = parseFloat(pis.vPIS || '0');
          const vBCCofins = parseFloat(cofins.vBC || '0');
          const pCOFINS = parseFloat(cofins.pCOFINS || '0');
          const vCOFINS = parseFloat(cofins.vCOFINS || '0');
          totBaseIcms += vBC; totVicms += vICMS; totVPis += vPIS; totVCofins += vCOFINS;
          try {
            await storage.updateFiscalInvoiceItem(items[i].id, {
              baseIcms: vBC.toFixed(2),
              aliqIcms: pICMS.toFixed(2),
              valorIcms: vICMS.toFixed(2),
              basePis: vBCPis.toFixed(2),
              aliqPis: pPIS.toFixed(4),
              valorPis: vPIS.toFixed(2),
              baseCofins: vBCCofins.toFixed(2),
              aliqCofins: pCOFINS.toFixed(4),
              valorCofins: vCOFINS.toFixed(2),
              cstIcms: icmsObj.CST || icmsObj.CSOSN || items[i].cstIcms || null,
            } as any);
          } catch (itemErr: any) {
            console.warn(`[SEFAZ] ⚠️ Falha ao persistir impostos do item ${items[i].id}: ${itemErr.message}`);
          }
        }
        try {
          await storage.updateFiscalInvoice(invoiceId, {
            totalBaseIcms: totBaseIcms.toFixed(2),
            totalIcms: totVicms.toFixed(2),
            totalPis: totVPis.toFixed(2),
            totalCofins: totVCofins.toFixed(2),
            // Espelha na nota o infCpl exatamente como vai no XML (notas +
            // legendas legais, incl. crédito de ICMS do Simples Nacional art. 23
            // LC 123) para a DANFE imprimir o mesmo texto enviado à SEFAZ.
            infCpl: (documento as any)?.infAdic?.infCpl || null,
            // Volumes/pesos exatamente como foram no XML (a DANFE lê daqui).
            volQuantidade: volumesNf ? volumesNf.qVol : null,
            volEspecie: volumesNf ? volumesNf.esp : null,
            pesoLiquidoKg: volumesNf ? volumesNf.pesoL.toFixed(3) : null,
            pesoBrutoKg: volumesNf ? volumesNf.pesoB.toFixed(3) : null,
          } as any);
        } catch (totErr: any) {
          console.warn(`[SEFAZ] ⚠️ Falha ao persistir totais de impostos da NF-e ${invoiceId}: ${totErr.message}`);
        }
      } catch (persistErr: any) {
        console.warn(`[SEFAZ] ⚠️ Falha ao persistir impostos calculados: ${persistErr.message}`);
      }

      const configuracoes: Record<string, any> = {
        empresa: {
          pem: certData.pem,
          key: certData.key,
          password: certData.password,
          ...(isNFCe && certData.idCsc ? { idCSC: certData.idCsc } : {}),
          ...(isNFCe && certData.csc ? { CSC: certData.csc } : {}),
        },
        geral: {
          versao: '4.00',
          ambiente,
          modelo,
        },
      };

      if (isNFCe) {
        console.log(`[SEFAZ] Emitindo NFC-e (modelo 65) para ${invoiceId}`);
        if (!certData.csc || !certData.idCsc) {
          return {
            success: false,
            errorCode: 'MISSING_CSC',
            errorMessage: 'CSC e ID do CSC são obrigatórios para emissão de NFC-e (modelo 65). Acesse Notas Fiscais > Certificados Digitais e configure o CSC e ID CSC no certificado deste CNPJ.',
          };
        }
      }

      // Pre-compute the access key from known invoice fields + cNF
      // This gives us a reliable fallback if the library doesn't return the key
      const emissionDateForKey = invoice.emissionDate ? new Date(invoice.emissionDate) : new Date();
      const preComputedKey = computeNFeAccessKey({
        cUF,
        emissionDate: emissionDateForKey,
        cnpj: issuerCnpj,
        serie: invoice.series || '1',
        nNF: invoice.invoiceNumber || '1',
        tpEmis: '1',
        cNF,
        modelo,
      });
      console.log(`[SEFAZ] Chave pré-computada: ${preComputedKey}`);
      console.log(`[SEFAZ] paymentMethod no invoice: "${invoice.paymentMethod}"`);
      console.log(`[SEFAZ] documento.cobr presente: ${!!documento.cobr}`);
      console.log(`[SEFAZ] documento.cobr: ${JSON.stringify(documento.cobr || null)}`);
      console.log(`[SEFAZ] documento.pag: ${JSON.stringify(documento.pag)}`);

      const logDesc = `Emissão NF-e iniciada — Ambiente: ${environment} | CNPJ: ${issuerCnpj}`;
      await storage.createFiscalInvoiceEvent({
        invoiceId,
        eventType: 'emissao',
        status: 'processing',
        description: logDesc,
        createdBy: invoice.createdBy || undefined,
      });

      console.log(`[SEFAZ] Emitindo NF-e ${invoiceId} em ${environment}...`);

      // ── Emite via node-nfe-nfce ───────────────────────────────────────────
      // Transmissão com retentativa CURTA apenas para queda de conexão — a
      // SEFAZ-GO derruba o socket no WSDL (read ECONNRESET) com frequência.
      // Rejeição da SEFAZ NUNCA é repetida (só erro transitório de rede).
      let result: any = null;
      {
        const TENTATIVAS = 3;
        const ESPERAS_MS = [2000, 5000];
        let erroRede: any = null;
        for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
          erroRede = null;
          try {
            result = await emitir({ documento, configuracoes } as any);
            if (!(result?.success === false && isTransientNetworkError(result?.mensagem))) break;
            erroRede = new Error(String(result?.mensagem || 'falha de comunicação com a SEFAZ'));
          } catch (e: any) {
            if (!isTransientNetworkError(e)) throw e;
            erroRede = e;
          }
          if (tentativa < TENTATIVAS) {
            const espera = ESPERAS_MS[tentativa - 1] ?? 5000;
            console.warn(`[SEFAZ] 🔌 Queda de conexão ao transmitir NF-e #${invoice?.invoiceNumber} (tentativa ${tentativa}/${TENTATIVAS}): ${erroRede?.message}. Nova tentativa em ${espera}ms...`);
            await new Promise((r) => setTimeout(r, espera));
          }
        }
        if (erroRede) throw erroRede;
      }

      const xmlEnvioRaw: string = result?.xml_enviado || '';
      const xmlRetornoRaw: string = result?.xml_recebido || '';
      const xmlCompletoRaw: string = result?.xml_completo || '';

      const diagSizes = `env:${xmlEnvioRaw.length} rec:${xmlRetornoRaw.length} comp:${xmlCompletoRaw.length}`;
      console.log(`[SEFAZ] Resultado emissão: success=${result?.success}, mensagem=${result?.mensagem}`);
      console.log(`[SEFAZ] Tamanhos XML – ${diagSizes}`);
      console.log(`[SEFAZ] protNFe direto:`, JSON.stringify(result?.nfeProc?.protNFe?.infProt || 'AUSENTE'));
      console.log(`[SEFAZ] nfeProc keys:`, Object.keys(result?.nfeProc || {}));
      console.log(`[SEFAZ] protNFe type:`, typeof result?.nfeProc?.protNFe, 'isArray:', Array.isArray(result?.nfeProc?.protNFe));
      const cobrMatch = xmlEnvioRaw.match(/<cobr>[\s\S]*?<\/cobr>/);
      const pagMatch = xmlEnvioRaw.match(/<pag>[\s\S]*?<\/pag>/);
      const indPagMatch = xmlEnvioRaw.match(/<indPag>[\s\S]*?<\/indPag>/g);
      console.log(`[SEFAZ] XML <cobr> section: ${cobrMatch ? cobrMatch[0] : 'AUSENTE'}`);
      console.log(`[SEFAZ] XML <pag> section: ${pagMatch ? pagMatch[0] : 'AUSENTE'}`);
      console.log(`[SEFAZ] XML all <indPag> tags: ${JSON.stringify(indPagMatch)}`);
      console.log(`[SEFAZ] xml_enviado[0..300]: ${xmlEnvioRaw.substring(0, 300)}`);
      console.log(`[SEFAZ] xml_recebido[0..300]: ${xmlRetornoRaw.substring(0, 300)}`);
      console.log(`[SEFAZ] xml_completo[0..300]: ${xmlCompletoRaw.substring(0, 300)}`);

      if (result?.success) {
        const xmlEnvio: string = xmlEnvioRaw;
        const xmlRetorno: string = xmlRetornoRaw;
        let xmlCompleto: string = xmlCompletoRaw;

        if (!xmlCompleto && xmlEnvio && xmlRetorno) {
          const nfeMatch = xmlEnvio.match(/<NFe\b[\s\S]*<\/NFe>/);
          const protMatch = xmlRetorno.match(/<protNFe\b[\s\S]*<\/protNFe>/);
          if (nfeMatch && protMatch) {
            xmlCompleto = `<?xml version="1.0" encoding="UTF-8"?><nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe">${nfeMatch[0]}${protMatch[0]}</nfeProc>`;
            console.log(`[SEFAZ] xml_completo estava vazio — construído nfeProc (${xmlCompleto.length} chars)`);
          }
        }

        // ── Extrair chave de acesso e protocolo ──────────────────────────────
        // Helper: extrai 44 dígitos de uma string usando vários padrões
        function extract44(src: string): string {
          if (!src) return '';
          // padrão exato com tag chNFe (com ou sem prefixo de namespace)
          let m = src.match(/<[a-zA-Z0-9_:]*chNFe>(\d{44})<\/[a-zA-Z0-9_:]*chNFe>/);
          if (m) return m[1];
          // atributo Id="NFe{44}" – aspas duplas ou simples
          m = src.match(/Id\s*=\s*["']NFe(\d{44})["']/i);
          if (m) return m[1];
          // atributo Id="ID{44}" (infProt assinado)
          m = src.match(/Id\s*=\s*["']ID(\d{44})["']/i);
          if (m) return m[1];
          // qualquer sequência exata de 44 dígitos delimitada por não-dígito
          m = src.match(/(?<!\d)(\d{44})(?!\d)/);
          if (m) return m[1];
          return '';
        }

        function extractNProt(src: string): string {
          if (!src) return '';
          const m = src.match(/<[a-zA-Z0-9_:]*nProt>(\d+)<\/[a-zA-Z0-9_:]*nProt>/);
          return m ? m[1] : '';
        }

        // Estratégia 1: objeto direto nfeProc.protNFe.infProt (mais rápida)
        let accessKey: string = String(result.nfeProc?.protNFe?.infProt?.chNFe || '').replace(/\D/g, '').slice(0, 44);
        let protocolNumber: string = String(result.nfeProc?.protNFe?.infProt?.nProt || '');
        console.log(`[SEFAZ][E1] chNFe=${accessKey || 'VAZIO'}`);

        // Estratégia 2: protNFe como array
        if (!accessKey && Array.isArray(result.nfeProc?.protNFe)) {
          const pn = result.nfeProc.protNFe[0];
          accessKey = String(pn?.infProt?.chNFe || '').replace(/\D/g, '').slice(0, 44);
          if (!protocolNumber) protocolNumber = String(pn?.infProt?.nProt || '');
          console.log(`[SEFAZ][E2] chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 3: infProt pode ser array mesmo sem protNFe array
        if (!accessKey) {
          const pn = result.nfeProc?.protNFe;
          const ip = Array.isArray(pn?.infProt) ? pn.infProt[0] : pn?.infProt;
          if (ip?.chNFe) {
            accessKey = String(Array.isArray(ip.chNFe) ? ip.chNFe[0] : ip.chNFe).replace(/\D/g, '').slice(0, 44);
            if (!protocolNumber && ip.nProt) protocolNumber = String(Array.isArray(ip.nProt) ? ip.nProt[0] : ip.nProt);
          }
          console.log(`[SEFAZ][E3] chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 4: atributo Id no nfeProc.NFe.infNFe
        if (!accessKey) {
          const nfeId: string = result.nfeProc?.NFe?.infNFe?.$?.Id || '';
          if (nfeId.startsWith('NFe') && nfeId.length === 47) accessKey = nfeId.substring(3);
          else if (/^\d{44}$/.test(nfeId)) accessKey = nfeId;
          console.log(`[SEFAZ][E4] nfeId=${nfeId || 'VAZIO'} → chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 5: XML completo (nfeProc serializado pela lib)
        if (!accessKey) {
          accessKey = extract44(xmlCompleto);
          if (!protocolNumber) protocolNumber = extractNProt(xmlCompleto);
          console.log(`[SEFAZ][E5] xmlCompleto → chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 6: XML retornado pelo SEFAZ (SOAP com envelope)
        if (!accessKey) {
          accessKey = extract44(xmlRetorno);
          if (!protocolNumber) protocolNumber = extractNProt(xmlRetorno);
          console.log(`[SEFAZ][E6] xmlRetorno → chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 7: XML enviado (lote com NF-e assinada, possivelmente em CDATA)
        // O Id="NFe{44}" está sempre presente no XML assinado, mesmo dentro de CDATA
        if (!accessKey) {
          // Tenta padrão Id=..."NFe{44}"... com aspas simples ou duplas
          const m7a = xmlEnvio.match(/Id\s*=\s*["']NFe(\d{44})["']/i);
          if (m7a) accessKey = m7a[1];
          // Fallback: Id= sem aspas (improvável mas possível)
          if (!accessKey) {
            const m7b = xmlEnvio.match(/Id=NFe(\d{44})/i);
            if (m7b) accessKey = m7b[1];
          }
          // Fallback: busca genérica de 44 dígitos precedidos de "NFe"
          if (!accessKey) {
            const m7c = xmlEnvio.match(/NFe(\d{44})/i);
            if (m7c) accessKey = m7c[1];
          }
          console.log(`[SEFAZ][E7] xmlEnvio(${xmlEnvio.length}) → chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 8: varredura em todos os XMLs concatenados
        if (!accessKey) {
          const xmlAll = [xmlCompleto, xmlRetorno, xmlEnvio].join(' ');
          accessKey = extract44(xmlAll);
          if (!protocolNumber) protocolNumber = extractNProt(xmlAll);
          console.log(`[SEFAZ][E8] xmlAll → chNFe=${accessKey || 'VAZIO'}`);
        }

        // Estratégia 8b: busca direta de NFe{44} no result.nfeProc serializado como JSON
        if (!accessKey) {
          try {
            const nfeProcJson = JSON.stringify(result.nfeProc || {});
            const m8b = nfeProcJson.match(/NFe(\d{44})/i);
            if (m8b) accessKey = m8b[1];
            if (!accessKey) {
              // Busca chNFe diretamente no JSON
              const m8c = nfeProcJson.match(/"chNFe"\s*:\s*"(\d{44})"/);
              if (m8c) accessKey = m8c[1];
            }
            console.log(`[SEFAZ][E8b] nfeProcJson → chNFe=${accessKey || 'VAZIO'}`);
          } catch {}
        }

        // Validate extracted key length
        if (accessKey && accessKey.length !== 44) {
          console.warn(`[SEFAZ] Chave extraída com comprimento inválido (${accessKey.length}): ${accessKey}`);
          accessKey = '';
        }

        // Estratégia 9: usar a chave pré-computada como último recurso
        // ATENÇÃO: a biblioteca gera seu próprio cNF internamente, diferente do nosso cNF.
        // Por isso a chave pré-computada pode ter cNF diferente da chave real.
        // Mas é melhor exibir uma chave (possivelmente errada) do que "N/A".
        if (!accessKey && preComputedKey && preComputedKey.length === 44) {
          accessKey = preComputedKey;
          console.log(`[SEFAZ][E9] Usando chave pré-computada (cNF pode diferir da lib): ${accessKey}`);
        }

        console.log(`[SEFAZ] ── Chave final: ${accessKey || 'NÃO EXTRAÍDA'} | Protocolo: ${protocolNumber || 'VAZIO'} ──`);

        const cStat = String(
          result.nfeProc?.protNFe?.infProt?.cStat ||
          (Array.isArray(result.nfeProc?.protNFe) ? result.nfeProc.protNFe[0]?.infProt?.cStat : '') ||
          ''
        );
        if (!cStat) {
          const cStatXml = xmlRetorno.match(/<[a-zA-Z0-9_:]*cStat>(\d+)<\/[a-zA-Z0-9_:]*cStat>/);
          if (cStatXml) {
            console.log(`[SEFAZ] cStat extraído do XML retorno: ${cStatXml[1]}`);
          }
        }
        console.log(`[SEFAZ] cStat: ${cStat || 'NÃO ENCONTRADO'}`);

        const isReallyAuthorized = !!(protocolNumber && protocolNumber.length >= 10 && accessKey && accessKey.length === 44);
        const isSefazAuthorized = cStat === '100' || cStat === '150';

        const diagInfo = [
          `sizes(${diagSizes})`,
          `E1_chNFe=${String(result.nfeProc?.protNFe?.infProt?.chNFe || 'nil')}`,
          `E1_nProt=${String(result.nfeProc?.protNFe?.infProt?.nProt || 'nil')}`,
          `protNFe_type=${typeof result.nfeProc?.protNFe}`,
          `proto_final=${protocolNumber || 'VAZIO'}`,
          `chave_final=${accessKey || 'VAZIO'}`,
          `cStat=${cStat || 'nil'}`,
          `isReallyAuthorized=${isReallyAuthorized}`,
        ].join(' | ');

        if (!isReallyAuthorized) {
          console.error(`[SEFAZ] ❌ Lib retornou success=true MAS sem protocolo/chave válidos! NF-e NÃO será marcada como autorizada.`);
          console.error(`[SEFAZ] DIAG: ${diagInfo}`);
          console.error(`[SEFAZ] result.mensagem: ${result.mensagem}`);
          console.error(`[SEFAZ] xml_recebido completo: ${xmlRetorno}`);

          const xMotivo = xmlRetorno.match(/<[a-zA-Z0-9_:]*xMotivo>([^<]+)<\/[a-zA-Z0-9_:]*xMotivo>/);
          const errorMsg = xMotivo ? xMotivo[1] : (result.mensagem || 'SEFAZ não autorizou — protocolo ausente');

          await storage.updateFiscalInvoice(invoiceId, {
            status: 'rejected',
            xmlEnvio,
            xmlRetorno,
          });

          await storage.createFiscalInvoiceEvent({
            invoiceId,
            eventType: 'rejeicao',
            status: 'error',
            errorCode: cStat || 'NO_PROTOCOL',
            errorMessage: `Lib retornou success mas sem protocolo SEFAZ: ${errorMsg}`,
            description: `NF-e NÃO autorizada — success=true sem protocolo. DIAG: ${diagInfo}`,
            xmlRequest: JSON.stringify({ protNFe: result.nfeProc?.protNFe, diagSizes }),
            xmlResponse: xmlRetorno,
            createdBy: invoice.createdBy || undefined,
          });

          return {
            success: false,
            errorCode: cStat || 'NO_PROTOCOL',
            errorMessage: `SEFAZ não retornou protocolo de autorização. ${errorMsg}`,
            xmlEnvio,
            xmlRetorno,
          };
        }

        await storage.updateFiscalInvoice(invoiceId, {
          status: 'authorized',
          accessKey,
          protocolNumber,
          xmlEnvio,
          xmlRetorno,
          xmlAutorizacao: xmlCompleto,
          // INSTANTE -> UTC real (era nowBrazil(), 3h deslocado). Ver shared/tempo.ts.
          authorizationDate: agora(),
        });

        await storage.createFiscalInvoiceEvent({
          invoiceId,
          eventType: 'autorizacao',
          status: 'success',
          protocolNumber,
          description: `NF-e autorizada — Protocolo: ${protocolNumber} | Chave: ${accessKey} | cStat: ${cStat} | DIAG: ${diagInfo}`,
          xmlResponse: xmlRetorno,
          xmlRequest: JSON.stringify({ protNFe: result.nfeProc?.protNFe, diagSizes }),
          createdBy: invoice.createdBy || undefined,
        });

        // ENVIO AUTOMATICO DE DOCUMENTOS (22/ago/2026): a NF-e acabou de ser autorizada
        // — e o momento em que DANFE e XML passam a existir para o cliente. Dispara e
        // segue (fire-and-forget): falha de e-mail/WhatsApp e logada dentro do gatilho e
        // NUNCA altera o resultado da autorizacao.
        void import('./doc-triggers')
          .then(m => m.dispararDocsNfeAutorizada(invoiceId))
          .catch((e: any) => console.error('[SEFAZ] envio automatico de documentos (ignorado):', e?.message));

        return {
          success: true,
          accessKey,
          protocolNumber,
          xmlEnvio,
          xmlRetorno,
          xmlAutorizado: xmlCompleto,
        };
      } else {
        const errorMsg = result.mensagem || 'Rejeitado pela SEFAZ';
        const errorCode = result.nfeProc?.protNFe?.infProt?.cStat || 'REJECTED';
        const errorCodeStr = String(errorCode);

        // FALHA DE COMUNICAÇÃO ≠ REJEIÇÃO. Sem cStat da SEFAZ e com cara de erro
        // de rede (ECONNRESET/timeout/5xx), não sabemos se a nota foi autorizada
        // do outro lado: manter o status atual (draft/rejected) e devolver
        // NETWORK_ERROR, para que o chamador NÃO reemita uma NF-e nova.
        if (errorCodeStr === 'REJECTED' && isTransientNetworkError(errorMsg)) {
          console.warn(`[SEFAZ] 🔌 Falha de COMUNICAÇÃO (não é rejeição) na NF-e #${invoice?.invoiceNumber}: ${errorMsg}`);
          await storage.createFiscalInvoiceEvent({
            invoiceId,
            eventType: 'falha_comunicacao',
            status: 'error',
            errorCode: NETWORK_ERROR_CODE,
            errorMessage: resumoFalhaComunicacao(errorMsg),
            description: `Falha de comunicação com a SEFAZ (a nota NÃO foi rejeitada e o status não foi alterado): ${String(errorMsg).slice(0, 600)}. Consulte a situação da NF-e na SEFAZ antes de reemitir.`,
            xmlRequest: result.xml_enviado,
            xmlResponse: result.xml_recebido,
            createdBy: invoice?.createdBy || undefined,
          }).catch(() => {});
          return {
            success: false,
            errorCode: NETWORK_ERROR_CODE,
            errorMessage: resumoFalhaComunicacao(errorMsg),
            xmlEnvio: result.xml_enviado,
            xmlRetorno: result.xml_recebido,
          };
        }

        // Rejeição 539: Duplicidade de NF-e com diferença na Chave de Acesso.
        // SEFAZ já tem uma NF-e autorizada com este nNF/série/CNPJ, porém a chave
        // que estamos enviando agora difere (cNF diferente). Tentamos extrair a
        // chave autorizada da mensagem da SEFAZ e marcar a NF-e como autorizada.
        const isDup = errorCodeStr === '539' || /Duplicidade de NF-e/i.test(errorMsg);
        if (isDup) {
          const chaveMatch = errorMsg.match(/(\d{44})/) || (result.xml_recebido || '').match(/(\d{44})/);
          const recoveredKey = chaveMatch ? chaveMatch[1] : null;

          // COLISÃO vs REENVIO: se a chave recuperada JÁ pertence a OUTRA nota local, isto NÃO é
          // um reenvio da mesma nota — são duas NF-e diferentes com o mesmo número (colisão). NÃO
          // podemos copiar a chave do outro cliente e marcar como autorizada (falsa autorização).
          // Marcamos rejeitada com mensagem clara para reemitir com um número novo.
          if (recoveredKey) {
            let collisionOwner: any = null;
            try { collisionOwner = await storage.getFiscalInvoiceByAccessKey(recoveredKey); } catch {}
            if (collisionOwner && collisionOwner.id !== invoiceId) {
              console.warn(`[SEFAZ] ⛔ Rejeição 539: chave ${recoveredKey} já pertence à NF-e ${collisionOwner.id} (colisão de número ${invoice.invoiceNumber}). Marcando REJEITADA (sem copiar chave).`);
              await storage.updateFiscalInvoice(invoiceId, { status: 'rejected' });
              await storage.createFiscalInvoiceEvent({
                invoiceId,
                eventType: 'rejeicao_539_colisao',
                status: 'error',
                errorCode: '539',
                errorMessage: errorMsg,
                description: `Colisão de número: a NF-e #${invoice.invoiceNumber} (série ${invoice.series}, CNPJ ${invoice.issuerCnpj}) já foi autorizada na SEFAZ para OUTRA nota (chave ${recoveredKey}). Esta nota NÃO foi autorizada — reemita com um número novo.`,
                xmlRequest: result.xml_enviado,
                xmlResponse: result.xml_recebido,
                createdBy: invoice.createdBy || undefined,
              });
              return {
                success: false,
                errorCode: '539',
                errorMessage: `NF-e #${invoice.invoiceNumber}: número já usado por outra nota (colisão). Reemita com um número novo.`,
                xmlEnvio: result.xml_enviado,
                xmlRetorno: result.xml_recebido,
              };
            }

            console.warn(`[SEFAZ] ⚠️ Rejeição 539 detectada. Recuperando chave autorizada da SEFAZ: ${recoveredKey}`);
            await storage.updateFiscalInvoice(invoiceId, {
              status: 'authorized',
              accessKey: recoveredKey,
            } as any);
            await storage.createFiscalInvoiceEvent({
              invoiceId,
              eventType: 'recuperacao_539',
              status: 'success',
              errorCode: '539',
              errorMessage: errorMsg,
              description: `NF-e recuperada após rejeição 539 — chave autorizada extraída da SEFAZ: ${recoveredKey}. Faça uma "Consulta de Situação" na SEFAZ para baixar o XML autorizado e o protocolo.`,
              xmlRequest: result.xml_enviado,
              xmlResponse: result.xml_recebido,
              createdBy: invoice.createdBy || undefined,
            });
            return {
              success: true,
              accessKey: recoveredKey,
              protocolNumber: undefined,
              xmlEnvio: result.xml_enviado,
              xmlRetorno: result.xml_recebido,
            };
          } else {
            console.warn(`[SEFAZ] ⚠️ Rejeição 539 sem chave extraível na mensagem.`);
            await storage.updateFiscalInvoice(invoiceId, { status: 'rejected' });
            await storage.createFiscalInvoiceEvent({
              invoiceId,
              eventType: 'rejeicao_539',
              status: 'error',
              errorCode: '539',
              errorMessage: errorMsg,
              description: `NF-e #${invoice.invoiceNumber} já existe autorizada na SEFAZ com outra chave. Consulte manualmente a chave correta no portal da SEFAZ-GO (CNPJ ${invoice.issuerCnpj}, série ${invoice.series}, nNF ${invoice.invoiceNumber}) e atualize a nota.`,
              xmlRequest: result.xml_enviado,
              xmlResponse: result.xml_recebido,
              createdBy: invoice.createdBy || undefined,
            });
            return {
              success: false,
              errorCode: '539',
              errorMessage: `NF-e #${invoice.invoiceNumber} já autorizada na SEFAZ com chave diferente. Consulte manualmente no portal da SEFAZ-GO.`,
              xmlEnvio: result.xml_enviado,
              xmlRetorno: result.xml_recebido,
            };
          }
        }

        // USO DENEGADO (110/301/303; 205 = "já está denegada na base da SEFAZ"): a SEFAZ
        // REGISTRA a nota denegada e o número fica CONSUMIDO — não pode ser retransmitido
        // nem inutilizado. Gravar como 'rejected' fazia o número aparecer como lacuna e a
        // inutilização da faixa ser recusada. Observação: o 302 (irregularidade do
        // destinatário) hoje é REJEIÇÃO comum — não consome número — e segue abaixo.
        if (CSTAT_DENEGACAO.has(errorCodeStr)) {
          const _prot: any = result.nfeProc?.protNFe;
          const infProt: any = (Array.isArray(_prot) ? _prot[0]?.infProt : _prot?.infProt) || {};
          const chDen = String(infProt.chNFe || '');
          await storage.updateFiscalInvoice(invoiceId, {
            status: 'denied',
            ...(infProt.nProt ? { protocolNumber: String(infProt.nProt) } : {}),
            ...(chDen.length === 44 ? { accessKey: chDen } : {}),
            xmlEnvio: result.xml_enviado,
            xmlRetorno: result.xml_recebido,
          } as any);
          await storage.createFiscalInvoiceEvent({
            invoiceId,
            eventType: 'denegacao',
            status: 'error',
            errorCode: errorCodeStr,
            errorMessage: errorMsg,
            description: `NF-e DENEGADA pela SEFAZ — cStat: ${errorCodeStr} | ${errorMsg}. O número ${invoice?.invoiceNumber} fica consumido (não retransmitir, não inutilizar).`,
            xmlRequest: result.xml_enviado,
            xmlResponse: result.xml_recebido,
            createdBy: invoice?.createdBy || undefined,
          });
          return { success: false, errorCode: errorCodeStr, errorMessage: `Uso denegado: ${errorMsg}`, xmlEnvio: result.xml_enviado, xmlRetorno: result.xml_recebido };
        }

        await storage.updateFiscalInvoice(invoiceId, { status: 'rejected' });

        await storage.createFiscalInvoiceEvent({
          invoiceId,
          eventType: 'rejeicao',
          status: 'error',
          errorCode: errorCodeStr,
          errorMessage: errorMsg,
          description: `NF-e rejeitada pela SEFAZ — cStat: ${errorCode} | ${errorMsg}`,
          xmlRequest: result.xml_enviado,
          xmlResponse: result.xml_recebido,
          createdBy: invoice.createdBy || undefined,
        });

        return {
          success: false,
          errorCode: errorCodeStr,
          errorMessage: errorMsg,
          xmlEnvio: result.xml_enviado,
          xmlRetorno: result.xml_recebido,
        };
      }
    } catch (error: any) {
      console.error('[SEFAZ] Erro ao emitir NF-e:', error);

      // Queda de conexão com a SEFAZ NÃO é rejeição: a NF-e pode ter sido
      // autorizada do outro lado. Preserva o status atual da nota (não marca
      // 'rejected') e sinaliza NETWORK_ERROR para o chamador não reemitir.
      if (isTransientNetworkError(error)) {
        console.warn(`[SEFAZ] 🔌 Falha de COMUNICAÇÃO ao emitir NF-e ${invoiceId} (status preservado): ${error?.message}`);
        await storage.createFiscalInvoiceEvent({
          invoiceId,
          eventType: 'falha_comunicacao',
          status: 'error',
          errorCode: NETWORK_ERROR_CODE,
          errorMessage: resumoFalhaComunicacao(error),
          description: `Falha de comunicação com a SEFAZ (a nota NÃO foi rejeitada e o status não foi alterado): ${String(error?.message || '').slice(0, 600)}. Consulte a situação da NF-e na SEFAZ antes de reemitir.`,
        }).catch(() => {});
        return {
          success: false,
          errorCode: NETWORK_ERROR_CODE,
          errorMessage: resumoFalhaComunicacao(error),
        };
      }

      await storage.createFiscalInvoiceEvent({
        invoiceId,
        eventType: 'emissao',
        status: 'error',
        errorCode: 'INTERNAL_ERROR',
        errorMessage: error.message,
        description: `Erro interno ao emitir NF-e: ${error.message}`,
      }).catch(() => {});

      await storage.updateFiscalInvoice(invoiceId, { status: 'rejected' }).catch(() => {});

      return {
        success: false,
        errorCode: 'INTERNAL_ERROR',
        errorMessage: error.message || 'Erro interno ao emitir NF-e',
      };
    }
  }

  async cancelNfe(invoiceId: string, justification: string): Promise<CancelNfeResult> {
    try {
      const invoice = await storage.getFiscalInvoice(invoiceId);
      if (!invoice) {
        return { success: false, errorCode: 'NOT_FOUND', errorMessage: 'Nota fiscal não encontrada' };
      }

      if (invoice.status !== 'authorized') {
        return {
          success: false,
          errorCode: 'INVALID_STATUS',
          errorMessage: `NF-e com status '${invoice.status}' não pode ser cancelada`,
        };
      }

      // SEFAZ TJust pattern exige começar e terminar com caractere não-branco
      // ([!-ÿ]) e tamanho 15..255. Espaço/quebra de linha no início ou fim
      // (ex.: "erro de faturamento ") faz a SEFAZ rejeitar com "Falha no
      // schema XML". Normalizamos: trim + colapsa whitespace interno + remove
      // controles invisíveis. Também truncamos em 255 chars.
      justification = (justification || '')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 255);

      if (!justification || justification.length < 15) {
        return {
          success: false,
          errorCode: 'INVALID_JUSTIFICATION',
          errorMessage: 'Justificativa deve ter pelo menos 15 caracteres (sem contar espaços nas extremidades)',
        };
      }

      if (!invoice.accessKey || !invoice.protocolNumber) {
        return {
          success: false,
          errorCode: 'NO_ACCESS_KEY',
          errorMessage: 'Chave de acesso ou protocolo não encontrados',
        };
      }

      const environment = (invoice.environment || 'producao') as 'homologacao' | 'producao';
      const ambiente = SEFAZ_AMBIENTE[environment];
      const issuerCnpj = onlyDigits(invoice.issuerCnpj || '');

      const certId =
        invoice.certificateId ||
        (await findCertificateForCnpj(issuerCnpj));

      if (!certId) {
        return { success: false, errorCode: 'NO_CERTIFICATE', errorMessage: 'Certificado digital não encontrado' };
      }

      const certData = await loadCertFromStorage(certId);
      if (!certData) {
        return { success: false, errorCode: 'CERT_LOAD_ERROR', errorMessage: 'Erro ao carregar certificado digital' };
      }

      const invoiceModelo = (invoice as any).invoiceModel || '55';
      const configuracoes = {
        empresa: {
          pem: certData.pem,
          key: certData.key,
          password: certData.password,
        },
        geral: {
          versao: '4.00',
          ambiente,
          modelo: invoiceModelo,
        },
      };

      await storage.createFiscalInvoiceEvent({
        invoiceId,
        eventType: 'cancelamento',
        status: 'processing',
        description: `Cancelamento solicitado: ${justification}`,
        createdBy: invoice.createdBy || undefined,
      });

      console.log(`[SEFAZ] Cancelando NF-e ${invoice.accessKey}...`);

      const result = await cancelar({
        chNFe: invoice.accessKey,
        configuracoes: configuracoes as any,
        nProt: invoice.protocolNumber,
        xJust: justification,
      });

      if (result.success) {
        const protocolNumber = result.nfeProc?.infEvento?.nProt || result.nProt || '';

        await storage.updateFiscalInvoice(invoiceId, {
          status: 'cancelled',
          // INSTANTE -> UTC real (era nowBrazil(), 3h deslocado). Ver shared/tempo.ts.
          cancellationDate: agora(),
        });

        await storage.createFiscalInvoiceEvent({
          invoiceId,
          eventType: 'cancelamento',
          status: 'success',
          protocolNumber: String(protocolNumber),
          description: `NF-e cancelada pela SEFAZ: ${justification}`,
          xmlResponse: result.xml_recebido,
          createdBy: invoice.createdBy || undefined,
        });

        return {
          success: true,
          protocolNumber: String(protocolNumber),
          xmlRequest: result.xml_enviado,
          xmlResponse: result.xml_recebido,
        };
      } else {
        const errorMsg = result.mensagem || 'Cancelamento rejeitado pela SEFAZ';

        await storage.createFiscalInvoiceEvent({
          invoiceId,
          eventType: 'cancelamento',
          status: 'error',
          errorMessage: errorMsg,
          description: `Cancelamento rejeitado: ${errorMsg}`,
          xmlResponse: result.xml_recebido,
          createdBy: invoice.createdBy || undefined,
        });

        return {
          success: false,
          errorCode: 'CANCEL_REJECTED',
          errorMessage: errorMsg,
          xmlRequest: result.xml_enviado,
          xmlResponse: result.xml_recebido,
        };
      }
    } catch (error: any) {
      console.error('[SEFAZ] Erro ao cancelar NF-e:', error);
      return { success: false, errorCode: 'INTERNAL_ERROR', errorMessage: error.message };
    }
  }

  /**
   * Consulta a situação atual de uma NF-e/NFC-e na SEFAZ via webservice
   * NfeConsultaProtocolo4. Usa mTLS com o certificado digital encontrado para
   * o emissor (ou um fallback ativo) — qualquer e-CNPJ ativo pode consultar
   * qualquer chave de acesso, pois o certificado serve apenas como
   * autenticação no webservice, não como autorização sobre a NF.
   *
   * Mapeia o cStat retornado para a flag `isCancelled` do chamador:
   *   100/150        → autorizada
   *   101/135/151/155 → cancelada
   *   102            → inutilizada
   *   110            → denegada
   *   217            → não consta
   *   demais         → mantém como pendente/erro
   */
  async consultNfe(
    accessKey: string,
    opts?: { certificateId?: string; environment?: 'homologacao' | 'producao' },
  ): Promise<StatusResult & { cStat?: string; xMotivo?: string; stub?: boolean; verifierVersion?: string }> {
    if (!accessKey || accessKey.length !== 44 || !/^\d{44}$/.test(accessKey)) {
      return { success: false, errorCode: 'INVALID_KEY', errorMessage: 'Chave de acesso inválida (deve ter 44 dígitos)' };
    }

    // Sanity-check do DV (último dígito) para evitar bater no webservice com
    // chaves obviamente malformadas (ex.: códigos de barras de boleto que foram
    // capturados por engano pelo extrator de PDF).
    const expectedDv = computeNFeCheckDigit(accessKey.substring(0, 43));
    if (expectedDv !== accessKey.substring(43, 44)) {
      return { success: false, errorCode: 'INVALID_DV', errorMessage: 'Dígito verificador inválido — chave provavelmente não é uma chave de NF-e/NFC-e' };
    }

    try {
      const cUF = accessKey.substring(0, 2);
      const issuerCnpj = accessKey.substring(6, 20);
      const modelo = accessKey.substring(20, 22);
      const uf = CUF_TO_UF[cUF];
      if (!uf) {
        return { success: false, errorCode: 'INVALID_UF', errorMessage: `cUF ${cUF} não reconhecido` };
      }

      const environment = opts?.environment || 'producao';
      const ambiente = SEFAZ_AMBIENTE[environment];

      // Resolve certificate: prefer the explicit one, then issuer CNPJ, then any active
      let certId = opts?.certificateId || (await findCertificateForCnpj(issuerCnpj));
      if (!certId) {
        // fallback: pega o primeiro certificado ativo válido
        const certs = await storage.getDigitalCertificates();
        const fallback = certs.find(
          (c) => c.isActive && (!c.validUntil || new Date(c.validUntil) >= new Date()),
        );
        certId = fallback?.id || null;
      }
      if (!certId) {
        return { success: false, errorCode: 'NO_CERTIFICATE', errorMessage: 'Nenhum certificado digital ativo disponível para consulta SEFAZ' };
      }

      const certData = await loadCertFromStorage(certId);
      if (!certData) {
        return { success: false, errorCode: 'CERT_LOAD_ERROR', errorMessage: 'Falha ao carregar certificado digital do storage' };
      }

      const wsUrl = pickConsultaProtocoloUrl(uf, environment, modelo);
      if (!wsUrl) {
        return { success: false, errorCode: 'WS_URL_NOT_MAPPED', errorMessage: `URL de consulta não configurada para UF ${uf} (ambiente ${environment})` };
      }

      const consultaXml =
        `<consSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
          `<tpAmb>${ambiente}</tpAmb>` +
          `<xServ>CONSULTAR</xServ>` +
          `<chNFe>${accessKey}</chNFe>` +
        `</consSitNFe>`;

      const soapEnvelope =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
          `<soap12:Body>` +
            `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4">${consultaXml}</nfeDadosMsg>` +
          `</soap12:Body>` +
        `</soap12:Envelope>`;

      const responseXml = await postSoap(wsUrl, soapEnvelope, certData.pem, certData.key);

      // O outer cStat de retConsSitNFe normalmente é o status agregado da NF-e:
      //   100 = Autorizado o uso da NF-e
      //   101 = Cancelamento homologado (cancelamento "antigo", via cancNFe)
      //   etc.
      // Porém, desde 2012 o cancelamento é feito via Evento (tpEvento=110111).
      // Nesse fluxo a SEFAZ MANTÉM o status da NF como 100 e a evidência do
      // cancelamento fica no bloco <procEventoNFe>/<retEvento>/<infEvento>.
      // Precisamos inspecionar esses eventos para detectar cancelamentos modernos.
      const outerCStat = extractTag(responseXml, 'cStat');
      const outerXMotivo = extractTag(responseXml, 'xMotivo') || '';

      if (!outerCStat) {
        return {
          success: false,
          errorCode: 'NO_CSTAT',
          errorMessage: 'Resposta da SEFAZ sem cStat',
          description: responseXml.substring(0, 400),
        };
      }

      // Se o status já indica cancelamento/inutilização/denegação direto, retorna.
      const TERMINAL_CSTATS = new Set(['101', '102', '110', '151', '155', '217', '218', '301', '302']);
      if (TERMINAL_CSTATS.has(outerCStat)) {
        return {
          success: true,
          status: outerCStat,
          cStat: outerCStat,
          xMotivo: outerXMotivo,
          description: outerXMotivo || `cStat ${outerCStat}`,
          verifierVersion: SEFAZ_VERIFIER_VERSION,
        };
      }

      // Procura eventos: cancelamento (110111), cancelamento por substituição (110112),
      // carta de correção (110110). Para cancelamento, cStat 135 ou 155 (extemporâneo)
      // significa cancelamento autorizado.
      const cancellationEvent = findCancellationEvent(responseXml);
      if (cancellationEvent) {
        return {
          success: true,
          status: cancellationEvent.cStat, // 135 / 155 → mapeados como cancelada
          cStat: cancellationEvent.cStat,
          xMotivo: cancellationEvent.xMotivo || 'Cancelamento de NF-e por evento homologado',
          description: cancellationEvent.xMotivo || 'Cancelamento por evento',
          verifierVersion: SEFAZ_VERIFIER_VERSION,
        };
      }

      return {
        success: true,
        status: outerCStat,
        cStat: outerCStat,
        xMotivo: outerXMotivo,
        description: outerXMotivo || `cStat ${outerCStat}`,
        verifierVersion: SEFAZ_VERIFIER_VERSION,
      };
    } catch (err: any) {
      console.error('[SEFAZ] consultNfe erro:', err?.message || err);
      return {
        success: false,
        errorCode: 'CONSULT_ERROR',
        errorMessage: err?.message || 'Erro ao consultar NF na SEFAZ',
      };
    }
  }
}

// ─── cUF → UF ─────────────────────────────────────────────────────────────────
const CUF_TO_UF: Record<string, string> = Object.fromEntries(
  Object.entries(UF_CODES).map(([uf, cuf]) => [cuf, uf]),
);

// ─── NfeConsultaProtocolo4 endpoints ──────────────────────────────────────────
// Fontes: portal nacional NF-e (https://www.nfe.fazenda.gov.br/portal/webServices.aspx)
// Estados não listados caem no SVRS (Sefaz Virtual RS) que serve como autorizador.
const SVRS = {
  producao: 'https://nfe.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
  homologacao: 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
};
const SVAN = {
  producao: 'https://www.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
  homologacao: 'https://hom.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
};

const CONSULTA_PROTOCOLO_NFE_URL: Record<string, { producao: string; homologacao: string }> = {
  GO: {
    producao: 'https://nfe.sefaz.go.gov.br/nfe/services/NFeConsultaProtocolo4',
    homologacao: 'https://homolog.sefaz.go.gov.br/nfe/services/NFeConsultaProtocolo4',
  },
  MG: {
    producao: 'https://nfe.fazenda.mg.gov.br/nfe2/services/NFeConsultaProtocolo4',
    homologacao: 'https://hnfe.fazenda.mg.gov.br/nfe2/services/NFeConsultaProtocolo4',
  },
  MS: {
    producao: 'https://nfe.fazenda.ms.gov.br/producao/services2/NFeConsultaProtocolo4',
    homologacao: 'https://hom.nfe.fazenda.ms.gov.br/homologacao/services2/NFeConsultaProtocolo4',
  },
  MT: {
    producao: 'https://nfe.sefaz.mt.gov.br/nfews/v2/services/NfeConsulta4',
    homologacao: 'https://homologacao.sefaz.mt.gov.br/nfews/v2/services/NfeConsulta4',
  },
  PR: {
    producao: 'https://nfe.sefa.pr.gov.br/nfe/NFeConsultaProtocolo4',
    homologacao: 'https://homologacao.nfe.sefa.pr.gov.br/nfe/NFeConsultaProtocolo4',
  },
  RS: {
    producao: 'https://nfe.sefazrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
    homologacao: 'https://nfe-homologacao.sefazrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
  },
  SP: {
    producao: 'https://nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx',
    homologacao: 'https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx',
  },
  BA: {
    producao: 'https://nfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
    homologacao: 'https://hnfe.sefaz.ba.gov.br/webservices/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx',
  },
  CE: {
    producao: 'https://nfe.sefaz.ce.gov.br/nfe4/services/NFeConsultaProtocolo4',
    homologacao: 'https://nfeh.sefaz.ce.gov.br/nfe4/services/NFeConsultaProtocolo4',
  },
  AM: {
    producao: 'https://nfe.sefaz.am.gov.br/services2/services/NfeConsulta4',
    homologacao: 'https://homnfe.sefaz.am.gov.br/services2/services/NfeConsulta4',
  },
  PE: {
    producao: 'https://nfe.sefaz.pe.gov.br/nfe-service/services/NFeConsultaProtocolo4',
    homologacao: 'https://nfehomolog.sefaz.pe.gov.br/nfe-service/services/NFeConsultaProtocolo4',
  },
  MA: { producao: SVAN.producao, homologacao: SVAN.homologacao },
};

// NFC-e (modelo 65) consulta — todos atendidos via webservice próprio da UF, e
// SVRS para os que não emitem NFC-e localmente. Para consulta o caminho é, via
// de regra, o mesmo NfeConsultaProtocolo4. Mantemos o mesmo mapa.
function pickConsultaProtocoloUrl(
  uf: string,
  environment: 'homologacao' | 'producao',
  _modelo: string,
): string | null {
  const direct = CONSULTA_PROTOCOLO_NFE_URL[uf];
  if (direct) return direct[environment];
  // Fallback: SVRS atende AC, AL, AP, DF, ES, PA, PB, PI, RJ, RN, RO, RR, SC, SE, TO
  return SVRS[environment];
}

// ─── HTTPS POST com mTLS ──────────────────────────────────────────────────────
// Tenta primeiro com verificação TLS estrita; se houver erro de certificado
// (alguns servidores SEFAZ enviam cadeia incompleta de intermediários ICP-Brasil),
// faz uma segunda tentativa permissiva e loga o downgrade para auditoria.
function postSoapOnce(
  url: string,
  body: string,
  certPem: string,
  keyPem: string,
  rejectUnauthorized: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        method: 'POST',
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        headers: {
          'Content-Type': 'application/soap+xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          // SOAPAction vazio é aceito pelos webservices SOAP 1.2 da SEFAZ
          SOAPAction: '""',
        },
        cert: certPem,
        key: keyPem,
        rejectUnauthorized,
        timeout: 25000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(text);
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${text.substring(0, 300)}`));
          }
        });
      },
    );
    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy(new Error('Timeout consultando SEFAZ'));
    });
    req.write(body);
    req.end();
  });
}

const TLS_DOWNGRADE_HOSTS = new Set<string>();
async function postSoap(url: string, body: string, certPem: string, keyPem: string): Promise<string> {
  const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
  const allowDowngrade = TLS_DOWNGRADE_HOSTS.has(host);
  try {
    return await postSoapOnce(url, body, certPem, keyPem, !allowDowngrade);
  } catch (err: any) {
    const msg = err?.message || '';
    const tlsError =
      err?.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      err?.code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
      err?.code === 'CERT_HAS_EXPIRED' ||
      err?.code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      err?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      /unable to (verify|get).*cert|self.?signed/i.test(msg);
    if (tlsError && !allowDowngrade) {
      console.warn(`[SEFAZ] TLS strict falhou em ${host} (${err?.code || msg}); reusando handshake permissivo.`);
      TLS_DOWNGRADE_HOSTS.add(host);
      return postSoapOnce(url, body, certPem, keyPem, false);
    }
    throw err;
  }
}

// Extrai a primeira ocorrência de uma tag XML (sem namespaces) — bom o suficiente
// para os campos cStat / xMotivo da resposta NfeConsultaProtocolo.
function extractTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tag}[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9]+:)?${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : null;
}

// Encontra eventos de cancelamento (tpEvento=110111 ou 110112) homologados
// no payload de retConsSitNFe. Retorna o cStat/xMotivo do evento que indique
// cancelamento (135, 155 ou 101).
//
// IMPORTANTE: o critério é a combinação <procEventoNFe> + tpEvento de cancelamento
// + cStat homologado. Sem um tpEvento explícito de cancelamento NÃO marca como
// cancelada — assim evitamos falso-positivo em payloads com eventos genéricos
// (carta de correção, manifestação do destinatário, etc.) que também usam cStat 135.
function findCancellationEvent(xml: string): { cStat: string; xMotivo: string } | null {
  const CANCEL_TPEVENTO = new Set(['110111', '110112']);
  const CANCEL_CSTAT = new Set(['101', '135', '155']);

  // Itera por cada bloco <procEventoNFe> (cada cancelamento/CC-e fica em um bloco próprio).
  // Para cada um, exige: tpEvento de cancelamento (vindo do <evento>/<infEvento>)
  // E cStat homologado (vindo do <retEvento>/<infEvento>).
  const procRegex = /<(?:[a-zA-Z0-9]+:)?procEventoNFe\b[\s\S]*?<\/(?:[a-zA-Z0-9]+:)?procEventoNFe>/gi;
  const procs = xml.match(procRegex) || [];
  for (const block of procs) {
    const tpEvento = extractTag(block, 'tpEvento');
    if (!tpEvento || !CANCEL_TPEVENTO.has(tpEvento)) continue;

    // Procura especificamente o cStat dentro de <retEvento> (resposta da SEFAZ ao evento).
    const retEventoMatch = block.match(/<(?:[a-zA-Z0-9]+:)?retEvento\b[\s\S]*?<\/(?:[a-zA-Z0-9]+:)?retEvento>/i);
    const retBlock = retEventoMatch?.[0] || block;
    const cStat = extractTag(retBlock, 'cStat');
    if (!cStat || !CANCEL_CSTAT.has(cStat)) continue;
    const xMotivo = extractTag(retBlock, 'xMotivo') || '';
    return { cStat, xMotivo };
  }
  return null;
}

// ─── Distribuição de DF-e (SEFAZ Ambiente Nacional) ──────────────────────────
// Web Service nacional que entrega os documentos fiscais (NF-e) emitidos CONTRA
// um CNPJ. Sem manifestação, retorna apenas o RESUMO (resNFe) de cada nota.
const DFE_DISTRIBUICAO_URL: Record<string, string> = {
  '1': 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  '2': 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
};

export interface DfeDocSummary {
  nsu: string;
  schema: string;
  type: 'resumo' | 'nota' | 'evento' | 'desconhecido';
  accessKey: string | null;
  supplierName: string | null;
  supplierDocument: string | null;
  supplierIe: string | null;
  totalValue: string | null;
  issueDate: Date | null;
  invoiceNumber: string | null;
  series: string | null;
  cSitNFe: string | null;
  isCancellation: boolean;
}

export interface DfeFetchResult {
  ok: boolean;
  cStat: string | null;
  xMotivo: string | null;
  ultNSU: string;
  maxNSU: string;
  docs: DfeDocSummary[];
  error?: string;
}

// Deriva número e série da NF-e a partir da chave de acesso (44 dígitos).
function invoiceNumberFromKey(chNFe: string): { invoiceNumber: string | null; series: string | null } {
  const k = onlyDigits(chNFe || '');
  if (k.length !== 44) return { invoiceNumber: null, series: null };
  return {
    series: String(parseInt(k.substring(22, 25), 10)),
    invoiceNumber: String(parseInt(k.substring(25, 34), 10)),
  };
}

function parseDfeDoc(nsu: string, schema: string, xml: string): DfeDocSummary {
  const base: DfeDocSummary = {
    nsu, schema, type: 'desconhecido',
    accessKey: null, supplierName: null, supplierDocument: null, supplierIe: null,
    totalValue: null, issueDate: null, invoiceNumber: null, series: null, cSitNFe: null,
    isCancellation: false,
  };
  const sch = (schema || '').toLowerCase();

  const isEvent = sch.startsWith('resevento') || sch.startsWith('procevento') || xml.includes('<procEventoNFe') || xml.includes('<resEvento');
  if (isEvent) {
    const chNFe = extractTag(xml, 'chNFe');
    const tpEvento = extractTag(xml, 'tpEvento');
    // 110111 = Cancelamento; 110112 = Cancelamento extemporâneo (por substituição)
    return {
      ...base,
      type: 'evento',
      accessKey: chNFe ? onlyDigits(chNFe) : null,
      isCancellation: tpEvento === '110111' || tpEvento === '110112',
    };
  }

  // Resumo da NF-e (resNFe) ou NF-e completa (procNFe/nfeProc)
  const isFull = sch.startsWith('procnfe') || xml.includes('<nfeProc') || xml.includes('<infNFe');
  let accessKey = (() => {
    const ch = extractTag(xml, 'chNFe');
    if (ch && onlyDigits(ch).length === 44) return onlyDigits(ch);
    const idMatch = xml.match(/Id="NFe(\d{44})"/);
    return idMatch ? idMatch[1] : null;
  })();

  const supplierDocument = extractTag(xml, 'CNPJ') || extractTag(xml, 'CPF');
  const { invoiceNumber, series } = accessKey ? invoiceNumberFromKey(accessKey) : { invoiceNumber: null, series: null };
  const dEmi = extractTag(xml, 'dhEmi') || extractTag(xml, 'dEmi');
  let issueDate: Date | null = null;
  if (dEmi) {
    const d = new Date(dEmi);
    if (!isNaN(d.getTime())) issueDate = d;
  }

  return {
    ...base,
    type: isFull ? 'nota' : 'resumo',
    accessKey,
    supplierName: extractTag(xml, 'xNome') || null,
    supplierDocument: supplierDocument ? onlyDigits(supplierDocument) : null,
    supplierIe: extractTag(xml, 'IE') || null,
    totalValue: extractTag(xml, 'vNF') || null,
    issueDate,
    invoiceNumber,
    series,
    cSitNFe: extractTag(xml, 'cSitNFe') || null,
  };
}

// Consulta o WS de Distribuição de DF-e para um CNPJ a partir do último NSU lido.
export async function fetchDistribuicaoDFe(params: {
  cnpj: string;
  uf: string;
  ultNSU?: string;
  ambiente?: 'producao' | 'homologacao';
}): Promise<DfeFetchResult> {
  const cnpj = onlyDigits(params.cnpj);
  const ambiente = params.ambiente === 'homologacao' ? '2' : '1';
  const ultNSU = (params.ultNSU || '0').replace(/\D/g, '').padStart(15, '0');
  const cUF = UF_CODES[(params.uf || 'GO').toUpperCase()] || '52';
  const empty: DfeFetchResult = { ok: false, cStat: null, xMotivo: null, ultNSU, maxNSU: ultNSU, docs: [] };

  const certId = await findCertificateForCnpj(cnpj);
  if (!certId) {
    return { ...empty, error: `Nenhum certificado digital A1 válido encontrado para o CNPJ ${cnpj}.` };
  }
  const certData = await loadCertFromStorage(certId);
  if (!certData) {
    return { ...empty, error: `Falha ao carregar o certificado do CNPJ ${cnpj}.` };
  }

  const distDFeInt =
    `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">` +
    `<tpAmb>${ambiente}</tpAmb>` +
    `<cUFAutor>${cUF}</cUFAutor>` +
    `<CNPJ>${cnpj}</CNPJ>` +
    `<distNSU><ultNSU>${ultNSU}</ultNSU></distNSU>` +
    `</distDFeInt>`;

  const envelope =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body>` +
    `<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">` +
    `<nfeDadosMsg>${distDFeInt}</nfeDadosMsg>` +
    `</nfeDistDFeInteresse>` +
    `</soap12:Body></soap12:Envelope>`;

  let responseXml: string;
  try {
    responseXml = await postSoap(DFE_DISTRIBUICAO_URL[ambiente], envelope, certData.pem, certData.key);
  } catch (err: any) {
    return { ...empty, error: `Erro na comunicação com a SEFAZ: ${err.message}` };
  }

  const cStat = extractTag(responseXml, 'cStat');
  const xMotivo = extractTag(responseXml, 'xMotivo');
  const newUlt = (extractTag(responseXml, 'ultNSU') || ultNSU).replace(/\D/g, '').padStart(15, '0');
  const maxNSU = (extractTag(responseXml, 'maxNSU') || newUlt).replace(/\D/g, '').padStart(15, '0');

  const docs: DfeDocSummary[] = [];
  const docZipRe = /<docZip([^>]*)>([\s\S]*?)<\/docZip>/gi;
  let m: RegExpExecArray | null;
  while ((m = docZipRe.exec(responseXml)) !== null) {
    const attrs = m[1] || '';
    const b64 = (m[2] || '').trim();
    const nsuMatch = attrs.match(/NSU="(\d+)"/i);
    const schemaMatch = attrs.match(/schema="([^"]+)"/i);
    try {
      const xml = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
      docs.push(parseDfeDoc(nsuMatch ? nsuMatch[1] : '', schemaMatch ? schemaMatch[1] : '', xml));
    } catch (e: any) {
      console.error('[DFE] Falha ao descompactar docZip NSU', nsuMatch?.[1], e.message);
    }
  }

  return {
    ok: cStat === '138' || cStat === '137',
    cStat, xMotivo,
    ultNSU: newUlt,
    maxNSU,
    docs,
  };
}

export interface NFeByChaveResult {
  ok: boolean;
  cStat: string | null;
  xMotivo: string | null;
  fullXml: string | null;
  summary: DfeDocSummary | null;
  error?: string;
}

// Consulta uma NF-e específica no WS de Distribuição de DF-e pela chave de acesso
// (consChNFe). Retorna o XML completo (procNFe) quando o CNPJ informado é
// participante da nota (tipicamente o destinatário). Não emite manifestação.
export async function fetchNFeByChave(params: {
  chave: string;
  uf: string;
  cnpj: string;
  ambiente?: 'producao' | 'homologacao';
}): Promise<NFeByChaveResult> {
  const chave = onlyDigits(params.chave);
  const cnpj = onlyDigits(params.cnpj);
  const ambiente = params.ambiente === 'homologacao' ? '2' : '1';
  const cUF = UF_CODES[(params.uf || 'GO').toUpperCase()] || '52';
  const empty: NFeByChaveResult = { ok: false, cStat: null, xMotivo: null, fullXml: null, summary: null };

  if (chave.length !== 44) return { ...empty, error: 'Chave de acesso inválida (precisa ter 44 dígitos).' };

  const certId = await findCertificateForCnpj(cnpj);
  if (!certId) return { ...empty, error: `Nenhum certificado digital A1 válido encontrado para o CNPJ ${cnpj}.` };
  const certData = await loadCertFromStorage(certId);
  if (!certData) return { ...empty, error: `Falha ao carregar o certificado do CNPJ ${cnpj}.` };

  const distDFeInt =
    `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">` +
    `<tpAmb>${ambiente}</tpAmb>` +
    `<cUFAutor>${cUF}</cUFAutor>` +
    `<CNPJ>${cnpj}</CNPJ>` +
    `<consChNFe><chNFe>${chave}</chNFe></consChNFe>` +
    `</distDFeInt>`;

  const envelope =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body>` +
    `<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">` +
    `<nfeDadosMsg>${distDFeInt}</nfeDadosMsg>` +
    `</nfeDistDFeInteresse>` +
    `</soap12:Body></soap12:Envelope>`;

  let responseXml: string;
  try {
    responseXml = await postSoap(DFE_DISTRIBUICAO_URL[ambiente], envelope, certData.pem, certData.key);
  } catch (err: any) {
    return { ...empty, error: `Erro na comunicação com a SEFAZ: ${err.message}` };
  }

  const cStat = extractTag(responseXml, 'cStat');
  const xMotivo = extractTag(responseXml, 'xMotivo');

  let fullXml: string | null = null;
  let summary: DfeDocSummary | null = null;
  const docZipRe = /<docZip([^>]*)>([\s\S]*?)<\/docZip>/gi;
  let m: RegExpExecArray | null;
  while ((m = docZipRe.exec(responseXml)) !== null) {
    const attrs = m[1] || '';
    const b64 = (m[2] || '').trim();
    const nsuMatch = attrs.match(/NSU="(\d+)"/i);
    const schemaMatch = attrs.match(/schema="([^"]+)"/i);
    try {
      const xml = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
      const doc = parseDfeDoc(nsuMatch ? nsuMatch[1] : '', schemaMatch ? schemaMatch[1] : '', xml);
      if (doc.type === 'nota' || xml.includes('<infNFe')) {
        fullXml = xml;
        summary = doc;
      } else if (!summary) {
        summary = doc;
      }
    } catch (e: any) {
      console.error('[DFE][consChNFe] Falha ao descompactar docZip', e.message);
    }
  }

  return { ok: cStat === '138', cStat, xMotivo, fullXml, summary };
}

// ─── Manifestação do Destinatário — Ciência da Operação (tpEvento 210210) ────
// Enviada ao Ambiente Nacional (cOrgao 91). É o que faz a SEFAZ liberar o XML
// completo (procNFe) da NF-e de ENTRADA para o destinatário baixar. Reaproveita
// o assinador do node-nfe-nfce (xml-crypto) e o mesmo mTLS do postSoap.
const RECEP_EVENTO_AN_URL: Record<'producao' | 'homologacao', string> = {
  producao: 'https://www1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
};

function brasiliaIsoNow(): string {
  // Hora oficial do Brasil com offset, para dhEvento da Manifestacao do Destinatario.
  // Unificado em shared/tempo.ts — antes cada arquivo tinha a sua propria conta de -3h.
  return isoOffsetBR(agora());
}

export interface ManifestacaoResult {
  ok: boolean;
  cStat: string | null;
  xMotivo: string | null;
  error?: string;
}

export async function manifestarCiencia(params: {
  chave: string;
  cnpj: string;
  ambiente?: 'producao' | 'homologacao';
}): Promise<ManifestacaoResult> {
  const chave = onlyDigits(params.chave);
  const cnpj = onlyDigits(params.cnpj);
  const ambiente: 'producao' | 'homologacao' = params.ambiente === 'homologacao' ? 'homologacao' : 'producao';
  const tpAmb = ambiente === 'homologacao' ? '2' : '1';
  if (chave.length !== 44) return { ok: false, cStat: null, xMotivo: null, error: 'Chave de acesso inválida.' };

  const certId = await findCertificateForCnpj(cnpj);
  if (!certId) return { ok: false, cStat: null, xMotivo: null, error: `Nenhum certificado A1 para o CNPJ ${cnpj}.` };
  const certData = await loadCertFromStorage(certId);
  if (!certData) return { ok: false, cStat: null, xMotivo: null, error: 'Falha ao carregar o certificado.' };

  let signXmlX509: any;
  try {
    // 1.0.120 moveu o assinador de lib/domain/use-cases/signature para lib/infra/signature.
    // Os caminhos ficam em variaveis de proposito: com string literal o bundler tenta
    // resolver os dois no build e quebra no que nao existir na versao instalada.
    const signerPaths = [
      'node-nfe-nfce/lib/infra/signature/sign-xml-x509.js',
      'node-nfe-nfce/lib/domain/use-cases/signature/sign-xml-x509.js',
    ];
    let sx: any;
    for (const sp of signerPaths) {
      try { sx = await import(/* @vite-ignore */ sp); break; } catch { /* proxima */ }
    }
    if (!sx) throw new Error('modulo do assinador nao encontrado');
    signXmlX509 = sx.signXmlX509 || (sx.default && sx.default.signXmlX509);
    if (!signXmlX509) throw new Error('signXmlX509 indisponível');
  } catch (e: any) {
    return { ok: false, cStat: null, xMotivo: null, error: `Assinador indisponível: ${e.message}` };
  }

  const id = `ID210210${chave}01`;
  const evento =
    `<evento versao="1.00" xmlns="http://www.portalfiscal.inf.br/nfe">` +
    `<infEvento Id="${id}">` +
    `<cOrgao>91</cOrgao>` +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<CNPJ>${cnpj}</CNPJ>` +
    `<chNFe>${chave}</chNFe>` +
    `<dhEvento>${brasiliaIsoNow()}</dhEvento>` +
    `<tpEvento>210210</tpEvento>` +
    `<nSeqEvento>1</nSeqEvento>` +
    `<verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Ciencia da Operacao</descEvento></detEvento>` +
    `</infEvento></evento>`;

  let signedEvento: string;
  try {
    signedEvento = signXmlX509(evento, 'infEvento', certData);
  } catch (e: any) {
    return { ok: false, cStat: null, xMotivo: null, error: `Falha ao assinar o evento: ${e.message}` };
  }

  const lote = `<envEvento versao="1.00" xmlns="http://www.portalfiscal.inf.br/nfe"><idLote>1</idLote>${signedEvento}</envEvento>`;
  const envelope =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body>` +
    `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">${lote}</nfeDadosMsg>` +
    `</soap12:Body></soap12:Envelope>`;

  let responseXml: string;
  try {
    responseXml = await postSoap(RECEP_EVENTO_AN_URL[ambiente], envelope, certData.pem, certData.key);
  } catch (e: any) {
    return { ok: false, cStat: null, xMotivo: null, error: `Erro ao transmitir manifestação à SEFAZ: ${e.message}` };
  }

  // Prioriza o cStat DENTRO de retEvento (evento individual) sobre o cStat do lote.
  const retScope = (responseXml.match(/<retEvento[\s\S]*?<\/retEvento>/i) || [])[0] || responseXml;
  const cStat = ((retScope.match(/<cStat>(\d+)<\/cStat>/i) || [])[1]) || ((responseXml.match(/<cStat>(\d+)<\/cStat>/i) || [])[1]) || null;
  const xMotivo = ((retScope.match(/<xMotivo>([^<]*)<\/xMotivo>/i) || [])[1]) || ((responseXml.match(/<xMotivo>([^<]*)<\/xMotivo>/i) || [])[1]) || null;
  // 135 = registrado e vinculado; 136 = registrado (não vinculado); 573 = duplicidade (já manifestado)
  const ok = ['135', '136', '573'].includes(String(cStat || ''));
  return { ok, cStat: cStat ? String(cStat) : null, xMotivo: xMotivo || null };
}

// ─── Inutilização de numeração (NFeInutilizacao4) ────────────────────────────
// Ajuste SINIEF 07/05, cláusula 14ª: número NÃO usado (nem autorizado, cancelado
// ou denegado) deve ser inutilizado até o 10º dia do mês seguinte à quebra.
// O use-case do node-nfe-nfce monta o <inutNFe>, assina <infInut> com o A1 do CNPJ
// e escolhe o webservice pela UF + modelo (GO próprio; DF → SVRS; 65 → NFC-e).
// cStat 102 = inutilização homologada. Qualquer outro cStat = rejeitado (a SEFAZ
// recusa a faixa INTEIRA se um único número já tiver sido usado ou inutilizado).
export interface InutilizacaoResult {
  ok: boolean;
  cStat: string | null;
  xMotivo: string | null;
  protocolo: string | null;
  dhRecbto: string | null;
  xmlEnviado?: string;
  xmlRecebido?: string;
  xmlCompleto?: string;
  error?: string;
}

export async function inutilizarNumeracao(params: {
  cnpj: string;
  uf: string;
  modelo: '55' | '65';
  serie: number;
  ano: number;
  numeroInicial: number;
  numeroFinal: number;
  justificativa: string;
  ambiente: 'producao' | 'homologacao';
}): Promise<InutilizacaoResult> {
  const vazio = { ok: false, cStat: null, xMotivo: null, protocolo: null, dhRecbto: null };
  if (!inutilizarLib) return { ...vazio, error: 'node-nfe-nfce sem o use-case inutilizar nesta versão.' };
  const cnpj = onlyDigits(params.cnpj);
  const uf = String(params.uf || '').toUpperCase();
  const cUf = UF_CODES[uf];
  if (!cUf) return { ...vazio, error: `UF inválida: ${params.uf}` };
  if (cnpj.length !== 14) return { ...vazio, error: 'CNPJ inválido.' };
  const ini = Math.trunc(Number(params.numeroInicial));
  const fim = Math.trunc(Number(params.numeroFinal));
  if (!(ini >= 1 && fim >= ini && fim <= 999999999)) return { ...vazio, error: 'Faixa inválida.' };
  const anoAtual = componentesBR(agora()).ano;
  const ano = Math.trunc(Number(params.ano));
  if (!(ano >= 2006 && ano <= anoAtual)) return { ...vazio, error: `Ano deve estar entre 2006 e ${anoAtual}.` };
  // Mesmo saneamento do cancelamento: TJust = 15..255, sem branco nas pontas, sem acento.
  const xJust = String(params.justificativa || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 255);
  if (xJust.length < 15) return { ...vazio, error: 'Justificativa deve ter pelo menos 15 caracteres.' };

  const certId = await findCertificateForCnpj(cnpj);
  if (!certId) return { ...vazio, error: `Nenhum certificado A1 válido para o CNPJ ${cnpj}.` };
  const certData = await loadCertFromStorage(certId);
  if (!certData) return { ...vazio, error: 'Falha ao carregar o certificado digital.' };

  const configuracao = {
    empresa: { pem: certData.pem, key: certData.key, password: certData.password },
    geral: { versao: '4.00', ambiente: SEFAZ_AMBIENTE[params.ambiente] || '1', modelo: params.modelo },
  };
  try {
    const r: any = await inutilizarLib({
      configuracao,
      dados: {
        ano, modelo: params.modelo, serie: Number(params.serie), cUf, cnpj,
        numeroInicial: ini, numeroFinal: fim, xJustificativa: xJust,
      },
    });
    const inf = r?.procInutNFe?.retInutNFe?.infInut || {};
    return {
      ok: !!r?.success,
      cStat: inf.cStat ? String(inf.cStat) : null,
      xMotivo: inf.xMotivo || r?.mensagem || null,
      protocolo: inf.nProt ? String(inf.nProt) : null,
      dhRecbto: inf.dhRecbto ? String(inf.dhRecbto) : null,
      xmlEnviado: r?.xml_enviado, xmlRecebido: r?.xml_recebido, xmlCompleto: r?.xml_completo,
    };
  } catch (e: any) {
    return { ...vazio, error: `Erro ao transmitir à SEFAZ: ${e?.message || e}` };
  }
}


export const sefazService = new SefazService();
