import jsPDF from 'jspdf';
import { hojeBR } from '@shared/tempo';
import autoTable from 'jspdf-autotable';
import { renderDanfeToDoc, type DanfeInvoice } from './danfe-generator';
import { prepararMapaDoDia, desenharMapaDoDia, CORES_ROTAS, type RotaMapa, type MapaBase } from './mapa-rotas-pdf';

export interface CobrancaData {
  itemId: string;
  customerName?: string;
  sellerName?: string;
  invoiceNumber?: string;
  saleValue?: string | number;
  products?: any;
  observation?: string | null;
  boleto?: any | null;
  pix?: any | null;
  danfe?: DanfeInvoice | null;
  // ▼ Dados da ROTA — preenchidos quando a impressão sai da roteirização.
  // Aparecem numa faixa logo ACIMA do rodapé da folha de pedido.
  driverName?: string | null;
  vehicleType?: string | null;
  stopOrder?: number | null;   // nº da ordem desta entrega dentro da rota
  stopCount?: number | null;   // total de paradas da rota (ex.: "3 de 14")
  routeDate?: string | null;   // YYYY-MM-DD
  // ▼ Horários de recebimento do cliente (cadastro) — usados no romaneio.
  deliveryTimeSlots?: any;
  deliverySaturdayTimeSlots?: any;
  /** horário preferencial do cliente (customers.entrega_horarios_pref) */
  horariosPref?: any;
  // ▼ Cadastro do cliente (customers) — folha de pedido. Sem NF-e é a única fonte
  // de CNPJ/endereço; com NF-e, a nota prevalece no endereço (é o que foi faturado).
  customerInfo?: CustomerInfo | null;
}

export interface CustomerInfo {
  document?: string | null;      // CNPJ ou CPF
  razaoSocial?: string | null;
  phone?: string | null;
  contact?: string | null;
  email?: string | null;
  address?: string | null;
  bairro?: string | null;
  city?: string | null;
  uf?: string | null;
  cep?: string | null;
}

function fmtDoc(v: any): string {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return String(v || '').trim();
}

function fmtFone(v: any): string {
  const raw = String(v || '').trim();
  let d = raw.replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return d.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
  if (d.length === 10) return d.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3');
  return raw;
}

const clean = (v: any) => { const t = String(v ?? '').trim(); return t && t !== '-' ? t : ''; };

/** Uma rota (motorista) pronta para impressão — usada na folha de rosto. */
export interface RotaImpressao {
  routeId?: string;
  driverName?: string | null;
  vehicleType?: string | null;
  licensePlate?: string | null;
  routeDate?: string | null;
  startAddress?: string | null;
  startLatitude?: number | string | null;
  startLongitude?: number | string | null;
  totalDistance?: number | string | null;
  totalDuration?: number | string | null;
  timeWindowStart?: string | null;
  timeWindowEnd?: string | null;
  stops: Array<{
    stopOrder?: number | null;
    billingId?: string | null;
    customerName?: string | null;
    customerAddress?: string | null;
    orderNumber?: string | null;
    invoiceNumber?: string | null;
    saleValue?: number | string | null;
    estimatedArrival?: string | null;
    distanceFromPrevious?: number | string | null;
    isPriority?: boolean | null;
    latitude?: number | string | null;
    longitude?: number | string | null;
    /** horário de recebimento do cliente no dia da rota ("8h às 12h + 14h às 16h") */
    janelaTexto?: string | null;
    /** chega depois do horário de recebimento */
    foraDaJanela?: boolean | null;
    esperaMin?: number | null;
    estimatedServiceTime?: number | null;
    /** saída prevista do cliente (chegada + tempo de entrega) */
    estimatedDeparture?: string | null;
    customerId?: string | null;
    products?: any;
  }>;
}

const COMPANY = 'PURO INDUSTRIA E COMERCIO DE PRODUTOS NATURAIS LTDA';
const GREEN: [number, number, number] = [31, 111, 67];

const BRL = (v: any) => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: any) => (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (s: any) => { if (!s) return '-'; const d = new Date(s); return isNaN(d.getTime()) ? String(s) : d.toLocaleDateString('pt-BR'); };
const today = () => new Date().toLocaleDateString('pt-BR');

// Logo carregada uma vez (public/honest-logo.png) e cacheada.
let _logo: string | null | undefined;
async function loadLogo(): Promise<string | null> {
  if (_logo !== undefined) return _logo as string | null;
  try {
    const r = await fetch('/honest-logo.png');
    const blob = await r.blob();
    _logo = await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onloadend = () => res(fr.result as string); fr.onerror = rej; fr.readAsDataURL(blob); });
  } catch { _logo = null; }
  return _logo as string | null;
}
// Proporção real do honest-logo.png (619 x 490 px). Usada p/ desenhar o logo
// sem distorção: os parâmetros (w,h) viram uma CAIXA e o logo é ajustado dentro
// dela mantendo a razão largura/altura (contain, alinhado no topo-esquerda).
const LOGO_RATIO = 619 / 490;
function putLogo(doc: jsPDF, logo: string | null, x: number, y: number, w: number, h: number) {
  if (!logo) return;
  let dw = w, dh = w / LOGO_RATIO;
  if (dh > h) { dh = h; dw = h * LOGO_RATIO; }
  try { doc.addImage(logo, 'PNG', x, y, dw, dh); } catch (e) {}
}

// Interleaved 2 of 5 barcode (boleto, 44 digitos)
function drawI25(doc: jsPDF, raw: string, x: number, y: number, height: number) {
  let code = (raw || '').replace(/\D/g, '');
  if (code.length % 2 !== 0) code = '0' + code;
  const P: Record<string, number[]> = { '0':[0,0,1,1,0],'1':[1,0,0,0,1],'2':[0,1,0,0,1],'3':[1,1,0,0,0],'4':[0,0,1,0,1],'5':[1,0,1,0,0],'6':[0,1,1,0,0],'7':[0,0,0,1,1],'8':[1,0,0,1,0],'9':[0,1,0,1,0] };
  const n = 0.38, w = n * 3; let cx = x;
  doc.setFillColor(0, 0, 0);
  doc.rect(cx, y, n, height, 'F'); cx += n * 2; doc.rect(cx, y, n, height, 'F'); cx += n * 2;
  for (let i = 0; i < code.length; i += 2) {
    const a = P[code[i]] || P['0']; const b = P[code[i + 1]] || P['0'];
    for (let j = 0; j < 5; j++) {
      const bw = a[j] ? w : n; doc.rect(cx, y, bw, height, 'F'); cx += bw;
      cx += b[j] ? w : n;
    }
  }
  doc.rect(cx, y, w, height, 'F'); cx += w + n; doc.rect(cx, y, n, height, 'F');
}

function kv(doc: jsPDF, label: string, val: string, y: number) {
  doc.setFont('helvetica', 'bold'); doc.text(label, 12, y);
  doc.setFont('helvetica', 'normal'); doc.text(val || '-', 55, y);
}

// ── Cabecalho comum com logo ────────────────────────────────────────────────
function brandHeader(doc: jsPDF, logo: string | null, title: string) {
  putLogo(doc, logo, 12, 9, 32, 13);
  doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
  doc.text(COMPANY, 47, 11.5);
  doc.setTextColor(80); doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5);
  doc.text('AVENIDA T 63, nº 4446, QUADRA 03 LOTE 71 SALA 1 E GALPAO, ANHANGUERA', 47, 15);
  doc.text('Goiânia/GO · CEP 74.335-102 · CNPJ 28.295.493/0002-34', 47, 18);
  doc.text('Contato: (62) 3093-5050 · (62) 99327-5962 · (62) 99322-9699 · (62) 99578-2812', 47, 21);
  doc.setTextColor(0); doc.setFontSize(15); doc.setFont('helvetica', 'bold');
  doc.text(title, 198, 14, { align: 'right' });
  doc.setDrawColor(...GREEN); doc.setLineWidth(0.6); doc.line(12, 24, 198, 24); doc.setLineWidth(0.2); doc.setDrawColor(0);
}

function parseProducts(c: CobrancaData): any[] {
  try { return Array.isArray(c.products) ? c.products : (c.products ? JSON.parse(c.products) : []); } catch { return []; }
}

// ── PEDIDO ───────────────────────────────────────────────────────────────────
function renderPedido(doc: jsPDF, c: CobrancaData, logo: string | null) {
  brandHeader(doc, logo, 'PEDIDO');
  const d = c.danfe || ({} as any);
  const ci: CustomerInfo = c.customerInfo || {};
  // NF-e primeiro (endereço faturado); sem nota, cadastro do cliente.
  const cidade = clean(d.customerCity) || clean(ci.city) || '-';
  const bairro = clean(d.customerBairro) || clean(ci.bairro) || '-';
  const uf = clean(d.customerUf) || clean(ci.uf);

  // Destaque cidade/bairro no topo
  doc.setFillColor(...GREEN); doc.rect(12, 28, 186, 11, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('CIDADE', 15, 32.5); doc.text('BAIRRO', 108, 32.5);
  doc.setFontSize(12);
  doc.text(String(cidade + (uf ? ' - ' + uf : '')).slice(0, 42), 15, 37.5);
  doc.text(String(bairro).slice(0, 40), 108, 37.5);
  doc.setTextColor(0);

  // Dados do pedido
  let y = 47; doc.setFontSize(10);
  kv(doc, 'Cliente:', c.customerName || d.customerName || '-', y); y += 6.5;

  // ── Dados do cliente (cadastro / NF-e) ──
  const razao = clean(ci.razaoSocial) || clean(d.customerName);
  const docCli = fmtDoc(clean(d.customerCnpjCpf) || clean(ci.document));
  const fone = fmtFone(clean(ci.phone) || clean(d.customerPhone));
  const contato = clean(ci.contact);
  if (razao && razao.toUpperCase() !== String(c.customerName || '').trim().toUpperCase()) {
    kv(doc, 'Razão Social:', razao.slice(0, 70), y); y += 6.5;
  }
  kv(doc, 'CNPJ/CPF:', docCli || '-', y);
  doc.setFont('helvetica', 'bold'); doc.text('Telefone:', 130, y); doc.setFont('helvetica', 'normal'); doc.text(fone || '-', 150, y);
  y += 6.5;
  kv(doc, 'Contato:', (contato || '-').slice(0, 34), y);
  if (clean(ci.email)) { doc.setFont('helvetica', 'bold'); doc.text('E-mail:', 130, y); doc.setFont('helvetica', 'normal'); doc.text(String(ci.email).trim().slice(0, 30), 150, y); }
  y += 6.5;

  kv(doc, 'Vendedor:', c.sellerName || '-', y); y += 6.5;
  kv(doc, 'Nota Fiscal:', c.invoiceNumber || '-', y);
  doc.setFont('helvetica', 'bold'); doc.text('Data:', 130, y); doc.setFont('helvetica', 'normal'); doc.text(today(), 150, y);
  y += 8;

  // Tabela de itens
  const prods = parseProducts(c);
  let totQty = 0, totVal = 0;
  const body = prods.map((p: any, i: number) => {
    const name = p.name || p.productName || p.description || '-';
    const qty = Number(p.quantity ?? p.qty ?? 0);
    const unit = Number(p.unitPrice ?? p.price ?? p.valor_unitario ?? (p.total && qty ? Number(p.total) / qty : 0)) || 0;
    const tot = Number(p.total ?? p.totalPrice ?? p.value ?? (unit * qty)) || 0;
    totQty += qty; totVal += tot;
    return [String(i + 1), String(name).slice(0, 60), num(qty), BRL(unit), BRL(tot)];
  });

  autoTable(doc, {
    startY: y,
    head: [['#', 'Descrição do Produto', 'Qtd', 'Vlr Unit', 'Vlr Total']],
    body: body.length ? body : [['-', 'Sem itens', '', '', '']],
    foot: [['', 'TOTAL', num(totQty), '', BRL(totVal)]],
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 1.6 },
    headStyles: { fillColor: GREEN, textColor: 255, halign: 'center', fontStyle: 'bold' },
    footStyles: { fillColor: [235, 245, 238], textColor: 0, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 10 },
      1: { cellWidth: 96 },
      2: { halign: 'center', cellWidth: 22 },
      3: { halign: 'right', cellWidth: 28 },
      4: { halign: 'right', cellWidth: 30 },
    },
    margin: { left: 12, right: 12 },
  });

  const fy = (doc as any).lastAutoTable?.finalY || y + 20;
  doc.setFontSize(11); doc.setFont('helvetica', 'bold');
  doc.text('Valor Total do Pedido: ' + BRL(c.saleValue ?? totVal), 198, fy + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal');

  // ── Rodapé: ENDEREÇO COMPLETO DO CLIENTE + OBSERVAÇÃO DO PEDIDO ──────────────
  // Endereço vem da NF-e vinculada (logradouro/nº, bairro, cidade/UF, CEP);
  // a observação é o campo "Observações" do pedido (item.notes do pipeline).
  const cep = clean(d.customerCep) || clean(ci.cep);
  const fullAddr = [
    clean(d.customerAddress) || clean(ci.address),
    bairro !== '-' ? bairro : '',
    cidade !== '-' ? (cidade + (uf ? '/' + uf : '')) : '',
    cep ? 'CEP ' + cep : '',
  ].filter((p) => p && String(p).trim() && String(p).trim() !== '-').join(' · ');
  const obsText = (c.observation && String(c.observation).trim()) ? String(c.observation).trim() : 'Sem observação';

  const pageH = (doc as any).internal.pageSize.getHeight ? (doc as any).internal.pageSize.getHeight() : 297;
  const addrLines = doc.splitTextToSize(fullAddr || '-', 186);
  const obsLines = doc.splitTextToSize(obsText, 186);

  // ── Faixa da ENTREGA (motorista + ordem da parada) — fica ACIMA do rodapé ──
  // Só aparece quando a folha é impressa a partir de uma rota; na impressão
  // avulsa do Pipeline de Faturamento o bloco é omitido (layout inalterado).
  const temRota = !!(c.driverName || (c.stopOrder != null && c.stopOrder > 0));
  const rotaBlockH = temRota ? 15 : 0;

  const footerBlockH = rotaBlockH + 10 + addrLines.length * 4 + obsLines.length * 4;
  let footY = Math.max(fy + 18, pageH - 12 - footerBlockH);

  if (temRota) {
    const bh = 12;
    doc.setFillColor(235, 245, 238); doc.rect(12, footY, 186, bh, 'F');
    doc.setDrawColor(...GREEN); doc.setLineWidth(0.4); doc.rect(12, footY, 186, bh);
    doc.line(122, footY, 122, footY + bh); doc.line(160, footY, 160, footY + bh);
    doc.setLineWidth(0.2); doc.setDrawColor(0);

    doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
    doc.text('MOTORISTA / ENTREGADOR', 15, footY + 4);
    doc.text('ORDEM DE ENTREGA', 125, footY + 4);
    doc.text('DATA DA ROTA', 163, footY + 4);

    doc.setTextColor(0); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    const motorista = String(c.driverName || '-').toUpperCase().slice(0, 42);
    doc.text(motorista, 15, footY + 9.5);
    if (c.vehicleType) {
      // largura medida AINDA no tamanho 11 (o do nome) — senão o veículo sobrepõe
      const xVeic = 15 + Math.min(doc.getTextWidth(motorista), 82) + 3;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(90);
      doc.text('(' + String(c.vehicleType).toUpperCase() + ')', xVeic, footY + 9.5);
      doc.setTextColor(0);
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    const ordem = c.stopOrder != null && c.stopOrder > 0
      ? String(c.stopOrder) + (c.stopCount ? ' / ' + c.stopCount : '')
      : '-';
    doc.text(ordem, 141, footY + 9.7, { align: 'center' });
    doc.setFontSize(10);
    doc.text(c.routeDate ? fmtDate(c.routeDate + 'T12:00:00') : today(), 179, footY + 9.5, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    footY += rotaBlockH;
  }

  doc.setDrawColor(...GREEN); doc.setLineWidth(0.5); doc.line(12, footY, 198, footY);
  doc.setLineWidth(0.2); doc.setDrawColor(0);
  footY += 5;
  doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
  doc.text('ENDEREÇO COMPLETO DO CLIENTE', 12, footY);
  doc.setTextColor(0); doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(addrLines, 12, footY + 4.5);
  let obsY = footY + 4.5 + addrLines.length * 4 + 3;
  doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
  doc.text('OBSERVAÇÃO DO PEDIDO', 12, obsY);
  doc.setTextColor(0); doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(obsLines, 12, obsY + 4.5);
}

// ── BOLETO (padrao Banco do Brasil) ─────────────────────────────────────────
function cell(doc: jsPDF, x: number, y: number, w: number, h: number, label: string, value: string, o?: { fs?: number; bold?: boolean; align?: 'left' | 'center' | 'right' }) {
  doc.setDrawColor(0); doc.setLineWidth(0.2); doc.rect(x, y, w, h);
  doc.setFontSize(5.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(110);
  doc.text(label, x + 1, y + 2.6);
  doc.setTextColor(0); doc.setFontSize(o?.fs || 9); doc.setFont('helvetica', o?.bold ? 'bold' : 'normal');
  const al = o?.align || 'left';
  const tx = al === 'right' ? x + w - 1.5 : al === 'center' ? x + w / 2 : x + 1.5;
  doc.text(String(value || ''), tx, y + h - 1.8, { align: al });
}

function renderBoleto(doc: jsPDF, c: CobrancaData, logo: string | null) {
  const b = c.boleto || {};
  brandHeader(doc, logo, 'BOLETO');
  const L = 12, R = 198, W = 186;
  let y = 30;

  // Faixa do banco: logo empresa | 001-9 | linha digitavel
  putLogo(doc, logo, L, y - 1, 26, 9);
  doc.setDrawColor(0); doc.setLineWidth(0.5);
  doc.line(L + 30, y - 1, L + 30, y + 8); doc.line(L + 48, y - 1, L + 48, y + 8);
  doc.setFontSize(15); doc.setFont('helvetica', 'bold'); doc.text('001-9', L + 32, y + 5.5);
  doc.setFontSize(11); doc.text(String(b.linha_digitavel || '-'), R, y + 5, { align: 'right' });
  doc.setLineWidth(0.2);
  doc.setDrawColor(0); doc.line(L, y + 9, R, y + 9);
  y += 10;

  const wVenc = 42;
  cell(doc, L, y, W - wVenc, 8, 'Local de Pagamento', 'Pagável em qualquer banco ou aplicativo até o vencimento', { fs: 8 });
  cell(doc, R - wVenc, y, wVenc, 8, 'Vencimento', fmtDate(b.data_vencimento), { bold: true, align: 'right', fs: 10 }); y += 8;

  cell(doc, L, y, W - wVenc, 8, 'Beneficiário', COMPANY + '  ·  CNPJ ' + (b.beneficiary_document || '28.295.493/0002-34'), { fs: 8 });
  cell(doc, R - wVenc, y, wVenc, 8, 'Agência/Código do Beneficiário', 'Conv. ' + String(b.numero_convenio || '-'), { align: 'right' }); y += 8;

  const c6 = (W - wVenc) / 5;
  cell(doc, L, y, c6, 8, 'Data do Documento', today());
  cell(doc, L + c6, y, c6, 8, 'Nº do Documento', String(c.invoiceNumber || '-'));
  cell(doc, L + c6 * 2, y, c6, 8, 'Espécie DOC', 'DM');
  cell(doc, L + c6 * 3, y, c6, 8, 'Aceite', 'N');
  cell(doc, L + c6 * 4, y, c6, 8, 'Data Processamento', today());
  cell(doc, R - wVenc, y, wVenc, 8, 'Nosso Número', String(b.nosso_numero || '-'), { bold: true, align: 'right' }); y += 8;

  cell(doc, L, y, c6, 8, 'Uso do Banco', '');
  cell(doc, L + c6, y, c6, 8, 'Carteira', String(b.numero_carteira || '17'));
  cell(doc, L + c6 * 2, y, c6, 8, 'Espécie', 'R$');
  cell(doc, L + c6 * 3, y, c6, 8, 'Quantidade', '');
  cell(doc, L + c6 * 4, y, c6, 8, '(x) Valor', '');
  cell(doc, R - wVenc, y, wVenc, 8, '(=) Valor do Documento', BRL(b.valor_original), { bold: true, align: 'right' }); y += 8;

  // Instrucoes + coluna de valores
  const instr = String(b.instrucoes || 'Não receber após o vencimento sem os acréscimos legais.').slice(0, 300);
  const hInstr = 26;
  doc.setDrawColor(0); doc.rect(L, y, W - wVenc, hInstr);
  doc.setFontSize(5.5); doc.setTextColor(110); doc.setFont('helvetica', 'normal'); doc.text('Instruções (texto de responsabilidade do beneficiário)', L + 1, y + 2.6);
  doc.setTextColor(0); doc.setFontSize(8.5); doc.text(instr, L + 1.5, y + 6, { maxWidth: W - wVenc - 3 });
  const labels = ['(-) Desconto/Abatimento', '(-) Outras Deduções', '(+) Mora/Multa', '(+) Outros Acréscimos', '(=) Valor Cobrado'];
  for (let i = 0; i < 5; i++) { cell(doc, R - wVenc, y + i * (hInstr / 5), wVenc, hInstr / 5, labels[i], i === 4 ? BRL(b.valor_original) : '', { fs: 7, align: 'right', bold: i === 4 }); }
  y += hInstr;

  // Pagador
  const pagLine = (b.debtor_name || c.customerName || '-') + '   CPF/CNPJ: ' + (b.debtor_document || '-');
  const pagAddr = [b.debtor_address, b.debtor_bairro, b.debtor_city].filter(Boolean).join(', ');
  doc.setDrawColor(0); doc.rect(L, y, W, 12);
  doc.setFontSize(5.5); doc.setTextColor(110); doc.text('Pagador', L + 1, y + 2.6);
  doc.setTextColor(0); doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.text(String(pagLine).slice(0, 90), L + 1.5, y + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); if (pagAddr) doc.text(String(pagAddr).slice(0, 100), L + 1.5, y + 10);
  y += 15;

  // Codigo de barras
  if (b.codigo_barras) { drawI25(doc, String(b.codigo_barras), L, y, 14); y += 16; }

  // PIX (boleto hibrido)
  if (b.pix_qr_code_base64) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text('Ou pague via PIX:', L, y + 4);
    try { doc.addImage('data:image/png;base64,' + b.pix_qr_code_base64, 'PNG', L, y + 6, 30, 30); } catch (e) {}
    if (b.pix_copia_e_cola) { doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.text(String(b.pix_copia_e_cola), L + 34, y + 12, { maxWidth: 150 }); }
  }
}

function renderPix(doc: jsPDF, c: CobrancaData, logo: string | null) {
  const p = c.pix || {}; brandHeader(doc, logo, 'COBRANÇA PIX'); let y = 34; doc.setFontSize(10);
  kv(doc, 'Cliente:', p.debtor_name || c.customerName || '-', y); y += 7;
  kv(doc, 'Nota Fiscal:', c.invoiceNumber || '-', y); y += 7;
  kv(doc, 'Valor:', BRL(p.amount), y); y += 7;
  kv(doc, 'Vencimento:', fmtDate(p.due_date || p.expires_at), y); y += 10;
  const qr = p.qr_code_base64;
  if (qr) { try { doc.addImage(String(qr).startsWith('data:') ? String(qr) : 'data:image/png;base64,' + qr, 'PNG', 12, y, 45, 45); } catch (e) {} }
  if (p.pix_copia_e_cola) { doc.setFont('helvetica', 'bold'); doc.text('PIX copia e cola:', 64, y + 4); doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.text(String(p.pix_copia_e_cola), 64, y + 9, { maxWidth: 132 }); doc.setFontSize(10); }
  // Informativo abaixo do QR Code (pedido do Flavio, 22/ago/2026): fonte 24, centralizado,
  // a 2 tabs (2 x 12,7 mm = 25,4 mm) de distância da base do QR Code.
  y += 45 + 25.4;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(24); doc.setTextColor(200, 0, 0);
  doc.text('ATENÇÃO: Documento Aguardando Pagamento via PIX.', 105, y, { align: 'center', maxWidth: 186 });
  y += 22;
  doc.setTextColor(0);
  doc.text('QRCode de pagamento válido por 3 dias', 105, y, { align: 'center', maxWidth: 186 });
  doc.setFontSize(10); doc.setFont('helvetica', 'normal');
}

// ── FOLHA DE ROSTO DO MOTORISTA (romaneio da rota) ──────────────────────────
// Uma capa por motorista: cabeçalho com o nome dele, a lista das entregas na
// ordem em que serão feitas e a distância ponto a ponto (trecho + acumulado).
function renderFolhaRosto(doc: jsPDF, rota: RotaImpressao, logo: string | null, mapa?: { img: string; legenda: Array<{ nome: string; cor: string; entregas: number; destaque: boolean }> } | null) {
  brandHeader(doc, logo, 'ROMANEIO');

  const stops = [...(rota.stops || [])].sort(
    (a, b) => (Number(a.stopOrder) || 0) - (Number(b.stopOrder) || 0)
  );

  // Faixa de destaque: motorista / veículo / data
  doc.setFillColor(...GREEN); doc.rect(12, 28, 186, 14, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(7);
  doc.text('MOTORISTA / ENTREGADOR', 15, 32.5);
  doc.text('VEÍCULO', 122, 32.5);
  doc.text('DATA DA ROTA', 160, 32.5);
  doc.setFontSize(13);
  doc.text(String(rota.driverName || '-').toUpperCase().slice(0, 40), 15, 39);
  doc.setFontSize(11);
  doc.text(String(rota.vehicleType || '-').toUpperCase().slice(0, 14) + (rota.licensePlate ? ' · ' + rota.licensePlate : ''), 122, 39);
  doc.text(rota.routeDate ? fmtDate(String(rota.routeDate).slice(0, 10) + 'T12:00:00') : today(), 160, 39);
  doc.setTextColor(0); doc.setFont('helvetica', 'normal');

  // Resumo da rota
  const totalKm = Number(rota.totalDistance) || stops.reduce((s, x) => s + (Number(x.distanceFromPrevious) || 0), 0);
  const totalMin = Math.round(Number(rota.totalDuration) || 0);
  const totalVal = stops.reduce((s, x) => s + (Number(x.saleValue) || 0), 0);
  const totalServico = stops.reduce((s, x) => s + (Number(x.estimatedServiceTime) || 0), 0);
  let y = 48; doc.setFontSize(9);
  doc.setFont('helvetica', 'bold'); doc.text('Saída / retorno:', 12, y);
  doc.setFont('helvetica', 'normal'); doc.text(String(rota.startAddress || '-').slice(0, 60), 40, y);
  doc.setFont('helvetica', 'bold'); doc.text('Jornada:', 138, y);
  doc.setFont('helvetica', 'normal'); doc.text((rota.timeWindowStart || '--:--') + ' às ' + (rota.timeWindowEnd || '--:--'), 156, y);
  y += 6;

  // Carga da rota: produtos de todas as entregas, totalizados por produto.
  const cargaMap = new Map<string, { nome: string; qtd: number; valor: number }>();
  for (const st of stops) {
    for (const p of produtosDe(st.products)) {
      const nome = String(p.name || p.productName || p.description || '-').trim();
      const chave = String(p.productId || p.id || nome).toLowerCase();
      const qtd = Number(p.quantity ?? p.qty ?? 0) || 0;
      const unit = Number(p.unitPrice ?? p.price ?? p.valor_unitario ?? 0) || 0;
      const tot = Number(p.total ?? p.totalPrice ?? p.value ?? (unit * qtd)) || 0;
      const cur = cargaMap.get(chave) || { nome, qtd: 0, valor: 0 };
      cur.qtd += qtd; cur.valor += tot;
      cargaMap.set(chave, cur);
    }
  }
  const carga = Array.from(cargaMap.values()).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const totalItens = carga.reduce((s, c) => s + c.qtd, 0);

  const resumo: Array<[string, string]> = [
    ['Entregas', String(stops.length)],
    ['Distância total', totalKm.toFixed(1) + ' km'],
    ['Tempo estimado', totalMin > 0 ? (Math.floor(totalMin / 60) + 'h' + String(totalMin % 60).padStart(2, '0')) : '-'],
    ['Itens na carga', totalItens ? num(totalItens).replace(/,00$/, '') : '-'],
    ['Valor total da carga', BRL(totalVal)],
  ];
  const boxW = 186 / resumo.length;
  resumo.forEach(([label, val], i) => {
    const x = 12 + i * boxW;
    doc.setDrawColor(...GREEN); doc.setLineWidth(0.3); doc.rect(x, y, boxW, 12);
    doc.setFontSize(6.5); doc.setTextColor(110); doc.setFont('helvetica', 'normal');
    doc.text(label.toUpperCase(), x + 2, y + 4);
    doc.setFontSize(val.length > 12 ? 9.5 : 11); doc.setTextColor(0); doc.setFont('helvetica', 'bold');
    doc.text(val, x + 2, y + 9.5);
    // Quanto do tempo estimado é parado no cliente (tempo de entrega somado).
    if (label === 'Tempo estimado' && totalServico > 0) {
      const w = doc.getTextWidth(val);
      doc.setFontSize(6.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(90);
      doc.text(`${Math.round(totalServico)} min de entrega`, x + 2 + w + 1.5, y + 9.5);
      doc.setTextColor(0);
    }
  });
  doc.setLineWidth(0.2); doc.setDrawColor(0); doc.setFont('helvetica', 'normal');
  y += 17;

  // Tabela das paradas, com distância do trecho e acumulada
  const hhmm = (t: any): number | null => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const paraHHMM = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
  let acum = 0;
  const body = stops.map((s, i) => {
    const trecho = Number(s.distanceFromPrevious) || 0;
    acum += trecho;
    // Tempo de entrega da parada. 0 logo depois de outra entrega no mesmo
    // cliente = descarregam juntas (o tempo foi contado na anterior).
    const serv = s.estimatedServiceTime == null || s.estimatedServiceTime === ('' as any) ? null : Number(s.estimatedServiceTime);
    const ant = i > 0 ? stops[i - 1] : null;
    const junto = serv === 0 && !!ant && trecho < 0.05;
    const entregaTxt = serv == null || !Number.isFinite(serv) ? '-' : junto ? `c/ #${ant!.stopOrder ?? i}` : `${Math.round(serv)} min`;
    const ini = hhmm(s.estimatedArrival);
    const saidaTxt = s.estimatedDeparture && hhmm(s.estimatedDeparture) != null
      ? String(s.estimatedDeparture).slice(0, 5)
      : ini != null && serv != null && Number.isFinite(serv) ? paraHHMM(ini + serv) : '-';
    const nf = (s.invoiceNumber || '').toString().trim();
    const ped = (s.orderNumber || '').toString().trim();
    return [
      String(s.stopOrder ?? i + 1) + (s.isPriority ? ' *' : ''),
      String(s.customerName || '-').slice(0, 38),
      String(s.customerAddress || '-').slice(0, 52),
      [nf, ped].filter(Boolean).join(' / ') || '-',
      (s.janelaTexto && String(s.janelaTexto).trim()) ? String(s.janelaTexto).replace(/ \+ /g, '\n+ ').replace(/ · pref\. /, '\npref. ') : 'Livre',
      (s.estimatedArrival || '-') + (s.foraDaJanela ? ' !' : ''),
      entregaTxt,
      saidaTxt,
      trecho.toFixed(1),
      acum.toFixed(1),
      BRL(s.saleValue),
    ];
  });

  autoTable(doc, {
    startY: y,
    head: [['#', 'Cliente', 'Endereço', 'NF / Pedido', 'Horário de recebimento', 'Chegada', 'Entrega', 'Saída', 'Trecho (km)', 'Acum. (km)', 'Valor']],
    body: body.length ? body : [['-', 'Rota sem paradas', '', '', '', '', '', '', '', '', '']],
    foot: [['', 'TOTAL', '', String(stops.length) + ' entrega(s)', '', '', totalServico > 0 ? `${Math.round(totalServico)} min` : '', '', totalKm.toFixed(1), '', BRL(totalVal)]],
    theme: 'grid',
    // uma parada NUNCA é partida entre duas páginas (o motorista perderia a linha)
    rowPageBreak: 'avoid',
    styles: { fontSize: 7.5, cellPadding: 1.3, overflow: 'linebreak' },
    headStyles: { fillColor: GREEN, textColor: 255, halign: 'center', fontStyle: 'bold', fontSize: 7 },
    footStyles: { fillColor: [235, 245, 238], textColor: 0, fontStyle: 'bold' },
    // Continuação: identifica o motorista no topo das páginas seguintes.
    didDrawPage: (d: any) => {
      if (d.pageNumber > 1) {
        doc.setFontSize(7.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
        doc.text(
          'ROMANEIO · ' + String(rota.driverName || '-').toUpperCase() +
          ' · ' + (rota.routeDate ? fmtDate(String(rota.routeDate).slice(0, 10) + 'T12:00:00') : today()) +
          ' (continuação)',
          12, 10,
        );
        doc.setTextColor(0); doc.setFont('helvetica', 'normal');
      }
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 7 },
      1: { cellWidth: 28 },
      2: { cellWidth: 31 },
      3: { cellWidth: 20, halign: 'center' },
      4: { cellWidth: 22, halign: 'center' },
      5: { cellWidth: 13.5, halign: 'center' },
      6: { cellWidth: 12.5, halign: 'center' },
      7: { cellWidth: 11, halign: 'center' },
      8: { cellWidth: 11, halign: 'right' },
      9: { cellWidth: 11, halign: 'right' },
      10: { cellWidth: 19, halign: 'right' },
    },
    margin: { left: 12, right: 12, top: 14 },
  });

  let fy = (doc as any).lastAutoTable?.finalY || y + 20;
  const pageH = (doc as any).internal.pageSize.getHeight ? (doc as any).internal.pageSize.getHeight() : 297;
  const notas: string[] = [];
  if (stops.some(s => s.isPriority)) notas.push('* entrega prioritária');
  if (stops.some(s => s.foraDaJanela)) notas.push('! chegada prevista fora do horário de recebimento do cliente');
  notas.push('Horário de recebimento = cadastro do cliente (obrigatório); "pref." = horário em que o cliente costuma receber, tirado das entregas anteriores (só preferência). Chegada = início previsto da entrega (deslocamento + espera pelo horário de recebimento). Entrega = tempo de entrega do cliente (média cronometrada; 5 min se ainda não medido; "c/ #N" = descarrega junto com a parada N, mesmo cliente). Saída = chegada + entrega.');
  doc.setFontSize(7); doc.setTextColor(120);
  for (const n of notas) { const ls = doc.splitTextToSize(n, 186); doc.text(ls, 12, fy + 4); fy += 3.2 * ls.length + 0.4; }
  doc.setTextColor(0);

  // ── Produtos da carga (totalizados por produto) ──
  fy += 7;
  if (fy + 24 > pageH - 14) { doc.addPage(); fy = 18; }
  doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN);
  doc.text('PRODUTOS DA CARGA', 12, fy); doc.setTextColor(0); doc.setFont('helvetica', 'normal');
  autoTable(doc, {
    startY: fy + 2.5,
    head: [['Produto', 'Quantidade', 'Valor']],
    body: carga.length
      ? carga.map(c => [c.nome.slice(0, 80), num(c.qtd).replace(/,00$/, ''), BRL(c.valor)])
      : [['Sem itens informados nos pedidos', '', '']],
    foot: [['TOTAL DA CARGA', totalItens ? num(totalItens).replace(/,00$/, '') : '-', BRL(totalVal)]],
    theme: 'grid',
    rowPageBreak: 'avoid',
    styles: { fontSize: 8, cellPadding: 1.3 },
    headStyles: { fillColor: GREEN, textColor: 255, fontStyle: 'bold', fontSize: 7.5 },
    footStyles: { fillColor: [235, 245, 238], textColor: 0, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 126 }, 1: { cellWidth: 28, halign: 'center' }, 2: { cellWidth: 32, halign: 'right' } },
    margin: { left: 12, right: 12, top: 14 },
  });
  fy = (doc as any).lastAutoTable?.finalY || fy + 20;

  // Assinaturas (conferência da carga e recebimento pelo motorista)
  if (fy + 26 > pageH - 10) { doc.addPage(); fy = 24; }
  const sigY = Math.max(fy + 16, pageH - 30);
  doc.setDrawColor(0); doc.setLineWidth(0.3);
  doc.line(14, sigY, 90, sigY); doc.line(120, sigY, 196, sigY);
  doc.setFontSize(7.5); doc.setTextColor(90);
  doc.text('Conferente / Expedição', 52, sigY + 4, { align: 'center' });
  doc.text('Motorista — recebi os pedidos acima', 158, sigY + 4, { align: 'center' });
  doc.setTextColor(0);

  // ── Mapa com as entregas do dia da mesma praça (Goiânia, Brasília…) ──
  if (mapa && mapa.img) {
    doc.addPage();
    brandHeader(doc, logo, 'MAPA DO DIA');
    doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    doc.text('Entregas do dia ' + (rota.routeDate ? fmtDate(String(rota.routeDate).slice(0, 10) + 'T12:00:00') : today()) +
      ' — entregadores da mesma praça', 12, 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90);
    doc.text('Rota de ' + String(rota.driverName || '-').toUpperCase() + ' em destaque (linha cheia); demais entregadores da mesma praça em linha tracejada. S = saída/retorno.', 12, 34);
    doc.setTextColor(0);
    const imgW = 186, imgH = imgW * (1100 / 1600);
    try { doc.addImage(mapa.img, 'JPEG', 12, 37, imgW, imgH); } catch (e) {}
    let ly = 37 + imgH + 6;
    let lx = 12;
    doc.setFontSize(8);
    for (const l of mapa.legenda) {
      const txt = `${l.nome} (${l.entregas})`;
      const w = doc.getTextWidth(txt) + 9;
      if (lx + w > 198) { lx = 12; ly += 5; }
      const hex = l.cor.replace('#', '');
      doc.setFillColor(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
      doc.circle(lx + 2, ly - 1.2, 1.8, 'F');
      doc.setFont('helvetica', l.destaque ? 'bold' : 'normal');
      doc.text(txt, lx + 5, ly);
      lx += w + 3;
    }
    doc.setFont('helvetica', 'normal');
  }
}

function produtosDe(v: any): any[] {
  try { return Array.isArray(v) ? v : (v ? JSON.parse(v) : []); } catch { return []; }
}

const chaveRota = (r: RotaImpressao) =>
  String(r.routeId || '') || (String(r.driverName || '').trim().toLowerCase() + '|' + String(r.routeDate || '').slice(0, 10));

function paraRotaMapa(r: RotaImpressao, i: number): RotaMapa {
  const bl = Number(r.startLatitude), bg = Number(r.startLongitude);
  return {
    nome: String(r.driverName || 'Rota ' + (i + 1)),
    cor: CORES_ROTAS[i % CORES_ROTAS.length],
    base: Number.isFinite(bl) && Number.isFinite(bg) && bl !== 0 ? { lat: bl, lng: bg } : null,
    paradas: [...(r.stops || [])]
      .sort((a, b) => (Number(a.stopOrder) || 0) - (Number(b.stopOrder) || 0))
      .map((s, j) => ({ lat: Number(s.latitude), lng: Number(s.longitude), ordem: s.stopOrder ?? j + 1 })),
  };
}

/** Ponto que representa onde a rota opera: mediana das entregas (base como reserva). */
function centroRota(m: RotaMapa): { lat: number; lng: number } | null {
  const ps = m.paradas.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat !== 0 && p.lng !== 0);
  if (ps.length) {
    const med = (v: number[]) => { const o = v.slice().sort((a, b) => a - b); return o[Math.floor(o.length / 2)]; };
    return { lat: med(ps.map(p => p.lat)), lng: med(ps.map(p => p.lng)) };
  }
  return m.base ?? null;
}

/** Rotas a menos disto (km) uma da outra são da mesma praça (Goiânia, Brasília…). */
const RAIO_PRACA_KM = 80;

function distKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Prepara o mapa do dia: devolve uma função que, para cada romaneio, gera a
 * imagem com a rota dele em destaque. `doDia` = todas as rotas da data (de
 * todos os entregadores); as rotas impressas que não estiverem ali entram também.
 * 19/out/2026: o mapa mostra só as rotas da MESMA PRAÇA da rota impressa
 * (romaneio de Goiânia não mostra Brasília e vice-versa) — senão o zoom abre
 * para cobrir as duas cidades e as entregas viram um borrão.
 */
async function prepararMapas(rotas: RotaImpressao[], doDia?: RotaImpressao[] | null) {
  const todas: RotaImpressao[] = [];
  const vistos = new Set<string>();
  for (const r of [...rotas, ...(doDia || [])]) {
    if (!r || !(r.stops || []).length) continue;
    const k = chaveRota(r);
    const kNome = String(r.driverName || '').trim().toLowerCase() + '|' + String(r.routeDate || '').slice(0, 10);
    if (vistos.has(k) || vistos.has(kNome)) continue;
    vistos.add(k); vistos.add(kNome);
    todas.push(r);
  }
  const mapas = todas.map(paraRotaMapa);
  const centros = mapas.map(centroRota);

  // Agrupa por praça (ligação simples: perto de qualquer rota do grupo).
  const praca: number[] = mapas.map((_, i) => i);
  const raiz = (i: number): number => (praca[i] === i ? i : (praca[i] = raiz(praca[i])));
  for (let i = 0; i < mapas.length; i++) {
    for (let j = i + 1; j < mapas.length; j++) {
      const a = centros[i], b = centros[j];
      if (a && b && distKm(a, b) <= RAIO_PRACA_KM) praca[raiz(j)] = raiz(i);
    }
  }
  const bases = new Map<number, Promise<MapaBase | null>>();
  const baseDa = (g: number, membros: RotaMapa[]) => {
    if (!bases.has(g)) bases.set(g, prepararMapaDoDia(membros).catch(() => null));
    return bases.get(g)!;
  };
  const grupos = new Map<number, number[]>();
  mapas.forEach((_, i) => { const g = raiz(i); grupos.set(g, [...(grupos.get(g) || []), i]); });
  // prepara (baixa os tiles) de cada praça uma vez só
  const prontas = new Map<number, MapaBase | null>();
  for (const [g, idxs] of Array.from(grupos.entries())) {
    prontas.set(g, await baseDa(g, idxs.map(i => mapas[i])));
  }

  return (rota: RotaImpressao) => {
    const idx = todas.findIndex(r => chaveRota(r) === chaveRota(rota));
    if (idx < 0) return null;
    const g = raiz(idx);
    const base = prontas.get(g);
    if (!base) return null;
    const idxs = grupos.get(g) || [idx];
    const doGrupo = idxs.map(i => mapas[i]);
    try {
      return {
        img: desenharMapaDoDia(base, doGrupo, idxs.indexOf(idx)),
        legenda: doGrupo.map((m, k) => ({ nome: m.nome, cor: m.cor, entregas: m.paradas.length, destaque: idxs[k] === idx })),
      };
    } catch { return null; }
  };
}

/** Só as folhas de rosto (romaneio) — uma página por motorista. */
/** Data das rotas para o nome do arquivo (reimpressão de outro dia sai com a data da rota). */
function dataDasRotas(rotas: RotaImpressao[]): string {
  const datas = Array.from(new Set((rotas || []).map(r => String(r?.routeDate || '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort();
  if (datas.length === 0) return hojeBR();
  return datas.length === 1 ? datas[0] : `${datas[0]}_a_${datas[datas.length - 1]}`;
}

export async function generateFolhasDeRostoPdf(rotas: RotaImpressao[], rotasDoDia?: RotaImpressao[] | null): Promise<number> {
  const validas = (rotas || []).filter(r => r && (r.stops || []).length > 0);
  if (validas.length === 0) return 0;
  const logo = await loadLogo();
  const mapaDe = await prepararMapas(validas, rotasDoDia);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  validas.forEach((r, i) => { if (i > 0) doc.addPage(); renderFolhaRosto(doc, r, logo, mapaDe(r)); });
  doc.save('romaneio_' + dataDasRotas(validas) + '.pdf');
  return validas.length;
}

/**
 * Impressão COMPLETA da roteirização: para cada motorista, a folha de rosto e,
 * na sequência, o pacote de cada entrega na ordem da rota
 * (folha de pedido → DANFE → boleto/PIX).
 */
export async function generateRotasCompletoPdf(
  rotas: RotaImpressao[],
  pedidos: CobrancaData[],
  rotasDoDia?: RotaImpressao[] | null,
): Promise<{ rotas: number; pedidos: number }> {
  const validas = (rotas || []).filter(r => r && (r.stops || []).length > 0);
  if (validas.length === 0) return { rotas: 0, pedidos: 0 };
  const porId = new Map<string, CobrancaData>();
  for (const p of pedidos || []) if (p?.itemId) porId.set(String(p.itemId), p);

  const logo = await loadLogo();
  const mapaDe = await prepararMapas(validas, rotasDoDia);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let primeira = true;
  let impressos = 0;

  for (const rota of validas) {
    if (!primeira) doc.addPage(); primeira = false;
    renderFolhaRosto(doc, rota, logo, mapaDe(rota));

    const stops = [...rota.stops].sort((a, b) => (Number(a.stopOrder) || 0) - (Number(b.stopOrder) || 0));
    stops.forEach((s, i) => {
      const base = porId.get(String(s.billingId || '')) || {
        itemId: String(s.billingId || ''),
        customerName: s.customerName || undefined,
        invoiceNumber: s.invoiceNumber || undefined,
        saleValue: s.saleValue ?? undefined,
      } as CobrancaData;
      const c: CobrancaData = {
        ...base,
        driverName: rota.driverName,
        vehicleType: rota.vehicleType,
        stopOrder: Number(s.stopOrder) || i + 1,
        stopCount: stops.length,
        routeDate: rota.routeDate ? String(rota.routeDate).slice(0, 10) : null,
      };
      doc.addPage(); renderPedido(doc, c, logo);
      if (c.danfe) { doc.addPage(); try { renderDanfeToDoc(doc, c.danfe, logo); } catch (e) {} }
      if (c.boleto) { doc.addPage(); renderBoleto(doc, c, logo); }
      else if (c.pix) { doc.addPage(); renderPix(doc, c, logo); }
      impressos++;
    });
  }

  doc.save('rotas_completo_' + dataDasRotas(validas) + '.pdf');
  return { rotas: validas.length, pedidos: impressos };
}

export async function generateMultiCobrancaPdf(list: CobrancaData[]): Promise<number> {
  const valid = list.filter((c) => c.boleto || c.pix);
  if (valid.length === 0) return 0;
  const logo = await loadLogo();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  valid.forEach((c, i) => { if (i > 0) doc.addPage(); if (c.boleto) renderBoleto(doc, c, logo); else renderPix(doc, c, logo); });
  doc.save('cobrancas_' + hojeBR() + '.pdf');
  return valid.length;
}

export async function generateCompletoPdf(list: CobrancaData[]): Promise<number> {
  if (list.length === 0) return 0;
  const logo = await loadLogo();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let first = true;
  list.forEach((c) => {
    if (!first) doc.addPage(); first = false;
    renderPedido(doc, c, logo);
    if (c.danfe) { doc.addPage(); try { renderDanfeToDoc(doc, c.danfe, logo); } catch (e) {} }
    if (c.boleto) { doc.addPage(); renderBoleto(doc, c, logo); }
    else if (c.pix) { doc.addPage(); renderPix(doc, c, logo); }
  });
  doc.save('completo_' + hojeBR() + '.pdf');
  return list.length;
}
