// Runtime dos Agentes de IA do ChatCenter (Honest Sucos / INTEGRA 2.0).
// SEGURANÇA: só responde conforme system_settings 'agents_runtime_mode' (off|test|on).
// Chama Anthropic via fetch puro (sem dependência). Requer ANTHROPIC_API_KEY.
// FERRAMENTAS (tool-use): transferir_humano, buscar_boleto, consultar_debitos, consultar_produto,
//                          consultar_ficha_tecnica.
import { db } from './db';
import { textoLogistica } from './ficha-logistica';
import { sql } from 'drizzle-orm';
import { whereDebitoVivoSql } from './divida-viva';
import { TOOL_BUSCAR_CLIENTE, TOOL_VINCULAR_CLIENTE } from './ia-cliente-cadastro';
import { resolverProduto } from './produto-matcher';

const APP_URL = process.env.APP_URL || 'https://integracode-production.up.railway.app';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

function normModel(m?: string): string {
  const x = (m || '').trim();
  if (x.startsWith('claude-haiku-4-5')) return 'claude-haiku-4-5-20251001';
  if (x.startsWith('claude-opus-4-8')) return 'claude-opus-4-8';
  if (x.startsWith('claude-sonnet-4-6')) return 'claude-sonnet-4-6';
  return 'claude-sonnet-4-6';
}

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}
async function setSetting(key: string, value: string): Promise<void> {
  try { await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, ${'agent-runtime'}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`); } catch {}
}

function pickAgentByKeyword(text: string, defId: string): string {
  const t = (text || '').toLowerCase();
  const has = (arr: string[]) => arr.some(k => t.includes(k));
  if (has(['boleto', '2 via', '2a via', 'segunda via', 'pagar', 'pagamento', 'fatura', 'vencid', 'em atraso', 'débito', 'debito', 'cobran', 'pix', 'linha digitável', 'codigo de barras'])) return 'cobranca';
  if (has(['comprar', 'pedido', 'preço', 'preco', 'orçamento', 'orcamento', 'quero', 'valor', 'encomend', 'cardápio', 'cardapio', 'tabela', 'suco'])) return 'vendas';
  return defId;
}

// ===== Ferramentas =====
const TOOL_DEFS: any[] = [
  { name: 'transferir_humano', description: 'Transfere a conversa para um atendente humano quando o cliente pede falar com pessoa, reclama, ou o caso foge do seu escopo. Após chamar, avise o cliente que um atendente vai continuar.', input_schema: { type: 'object', properties: { motivo: { type: 'string', description: 'motivo da transferência' } }, required: [] } },
  { name: 'buscar_boleto', description: 'Busca a 2ª via de boleto/cobrança em aberto do cliente. Retorna link de pagamento, valor e vencimento. Use o documento se o cliente informar; senão usa o cliente da conversa.', input_schema: { type: 'object', properties: { documento: { type: 'string', description: 'CPF ou CNPJ (somente se o cliente informar)' } }, required: [] } },
  { name: 'consultar_debitos', description: 'Consulta os débitos/títulos em aberto (vencidos) do cliente. Retorna total e dias de atraso.', input_schema: { type: 'object', properties: { documento: { type: 'string' } }, required: [] } },
  { name: 'consultar_pedido', description: 'Le o pedido do cliente e devolve tudo sobre ele: numero, data, situacao, valor, forma de pagamento, previsao de entrega, nota fiscal e a LISTA DE PRODUTOS com quantidades. Use SEMPRE que o cliente perguntar qualquer coisa sobre "esse pedido" / "meu pedido" / "meu ultimo pedido" — o que veio, quando chega, quanto ficou, por que travou — e tambem quando pedir para REPETIR o pedido ("o de sempre", "a mesma coisa"): consulte, mostre a lista e confirme antes de registrar. NAO peca CPF/CNPJ nem diga que nao ha pedido nesta conversa: consulte primeiro.', input_schema: { type: 'object', properties: { numero: { type: 'string', description: 'numero do pedido, apenas se o cliente citar um especifico' } }, required: [] } },
  { name: 'segunda_via', description: 'Envia a 2ª via de TODOS os títulos vencidos em aberto do cliente: um PIX copia-e-cola por título, com número, vencimento e valor, mais o total. Use SEMPRE que o cliente pedir 2ª via, boleto, chave PIX, "como pago" ou responder pedindo a via de um aviso de pedido. Você JÁ sabe quem é o cliente pela conversa — NÃO peça CPF/CNPJ.', input_schema: { type: 'object', properties: { documento: { type: 'string', description: 'CPF ou CNPJ, apenas se o cliente informar espontaneamente' } }, required: [] } },
  { name: 'consultar_financeiro', description: 'EXTRATO FINANCEIRO do cliente da conversa, direto do sistema: titulos VENCIDOS (data, dias de atraso, valor), titulos A VENCER (data e valor), PAGAMENTOS ja feitos nos ultimos 90 dias (data, valor, forma) e as ultimas NOTAS FISCAIS (numero, data, valor, link do PDF). Use SEMPRE que o cliente perguntar se deve algo, se esta em dia, o que tem para pagar, quando vence, se o pagamento caiu, quanto pagou, ou qualquer coisa sobre nota fiscal. Consulte ANTES de responder e responda SO com o que a ferramenta devolver — NUNCA invente, arredonde ou presuma valores e datas. Voce JA sabe quem e o cliente pela conversa — NAO peca CPF/CNPJ (so se a ferramenta disser que nao identificou).', input_schema: { type: 'object', properties: { documento: { type: 'string', description: 'CPF ou CNPJ, apenas se o cliente informar espontaneamente' } }, required: [] } },
  { name: 'enviar_boleto', description: 'ENVIA ao cliente, pelo chat, o boleto / 2a via dos titulos em aberto: link do boleto (com linha digitavel e QR PIX) e o PIX copia-e-cola. Funciona para titulos VENCIDOS e A VENCER. Use quando o cliente pedir boleto, 2a via, PIX, "como pago", "manda a cobranca" ou quiser pagar um titulo. Prefira chamar consultar_financeiro antes, para saber o que existe; se o cliente citar um titulo/NF especifico, passe em `titulo`. Depois de chamar, NAO reescreva links nem codigos: a ferramenta ja enviou.', input_schema: { type: 'object', properties: { quais: { type: 'string', enum: ['vencidos', 'a_vencer', 'todos'], description: 'quais titulos enviar (padrao: todos em aberto)' }, titulo: { type: 'string', description: 'numero do titulo ou da NF, apenas se o cliente citar um especifico' }, documento: { type: 'string', description: 'CPF ou CNPJ, apenas se o cliente informar espontaneamente' } }, required: [] } },
  { name: 'enviar_nota_fiscal', description: 'ENVIA ao cliente, pelo chat, o link do PDF (DANFE) da nota fiscal. Sem numero, manda a ultima nota autorizada; com numero, manda aquela. Use quando o cliente pedir a nota, o DANFE, "a NF do pedido" ou o PDF. Depois de chamar, NAO reescreva o link: a ferramenta ja enviou.', input_schema: { type: 'object', properties: { numero: { type: 'string', description: 'numero da NF, apenas se o cliente citar' }, documento: { type: 'string' } }, required: [] } },
  { name: 'consultar_produto', description: 'Consulta preço e disponibilidade de um produto pelo nome/termo.', input_schema: { type: 'object', properties: { termo: { type: 'string', description: 'nome ou parte do nome do produto' } }, required: ['termo'] } },
  { name: 'consultar_ficha_tecnica', description: 'Le a FICHA TECNICA oficial do produto (o PDF que a equipe anexou no catalogo) e devolve o conteudo dela em texto, mais o link do PDF. Use SEMPRE que o cliente perguntar composicao, ingredientes, informacao nutricional, calorias, acucar, conservante, corante, alergenico, gluten, lactose, se e vegano, validade, prazo de consumo, modo de conservacao, rendimento, embalagem, peso, registro/MAPA ou qualquer detalhe tecnico do produto. NAO responda esse tipo de pergunta de cabeca: consulte a ficha e responda SO com o que estiver escrita nela. Se o produto nao tiver ficha anexada, diga que vai confirmar com a equipe — nunca invente numero de rotulo. PESO, MEDIDAS DA GARRAFA, FARDO (quantas unidades, medidas, peso) e PALETIZACAO vem do cadastro do produto e aparecem no bloco LOGISTICA da resposta, com link da ficha logistica em PDF — use esses numeros para cliente de rede, distribuidor ou transportadora. Pode buscar tambem por atributo (ex.: "sem acucar") quando o cliente nao citar o produto pelo nome.', input_schema: { type: 'object', properties: { termo: { type: 'string', description: 'nome do produto, ou o atributo procurado quando o cliente nao citar o produto' } }, required: ['termo'] } },
];

// Cadastro (nov/2026): cliente ativo nao preenche cadastro de novo — a IA consulta o
// sistema (buscar_cliente) e liga a conversa ao cadastro com uma prova (vincular_cliente).
// Ver server/ia-cliente-cadastro.ts.
TOOL_DEFS.push(TOOL_BUSCAR_CLIENTE, TOOL_VINCULAR_CLIENTE);

// Indicação (Plano 11/10): o cliente indica outro comércio; R$ 30 para os dois. Ver server/ia-indicacao.ts.
// Material de campanha (dez/2026): card do produto e tabela de precos para CONSUMIDOR FINAL.
// Imagens estaticas em client/public/campanhas (servidas pelo proprio app).
const MATERIAIS_CAMPANHA: Record<string, { arquivo: string; legenda: string }> = {
  card: { arquivo: 'card-consumidor.jpg', legenda: 'Honest: suco de fruta de verdade, sem adicao de conservantes e corantes.' },
  tabela: { arquivo: 'tabela-consumidor.jpg', legenda: 'Tabela de precos Honest para consumidor final em Goiania.' },
  // Revenda (PJ): comercios que querem vender Honest. NUNCA misturar com o material do consumidor.
  card_revenda: { arquivo: 'card-revenda.jpg', legenda: 'Honest para o seu comercio: 8 sabores, 350 ml e 900 ml, entrega semanal.' },
  tabela_revenda: { arquivo: 'tabela-revenda.jpg', legenda: 'Tabela de precos Honest para revenda (PJ) em Goiania.' },
};
// FOTOS DOS PRODUTOS (15/12/2026, enviadas pelo Flavio): garrafa 350 ml de cada sabor, em
// client/public/campanhas/produtos. Varias versoes por sabor: sai uma que ainda nao foi enviada.
const FOTOS_PRODUTO: Record<string, string[]> = {
  foto_acerola: ['acerola-1', 'acerola-2', 'acerola-3'],
  foto_frutas_vermelhas: ['frutas-vermelhas-1', 'frutas-vermelhas-2', 'frutas-vermelhas-3'],
  foto_limonada: ['limonada-1', 'limonada-2', 'limonada-3'],
  foto_maracuja: ['maracuja-1'],
  foto_morango_limao: ['morango-limao-1'],
  foto_morango_maracuja: ['morango-maracuja-1', 'morango-maracuja-2'],
  foto_pink_lemonade: ['pink-lemonade-1', 'pink-lemonade-2', 'pink-lemonade-3'],
  foto_uva: ['uva-1'],
};
const _materialEnviado = new Map<string, number>();
TOOL_DEFS.push({ name: 'enviar_material', description: 'ENVIA uma IMAGEM pronta ao cliente pelo chat. SEPARE SEMPRE CONSUMIDOR de REVENDEDOR. CONSUMIDOR FINAL (pessoa fisica, para casa): material="card" (card do produto: 100% suco, pedido minimo R$ 80, taxa de entrega R$ 10, cupom de 1a compra) e material="tabela" (precos de consumidor). REVENDEDOR (comercio/PJ: padaria, cafeteria, mercadinho, lanchonete, conveniencia, restaurante, academia etc., ou quem chegou pelo anuncio de revenda): material="card_revenda" (geladeira com os 8 sabores, selos e 2 tamanhos) e material="tabela_revenda" (precos de revenda PJ Goiania, pedido minimo R$ 200). NUNCA envie tabela de consumidor para revendedor nem tabela de revenda para consumidor. Se nao souber o perfil, faca SO essa pergunta ("e para voce/sua casa ou para revender no seu comercio?") e envie na resposta seguinte — nao pergunte comercio, bairro ou cidade antes de passar o preco. Cliente (consumidor ou revendedor) que ja disse estar fora de Goiania/Aparecida: quem vende e o distribuidor Amorix (ver REGRAS FIXAS); NAO envie tabela nem precos. Pedido minimo: consumidor R$ 80, revendedor R$ 200. Envie no inicio do atendimento de quem veio do anuncio e SEMPRE que pedirem precos, tabela ou catalogo: preco se passa por esta imagem, NUNCA digitando lista de precos no texto (nem "a confirmar") Nunca pergunte se pode enviar: envie direto, na mesma resposta. Cada material sai no maximo 1 vez por conversa. Depois de enviar, NAO repita o conteudo da imagem por escrito; siga com uma pergunta curta. MAIS INFORMACOES / SABORES / CARDAPIO / CATALOGO: em vez de escrever listas longas, envie o card (consumidor: "card"; revendedor: "card_revenda"). FOTOS: quando pedirem foto, quiserem ver a embalagem ou um sabor, ou para apresentar um sabor, envie material="foto_<sabor>" (foto_acerola, foto_frutas_vermelhas, foto_limonada, foto_maracuja, foto_morango_limao, foto_morango_maracuja, foto_pink_lemonade, foto_uva) — no maximo 3 fotos por resposta. As fotos mostram a garrafa de 350 ml. NUNCA diga que nao consegue enviar fotos.', input_schema: { type: 'object', properties: { material: { type: 'string', enum: ['card', 'tabela', 'card_revenda', 'tabela_revenda', 'foto_acerola', 'foto_frutas_vermelhas', 'foto_limonada', 'foto_maracuja', 'foto_morango_limao', 'foto_morango_maracuja', 'foto_pink_lemonade', 'foto_uva'], description: 'qual imagem enviar' } }, required: ['material'] } });
TOOL_DEFS.push({ name: 'salvar_dados_cliente', description: 'Guarda o que o cliente contou sobre ELE e o estabelecimento, para as proximas conversas: nome de quem escreve (nome_contato), cargo/funcao, e qualquer informacao util e duradoura (quem recebe as entregas, melhor horario/dia de entrega, como prefere pagar, preferencias de produto, outro contato da empresa). Use na hora em que o cliente disser. NAO use para pedidos, titulos, pagamentos ou notas fiscais (isso ja esta no sistema). Nao avise o cliente que anotou.', input_schema: { type: 'object', properties: { nome_contato: { type: 'string', description: 'nome da pessoa que esta escrevendo, se ela disse' }, cargo: { type: 'string', description: 'cargo ou funcao dela no estabelecimento (dono, gerente, compras...), se disse' }, informacao: { type: 'string', description: 'uma informacao util e duradoura, em uma frase curta' } }, required: [] } });
TOOL_DEFS.push({ name: 'registrar_indicacao', description: 'Registra a INDICAÇÃO de outro comércio feita pelo cliente desta conversa (programa: R$ 30 de desconto para quem indica e R$ 30 para o indicado no primeiro pedido). Use quando o cliente mandar o nome e o WhatsApp de um estabelecimento. O sistema cria o lead para o vendedor, gera o cupom e já manda a primeira mensagem ao indicado — você só confirma ao cliente que a indicação foi registrada e que o desconto dele é liberado quando o indicado fizer o primeiro pedido.', input_schema: { type: 'object', properties: { nome_estabelecimento: { type: 'string', description: 'nome do comércio indicado' }, telefone: { type: 'string', description: 'WhatsApp do indicado, com DDD' }, contato: { type: 'string', description: 'nome da pessoa de contato, se informado' }, cidade: { type: 'string', description: 'cidade do indicado, se informada' } }, required: ['nome_estabelecimento', 'telefone'] } });

// Ferramenta EXTRA (só habilitada no canal Instagram): registra um pedido no pipeline de faturamento.
const ORDER_TOOL: any = {
  name: 'registrar_pedido',
  description: 'Registra um PEDIDO no pipeline de faturamento. O pedido entra como PENDENTE e NÃO é faturado automaticamente — a equipe confirma antes. Use SOMENTE quando o cliente confirmar que quer comprar E você já tiver coletado TODOS os dados do pedido completo. Você NÃO define o preço: o sistema calcula pela tabela oficial conforme o tipo de cliente (consumidor: varejo com pedido mínimo de R$80 / atacado a partir de R$200, MAIS taxa de entrega de R$ 10 para consumidor final em Goiânia e Aparecida — avise o cliente dessa taxa ao passar o total; revenda: por região). Na triagem, descubra se o cliente é consumidor final ou revendedor; para revenda, pergunte a região (Goiânia, interior de Goiás ou Brasília/entorno). Se faltar qualquer dado, NÃO chame esta ferramenta: pergunte ao cliente primeiro.',
  input_schema: {
    type: 'object',
    properties: {
      tipo_cliente: { type: 'string', enum: ['consumidor', 'revenda'], description: 'perfil do cliente definido na triagem (cliente JA CADASTRADO: omita, vem do cadastro)' },
      regiao: { type: 'string', enum: ['goiania', 'interior', 'brasilia'], description: 'obrigatório para revenda: goiania=Goiânia; interior=interior de Goiás; brasilia=Brasília e entorno' },
      itens: { type: 'array', description: 'itens do pedido', items: { type: 'object', properties: { produto: { type: 'string', description: 'nome do produto do catálogo' }, quantidade: { type: 'number' } }, required: ['produto', 'quantidade'] } },
      nome: { type: 'string', description: 'nome completo do cliente — SO para cliente NOVO; cadastrado: omita' },
      documento: { type: 'string', description: 'CPF ou CNPJ — SO para cliente NOVO; cadastrado: omita' },
      telefone: { type: 'string', description: 'WhatsApp do cliente com DDD — OBRIGATORIO no Instagram (use o que ele ja informou)' },
      endereco: { type: 'string', description: 'rua/avenida e número — SO para cliente NOVO; cadastrado: omita (o sistema usa o do cadastro)' },
      bairro: { type: 'string' },
      cidade: { type: 'string' },
      cep: { type: 'string' },
      forma_pagamento: { type: 'string', description: 'SO para cliente que NUNCA comprou. Consumidor final: SO pix ou cartão. Revendedor: pix, dinheiro, cartão, boleto ou a prazo. Cliente que ja comprou: omita — o sistema usa a do ultimo pedido (so envie se o cliente pedir para mudar).' },
      dia_entrega: { type: 'string', description: 'NAO pergunte: a entrega segue a rota do cliente. Envie so se o proprio cliente pediu um dia especifico.' },
      horario: { type: 'string' },
      observacoes: { type: 'string' },
      cupom: { type: 'string', description: 'codigo de cupom de desconto, SOMENTE se o cliente informar ou se o contexto da conversa (bloco ESTE CLIENTE / mensagem de resgate) disser que ele tem um cupom' },
    },
    // nov/2026: nome/documento/endereco/tipo NAO sao mais obrigatorios no schema — para
    // cliente ja cadastrado o sistema completa pelo cadastro (registrarPedido). Para
    // cliente novo a validacao continua no servidor e devolve o que falta.
    required: ['itens'],
  },
};

// Ferramenta EXTRA (só Instagram): gera a cobrança PIX do pedido já registrado e envia o QR + copia-e-cola ao cliente.
const PIX_TOOL: any = {
  name: 'gerar_pix',
  description: 'Gera uma cobrança PIX para o pedido JÁ REGISTRADO nesta conversa e ENVIA automaticamente o QR Code (imagem) + o código copia-e-cola ao cliente para ele pagar. Use SOMENTE depois de já ter chamado registrar_pedido nesta conversa E o cliente confirmar que quer pagar por PIX. Não precisa de parâmetros: o valor vem do pedido registrado. Depois de chamar, NÃO reescreva nem reenvie o código PIX (o sistema já enviou); apenas avise o cliente que é só pagar e que a confirmação é automática.',
  input_schema: { type: 'object', properties: {}, required: [] },
};

// Ferramenta EXTRA: gera um LINK de pagamento por CARTAO DE CREDITO / GOOGLE PAY para o
// pedido ja registrado nesta conversa e envia o link ao cliente. Vale para Instagram e
// WhatsApp (no DM/chat nao da para renderizar o botao do Google Pay -> precisa de link).
const CARD_LINK_TOOL: any = {
  name: 'gerar_link_pagamento',
  description: 'Gera e ENVIA ao cliente um LINK seguro para pagar o pedido JA REGISTRADO nesta conversa com CARTAO DE CREDITO ou GOOGLE PAY (a vista, sem parcelamento). Use SOMENTE depois de ja ter chamado registrar_pedido nesta conversa E o cliente dizer que quer pagar no cartao (ou no Google Pay). Nao precisa de parametros: o valor vem do pedido registrado. Depois de chamar, NAO reescreva o link (o sistema ja enviou); apenas avise o cliente, de forma curta, que e so abrir o link e pagar, e que a confirmacao e automatica.',
  input_schema: { type: 'object', properties: {}, required: [] },
};

// Ferramenta EXTRA (só Instagram, out/2026): grava o WhatsApp que o cliente informou no Direct.
// Quem chega pelo Instagram nao tem telefone; sem ele fica fora de repescagem, avisos e cobranca.
const WHATSAPP_TOOL: any = {
  name: 'salvar_whatsapp',
  description: 'Grava o WhatsApp (celular com DDD) e o nome que o cliente informou nesta conversa do Instagram. Use assim que o cliente mandar o numero. O sistema valida o numero e guarda no cadastro; se responder que e invalido, peca de novo com DDD. Depois de salvar, confirme em poucas palavras e siga o atendimento.',
  input_schema: { type: 'object', properties: {
    numero: { type: 'string', description: 'WhatsApp com DDD, como o cliente escreveu (ex.: 62 99999-1234)' },
    nome: { type: 'string', description: 'Nome do cliente, se ele tiver dito. Opcional.' },
  }, required: ['numero'] },
};

// Garante a tabela de vínculo pedido<->cobrança PIX do Instagram (idempotente).
async function ensureIgPixTable(): Promise<void> {
  try {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS instagram_pix (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id varchar,
      sales_card_id varchar,
      order_number varchar,
      igsid varchar,
      customer_name varchar,
      customer_document varchar,
      total numeric(12,2),
      charge_id varchar,
      txid varchar,
      status varchar DEFAULT 'registered',
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      paid_at timestamptz
    )`);
  } catch {}
}

function brl(v: any) { const n = Number(v); return isNaN(n) ? String(v) : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }
function onlyDigits(s: any) { return String(s || '').replace(/\D/g, ''); }

// ===== Helpers do registrar_pedido =====
function rid() { return Math.random().toString(36).slice(2, 10); }
function _num(v: any) { const n = Number(v); return isNaN(n) ? 0 : n; }
// Consumidor: varejo (< limite) ou atacado (>= limite). Limite = mínimo do atacado em
// Canais > Hotsite > Configurações (padrão R$ 200). Fallback para price padrão.
function priceConsumer(p: any, table: 'retail' | 'wholesale') {
  if (table === 'wholesale') return _num(p.wholesale_price != null ? p.wholesale_price : p.price);
  return _num(p.retail_price != null ? p.retail_price : p.price);
}
// Revenda: tabela por região (Goiânia / interior GO / Brasília). Fallback para price padrão.
function priceRevenda(p: any, regiao: string) {
  if (regiao === 'interior') return _num(p.resale_interior_price != null ? p.resale_interior_price : p.price);
  if (regiao === 'brasilia') return _num(p.resale_brasilia_price != null ? p.resale_brasilia_price : p.price);
  return _num(p.resale_goiania_price != null ? p.resale_goiania_price : p.price);
}
// paymentMethodEnum só aceita a_vista|boleto|pix. Demais (dinheiro/cartão/a prazo) -> a_vista; intenção real fica nas notas.
function mapPayment(v: any): string {
  const s = String(v || '').toLowerCase();
  if (s.includes('pix')) return 'pix';
  if (s.includes('boleto')) return 'boleto';
  return 'a_vista';
}
// routeDay em forma longa (segunda..domingo). hoje/amanhã relativos ao fuso de Brasília (UTC-3).
function mapWeekday(dateStr: any): string {
  const l = String(dateStr || '').toLowerCase();
  if (l.includes('segunda')) return 'segunda';
  if (l.includes('terca') || l.includes('terça')) return 'terca';
  if (l.includes('quarta')) return 'quarta';
  if (l.includes('quinta')) return 'quinta';
  if (l.includes('sexta')) return 'sexta';
  if (l.includes('sabado') || l.includes('sábado')) return 'sabado';
  if (l.includes('domingo')) return 'domingo';
  const days = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
  const dowBR = new Date(Date.now() - 3 * 3600 * 1000).getUTCDay();
  if (l.includes('hoje')) return days[dowBR];
  if (l.includes('amanha') || l.includes('amanhã')) return days[(dowBR + 1) % 7];
  return 'segunda';
}

export async function resolveCustomerId(ctx: any, documento?: string): Promise<string | null> {
  // Instagram (out/2026): ctx.phone e o IGSID, nao um telefone. Se o cliente ja informou o
  // WhatsApp, tenta identificar por ele primeiro; sem achar, segue a busca antiga (cadastros
  // antigos do Instagram guardaram o IGSID no telefone).
  if (ctx && String(ctx.channel || '') === 'instagram' && ctx.whatsapp && !ctx.__porWhatsapp) {
    const r = await resolveCustomerId({ ...ctx, phone: ctx.whatsapp, __porWhatsapp: true }, documento);
    if (r) return r;
  }
  if (documento) {
    const d = onlyDigits(documento);
    try {
      const r: any = await db.execute(sql`SELECT id FROM customers WHERE regexp_replace(COALESCE(cnpj,''),'[^0-9]','','g')=${d} OR regexp_replace(COALESCE(cpf,''),'[^0-9]','','g')=${d} LIMIT 1`);
      if (r.rows?.[0]?.id) return r.rows[0].id;
    } catch {}
  }
  // ATENCAO: ctx.customerId vem de chat_conversations.customer_id, que aponta para
  // chat_customers — NAO para customers (o cadastro do ERP, onde estao pedidos, titulos
  // e boletos). Sao tabelas diferentes, com ids diferentes. Usar aquele id direto fazia
  // toda consulta de pedido/boleto voltar vazia. Por isso: so vale se existir no ERP.
  if (ctx?.customerId && await existeNoErp(ctx.customerId)) return ctx.customerId;
  // Vinculo feito pela IA nesta conversa (vincular_cliente, com prova) — vale mais que o telefone.
  if (ctx?.erpCustomerId && await existeNoErp(String(ctx.erpCustomerId))) return String(ctx.erpCustomerId);
  if (ctx?.conversationId) {
    try {
      const { clienteVinculadoDaConversa } = await import('./ia-cliente-cadastro');
      const v = await clienteVinculadoDaConversa(String(ctx.conversationId));
      if (v) { ctx.erpCustomerId = v; return v; }
    } catch {}
  }

  const d = onlyDigits(ctx?.phone);
  // 1) O cliente chegou respondendo um DISPARO nosso (aviso de pedido, cobranca, rota).
  //    O disparo sabe exatamente para quem foi.
  try {
    if (d.length >= 8) {
      const r: any = await db.execute(sql`SELECT customer_id FROM official_dispatches
        WHERE right(customer_phone, 8) = ${d.slice(-8)} AND customer_id IS NOT NULL
          AND sent_at > now() - interval '30 days'
        ORDER BY sent_at DESC LIMIT 1`);
      const id = r.rows?.[0]?.customer_id;
      if (id && await existeNoErp(String(id))) return String(id);
    }
  } catch {}
  // 2) Telefone do cadastro (DDD + 8 finais, para casar com e sem o 9o digito).
  try {
    if (d.length >= 8) {
      // Mesmo telefone em varios cadastros (ex.: socio com 3 empresas): fica com o que
      // COMPROU por ultimo — e dele que o cliente fala quando pede "meu ultimo pedido".
      const r: any = await db.execute(sql`SELECT c.id FROM customers c
        WHERE right(regexp_replace(COALESCE(c.phone,''),'[^0-9]','','g'), 8) = ${d.slice(-8)}
          AND COALESCE(c.is_active, true) = true
        ORDER BY (SELECT max(COALESCE(sc.completed_date, sc.updated_at)) FROM sales_cards sc
                  WHERE sc.customer_id = c.id AND COALESCE(sc.status,'') NOT IN ('cancelled','telemarketing')
                    AND (sc.completed_date IS NOT NULL OR COALESCE(sc.status,'') IN ('blocked','completed','invoiced'))) DESC NULLS LAST,
                 c.updated_at DESC NULLS LAST
        LIMIT 1`);
      if (r.rows?.[0]?.id) return String(r.rows[0].id);
    }
  } catch {}
  // 3) Telefone CONFIRMADO pelo cliente (phone_verifications) ou campo de telefone com
  //    mais de um numero. Sem isso cliente ativo com WhatsApp diferente do 1o telefone
  //    do cadastro era tratado como desconhecido e o robo pedia o cadastro inteiro.
  try {
    const { clientePorTelefone } = await import('./ia-cliente-cadastro');
    const id = await clientePorTelefone(d);
    if (id) return id;
  } catch {}
  return null;
}

async function existeNoErp(id: string): Promise<boolean> {
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM customers WHERE id = ${id} LIMIT 1`);
    return !!r.rows?.length;
  } catch { return false; }
}

// Pausa da IA numa conversa (setada por transferir_humano). Expira em 'ia_pausa_horas'
// (padrao 24h). Valores legados ('1') seguem pausados ate serem limpos pela rota
// /api/admin/ia-atendimento/retomar.
export async function iaPausada(conversationId: string): Promise<boolean> {
  // FASE 0: uma leitura so, para todo o sistema (ver server/mkt-fase0.ts).
  // Delegar aqui tambem conserta um defeito que estava no ar: a versao anterior usava
  // isNaN(Date.parse(v)) para reconhecer o valor legado '1' — e Date.parse('1') NAO e
  // NaN, vale 2001-01-01. Toda pausa legada era lida como vencida e a IA voltava a
  // responder exatamente nas conversas marcadas para ficarem paradas.
  try {
    const { iaPausadaConsistente } = await import('./mkt-fase0');
    return await iaPausadaConsistente(conversationId);
  } catch {
    // Sem o modulo, o seguro e considerar pausada quando existe qualquer marca.
    return (await getSetting('chat_ai_paused:' + conversationId, '')) !== '';
  }
}

// CONTEXTO DO AVISO QUE ORIGINOU A CONVERSA
// Quem responde "quero ver os produtos deste pedido" esta falando do pedido que NOS
// acabamos de confirmar por mensagem. Sem esse contexto no prompt, a IA nao sabe do que
// "este pedido" trata e pede o numero — para um cliente que acabou de recebe-lo.
async function contextoDoAviso(phone: string): Promise<string> {
  try {
    const d = onlyDigits(phone);
    if (d.length < 8) return '';
    const r: any = await db.execute(sql`
      SELECT template_label, params,
             to_char(sent_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS quando
      FROM official_dispatches
      WHERE right(customer_phone, 8) = ${d.slice(-8)}
        AND status IN ('enviada','entregue','lida','resposta')
        AND sent_at > now() - interval '48 hours'
      ORDER BY sent_at DESC LIMIT 3`);
    const linhas = (r.rows || []).map((x: any) => {
      const ps: any[] = Array.isArray(x.params) ? x.params : [];
      const rotulo: Record<string, string> = {
        pedido_confirmado: 'confirmamos o PEDIDO ' + (ps[1] || '') + ' no valor de ' + (ps[2] || ''),
        pedido_confirmado_debito: 'confirmamos o PEDIDO ' + (ps[1] || '') + ' (' + (ps[2] || '') + ') e avisamos que esta RETIDO por titulos em aberto: ' + (ps[3] || ''),
        pedido_confirmado_analise: 'confirmamos o PEDIDO ' + (ps[1] || '') + ' (' + (ps[2] || '') + '), em aprovacao interna da condicao ' + (ps[3] || ''),
        pedido_liberado: 'avisamos que o pedido foi LIBERADO',
        entrega_programada: 'avisamos a ENTREGA programada da NF ' + (ps[1] || '') + ' para ' + (ps[2] || ''),
        pedido_saiu_entrega: 'avisamos que o pedido ' + (ps[1] || '') + ' SAIU PARA ENTREGA',
        pedido_entregue: 'avisamos que o pedido ' + (ps[1] || '') + ' foi ENTREGUE',
        entrega_nao_realizada: 'avisamos que a entrega do pedido ' + (ps[1] || '') + ' NAO foi concluida: ' + (ps[2] || ''),
        // Pos-venda da entrega (app do entregador) — mesmo sentido, tom leve
        entrega_saiu: 'avisamos que o pedido ' + (ps[1] || '') + ' SAIU PARA ENTREGA e chega hoje',
        entrega_feita: 'avisamos que o pedido ' + (ps[1] || '') + ' foi ENTREGUE e pedimos que conte se algo veio diferente',
        entrega_devolvida: 'avisamos que a entrega do pedido ' + (ps[1] || '') + ' NAO pode ser concluida e que vamos priorizar uma NOVA ROTA (o cliente pode querer combinar horario)',
        pos_entrega_2d: 'perguntamos, dois dias depois da entrega, se deu tudo certo com o pedido ' + (ps[1] || '') + ' (e se precisa de algo)',
        cobranca_vencimento: 'avisamos o VENCIMENTO do titulo ' + (ps[1] || '') + ' (' + (ps[2] || '') + ') em ' + (ps[3] || ''),
        cobranca_vencida: 'cobramos o titulo ' + (ps[1] || '') + ' (' + (ps[2] || '') + ') vencido em ' + (ps[3] || ''),
        visita_rota_dia: 'avisamos a VISITA do vendedor ' + (ps[1] || '') + ' para ' + (ps[2] || ''),
      };
      const txt = rotulo[String(x.template_label)] || ('enviamos o aviso ' + x.template_label);
      return '- ' + x.quando + ': ' + txt;
    });
    if (!linhas.length) return '';
    return [
      '# O QUE NOS JA AVISAMOS ESTE CLIENTE (ultimas 48h)',
      ...linhas,
      'Quando o cliente disser "este pedido", "meu pedido", "essa entrega" ou "essa cobranca",',
      'ele esta falando DISSO — nao peca o numero do pedido, ja o temos. Use consultar_pedido',
      'para os detalhes (produtos, valor, situacao) e segunda_via para 2a via de titulos.',
    ].join('\n');
  } catch { return ''; }
}

// O cliente esta respondendo a um disparo nosso? Duas condicoes: houve disparo para este
// telefone na janela (ia_disparo_horas, padrao 48h) e NENHUM humano escreveu nesta conversa
// nos ultimos ia_disparo_humano_min (padrao 30) minutos.
async function respostaADisparo(conversationId: string, phone: string): Promise<boolean> {
  try {
    if ((await getSetting('ia_disparo_reabre', 'on')) !== 'on') return false;
    const d = onlyDigits(phone);
    if (d.length < 8) return false;
    const horas = Math.max(1, parseInt(await getSetting('ia_disparo_horas', '48'), 10) || 48);
    const disp: any = await db.execute(sql`SELECT 1 FROM official_dispatches
      WHERE right(customer_phone, 8) = ${d.slice(-8)}
        AND status IN ('enviada','entregue','lida','resposta')
        AND sent_at > now() - make_interval(hours => ${horas}) LIMIT 1`);
    if (!disp.rows?.length) return false;

    const mins = Math.max(1, parseInt(await getSetting('ia_disparo_humano_min', '30'), 10) || 30);
    const hum: any = await db.execute(sql`SELECT 1 FROM chat_messages
      WHERE conversation_id = ${conversationId}
        AND sender_type <> 'customer'
        AND COALESCE(sender_id,'') NOT LIKE 'agent:%'
        AND COALESCE(sender_id,'') <> 'system'
        AND created_at > now() - make_interval(mins => ${mins}) LIMIT 1`);
    return !hum.rows?.length;
  } catch { return false; }
}

// Limpa a pausa de uma conversa (ou de todas as legadas '1').
export async function limparPausa(conversationId?: string): Promise<number> {
  try {
    if (conversationId) {
      await db.execute(sql`DELETE FROM system_settings WHERE key IN (${'chat_ai_paused:' + conversationId}, ${'ia_robo_avisado:' + conversationId})`);
      return 1;
    }
    const r: any = await db.execute(sql`DELETE FROM system_settings WHERE key LIKE 'chat_ai_paused:%' AND value = '1' RETURNING key`);
    return (r.rows || []).length;
  } catch { return 0; }
}

// exportada para o harness de teste conseguir chamar uma ferramenta isolada.
export async function execTool(name: string, input: any, ctx: any): Promise<string> {
  try {
    if (name === 'transferir_humano') {
      // 📱 INSTAGRAM (nov/2026) — no Direct NAO existe caminho de volta: o ChatCenter so
      // fala por WhatsApp. Transferir sem telefone deixava o cliente conversando sozinho
      // com a IA pausada por 24h, enquanto o atendente escrevia mensagens que nunca saiam.
      // Entao, no Instagram, a transferencia so conclui depois que tivermos o contato.
      if (String(ctx?.channel || '') === 'instagram' && ctx?.conversationId) {
        let wa: string | null = null;
        try {
          const { whatsappDaConversa } = await import('./ig-whatsapp');
          wa = await whatsappDaConversa(ctx.conversationId);
        } catch { /* sem leitura, segue pedindo o numero */ }
        if (!wa) {
          const fone = await (async () => {
            try {
              const { foneDaEquipeFormatado } = await import('./ig-whatsapp');
              return await foneDaEquipeFormatado();
            } catch { return '(62) 99578-2812'; }
          })();
          return 'AINDA NAO TRANSFERI — preciso do contato primeiro.'
            + ' Diga ao cliente, de forma simpatica e curta, que voce vai passar para um atendente e que o'
            + ' atendimento continua pelo WhatsApp (e por la que a equipe consegue responder, confirmar o pedido'
            + ' e acompanhar a entrega). Peca o NOME e o WHATSAPP COM DDD.'
            + ' Quando ele responder, chame salvar_whatsapp com numero e nome, e so entao chame transferir_humano de novo.'
            + ' Se ele NAO quiser passar o numero, nao insista: de o WhatsApp da Honest ' + fone
            + ' para ele chamar a equipe por la, e siga ajudando no que puder.'
            + ' NUNCA prometa que um atendente vai responder aqui pelo Direct — ninguem consegue responder por aqui.';
        }
      }
      if (ctx?.conversationId) {
        // Grava o INSTANTE da transferencia (antes gravava '1' e nada limpava: a conversa e
        // unica por telefone, entao aquele cliente nunca mais era atendido pela IA).
        await setSetting('chat_ai_paused:' + ctx.conversationId, new Date().toISOString());
        try { await db.execute(sql`UPDATE chat_conversations SET status='assigned' WHERE id=${ctx.conversationId}`); } catch {}
        // Modo "IA na frente": a conversa nao entrou na fila no primeiro contato, entao
        // e AGORA que ela vai para um atendente. O repasse e DIRIGIDO: se o dono da
        // carteira do cliente estiver online, a conversa vai para ele em modo exclusivo
        // (so ele le e responde) e ele tem ia_handoff_min para responder; senao vai para
        // qualquer atendente online.
        try {
          if ((await getSetting('ia_front_line', 'off')) === 'on') {
            const { handoffParaHumano } = await import('./ia-fila');
            // No Instagram passamos o WHATSAPP, nao o IGSID. E o que o atendente precisa
            // para ligar de volta, e e o que faz `donoDaCarteira` conseguir casar o cliente
            // com a carteira dele (a busca e por DDD + 8 ultimos digitos no cadastro).
            let _foneHandoff = String(ctx.phone || '');
            if (String(ctx?.channel || '') === 'instagram') {
              try {
                const { whatsappDaConversa } = await import('./ig-whatsapp');
                const _wa = await whatsappDaConversa(ctx.conversationId);
                if (_wa) _foneHandoff = _wa;
              } catch { /* sem numero, segue com o id do Instagram */ }
            }
            const h = await handoffParaHumano(ctx.conversationId, _foneHandoff, String(input?.motivo || ''));
            if (h?.foraExpediente) {
              return 'OK: conversa registrada, MAS hoje NAO e dia util (fim de semana ou feriado) e nao ha atendimento humano. Explique isso ao cliente de forma simpatica, diga que um atendente entra em contato ' + (h.retorno || 'no proximo dia util') + ', e se despeça. NAO prometa retorno hoje.';
            }
            if (h?.semAtendente) {
              return 'OK: conversa liberada para atendimento humano. Neste momento TODOS os atendentes estao ocupados. Diga ao cliente, de forma simpatica e curta, que todos os atendentes estao ocupados no momento e que ele sera atendido em breve. NAO prometa horario. Depois pare de responder.';
            }
            if (h && h.ok === false) {
              return 'OK: conversa liberada para atendimento humano. Avise o cliente que a solicitacao foi registrada e que um atendente retorna assim que possivel. Pare de responder.';
            }
          }
        } catch (e: any) { console.error('[AGENT-RUNTIME] repasse pos-transferencia', e?.message || e); }
      }
      if (String(ctx?.channel || '') === 'instagram') {
        return 'OK: conversa transferida. Confirme ao cliente, em poucas palavras, que um atendente vai chamar ele NO WHATSAPP que ele informou. NAO diga que alguem responde aqui pelo Direct. Depois pare de responder.';
      }
      return 'OK: conversa transferida para atendimento humano. Pare de responder e informe o cliente que um atendente assumirá em instantes.';
    }
    if (name === 'buscar_boleto') {
      const cid = await resolveCustomerId(ctx, input?.documento);
      if (!cid) return 'Cliente não identificado. Peça o CPF/CNPJ para localizar o boleto.';
      const r: any = await db.execute(sql`SELECT id, valor_original, data_vencimento, status, linha_digitavel FROM boleto_charges WHERE customer_id=${cid} AND COALESCE(status,'') NOT IN ('liquidado','cancelado','pago') ORDER BY created_at DESC LIMIT 1`);
      const b = r.rows?.[0];
      if (!b) return 'Nenhum boleto em aberto encontrado para este cliente.';
      return `Boleto em aberto encontrado. Valor: ${brl(b.valor_original)}; Vencimento: ${b.data_vencimento ? new Date(b.data_vencimento).toLocaleDateString('pt-BR') : '-'}; Link de pagamento (boleto+PIX): ${APP_URL}/api/boleto-view/${b.id} . Envie esse link ao cliente.`;
    }
    if (name === 'consultar_debitos') {
      const cid = await resolveCustomerId(ctx, input?.documento);
      const d = onlyDigits(input?.documento);
      let row: any = null;
      // Fonte 2.0 (Contas a Receber), NAO mais overdue_debts (Omie desligado). REGRA ÚNICA: divida-viva.ts.
      if (cid) { const r: any = await db.execute(sql`SELECT max(r.customer_name) AS client_name, sum(r.amount - coalesce(r.amount_paid,0)) AS total_amount, max(((now() AT TIME ZONE 'America/Sao_Paulo')::date - (r.due_date)::date)) AS max_days_overdue FROM receivables r WHERE r.customer_id=${cid} AND ${whereDebitoVivoSql('r')} HAVING sum(r.amount - coalesce(r.amount_paid,0)) > 0`); row = r.rows?.[0]; }
      if (!row && d) { const r: any = await db.execute(sql`SELECT max(r.customer_name) AS client_name, sum(r.amount - coalesce(r.amount_paid,0)) AS total_amount, max(((now() AT TIME ZONE 'America/Sao_Paulo')::date - (r.due_date)::date)) AS max_days_overdue FROM receivables r WHERE regexp_replace(COALESCE(r.customer_document,''),'[^0-9]','','g')=${d} AND ${whereDebitoVivoSql('r')} HAVING sum(r.amount - coalesce(r.amount_paid,0)) > 0`); row = r.rows?.[0]; }
      if (!row) return 'Nenhum débito vencido encontrado para este cliente.';
      return `Débitos em aberto: total ${brl(row.total_amount)}; atraso máximo ${row.max_days_overdue || 0} dias.`;
    }
    if (name === 'enviar_material' && FOTOS_PRODUTO[String(input?.material || '').trim()]) {
      const qual = String(input?.material || '').trim();
      if (!ctx?.sendImage) return 'Este canal nao envia imagem. Descreva o sabor em uma frase curta.';
      const base = String(ctx?.conversationId || ctx?.phone || '') + ':' + qual + ':';
      const opcoes = FOTOS_PRODUTO[qual];
      const livre = opcoes.find(f => !_materialEnviado.has(base + f));
      if (!livre) return `As fotos de ${qual.replace('foto_', '').replace(/_/g, ' ')} ja foram enviadas nesta conversa. Nao envie de novo; siga o atendimento.`;
      const r: any = await ctx.sendImage(`${APP_URL}/campanhas/produtos/foto-${livre}.jpg`);
      if (r && r.success === false) return `Nao consegui enviar a foto (${String(r.error || 'erro').slice(0, 80)}). Siga por texto, curto.`;
      // Ensaio (testar-resposta) devolve {dry:true}: nao marca como enviado — antes o ensaio
      // bloqueava o envio de verdade da mesma imagem na conversa por 7 dias (caso Le Flower, 15/12).
      if (!(r && r.dry)) _materialEnviado.set(base + livre, Date.now());
      return `OK: a foto (${qual}, garrafa de 350 ml) JA FOI ENVIADA. Nao descreva a imagem; o sabor tambem existe em 900 ml.`;
    }
    if (name === 'enviar_material') {
      const qual = String(input?.material || '').trim();
      const m = MATERIAIS_CAMPANHA[qual];
      if (!m) return 'Material invalido. Use "card", "tabela", "card_revenda", "tabela_revenda" ou uma foto: ' + Object.keys(FOTOS_PRODUTO).join(', ') + '.';
      const chave = String(ctx?.conversationId || ctx?.phone || '') + ':' + qual;
      const antes = _materialEnviado.get(chave);
      if (antes && Date.now() - antes < 7 * 24 * 3600e3) return `O ${qual} ja foi enviado nesta conversa. Nao envie de novo; siga o atendimento.`;
      if (!ctx?.sendImage) return 'Este canal nao envia imagem. Passe as informacoes por texto, de forma curta.';
      const r: any = await ctx.sendImage(`${APP_URL}/campanhas/${m.arquivo}`);
      if (r && r.success === false) return `Nao consegui enviar a imagem (${String(r.error || 'erro').slice(0, 80)}). Passe as informacoes por texto, de forma curta.`;
      if (!(r && r.dry)) _materialEnviado.set(chave, Date.now());
      return `OK: a imagem (${qual}) JA FOI ENVIADA ao cliente. Nao descreva a imagem; continue com uma pergunta curta.`;
    }
    if (name === 'consultar_produto') {
      const termo = String(input?.termo || '').trim();
      if (!termo) return 'Informe o nome do produto.';
      const _stop = new Set(['de','da','do','com','e','a','o','os','as','para','por','sabor','ml','l','un','und']);
    const _norm = (x: any) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const _tokens = _norm(termo).split(/[^0-9a-z]+/).filter((t: string) => t.length >= 2 && !_stop.has(t));
    const _comFicha = await temTabelaFichas();
    const _all: any = _comFicha
      ? await db.execute(sql`SELECT p.name, p.price, p.retail_price, p.resale_goiania_price, p.stock, p.available_for_sale, (d.product_id IS NOT NULL) AS tem_ficha FROM products p LEFT JOIN product_datasheets d ON d.product_id = p.id WHERE p.is_active=true AND p.internal_only = false ORDER BY p.name`)
      : await db.execute(sql`SELECT name, price, retail_price, resale_goiania_price, stock, available_for_sale, false AS tem_ficha FROM products WHERE is_active=true AND internal_only = false ORDER BY name`);
    const _rows0 = (_all.rows || []).filter((p: any) => { const n = _norm(p.name); return _tokens.length ? _tokens.every((t: string) => n.includes(t)) : n.includes(_norm(termo)); }).slice(0, 8);
    const r: any = { rows: _rows0 };
      if (!r.rows?.length) return `Nenhum produto encontrado com "${termo}".`;
      // DISPONIBILIDADE (set/2026): o produto continua aparecendo na consulta — o cliente
      // pode ter perguntado por ele — mas a resposta avisa a IA que NAO da para vender.
      return r.rows.map((p: any) => `${p.name}: varejo ${brl(p.retail_price || p.price)}${p.resale_goiania_price ? '; revenda ' + brl(p.resale_goiania_price) : ''}${p.stock != null ? '; estoque ' + p.stock : ''}${p.available_for_sale === false ? '; ⚠️ AINDA NAO DISPONIVEL — nao pode ser vendido; informe o cliente e ofereca outro sabor' : ''}${p.tem_ficha ? '; TEM ficha tecnica (use consultar_ficha_tecnica para composicao/nutricional/validade)' : ''}`).join(' | ');
    }
    if (name === 'consultar_ficha_tecnica') return await consultarFichaTecnica(input || {});
    if (name === 'consultar_pedido') return await consultarPedido(input || {}, ctx);
    if (name === 'registrar_indicacao') { const { registrarIndicacao } = await import('./ia-indicacao'); return await registrarIndicacao(input || {}, ctx); }
    if (name === 'consultar_financeiro') { const { consultarFinanceiro } = await import('./ia-financeiro'); return await consultarFinanceiro(ctx, input || {}); }
    if (name === 'enviar_boleto') { const { enviarBoleto } = await import('./ia-financeiro'); return await enviarBoleto(ctx, input || {}); }
    if (name === 'enviar_nota_fiscal') { const { enviarNotaFiscal } = await import('./ia-financeiro'); return await enviarNotaFiscal(ctx, input || {}); }
    if (name === 'segunda_via') return await segundaVia(input || {}, ctx);
    if (name === 'salvar_dados_cliente') {
      const fone = String(ctx?.phone || '');
      if (String(ctx?.channel || '') === 'instagram' && !(ctx as any)?.whatsapp) return 'Sem WhatsApp do cliente ainda: nada salvo. Siga o atendimento.';
      const foneOk = String((ctx as any)?.whatsapp || fone);
      let cid: string | null = null;
      try { cid = await resolveCustomerId(ctx, undefined); } catch {}
      const m = await import('./ia-contato');
      const feito: string[] = [];
      if (input?.nome_contato) { if (await m.salvarContato({ fone: foneOk, nome: String(input.nome_contato), customerId: cid })) feito.push('contato: ' + String(input.nome_contato)); }
      if (input?.cargo) { if (await m.salvarNota({ fone: foneOk, texto: 'Cargo/funcao de ' + (input?.nome_contato || (await m.contatoDoTelefone(foneOk)) || 'quem escreve') + ': ' + String(input.cargo), tipo: 'cargo', customerId: cid, conversationId: ctx?.conversationId })) feito.push('cargo'); }
      if (input?.informacao) { if (await m.salvarNota({ fone: foneOk, texto: String(input.informacao), customerId: cid, conversationId: ctx?.conversationId })) feito.push('informacao'); }
      return feito.length ? 'Salvo (' + feito.join(', ') + '). Nao comente isso com o cliente; siga o atendimento.' : 'Nada para salvar. Siga o atendimento.';
    }
    if (name === 'salvar_whatsapp') {
      const { salvarWhatsappDaConversa } = await import('./ig-whatsapp');
      let erpId: string | null = null;
      try { erpId = await resolveCustomerId(ctx, undefined); } catch {}
      const r = await salvarWhatsappDaConversa({ conversationId: ctx?.conversationId, numero: String(input?.numero || ''), nome: input?.nome ? String(input.nome) : null, erpCustomerId: erpId, igsid: String(ctx?.channel || '') === 'instagram' ? String(ctx?.phone || '') : null });
      if (!r.ok) return 'Numero invalido: "' + String(input?.numero || '') + '". Peca de novo o WhatsApp com DDD (ex.: 62 99999-1234).';
      if (ctx) (ctx as any).whatsapp = r.numero;
      return 'WhatsApp salvo: ' + r.numero + (r.nomeSalvo ? ' (nome: ' + r.nomeSalvo + ')' : '')
        + '. Confirme ao cliente em poucas palavras e siga o atendimento. Use esse numero no campo telefone do registrar_pedido.'
        + ' Se o cliente tinha pedido para falar com um atendente, chame transferir_humano agora.';
    }
    if (name === 'registrar_pedido') return await registrarPedido(input || {}, ctx);
    if (name === 'buscar_cliente') { const { buscarCliente } = await import('./ia-cliente-cadastro'); return await buscarCliente(input || {}); }
    if (name === 'vincular_cliente') { const { vincularCliente } = await import('./ia-cliente-cadastro'); return await vincularCliente(input || {}, ctx); }
    if (name === 'gerar_pix') return await gerarPix(input || {}, ctx);
    if (name === 'gerar_link_pagamento') return await gerarLinkPagamento(input || {}, ctx);
    return 'Ferramenta desconhecida.';
  } catch (e: any) { return 'Erro ao executar ferramenta: ' + (e?.message || String(e)).slice(0, 120); }
}

// A tabela de fichas e criada no boot (product-datasheet-routes). Enquanto ela nao
// existir — deploy novo, banco de dev — o JOIN derrubaria o consultar_produto, que
// funciona ha meses. Entao se checa uma vez e se guarda o resultado.
let _fichasTabelaOk: boolean | null = null;
async function temTabelaFichas(): Promise<boolean> {
  if (_fichasTabelaOk !== null) return _fichasTabelaOk;
  try {
    const r: any = await db.execute(sql`SELECT to_regclass('public.product_datasheets') AS t`);
    _fichasTabelaOk = !!r.rows?.[0]?.t;
  } catch { _fichasTabelaOk = false; }
  return _fichasTabelaOk;
}

// Le a ficha tecnica (PDF) anexada ao produto no catalogo e devolve o texto extraido
// para o agente responder composicao/nutricional/validade com a fonte oficial.
// Duas buscas, nessa ordem: (1) por nome do produto, do jeito que o consultar_produto
// casa; (2) se nada casar pelo nome, por ATRIBUTO dentro do texto da ficha — o cliente
// pergunta "qual e sem acucar?" sem citar produto nenhum.
// Nunca resume nem interpreta aqui: devolve o texto cru e deixa a leitura com o modelo.
async function consultarFichaTecnica(input: any): Promise<string> {
  const termo = String(input?.termo || '').trim();
  if (!termo) return 'Informe o nome do produto ou o que voce quer saber.';
  const stop = new Set(['de','da','do','com','e','a','o','os','as','para','por','sabor','ml','l','un','und']);
  const norm = (x: any) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const tokens = norm(termo).split(/[^0-9a-z]+/).filter((t: string) => t.length >= 2 && !stop.has(t));

  if (!(await temTabelaFichas())) {
    return 'Nenhuma ficha tecnica cadastrada ainda. NAO invente dados de rotulo — diga ao cliente que vai confirmar com a equipe.';
  }
  const all: any = await db.execute(sql`
    SELECT p.id, p.name, d.file_name, d.extract_status, d.extracted_text,
           p.peso_bruto_g, p.peso_embalagem_g, p.diametro_cm, p.altura_cm,
           p.fardo_filas, p.fardo_por_fila, p.fardo_filme_g,
           p.palet_fardos_camada, p.palet_camadas, p.palet_tipo
    FROM products p LEFT JOIN product_datasheets d ON d.product_id = p.id
    WHERE p.is_active = true AND p.internal_only = false ORDER BY p.name`);
  const rows: any[] = all.rows || [];
  if (!rows.length) return 'Catalogo vazio.';

  let achados = rows.filter((p: any) => {
    const n = norm(p.name);
    return tokens.length ? tokens.every((t: string) => n.includes(t)) : n.includes(norm(termo));
  });

  let porAtributo = false;
  if (!achados.length) {
    porAtributo = true;
    achados = rows.filter((p: any) => {
      if (!p.extracted_text) return false;
      const t = norm(p.extracted_text);
      return tokens.length ? tokens.every((k: string) => t.includes(k)) : t.includes(norm(termo));
    });
    if (!achados.length) {
      return `Nao encontrei produto nem ficha tecnica com "${termo}". Confirme o nome do produto com o cliente (use consultar_produto) ou diga que vai checar com a equipe.`;
    }
  }

  // LOGÍSTICA (set/2026): peso, medidas, fardo e palete vêm do CADASTRO do produto,
  // não do PDF — e valem mesmo para produto sem ficha anexada.
  const logisticaDe = (p: any) => textoLogistica({
    pesoBrutoG: p.peso_bruto_g, pesoEmbalagemG: p.peso_embalagem_g, diametroCm: p.diametro_cm, alturaCm: p.altura_cm,
    fardoFilas: p.fardo_filas, fardoPorFila: p.fardo_por_fila, fardoFilmeG: p.fardo_filme_g,
    paletFardosCamada: p.palet_fardos_camada, paletCamadas: p.palet_camadas, paletTipo: p.palet_tipo,
  });
  const comFicha = achados.filter((p: any) => p.extracted_text || p.file_name);
  if (!comFicha.length) {
    const comLogistica = achados.filter((p: any) => logisticaDe(p));
    if (comLogistica.length) {
      return comLogistica.slice(0, 3).map((p: any) =>
        `[${p.name}] Sem ficha técnica (PDF) anexada — só dados LOGÍSTICOS do cadastro: ${logisticaDe(p)} Ficha logística em PDF: ${APP_URL}/api/public/products/${p.id}/ficha-logistica . Para composição/nutricional, diga que vai confirmar com a equipe.`
      ).join('\n\n');
    }
  }
  if (!comFicha.length) {
    const nomes = achados.slice(0, 5).map((p: any) => p.name).join(', ');
    return `Sem ficha tecnica anexada para: ${nomes}. NAO invente dados de rotulo — diga ao cliente que vai confirmar essa informacao com a equipe.`;
  }

  // Uma ficha inteira ja e bastante texto; com varias o prompt estoura sem ganho.
  const limite = comFicha.length === 1 ? 12000 : 4000;
  const partes = comFicha.slice(0, 3).map((p: any) => {
    const link = `${APP_URL}/api/public/products/${p.id}/ficha-tecnica`;
    const logistica = logisticaDe(p);
    const blocoLogistica = logistica ? `\nLOGÍSTICA (cadastro): ${logistica} Ficha logística em PDF: ${APP_URL}/api/public/products/${p.id}/ficha-logistica` : '';
    if (!p.extracted_text) {
      return `### ${p.name}\nFicha anexada (${p.file_name}), mas o PDF nao tem texto legivel (provavelmente digitalizado). Envie o link ao cliente e nao afirme nada sobre o conteudo: ${link}${blocoLogistica}`;
    }
    return `### ${p.name}\nPDF para enviar ao cliente: ${link}${blocoLogistica}\nCONTEUDO DA FICHA TECNICA:\n${String(p.extracted_text).slice(0, limite)}`;
  });

  const cabecalho = porAtributo
    ? `Nenhum produto casou pelo nome; estas fichas mencionam "${termo}":`
    : 'Ficha tecnica oficial (responda SO com o que estiver escrito abaixo):';
  const sobra = comFicha.length > 3 ? `\n\n(+${comFicha.length - 3} outros produtos tambem casaram — peca ao cliente para especificar.)` : '';
  return `${cabecalho}\n\n${partes.join('\n\n')}${sobra}`;
}

// Registra um pedido no pipeline de faturamento (PENDENTE; confirmação humana antes de faturar).
// Preço SEMPRE pela tabela oficial do catálogo conforme o perfil (consumidor varejo/atacado; revenda por região).
async function registrarPedido(input: any, ctx: any): Promise<string> {
  try {
    const inp = input || {};
    // nov/2026: cliente JA cadastrado (identificado pelo numero ou vinculado na conversa)
    // nao informa nada de cadastro — completa aqui com os dados do sistema. O que o cadastro
    // tem PREVALECE para nome/documento/tipo/regiao; endereco so entra se o modelo nao mandou.
    let clienteCadastro: any = null;
    try {
      const _cidPed = await resolveCustomerId(ctx, inp.documento);
      if (_cidPed) {
        const { dadosParaPedido } = await import('./ia-cliente-cadastro');
        clienteCadastro = await dadosParaPedido(_cidPed);
      }
    } catch {}
    // DISTRIBUIDOR (19/nov/2026): cliente da carteira Amorix nao recebe pedido pela IA.
    try {
      const _cidDist = await resolveCustomerId(ctx, inp.documento);
      if (_cidDist) {
        const { infoDistribuidorDoCliente } = await import('./distribuidor');
        const _d = await infoDistribuidorDoCliente(_cidDist);
        if (_d.sellout) return `Este cliente é atendido pela distribuidora ${_d.distribuidorNome || 'Amorix'}: NÃO registre pedido por aqui. Explique ao cliente, com simpatia, que os pedidos dele são feitos com a ${_d.distribuidorNome || 'Amorix'} (ou pela administração da Honest) e ofereça encaminhar o contato.`;
      }
    } catch {}
    if (clienteCadastro) {
      inp.nome = clienteCadastro.nome || inp.nome;
      if (clienteCadastro.documento) inp.documento = clienteCadastro.documento;
      if (!String(inp.endereco || '').trim()) inp.endereco = clienteCadastro.endereco;
      if (!String(inp.bairro || '').trim()) inp.bairro = clienteCadastro.bairro;
      if (!String(inp.cidade || '').trim()) inp.cidade = clienteCadastro.cidade;
      if (!onlyDigits(inp.cep)) inp.cep = clienteCadastro.cep;
      if (!onlyDigits(inp.telefone) && clienteCadastro.telefone) inp.telefone = clienteCadastro.telefone;
      inp.tipo_cliente = clienteCadastro.tipo;
      if (clienteCadastro.tipo === 'revenda') inp.regiao = clienteCadastro.regiao;
    }
    const tipo = String(inp.tipo_cliente || '').toLowerCase();
    const regiao = String(inp.regiao || '').toLowerCase();
    const itens: any[] = Array.isArray(inp.itens) ? inp.itens : [];
    // Completude (o produto pediu "pedido completo" antes de registrar).
    const faltando: string[] = [];
    if (!itens.length) faltando.push('itens (produto + quantidade)');
    if (!String(inp.nome || '').trim()) faltando.push('nome');
    // Cliente cadastrado: o card vai para o id dele — documento/bairro/cidade vazios no
    // cadastro nao travam o pedido (a equipe completa o cadastro no faturamento).
    if (!clienteCadastro) {
      if (!onlyDigits(inp.documento)) faltando.push('CPF/CNPJ');
      if (!String(inp.endereco || '').trim()) faltando.push('endereço (rua e número)');
      if (!String(inp.bairro || '').trim()) faltando.push('bairro');
      if (!String(inp.cidade || '').trim()) faltando.push('cidade');
    }
    // 15/dez/2026: quem ja comprou usa a forma do ULTIMO pedido; entrega e pela rota (sem dia).
    const _pagUlt = clienteCadastro?.pagamento || null;
    if (_pagUlt) {
      const _pedido = String(inp.forma_pagamento || '').trim();
      if (_pedido && mapPayment(_pedido) !== mapPayment(_pagUlt)) inp.observacoes = [inp.observacoes, 'Cliente pediu pagamento: ' + _pedido + ' (ultimo pedido: ' + _pagUlt + ')'].filter(Boolean).join(' | ');
      else inp.forma_pagamento = _pagUlt;
    }
    if (!String(inp.forma_pagamento || '').trim()) faltando.push('forma de pagamento (cliente sem pedido anterior)');
    if (!String(inp.dia_entrega || '').trim()) inp.dia_entrega = clienteCadastro?.rotaDia || '';
    if (tipo !== 'consumidor' && tipo !== 'revenda') faltando.push('tipo de cliente (consumidor ou revenda)');
    if (tipo === 'revenda' && !['goiania', 'interior', 'brasilia'].includes(regiao)) faltando.push('região da revenda (goiania, interior ou brasilia)');
    // Instagram: WhatsApp obrigatorio (out/2026). Usa o informado agora ou o ja salvo na conversa.
    const _ig = String(ctx?.channel || '') === 'instagram';
    if (_ig && !(clienteCadastro && onlyDigits(inp.telefone).length >= 10)) {
      const { normalizarWhatsappBR, whatsappDaConversa } = await import('./ig-whatsapp');
      const _tel = normalizarWhatsappBR(inp.telefone) || normalizarWhatsappBR(ctx?.whatsapp) || (await whatsappDaConversa(ctx?.conversationId));
      if (_tel) inp.telefone = _tel;
      else faltando.push(inp.telefone ? 'WhatsApp com DDD valido (o informado nao e um numero valido)' : 'WhatsApp do cliente com DDD (obrigatorio no Instagram)');
    }
    if (faltando.length) return 'Ainda faltam dados para registrar o pedido: ' + faltando.join('; ') + '. Pergunte ao cliente e só registre quando tiver tudo.'
      + (clienteCadastro ? '' : ' ANTES de pedir nome/documento/endereco: se o cliente disser que ja compra conosco, use buscar_cliente e vincular_cliente — cliente cadastrado nao preenche cadastro.');

    // Catálogo ativo + matcher por tokens (mesma lógica do consultar_produto).
    const _norm = (x: any) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const _stop = new Set(['de', 'da', 'do', 'com', 'e', 'a', 'o', 'os', 'as', 'para', 'por', 'sabor', 'ml', 'l', 'un', 'und', 'suco', 'sucos']);
    const _all: any = await db.execute(sql`SELECT name, price, retail_price, wholesale_price, resale_goiania_price, resale_interior_price, resale_brasilia_price, stock, available_for_sale, fardo_filas, fardo_por_fila FROM products WHERE is_active=true AND internal_only = false ORDER BY name`);
    const catalog: any[] = _all.rows || [];
    const matchP = (termo: string) => {
      const toks = _norm(termo).split(/[^0-9a-z]+/).filter((t: string) => t.length >= 2 && !_stop.has(t));
      return catalog.filter((p: any) => { const n = _norm(p.name); return toks.length ? toks.every((t: string) => n.includes(t)) : n.includes(_norm(termo)); });
    };

    const resolved: Array<{ p: any; qtd: number }> = [];
    const naoEnc: string[] = [];
    const ambig: string[] = [];
    for (const it of itens) {
      const termo = String(it?.produto || '').trim();
      const qtd = Math.max(1, parseInt(String(it?.quantidade || '1'), 10) || 1);
      if (!termo) continue;
      // nov/2026: casamento por SABOR + TAMANHO (server/produto-matcher.ts). O antigo, por
      // substring, achava "Maracuja" dentro de "MORANGO COM MARACUJA" e mandava "Limao" para
      // "MORANGO COM LIMAO". O antigo so fica de reserva quando o novo nao acha nada.
      const rp = resolverProduto(termo, catalog);
      if (rp.tipo === 'ok') { resolved.push({ p: rp.produto, qtd }); continue; }
      if (rp.tipo === 'ambiguo') {
        ambig.push(`"${termo}" pode ser: ${rp.opcoes.slice(0, 5).map((p: any) => p.name).join(' / ')}`);
        continue;
      }
      const m = matchP(termo);
      if (!m.length) { naoEnc.push(termo); continue; }
      if (m.length > 1) {
        const exact = m.find((p: any) => _norm(p.name) === _norm(termo));
        if (exact) { resolved.push({ p: exact, qtd }); continue; }
        ambig.push(`"${termo}" pode ser: ${m.slice(0, 5).map((p: any) => p.name).join(' / ')}`);
        continue;
      }
      resolved.push({ p: m[0], qtd });
    }
    // 🚫 DISPONIBILIDADE (set/2026) — o item aparece no catalogo e na consulta, mas nao
    // pode ser vendido. Barra ANTES de calcular preco/registrar: melhor a IA avisar o
    // cliente e oferecer outro sabor do que gravar um pedido que ninguem consegue entregar.
    const indisponiveis = resolved.filter((r) => r.p?.available_for_sale === false).map((r) => r.p.name);
    if (indisponiveis.length) {
      return 'NÃO registrei o pedido: ' + indisponiveis.join(' e ') + (indisponiveis.length > 1 ? ' estão' : ' está')
        + ' AINDA NÃO DISPONÍVEL para venda. Avise o cliente com simpatia, ofereça outro sabor do catálogo'
        + ' e só chame registrar_pedido de novo quando o pedido não tiver mais esse item.';
    }

    // 📦 PACK FECHADO PARA CNPJ (nov/2026) — pessoa juridica nao leva unidade quebrada:
    // cada sabor fecha em pack ou meio pack (350ml 6/12/18…, 900ml 3/6/9…). O tamanho
    // vem do cadastro, nao do nome. Pessoa fisica nao muda em nada.
    // So no INSTAGRAM: a regra pedida foi para o Instagram e a loja. A venda por
    // WhatsApp da IA (ia_wpp_vendas) e o pedido do vendedor seguem como antes.
    if (String(ctx?.channel || '') === 'instagram') {
      const { barrarPackPJ, unidadesPorFardo } = await import('@shared/pack-pj');
      const _pack = barrarPackPJ(inp.documento, null, resolved.map((r) => ({
        nome: String(r.p?.name || ''),
        quantidade: r.qtd,
        unidadesPorFardo: unidadesPorFardo(r.p?.fardo_filas, r.p?.fardo_por_fila),
      })));
      if (_pack) {
        return 'NÃO registrei o pedido: este cliente é CNPJ e cada sabor precisa fechar em pack ou meio pack. '
          + _pack.itens.map((i) => `${i.nome}: ele pediu ${i.quantidade}, válidos ${i.abaixo > 0 ? i.abaixo + ' ou ' : ''}${i.acima}`).join('; ')
          + '. Explique isso ao cliente de forma simpatica e curta, pergunte qual das quantidades ele prefere,'
          + ' e só chame registrar_pedido de novo com a quantidade ajustada.';
      }
    }

    if (naoEnc.length) return 'Não encontrei no catálogo: ' + naoEnc.join('; ') + '. Confirme o nome exato com o cliente (use consultar_produto) e tente de novo.';
    if (ambig.length) return 'Itens ambíguos, peça ao cliente para especificar: ' + ambig.join(' | ');
    if (!resolved.length) return 'Nenhum item válido para registrar.';

    // Tabela de preço.
    let table: string;
    // Limite varejo/atacado = mesmo valor da trava do mínimo do atacado (padrão R$ 200).
    let limiteAtacado = 200;
    try { const { getMinimosConsumidor } = await import('./canais-routes'); const m = await getMinimosConsumidor(); if (m.atacado > 0) limiteAtacado = m.atacado; } catch { /* mantém 200 */ }
    if (tipo === 'revenda') table = regiao;
    else { let sub = 0; for (const r of resolved) sub += priceConsumer(r.p, 'retail') * r.qtd; table = sub >= limiteAtacado ? 'wholesale' : 'retail'; }
    const tabelaLabel: Record<string, string> = { retail: 'Varejo (consumidor)', wholesale: `Atacado (consumidor a partir de R$${limiteAtacado})`, goiania: 'Revenda Goiânia', interior: 'Revenda Interior GO', brasilia: 'Revenda Brasília/Entorno' };

    const products = resolved.map((r) => {
      const unit = tipo === 'revenda' ? priceRevenda(r.p, table) : priceConsumer(r.p, table as any);
      // (09/nov/2026) id = id do produto do CATALOGO, nunca aleatorio: a trava de estoque
      // (estoque-em-uso.ts) e a baixa de lote procuram inventory_lots por product_id, e um
      // id inventado dava "estoque em uso insuficiente — disponivel 0" com lote na prateleira.
      return { id: String(r.p.id), productId: String(r.p.id), name: r.p.name, quantity: r.qtd, unitPrice: unit, totalPrice: Number((unit * r.qtd).toFixed(2)) };
    });
    let total = products.reduce((s, p) => s + p.totalPrice, 0);
    if (!(total > 0)) return 'Não consegui calcular o valor (tabela de preço sem valor para esses itens). Melhor transferir para um atendente humano.';

    // CUPOM (plano 11/10 — resgate por faixa): valida na tabela coupons e aplica o percentual
    // (teto 15%) sobre os itens. Invalido -> registra sem desconto e avisa a IA.
    let cupomInfo: { code: string; pct: number; desconto: number; id: string } | null = null;
    let cupomAviso = '';
    const _cup = String(inp.cupom || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (_cup) {
      try {
        const cq: any = await db.execute(sql`SELECT id, code, discount_type, discount_value::float AS v, valid_until, is_active, max_uses, used_count, min_order_value::float AS minimo, once_per_customer, COALESCE(first_order_only, false) AS first_order_only
          FROM coupons WHERE upper(code) = ${_cup} LIMIT 1`);
        const c = cq.rows?.[0];
        const docDigits = onlyDigits(inp.documento);
        let motivo = '';
        if (!c) motivo = 'cupom nao existe';
        else if (!c.is_active) motivo = 'cupom inativo';
        else if (c.valid_until && new Date(c.valid_until).getTime() < Date.now()) motivo = 'cupom vencido';
        else if (c.max_uses && Number(c.used_count || 0) >= Number(c.max_uses)) motivo = 'cupom esgotado';
        else if (c.minimo && total < Number(c.minimo)) motivo = 'pedido abaixo do minimo do cupom (' + brl(c.minimo) + ')';
        else if (c.first_order_only && (clienteCadastro || docDigits)) {
          // So na 1a compra (nov/2026, BEMVINDO15): mesma regra do /api/coupons/validate do hotsite —
          // cliente ja identificado com pedido anterior (valor > 0) nao usa.
          let _cidFo: string | null = null;
          try { _cidFo = await resolveCustomerId(ctx, inp.documento); } catch {}
          if (!_cidFo && docDigits) {
            const fr: any = await db.execute(sql`SELECT id FROM customers WHERE regexp_replace(COALESCE(cnpj, cpf, ''),'[^0-9]','','g') = ${docDigits} LIMIT 1`);
            _cidFo = fr.rows?.[0]?.id || null;
          }
          if (_cidFo) {
            const pr: any = await db.execute(sql`SELECT 1 FROM sales_cards WHERE customer_id = ${_cidFo} AND COALESCE(sale_value,0) > 0 LIMIT 1`);
            if (pr.rows?.length) motivo = 'cupom valido so na primeira compra e este cliente ja comprou antes';
          }
        }
        if (!motivo && c.once_per_customer && docDigits) {
          const u: any = await db.execute(sql`SELECT 1 FROM coupon_redemptions r JOIN customers cu ON cu.id = r.customer_id
            WHERE r.coupon_id = ${c.id} AND regexp_replace(COALESCE(cu.cnpj, cu.cpf, ''),'[^0-9]','','g') = ${docDigits} LIMIT 1`);
          if (u.rows?.length) motivo = 'cupom ja usado por este cliente';
        }
        if (motivo) cupomAviso = ` ATENCAO: o cupom ${_cup} NAO foi aplicado (${motivo}); avise o cliente com simpatia.`;
        else {
          const pct = c.discount_type === 'percent' ? Math.min(15, Number(c.v)) : 0;
          const fixo = c.discount_type === 'percent' ? 0 : Math.min(Number(c.v), total);
          let desconto = 0;
          if (pct > 0) { for (const p of products) { p.totalPrice = Number((p.totalPrice * (1 - pct / 100)).toFixed(2)); p.unitPrice = Number((p.totalPrice / (p.quantity || 1)).toFixed(4)); } desconto = Number((total - products.reduce((s2, p) => s2 + p.totalPrice, 0)).toFixed(2)); }
          else if (fixo > 0) { const f = fixo / total; for (const p of products) { p.totalPrice = Number((p.totalPrice * (1 - f)).toFixed(2)); p.unitPrice = Number((p.totalPrice / (p.quantity || 1)).toFixed(4)); } desconto = fixo; }
          const novo = products.reduce((s2, p) => s2 + p.totalPrice, 0);
          cupomInfo = { code: String(c.code), pct, desconto, id: String(c.id) };
          (inp as any)._totalAntes = total;
          total = novo;
        }
      } catch (e: any) { cupomAviso = ' (nao consegui validar o cupom ' + _cup + '; registrado sem desconto)'; }
    }

    // 🔒 TRAVA DE VALOR — PEDIDO MINIMO DO CONSUMIDOR (ago/2026)
    // Mesma regra do Hotsite, mesma configuracao (Canais > Hotsite > Configuracoes):
    // consumidor nao registra pedido abaixo do minimo. Revenda nao entra na trava.
    // Em vez de recusar seco, devolve a instrucao para a IA convidar o cliente a
    // completar o carrinho — o pedido so nao e gravado.
    if (tipo === 'consumidor') {
      try {
        const { minimoParaTabela } = await import('./canais-routes');
        const minimo = await minimoParaTabela(table);
        if (minimo > 0 && total < minimo) {
          const faltam = Math.round((minimo - total) * 100) / 100;
          return `NÃO registrei o pedido: o valor está abaixo do pedido mínimo para consumidor. `
            + `Total do carrinho: ${brl(total)} · mínimo: ${brl(minimo)} · faltam ${brl(faltam)}. `
            + `Avise o cliente com simpatia, ofereça sugestões de produtos para completar e só chame registrar_pedido de novo quando o total atingir o mínimo.`;
        }
      } catch (e: any) {
        console.warn('[IG-ORDER] leitura do pedido minimo falhou (segue sem trava):', e?.message);
      }
    }

    // 🔒 PEDIDO MINIMO DA REVENDA GOIANIA (dez/2026): R$ 200,00 em produtos (regra do Flavio).
    if (tipo === 'revenda' && table === 'goiania' && total < 200) {
      const faltam = Math.round((200 - total) * 100) / 100;
      return `NÃO registrei o pedido: o pedido mínimo para revenda é R$ 200,00. `
        + `Total do carrinho: ${brl(total)} · faltam ${brl(faltam)}. `
        + `Avise o cliente com simpatia e sugira completar (ex.: meio pack de outro sabor); só chame registrar_pedido de novo quando atingir o mínimo.`;
    }

    // 🚚 TAXA DE ENTREGA (nov/2026): consumidor final paga a mesma taxa do hotsite
    // (system_settings 'hotsite_taxa_entrega', padrao R$ 10). Entra no TOTAL cobrado
    // (PIX/cartao usam saleValue) e fica em sales_cards.delivery_fee -> NF-e como frete.
    // O pedido minimo e o cupom continuam calculados sobre os PRODUTOS. Revenda nao paga.
    let taxaEntrega = 0;
    const totalProdutos = total;
    if (tipo === 'consumidor') {
      try { const { taxaEntregaHotsite } = await import('./taxa-entrega'); taxaEntrega = await taxaEntregaHotsite(); } catch { taxaEntrega = 0; }
      if (taxaEntrega > 0) total = Math.round((total + taxaEntrega) * 100) / 100;
    }

    const { storage } = await import('./storage');
    // Cliente: procura por CPF/CNPJ (e telefone). Se NAO existir, CADASTRA automaticamente
    // (nome, documento, endereco) e vincula ao pedido — assim o card entra no pipeline com os
    // dados corretos do cliente cadastrado, em vez de um id sintetico.
    let customer: any = null;
    const doc = onlyDigits(inp.documento);
    if (clienteCadastro) { try { customer = (await db.execute(sql`SELECT * FROM customers WHERE id = ${clienteCadastro.id} LIMIT 1`)).rows?.[0] || null; } catch {} }
    if (!customer && doc) { try { customer = (await db.execute(sql`SELECT * FROM customers WHERE regexp_replace(COALESCE(cnpj,''),'[^0-9]','','g')=${doc} OR regexp_replace(COALESCE(cpf,''),'[^0-9]','','g')=${doc} LIMIT 1`)).rows?.[0] || null; } catch {} }
    if (!customer && inp.telefone) { try { customer = await storage.getCustomerByPhone(onlyDigits(inp.telefone)); } catch {} }
    // Carteira do cliente: se JÁ existe cadastro vinculado a um vendedor REAL (não IA/instagram),
    // a venda deve ir para a carteira desse vendedor. Se não, é lead a capturar.
    const walletSellerId: string | null = (customer && (customer as any).sellerId && !['chatgpt-ai', 'instagram', 'system'].includes(String((customer as any).sellerId))) ? String((customer as any).sellerId) : null;
    if (!customer && doc) {
      const isPJ = doc.length === 14;
      const enderecoFull = String(inp.endereco || '').trim() + (inp.bairro ? ', ' + inp.bairro : '') + (inp.cidade ? ', ' + inp.cidade : '') + (inp.cep ? ' - CEP ' + inp.cep : '');
      try {
        // Cidade/UF padrao do canal (GOIÂNIA/GO) quando o cliente nao informou — sem
        // UF o card trava no faturamento ("Cadastro incompleto: informe a UF") e a
        // NF-e sai com CFOP errado. O que o cliente informou PREVALECE.
        // Ver server/canal-local-padrao.ts.
        const { aplicarLocalPadraoCanal } = await import('./canal-local-padrao');
        customer = await storage.createCustomer(aplicarLocalPadraoCanal({
          name: String(inp.nome || 'Cliente Instagram').trim(),
          customerType: isPJ ? 'pessoa_juridica' : 'pessoa_fisica',
          cpf: isPJ ? null : doc,
          cnpj: isPJ ? doc : null,
          fantasyName: isPJ ? String(inp.nome || '').trim() : null,
          // Instagram: ctx.phone e o IGSID — nunca vira telefone do cadastro.
          phone: onlyDigits(inp.telefone) || (_ig ? '' : onlyDigits(ctx?.phone)) || '',
          address: enderecoFull || 'A confirmar',
          city: String(inp.cidade || '').trim() || null,
          neighborhood: String(inp.bairro || '').trim() || null,
          zipCode: onlyDigits(inp.cep) || null,
          // Cliente NOVO cadastrado pela IA entra na carteira padrao (system_settings
        // 'ia_carteira_padrao'). Antes nascia com 'chatgpt-ai', ou seja, sem dono — e
        // sem dono o pedido nao cai para ninguem.
        sellerId: await (await import('./ia-fila')).carteiraPadrao(),
          weekdays: JSON.stringify([mapWeekday(inp.dia_entrega)]),
          visitPeriodicity: 'semanal',
          isConsumerClient: tipo !== 'revenda',
          isLead: true,
        }) as any);
      } catch {
        try { customer = (await db.execute(sql`SELECT * FROM customers WHERE regexp_replace(COALESCE(cnpj,''),'[^0-9]','','g')=${doc} OR regexp_replace(COALESCE(cpf,''),'[^0-9]','','g')=${doc} LIMIT 1`)).rows?.[0] || null; } catch {} }
    }

    if (_ig && inp.telefone) {
      try {
        const { salvarWhatsappDaConversa } = await import('./ig-whatsapp');
        await salvarWhatsappDaConversa({ conversationId: ctx?.conversationId, numero: String(inp.telefone), erpCustomerId: customer?.id || null, igsid: String(ctx?.phone || '') });
      } catch (e: any) { console.error('[IG-ORDER] whatsapp (segue):', e?.message || e); }
    }

    const notes = [
      'PEDIDO via Instagram Direct (atendente IA) — PENDENTE de confirmação humana',
      'Cliente: ' + inp.nome,
      'CPF/CNPJ: ' + inp.documento,
      'Contato: ' + (inp.telefone || (_ig ? '-' : ctx?.phone) || '-') + (ctx?.username ? ' (@' + ctx.username + ')' : ''),
      'Perfil: ' + (tipo === 'revenda' ? 'Revenda' : 'Consumidor') + ' | Tabela de preço: ' + (tabelaLabel[table] || table),
      'Endereço: ' + inp.endereco + ', ' + inp.bairro + ', ' + inp.cidade + (inp.cep ? ' - CEP ' + inp.cep : ''),
      'Pagamento (informado): ' + inp.forma_pagamento,
      'Entrega: ' + (inp.dia_entrega ? 'pela rota (' + inp.dia_entrega + ')' : 'pela rota do cliente') + (inp.horario ? ' às ' + inp.horario : ''),
      inp.observacoes ? 'Obs: ' + inp.observacoes : '',
      cupomInfo ? ('CUPOM ' + cupomInfo.code + (cupomInfo.pct ? ' (' + cupomInfo.pct + '%)' : '') + ': desconto ' + brl(cupomInfo.desconto) + ' — total antes ' + brl((inp as any)._totalAntes || 0)) : '',
      customer ? ('Cliente cadastrado: ' + (customer.fantasyName || customer.name || customer.id)) : '** Cliente NÃO cadastrado — vincular/cadastrar antes de faturar **',
    ].filter(Boolean).join('\n');

    // 👤 VENDEDOR DA VENDA FEITA PELA IA (regra do Flavio, 15/12/2026):
    //  1) atendente OBSERVANDO a conversa quando a IA fechou o pedido -> a venda e dele;
    //  2) senao, o vendedor do CADASTRO do cliente (carteira real);
    //  3) senao (cliente novo / sem carteira) -> HOTSITE.
    let _vendedorIA: { id: string; nome: string; motivo: string } | null = null;
    try {
      if (ctx?.conversationId) {
        const ob: any = await db.execute(sql`SELECT a.user_id, coalesce(o.agent_nome, a.name) AS nome
          FROM integra_chat_observacao o JOIN chat_agents a ON a.id = o.agent_id
          WHERE o.conversation_id = ${String(ctx.conversationId)} AND a.user_id IS NOT NULL LIMIT 1`);
        const r = ob.rows?.[0];
        if (r?.user_id) _vendedorIA = { id: String(r.user_id), nome: String(r.nome || ''), motivo: 'observando a conversa' };
      }
    } catch { /* sem observacao */ }
    // Carteira PADRAO da IA (ia_carteira_padrao, hoje "Honest Admin") nao e vendedor: conta como sem carteira.
    let _carteiraPadraoIA = '';
    try { _carteiraPadraoIA = String(await (await import('./ia-fila')).carteiraPadrao()); } catch { }
    if (!_vendedorIA && walletSellerId && walletSellerId !== _carteiraPadraoIA) {
      let nome = '';
      try { const u = await storage.getUser(walletSellerId); if (u) nome = `${(u as any).firstName || ''} ${(u as any).lastName || ''}`.trim(); } catch { }
      _vendedorIA = { id: walletSellerId, nome, motivo: 'vendedor do cadastro do cliente' };
    }
    if (!_vendedorIA) {
      try {
        const h: any = await db.execute(sql`SELECT id FROM users WHERE upper(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,''))) LIKE 'HOTSITE%'
          OR upper(split_part(coalesce(email,''), '@', 1)) = 'HOTSITE' ORDER BY coalesce(is_active, true) DESC LIMIT 1`);
        const hid = h.rows?.[0]?.id ? String(h.rows[0].id) : await (await import('./ia-fila')).carteiraPadrao();
        _vendedorIA = { id: hid, nome: 'HOTSITE', motivo: 'cliente novo / sem vendedor no cadastro' };
      } catch {
        _vendedorIA = { id: await (await import('./ia-fila')).carteiraPadrao(), nome: 'HOTSITE', motivo: 'cliente novo / sem vendedor no cadastro' };
      }
    }
    console.log(`👤 [IA-VENDA] vendedor da venda: ${_vendedorIA.nome || _vendedorIA.id} (${_vendedorIA.motivo})`);

    const card: any = await storage.createSalesCard({
      customerId: customer?.id || ('ig-order-' + rid()),
      sellerId: _vendedorIA.id,
      status: 'pending',
      // Origem real do pedido: antes era fixo 'instagram', o que rotulava errado todo
      // pedido feito por outro canal (WhatsApp) no pipeline e nos relatorios de origem.
      source: (String(ctx?.channel || '') === 'instagram' ? 'instagram' : 'whatsapp'),
      operationType: 'venda',
      saleValue: total.toFixed(2),
      products,
      notes: notes + '\nVendedor da venda: ' + (_vendedorIA.nome || _vendedorIA.id) + ' (' + _vendedorIA.motivo + ')',
      routeDay: mapWeekday(inp.dia_entrega),
      recurrenceType: 'semanal',
      paymentMethod: mapPayment(inp.forma_pagamento),
      isRecurring: false,
      isPermanent: false,
      exclusiveVehicle: false,
      vehicleTypes: ['carro'],
    } as any);

    if (taxaEntrega > 0) {
      try { const { gravarTaxaNoPedido } = await import('./taxa-entrega'); await gravarTaxaNoPedido(String(card?.id || ''), taxaEntrega); }
      catch (e: any) { console.error('[IG-ORDER] taxa entrega', e?.message || e); }
    }
    try { const { autoSendToBillingPipeline } = await import('./billing-pipeline-routes'); await autoSendToBillingPipeline(card, 'chatgpt-ai'); } catch (e: any) { console.error('[IG-ORDER] autoSend', e?.message || e); }

    // 🎯 CENTRAL DE MARKETING (buraco 3): FECHA O CICLO DO ANUNCIO.
    // Se esta conversa nasceu de anuncio (ctwa_clid gravado no toque), liga o toque
    // a ESTE pedido e enfileira o evento Purchase com o valor para a Meta. A partir
    // daqui o algoritmo aprende a otimizar por QUEM COMPRA, nao por quem clica.
    // Fire-and-forget: jamais pode derrubar o registro de um pedido.
    try {
      const { vincularPedidoAConversa } = await import('./mkt-ctwa');
      void vincularPedidoAConversa({
        conversaId: ctx?.conversationId || null,
        salesCardId: card?.id,
        valor: total,
        clienteId: customer?.id || null,
        telefone: onlyDigits(ctx?.phone) || null,
        canal: String(ctx?.channel || '') === 'instagram' ? 'instagram' : 'whatsapp',
      });
    } catch (e: any) { console.error('[IG-ORDER] ctwa (segue):', e?.message || e); }

    // Vincula o pedido para permitir gerar PIX depois (gerar_pix busca por conversation_id).
    try {
      await ensureIgPixTable();
      const _orderNum = 'INT-' + String(card?.id || '').substring(0, 8);
      await db.execute(sql`INSERT INTO instagram_pix (conversation_id, sales_card_id, order_number, igsid, customer_name, customer_document, total, status)
        VALUES (${ctx?.conversationId || null}, ${card?.id || null}, ${_orderNum}, ${onlyDigits(ctx?.phone) || null}, ${String(inp.nome || '')}, ${doc}, ${total.toFixed(2)}, 'registered')`);
    } catch (e: any) { console.error('[IG-ORDER] vinculo pix', e?.message || e); }

    if (cupomInfo) {
      try {
        await db.execute(sql`INSERT INTO coupon_redemptions (coupon_id, coupon_code, sales_card_id, customer_id, order_total_before, discount_applied, order_total_after)
          VALUES (${cupomInfo.id}, ${cupomInfo.code}, ${card?.id || null}, ${customer?.id || null}, ${Number((inp as any)._totalAntes || 0).toFixed(2)}, ${cupomInfo.desconto.toFixed(2)}, ${totalProdutos.toFixed(2)})`);
        await db.execute(sql`UPDATE coupons SET used_count = COALESCE(used_count,0) + 1, updated_at = now() WHERE id = ${cupomInfo.id}`);
      } catch (e: any) { console.error('[IG-ORDER] cupom', e?.message || e); }
    }

    // ROTEAMENTO POR CARTEIRA + CAPTURA DE LEAD (Honest).
    // - Cliente já cadastrado numa carteira → venda vai pro dono da carteira; se ele for
    //   telemarketing, dispara alerta (WhatsApp) para acompanhar a logística.
    // - Cliente NÃO cadastrado em carteira → oferece "capturar cliente" a todos os vendedores
    //   /telemarketing que estiverem online no Integra (primeiro que clicar leva pra sua carteira).
    try {
      const { isTelemarketing, notifyTelemarketingOrder, broadcastLeadCapture } = await import('./lead-capture');
      const _on = 'INT-' + String(card?.id || '').substring(0, 8);
      const info: any = { salesCardId: card?.id || null, orderNumber: _on, channel: String(ctx?.channel || 'whatsapp'), customerId: customer?.id || null, customerName: String(inp.nome || ''), customerDocument: doc };
      if (walletSellerId) {
        const owner = await storage.getUser(walletSellerId).catch(() => null);
        if (owner && isTelemarketing(owner)) await notifyTelemarketingOrder(owner, info);
        // 11/10: com a IA na frente (ia_front_line), o vendedor da carteira precisa saber que
        // a IA fechou pedido do cliente DELE — para qualquer dono, nao so telemarketing.
        else if (owner && (owner as any).phone && (await getSetting('ia_notifica_wa', 'on')) === 'on') {
          try {
            const { sendUmblerTalkText } = await import('./chat-routes');
            const itens = products.slice(0, 8).map((p) => `${p.quantity}x ${String(p.name || '').replace(/^SUCO MISTO DE FRUTA - /i, '')}`).join(', ');
            await sendUmblerTalkText(String((owner as any).phone), `🤖 *IA registrou um pedido na sua carteira*\nCliente: ${String(inp.nome || customer?.fantasy_name || customer?.name || '')}\nPedido ${_on} · ${brl(total)}\n${itens}\nEntrou como PENDENTE no pipeline — confira pagamento e entrega.`);
          } catch (e: any) { console.error('[IG-ORDER] aviso vendedor', e?.message || e); }
        }
      } else {
        await broadcastLeadCapture(info);
      }
    } catch (e: any) { console.error('[IG-ORDER] lead-routing', e?.message || e); }

    console.log(`[IG-ORDER] pedido card=${card?.id} total=${total.toFixed(2)} tabela=${table} conv=${ctx?.conversationId}`);
    let convite = '';
    try { const { instrucaoConvite } = await import('./ia-indicacao'); convite = await instrucaoConvite(customer?.id || null); } catch {}
    return 'OK: pedido registrado no pipeline de faturamento como PENDENTE (aguarda confirmação da equipe; NÃO foi faturado). Total ' + brl(total) + (cupomInfo ? ' (cupom ' + cupomInfo.code + ' aplicado: -' + brl(cupomInfo.desconto) + ')' : '') + (taxaEntrega > 0 ? ' (inclui taxa de entrega de ' + brl(taxaEntrega) + ' — produtos ' + brl(totalProdutos) + '; informe isso ao cliente)' : '') + cupomAviso + ' pela tabela ' + (tabelaLabel[table] || table) + '. Itens: ' + products.map((p) => `${p.quantity}x ${p.name} = ${brl(p.totalPrice)}`).join('; ') + '. Diga ao cliente que o pedido foi registrado e que a equipe vai confirmar valor, pagamento e entrega em breve. NÃO prometa prazo específico de entrega.' + convite;
  } catch (e: any) {
    console.error('[IG-ORDER]', e?.message || e);
    return 'Não consegui registrar o pedido agora (erro interno). Transfira para um atendente humano.';
  }
}

// Gera a cobrança PIX do pedido registrado nesta conversa e envia o QR + copia-e-cola ao cliente.
async function gerarPix(_input: any, ctx: any): Promise<string> {
  try {
    if (!ctx?.conversationId) return 'Não consegui identificar a conversa para gerar o PIX. Transfira para um atendente.';
    await ensureIgPixTable();
    // Pedido mais recente desta conversa que ainda não foi pago.
    const r: any = await db.execute(sql`SELECT id, sales_card_id, order_number, igsid, customer_name, customer_document, total, charge_id, status
      FROM instagram_pix WHERE conversation_id = ${ctx.conversationId} AND status IN ('registered','awaiting_payment') ORDER BY created_at DESC LIMIT 1`);
    const row = r.rows?.[0];
    if (!row) return 'Não há pedido registrado nesta conversa para gerar o PIX. Registre o pedido primeiro (registrar_pedido) e depois gere o PIX.';
    const total = Number(row.total);
    if (!(total > 0)) return 'O valor do pedido está indefinido. Transfira para um atendente para gerar a cobrança.';

    // FASE 0 — teto de valor. Ate aqui a unica checagem era `total > 0`: a IA podia
    // gerar cobranca de qualquer valor sozinha. Um anuncio que traga 300 DMs/dia
    // transforma isso em caixa registradora sem auditoria. Acima do teto ela NAO gera,
    // registra a tentativa e passa para uma pessoa. Teto ajustavel sem deploy.
    try {
      const { pixLiberado, registrarPixBarrado } = await import('./mkt-fase0');
      const v = await pixLiberado(total);
      if (!v.liberado) {
        await registrarPixBarrado({
          conversaId: ctx.conversationId, salesCardId: row.sales_card_id,
          pedido: row.order_number, valor: total, teto: v.teto, canal: String(ctx?.channel || ''),
        });
        console.warn('[IG-PIX] BARRADO pelo teto conv=' + ctx.conversationId + ' total=' + total.toFixed(2) + ' teto=' + v.teto.toFixed(2));
        return 'NAO gere o PIX. Este pedido esta acima do valor que voce pode cobrar sozinha. '
          + 'Diga ao cliente, de forma natural e sem citar limite interno, que para um pedido desse tamanho '
          + 'uma pessoa da equipe vai confirmar os dados e enviar a cobranca em seguida — e chame transferir_humano.';
      }
    } catch (e: any) {
      // Sem conseguir avaliar o teto, o seguro e NAO cobrar.
      console.error('[IG-PIX] teto indisponivel, barrando por seguranca:', e?.message || e);
      return 'NAO gere o PIX agora. Peca desculpas ao cliente e chame transferir_humano para uma pessoa concluir o pagamento.';
    }

    const { createImmediateCharge } = await import('./bb-pix-service');
    // Conta financeira com PIX BB habilitado.
    const acc: any = await db.execute(sql`SELECT id FROM financial_accounts WHERE bb_pix_enabled = true AND pix_key IS NOT NULL AND COALESCE(is_active, true) = true ORDER BY created_at LIMIT 1`);
    const accountId = acc.rows?.[0]?.id;
    if (!accountId) return 'A cobrança PIX não está configurada no sistema no momento. Peça para o cliente aguardar e transfira para um atendente.';

    let chargeId = row.charge_id;
    let pixCopia = '';
    // Reaproveita cobrança ativa; senão cria nova.
    if (row.status === 'awaiting_payment' && chargeId) {
      const ex: any = await db.execute(sql`SELECT pix_copia_e_cola, status, expires_at FROM pix_charges WHERE id = ${chargeId} LIMIT 1`);
      const exr = ex.rows?.[0];
      const expired = exr?.expires_at ? (new Date(exr.expires_at).getTime() < Date.now()) : false;
      if (exr && String(exr.status) === 'ATIVA' && !expired) { pixCopia = String(exr.pix_copia_e_cola || ''); }
      else { chargeId = null; }
    }
    if (!chargeId) {
      let erpCustomerId: string | null = null;
      try { const c2: any = await db.execute(sql`SELECT customer_id FROM sales_cards WHERE id = ${row.sales_card_id} LIMIT 1`); erpCustomerId = c2.rows?.[0]?.customer_id || null; } catch {}
      const charge: any = await createImmediateCharge(accountId, {
        amount: total,
        debtorName: String(row.customer_name || '').slice(0, 60) || undefined,
        debtorDocument: onlyDigits(row.customer_document) || undefined,
        description: ('Pedido Honest ' + (row.order_number || '')).slice(0, 100),
        expirationSeconds: 3600,
        customerId: erpCustomerId || undefined,
        createdBy: 'ia:' + String(ctx?.channel || 'whatsapp'),
      });
      chargeId = charge.id;
      pixCopia = String(charge.pixCopiaECola || '');
      await db.execute(sql`UPDATE instagram_pix SET charge_id = ${chargeId}, txid = ${charge.txid || null}, status = 'awaiting_payment', updated_at = now() WHERE id = ${row.id}`);
    }

    // Envia o QR (imagem) + o copia-e-cola diretamente na conversa.
    const qrUrl = `${APP_URL}/api/pix-qr/${chargeId}.png`;
    try { if (ctx.sendImage) await ctx.sendImage(qrUrl); } catch {}
    if (ctx.sendText) {
      await ctx.sendText(ctx.phone, `PIX de ${brl(total)} — pedido ${row.order_number}. Copia e cola:`);
      if (pixCopia) await ctx.sendText(ctx.phone, pixCopia);
    }
    console.log(`[IG-PIX] enviado conv=${ctx.conversationId} card=${row.sales_card_id} charge=${chargeId} total=${total.toFixed(2)}`);
    return 'OK: QR Code e código PIX copia-e-cola JÁ FORAM ENVIADOS ao cliente nesta conversa. NÃO reenvie o código. Apenas diga ao cliente, de forma curta e simpática, que é só pagar pelo QR ou copia-e-cola e que a confirmação do pagamento é automática — assim que cair, ele será avisado aqui mesmo. NÃO prometa prazo específico de entrega.';
  } catch (e: any) {
    console.error('[IG-PIX]', e?.message || e);
    return 'Não consegui gerar o PIX agora (erro interno). Peça desculpas ao cliente e transfira para um atendente humano.';
  }
}

// CONSULTA DO PEDIDO
// O cliente que responde "tenho uma duvida" a um aviso de pedido esta perguntando SOBRE
// AQUELE PEDIDO. Antes, a IA so enxergava pedidos criados por ela mesma dentro da
// conversa (instagram_pix) e respondia "nao ha nenhum pedido registrado nessa conversa"
// para um cliente que tinha acabado de receber a confirmacao — a pior resposta possivel.
// Aqui ela le o pedido de verdade: sales_card + etapa do faturamento + bloqueio.
function _situacaoPedido(r: any): string {
  const bloqueado = r.block_status === 'blocked';
  if (bloqueado) {
    return r.block_reason === 'overdue_debt'
      ? 'RETIDO por titulo(s) em aberto — libera sozinho assim que o pagamento for identificado'
      : 'em aprovacao interna';
  }
  const etapa: Record<string, string> = {
    agendado: 'agendado', pedido: 'em preparacao', a_faturar: 'em faturamento',
    faturado: 'faturado', impresso: 'faturado', aguardando_rota: 'aguardando rota',
    em_rota: 'saiu para entrega', entregue: 'entregue',
  };
  if (r.stage && etapa[String(r.stage)]) return etapa[String(r.stage)];
  if (String(r.delivery_status || '') === 'delivered') return 'entregue';
  if (String(r.delivery_status || '') === 'in_transit') return 'saiu para entrega';
  return 'registrado';
}

async function consultarPedido(input: any, ctx: any): Promise<string> {
  try {
    const cid = await resolveCustomerId(ctx, undefined);
    if (!cid) return 'Cliente nao identificado nesta conversa. Peca o CPF/CNPJ ou o numero do pedido e chame a ferramenta de novo.';
    const numero = String(input?.numero || '').trim();

    const r: any = await db.execute(sql`
      SELECT sc.id, sc.status, sc.sale_value, sc.products, sc.payment_method, sc.operation_type,
             sc.completed_date, sc.delivery_status, sc.delivery_scheduled_date, sc.invoice_number,
             bp.stage, bp.order_number, bp.invoice_number AS bp_invoice, bp.scheduled_billing_date,
             bo.block_reason, bo.status AS block_status
      FROM sales_cards sc
      LEFT JOIN LATERAL (SELECT stage, order_number, invoice_number, scheduled_billing_date
                         FROM billing_pipeline b WHERE b.sales_card_id = sc.id
                         ORDER BY created_at DESC LIMIT 1) bp ON true
      LEFT JOIN LATERAL (SELECT block_reason, status FROM blocked_orders o WHERE o.sales_card_id = sc.id
                         ORDER BY blocked_at DESC LIMIT 1) bo ON true
      WHERE sc.customer_id = ${cid}
        AND COALESCE(sc.status,'') NOT IN ('cancelled','telemarketing')
        AND (sc.completed_date IS NOT NULL OR COALESCE(sc.status,'') IN ('blocked','completed','invoiced'))
        AND (${numero || ''} = '' OR COALESCE(bp.order_number,'') = ${numero} OR sc.id::text LIKE ${'%' + numero.replace(/^INT-/i, '') + '%'})
      ORDER BY COALESCE(sc.completed_date, sc.updated_at, sc.created_at) DESC
      LIMIT 1`);
    const p = r.rows?.[0];
    if (!p) return numero
      ? `Nao encontrei o pedido ${numero} para este cliente. Peca desculpas, confirme o numero com o cliente e, se insistir, transfira para um atendente.`
      : 'Este cliente nao tem pedido registrado. Diga isso de forma simpatica e ofereca ajuda para fazer um pedido.';

    const num = p.order_number || ('INT-' + String(p.id).substring(0, 8));
    const data = p.completed_date ? new Date(p.completed_date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-';
    const itens: any[] = Array.isArray(p.products) ? p.products : [];
    const lista = itens.length
      ? itens.slice(0, 20).map((i: any) => `${i.quantity || 1}x ${i.name}${i.totalPrice ? ' (' + brl(i.totalPrice) + ')' : ''}`).join('; ')
      : 'nao consta a lista de itens neste pedido';
    const entrega = p.delivery_scheduled_date
      ? new Date(p.delivery_scheduled_date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
      : (p.scheduled_billing_date ? new Date(p.scheduled_billing_date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null);
    const nf = p.bp_invoice || p.invoice_number;

    const partes = [
      `Pedido ${num}`,
      `data ${data}`,
      `situacao: ${_situacaoPedido(p)}`,
      `valor ${brl(p.sale_value)}`,
      p.payment_method ? `pagamento ${String(p.payment_method).replace(/_/g, ' ')}` : '',
      entrega ? `entrega prevista ${entrega}` : '',
      nf ? `NF ${nf}` : '',
      `itens: ${lista}`,
    ].filter(Boolean);

    return 'DADOS DO PEDIDO (responda so o que o cliente perguntou, com estes dados, sem inventar): '
      + partes.join(' · ')
      + (p.block_status === 'blocked' && p.block_reason === 'overdue_debt'
        ? ' | Se o cliente perguntar por que travou ou quiser pagar, use a ferramenta segunda_via.' : '');
  } catch (e: any) {
    console.error('[IA-PEDIDO]', e?.message || e);
    return 'Nao consegui consultar o pedido agora. Peca desculpas e transfira para um atendente humano.';
  }
}

// 2a VIA DE TODOS OS TITULOS EM ABERTO
// O cliente que responde "me envie a 2a via" a um aviso de pedido nao deveria ter que
// informar CPF/CNPJ — o disparo sabe quem ele e. E ele quase nunca quer UM boleto: quer
// pagar o que esta em aberto. Entao esta ferramenta lista TODOS os titulos vencidos e
// manda um PIX copia-e-cola para cada um, reaproveitando cobranca ativa quando existe.
//
// Os codigos sao enviados PELO CODIGO, nunca pelo texto do modelo: copia-e-cola tem ~150
// caracteres e um digito trocado quebra o pagamento.
async function segundaVia(input: any, ctx: any): Promise<string> {
  try {
    const cid = await resolveCustomerId(ctx, input?.documento);
    if (!cid) return 'Cliente nao identificado nesta conversa. Peca o CPF/CNPJ ao cliente e chame a ferramenta de novo.';

    const c: any = await db.execute(sql`SELECT name, fantasy_name, cnpj, cpf FROM customers WHERE id = ${cid} LIMIT 1`);
    const cli = c.rows?.[0];
    const doc = onlyDigits(cli?.cnpj || cli?.cpf || '');
    const nome = String(cli?.fantasy_name || cli?.name || '').slice(0, 60);

    // Mesma regra do bloqueio e da tela de Contas a Receber: em aberto e vencido no fuso BR.
    const t: any = await db.execute(sql`
      SELECT id, title_number, due_date, (amount - COALESCE(amount_paid,0))::float AS saldo
      FROM receivables
      WHERE deleted_at IS NULL
        AND (amount - COALESCE(amount_paid,0)) > 0
        AND COALESCE(import_origin,'') <> 'omie_historico'
        AND status IN ('a_vencer','vencida')
        AND (due_date)::date < (now() AT TIME ZONE 'America/Sao_Paulo')::date
        AND (customer_id = ${cid} OR regexp_replace(COALESCE(customer_document,''),'[^0-9]','','g') = ${doc || '___'})
      ORDER BY due_date
      LIMIT 8`);
    const titulos = t.rows || [];
    if (!titulos.length) return 'Nenhum titulo vencido em aberto para este cliente. Diga isso ao cliente de forma simpatica; se ele insistir, transfira para um atendente.';

    const acc: any = await db.execute(sql`SELECT id FROM financial_accounts WHERE bb_pix_enabled = true AND pix_key IS NOT NULL AND COALESCE(is_active, true) = true ORDER BY created_at LIMIT 1`);
    const accountId = acc.rows?.[0]?.id;
    if (!accountId) return 'A cobranca PIX nao esta configurada no sistema agora. Peca desculpas e transfira para um atendente.';

    const { createImmediateCharge } = await import('./bb-pix-service');
    const linhas: Array<{ titulo: string; venc: string; valor: number; copia: string }> = [];
    let total = 0, falhas = 0;

    for (const tit of titulos) {
      const valor = Math.round(Number(tit.saldo || 0) * 100) / 100;
      if (!(valor > 0)) continue;
      const rotulo = String(tit.title_number || '').trim() || 'titulo';
      const venc = tit.due_date ? new Date(tit.due_date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-';
      let copia = '';
      try {
        // Reaproveita cobranca ATIVA do mesmo titulo (nao cria PIX novo a cada pedido de 2a via).
        const ex: any = await db.execute(sql`SELECT pix_copia_e_cola, status, expires_at, amount
          FROM pix_charges WHERE receivable_id = ${tit.id} AND status = 'ATIVA'
          ORDER BY created_at DESC LIMIT 1`);
        const e = ex.rows?.[0];
        const vencido = e?.expires_at ? new Date(e.expires_at).getTime() < Date.now() : false;
        if (e && !vencido && Math.abs(Number(e.amount) - valor) < 0.01) copia = String(e.pix_copia_e_cola || '');
      } catch {}
      if (!copia) {
        try {
          const ch: any = await createImmediateCharge(accountId, {
            amount: valor,
            debtorName: nome || undefined,
            debtorDocument: doc || undefined,
            description: ('Honest - 2a via ' + rotulo).slice(0, 100),
            expirationSeconds: 86400,      // 24h: 2a via nao pode expirar em 1h
            receivableId: tit.id,
            customerId: cid,
            createdBy: 'ia:' + String(ctx?.channel || 'whatsapp'),
          });
          copia = String(ch?.pixCopiaECola || '');
        } catch (e: any) { falhas++; console.error('[IA-2AVIA] pix', rotulo, e?.message || e); continue; }
      }
      if (!copia) { falhas++; continue; }
      linhas.push({ titulo: rotulo, venc, valor, copia });
      total += valor;
    }

    if (!linhas.length) return 'Nao consegui gerar as cobrancas agora. Peca desculpas ao cliente e transfira para um atendente.';

    // Envia pelo codigo: cabecalho, depois um par (descricao + copia-e-cola) por titulo.
    if (ctx.sendText) {
      const plural = linhas.length > 1;
      await ctx.sendText(ctx.phone, plural
        ? `Segue a 2ª via de ${linhas.length} títulos em aberto, total ${brl(total)}. Vou mandar um PIX para cada um:`
        : `Segue a 2ª via do título em aberto, ${brl(total)}. É só pagar com o PIX abaixo:`);
      for (const l of linhas) {
        await ctx.sendText(ctx.phone, `${l.titulo} · venc. ${l.venc} · ${brl(l.valor)}`);
        await ctx.sendText(ctx.phone, l.copia);
      }
    }
    console.log(`[IA-2AVIA] cliente=${cid} titulos=${linhas.length} total=${total.toFixed(2)} falhas=${falhas}`);
    return `OK: JA FORAM ENVIADOS ao cliente ${linhas.length} codigo(s) PIX copia-e-cola, total ${brl(total)}`
      + (falhas ? `; ${falhas} titulo(s) falharam` : '')
      + '. NAO reescreva os codigos. Apenas confirme de forma curta que a baixa e automatica assim que o pagamento cair'
      + (falhas ? ' e avise que um atendente vai retornar sobre os titulos restantes.' : '.');
  } catch (e: any) {
    console.error('[IA-2AVIA]', e?.message || e);
    return 'Nao consegui emitir a 2a via agora (erro interno). Peca desculpas ao cliente e transfira para um atendente humano.';
  }
}

// Gera o LINK de pagamento (cartao/Google Pay) do pedido registrado nesta conversa e envia ao cliente.
async function gerarLinkPagamento(_input: any, ctx: any): Promise<string> {
  try {
    if (!ctx?.conversationId) return 'Nao consegui identificar a conversa para gerar o link. Transfira para um atendente.';
    await ensureIgPixTable();
    // Mesmo vinculo usado pelo gerar_pix: pedido mais recente da conversa ainda nao pago.
    const r: any = await db.execute(sql`SELECT id, sales_card_id, order_number, customer_name, customer_document, total, status
      FROM instagram_pix WHERE conversation_id = ${ctx.conversationId} AND status IN ('registered','awaiting_payment') ORDER BY created_at DESC LIMIT 1`);
    const row = r.rows?.[0];
    if (!row) return 'Nao ha pedido registrado nesta conversa para gerar o link de pagamento. Registre o pedido primeiro (registrar_pedido) e so depois gere o link.';
    const total = Number(row.total);
    if (!(total > 0)) return 'O valor do pedido esta indefinido. Transfira para um atendente para gerar a cobranca.';

    const { createPaymentLink } = await import('./payment-link');
    const out = await createPaymentLink({
      kind: 'order',
      salesCardId: row.sales_card_id,
      orderNumber: row.order_number,
      conversationId: ctx.conversationId,
      channel: String(ctx.channel || 'whatsapp'),
      customerName: row.customer_name,
      customerDocument: row.customer_document,
      customerPhone: ctx.phone,
      amount: total,
      description: 'Pedido Honest ' + (row.order_number || ''),
      createdBy: 'ia:' + String(ctx.channel || 'whatsapp'),
    });
    if (!out.ok || !out.url) {
      console.error('[IA-PAYLINK] falha:', out.error);
      return 'Nao consegui gerar o link de pagamento agora. Peca desculpas ao cliente e transfira para um atendente humano.';
    }

    if (ctx.sendText) {
      await ctx.sendText(ctx.phone, `Link para pagar ${brl(total)} no cartao ou Google Pay — pedido ${row.order_number || ''}:`);
      await ctx.sendText(ctx.phone, out.url);
    }
    console.log(`[IA-PAYLINK] enviado conv=${ctx.conversationId} card=${row.sales_card_id} total=${total.toFixed(2)} canal=${ctx.channel || '-'}`);
    return 'OK: o LINK de pagamento JA FOI ENVIADO ao cliente nesta conversa. NAO reescreva nem reenvie o link. Apenas diga, de forma curta e simpatica, que e so abrir o link e pagar no cartao ou no Google Pay, que e a vista (sem parcelamento) e que a confirmacao do pagamento e automatica. NAO prometa prazo especifico de entrega.';
  } catch (e: any) {
    console.error('[IA-PAYLINK]', e?.message || e);
    return 'Nao consegui gerar o link de pagamento agora (erro interno). Peca desculpas ao cliente e transfira para um atendente humano.';
  }
}

async function callAnthropic(model: string, system: string | any[], messages: any[], tools?: any[]): Promise<{ ok: boolean; status: number; j: any }> {
  const body: any = { model, max_tokens: 1024, system, messages };
  if (tools && tools.length) body.tools = tools;
  const resp = await fetch(ANTHROPIC_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY as string, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
  const j: any = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, j };
}

// CENTRAL DE MARKETING (buraco 7): o `usage` da resposta da Anthropic vinha sendo
// jogado fora. Le os tokens de UMA resposta; quem soma o loop de tool-use e o
// generateAgentReply. Tokens de cache tambem sao entrada, entao entram no total.
function lerUso(j: any): { in: number; out: number; eq: number } {
  const u = j?.usage || {};
  const base = Number(u.input_tokens || 0), criou = Number(u.cache_creation_input_tokens || 0), leu = Number(u.cache_read_input_tokens || 0);
  // eq = entrada em "tokens de preco cheio": escrita de cache custa 1,25x e leitura 0,1x
  // (cache da instrucao fixa, 16/12/2026). E o que vai para o calculo de custo.
  return { in: base + criou + leu, out: Number(u.output_tokens || 0), eq: base + criou * 1.25 + leu * 0.1 };
}

// Gera resposta. Se ctx (com conversa/cliente) for passado, habilita ferramentas (tool-use loop).
export async function generateAgentReply(agentId: string, messages: Array<{ role: string; content: any }>, ctx?: any): Promise<{ ok: boolean; reply?: string; error?: string; model?: string; usedTools?: string[]; uso?: { tokensIn: number; tokensOut: number; custoBrl: number; rodadas: number } }> {
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, error: 'ANTHROPIC_API_KEY ausente' };
  // Buraco 7 — medicao e teto de custo. Import dinamico para nao criar ciclo e para
  // que uma falha aqui jamais derrube a resposta ao cliente.
  const _t0 = Date.now();
  let _mkt: any = null;
  try { _mkt = await import('./mkt-agent-runs'); } catch (e: any) { console.error('[MKT-RUNS] import:', e?.message || e); }
  let _tokIn = 0, _tokOut = 0, _rodadas = 0, _tokEq = 0;
  const _registrar = async (modelo: string, ferramentas: string[], sucesso: boolean, erro?: string) => {
    if (!_mkt) return;
    try {
      await _mkt.registrarRun({
        agente: agentId,
        gatilho: String(ctx?.gatilho || (ctx?.conversationId ? 'chat' : 'teste')),
        canal: String(ctx?.channel || (ctx ? 'whatsapp' : 'interno')),
        entradaRef: ctx?.conversationId || null,
        modelo, tokensIn: _tokIn, tokensInCusto: _tokEq, tokensOut: _tokOut, rodadas: Math.max(1, _rodadas),
        ferramentas, duracaoMs: Date.now() - _t0, sucesso, erro: erro || null,
      });
    } catch {}
  };
  // Teto diario por agente (agentes_config.teto_custo_dia). Nulo/0 = sem teto,
  // ou seja, o comportamento de hoje nao muda ate alguem definir um teto.
  if (_mkt) {
    try {
      const t = await _mkt.tetoEstourado(agentId);
      if (t.estourou) {
        console.error('[MKT-RUNS] teto diario estourado', { agente: agentId, teto: t.teto, gasto: t.gasto });
        return { ok: false, error: `teto de custo diario do agente ${agentId} estourado (R$ ${t.gasto.toFixed(2)} de R$ ${t.teto.toFixed(2)})` };
      }
    } catch {}
  }
  try {
    const a: any = await db.execute(sql`SELECT id, nome, modelo, system_prompt, base_conhecimento, ferramentas FROM agentes_config WHERE id = ${agentId} LIMIT 1`);
    const agent = a.rows?.[0];
    if (!agent) return { ok: false, error: 'agente nao encontrado' };
    const g: any = await db.execute(sql`SELECT valor FROM config_global WHERE chave = 'base_comum' LIMIT 1`);
    const base = g.rows?.[0]?.valor || '';
    const kb = (agent.base_conhecimento || '').trim();
    // Data e hora de Brasilia no prompt: sem isso o modelo nao sabe que horas sao e
    // erra a saudacao (dizia "boa tarde" as 10h da manha).
    const _agora = new Date();
    const _dataBR = _agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const _horaBR = _agora.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
    const _h = parseInt(_horaBR.slice(0, 2), 10);
    const _saudacao = _h < 12 ? 'bom dia' : (_h < 18 ? 'boa tarde' : 'boa noite');
    const _tempo = [
      '# AGORA (fuso de Brasilia)',
      'Data: ' + _dataBR,
      'Hora: ' + _horaBR,
      'Saudacao correta neste momento: "' + _saudacao + '". Use EXATAMENTE essa — nunca outra.',
      'Regra: ate 11:59 e "bom dia"; das 12:00 as 17:59 e "boa tarde"; a partir das 18:00 e "boa noite".',
      'Se o cliente saudar com o periodo errado, responda com o periodo CERTO, sem corrigi-lo.',
      'O historico pode ter mensagens de OUTROS dias: nunca repita a saudacao de uma mensagem antiga.',
      '',
      '# REGRAS FIXAS DE PEDIDO (Flavio, 15/12/2026)',
      '- A entrega e feita pela ROTA do cliente. NUNCA pergunte dia, data ou horario de entrega.',
      '- Forma de pagamento: so pergunte a quem NUNCA comprou. Quem ja comprou usa a forma do ultimo pedido (o sistema aplica sozinho).',
    ].join('\n');
    const _aviso = ctx?.phone ? await contextoDoAviso(String(ctx.phone)) : '';
    // Calendario + retrato do cliente. Sem isso a IA falou em "finalzinho de julho" no dia
    // 05/08 e prometeu prazo sem saber quando o cliente compra nem quando o vendedor passa.
    if (ctx && String((ctx as any).channel || '') === 'instagram' && !(ctx as any).whatsapp) {
      try { const { whatsappDaConversa } = await import('./ig-whatsapp'); const w = await whatsappDaConversa((ctx as any).conversationId); if (w) (ctx as any).whatsapp = w; } catch {}
    }
    let _cal = '', _cli = '';
    try {
      const { blocoCalendario, contextoDoCliente } = await import('./contexto-cliente');
      _cal = blocoCalendario();
      if (ctx) {
        const _cid = await resolveCustomerId(ctx, undefined).catch(() => null);
        if (_cid) {
          _cli = await contextoDoCliente(_cid);
          try { const { blocoCadastroCliente } = await import('./ia-cliente-cadastro'); const _cad = await blocoCadastroCliente(_cid); if (_cad) _cli = (_cli ? _cli + '\n\n' : '') + _cad; } catch {}
        } else {
          if (ctx.phone) { try { const { contextoDoLead } = await import('./ia-sdr-mapa'); _cli = await contextoDoLead(String(ctx.phone)); } catch {} }
          _cli = (_cli ? _cli + '\n\n' : '') + [
            '# CLIENTE NAO IDENTIFICADO PELO NUMERO',
            'O numero desta conversa nao bateu com nenhum cadastro. Isso NAO quer dizer que e cliente novo.',
            '- Se ele disser que ja compra conosco, citar a loja/empresa ou pedir algo de pedido/boleto: use buscar_cliente (nome da loja, CNPJ ou outro telefone) ANTES de pedir qualquer dado.',
            '- Achou: confirme qual e ("e a <nome> do <bairro>?") e chame vincular_cliente com UMA prova (CNPJ/CPF, CEP ou telefone do cadastro). Depois disso nao peca mais nada de cadastro.',
            '- So peca nome, documento e endereco completos a quem for realmente cliente novo.',
          ].join('\n');
        }
      }
    } catch (e: any) { console.error('[CTX-CLIENTE]', e?.message || e); }
    // Quem esta falando: estabelecimento + nome do contato + o que ja sabemos dele.
    try {
      if (ctx) {
        const _fone = String((ctx as any).whatsapp || (String((ctx as any).channel || '') === 'instagram' ? '' : (ctx as any).phone || ''));
        if (_fone) {
          const _cidC = await resolveCustomerId(ctx, undefined).catch(() => null);
          const { blocoContato } = await import('./ia-contato');
          const _bc = await blocoContato(_fone, _cidC);
          if (_bc) _cli = (_cli ? _cli + '\n\n' : '') + _bc;
        }
      }
    } catch (e: any) { console.error('[IA-CONTATO]', e?.message || e); }
    let _igwa = '';
    if (ctx && String((ctx as any).channel || '') === 'instagram') {
      try {
        const { whatsappDaConversa, blocoPromptWhatsappIG } = await import('./ig-whatsapp');
        const w = (ctx as any).whatsapp || await whatsappDaConversa((ctx as any).conversationId);
        if (w) (ctx as any).whatsapp = w;
        _igwa = blocoPromptWhatsappIG(w || null);
      } catch (e: any) { console.error('[IG-WA] bloco prompt:', e?.message || e); }
      // Regra de pack do CNPJ: a IA precisa saber ANTES de montar o pedido, senao
      // ela oferece 10 unidades e so descobre o problema quando registrar_pedido recusa.
      try {
        const { blocoPromptPackPJ } = await import('@shared/pack-pj');
        _igwa = (_igwa ? _igwa + '\n\n' : '') + blocoPromptPackPJ();
      } catch (e: any) { console.error('[PACK-PJ] bloco prompt:', e?.message || e); }
    }
    // GESTOR DE ATENDIMENTO (dez/2026): campanhas ativas + regras aprendidas pelo gestor.
    // Origem PF/PJ do anuncio (dez/2026): a IA ja sabe o perfil de quem veio do anuncio.
    try {
      if (ctx && (ctx as any).conversationId) {
        const { blocoPublicoAnuncio } = await import('./anuncio-publico');
        const _pub = await blocoPublicoAnuncio(String((ctx as any).conversationId));
        if (_pub) _cli = (_cli ? _cli + '\n\n' : '') + _pub;
      }
      // Retomada com desconto de 1a compra ja oferecido (ia-reengajar.ts, 15/12/2026).
      if (ctx && (ctx as any).conversationId) {
        const { blocoDescontoOfertado } = await import('./ia-reengajar');
        const _desc = await blocoDescontoOfertado(String((ctx as any).conversationId));
        if (_desc) _cli = (_cli ? _cli + '\n\n' : '') + _desc;
      }
    } catch (e: any) { console.error('[ANUNCIO] bloco prompt:', e?.message || e); }
    let _gestor = '';
    try { const { blocoParaPrompt } = await import('./ia-gestor'); _gestor = await blocoParaPrompt(String(agent.id || agentId)); } catch (e: any) { console.error('[IA-GESTOR] bloco prompt:', e?.message || e); }
    // CACHE DA INSTRUCAO (16/12/2026, custo da API): a parte FIXA (base, conhecimento, papel
    // do agente, campanhas, regras fixas) vai PRIMEIRO e marcada para cache — a Anthropic cobra
    // 10% do preco nas releituras dentro de 5 min, entre conversas diferentes. Antes a hora
    // atual vinha no inicio e mudava o texto a cada minuto, impedindo qualquer reaproveitamento.
    // A parte que muda (hora, cliente, avisos) vem depois, fora do cache.
    const _fixo = (base ? base + '\n\n' : '')
      + (kb ? '# BASE DE CONHECIMENTO (fatos da Honest — responda so com o que esta aqui; se faltar, ofereca falar com uma pessoa)\n' + kb + '\n\n' : '')
      + (agent.system_prompt || '')
      + (_gestor ? '\n\n' + _gestor : '');
    const _variavel = '# CONTEXTO DESTE ATENDIMENTO (muda a cada mensagem)\n' + _tempo + '\n\n'
      + (_igwa ? _igwa + '\n\n' : '')
      + (_cal ? _cal + '\n\n' : '')
      + (_cli ? _cli + '\n\n' : '')
      + (_aviso ? _aviso + '\n\n' : '');
    const systemPrompt: any[] = [
      { type: 'text', text: _fixo || ' ', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: _variavel.trim() },
    ];
    // normaliza histórico inicial (texto): começa com user, alterna
    const conv: any[] = [];
    for (const m of messages) {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      const content = typeof m.content === 'string' ? m.content.trim() : m.content;
      if (typeof content === 'string' && !content) continue;
      if (conv.length && conv[conv.length - 1].role === role && typeof content === 'string' && typeof conv[conv.length - 1].content === 'string') conv[conv.length - 1].content += '\n' + content;
      else conv.push({ role, content });
    }
    while (conv.length && conv[0].role !== 'user') conv.shift();
    if (!conv.length) return { ok: false, error: 'sem mensagem de usuario' };
    const model = normModel(agent.modelo);
    // Ferramentas de venda (registrar_pedido + gerar_pix) fora do Instagram ficam atras da
    // chave 'ia_wpp_vendas' (off por padrao): liga/desliga o "modo Instagram" no WhatsApp
    // sem precisar de deploy. Instagram continua sempre com o pacote completo.
    const _canal = String((ctx as any)?.channel || '');
    const _vendasFora = !!ctx && _canal !== 'instagram' && (await getSetting('ia_wpp_vendas', 'off')) === 'on';
    let tools = ctx
      ? ((_canal === 'instagram' || _vendasFora)
          ? [...TOOL_DEFS, ORDER_TOOL, PIX_TOOL, CARD_LINK_TOOL, ...(_canal === 'instagram' ? [WHATSAPP_TOOL] : [])]
          : [...TOOL_DEFS, CARD_LINK_TOOL])
      : undefined;
    // CAIXA DE DECISOES (set/2026): `agentes_config.ferramentas` era gravado pela tela e
    // IGNORADO aqui — o gestor achava que limitava as ferramentas e nao limitava. Lista
    // NAO vazia agora restringe (transferir_humano fica sempre). Vazia/nula = como antes.
    try {
      const permitidas: string[] = Array.isArray(agent.ferramentas) ? agent.ferramentas.map(String)
        : (typeof agent.ferramentas === 'string' ? JSON.parse(agent.ferramentas || '[]') : []);
      // buscar_cliente/vincular_cliente ficam sempre: sem elas o robo volta a pedir cadastro a cliente ativo.
      // enviar_material (cards de preco) SEMPRE disponivel (15/12/2026, caso Benedita): o agente 'whatsapp'
      // nao tinha a ferramenta na lista dele — a IA prometia 'vou te mandar a tabela' e nunca mandava.
      const _sempre = ['transferir_humano', 'buscar_cliente', 'vincular_cliente', 'salvar_dados_cliente', 'enviar_material'];
      if (tools && permitidas.length) tools = tools.filter((t: any) => _sempre.includes(t.name) || permitidas.includes(t.name));
    } catch {}
    // Retomada do dialogo (ia-reengajar.ts): so escreve, nao executa nenhuma ferramenta.
    if ((ctx as any)?.semFerramentas) tools = undefined;
    const usedTools: string[] = [];
    const _textoAntes: string[] = [];
    // Buraco 7: o custo de UMA resposta e a soma de TODAS as rodadas de tool-use.
    // Medir so a ultima subestimaria em ate 4x nas conversas que usam ferramenta.
    const _uso = async (modelo: string) => {
      const c = _mkt ? await _mkt.calcularCusto(modelo, _tokEq, _tokOut).catch(() => ({ brl: 0 })) : { brl: 0 };
      return { tokensIn: _tokIn, tokensOut: _tokOut, custoBrl: Number((c as any).brl || 0), rodadas: Math.max(1, _rodadas) };
    };
    for (let i = 0; i < 4; i++) {
      const { ok, status, j } = await callAnthropic(model, systemPrompt, conv, tools);
      const u = lerUso(j); _tokIn += u.in; _tokOut += u.out; _tokEq += u.eq; _rodadas++;
      if (!ok) {
        const erro = 'anthropic ' + status + ': ' + JSON.stringify(j).slice(0, 200);
        await _registrar(model, usedTools, false, erro);
        return { ok: false, error: erro, model, uso: await _uso(model) };
      }
      const content = j.content || [];
      const toolUses = content.filter((c: any) => c.type === 'tool_use');
      if (j.stop_reason === 'tool_use' && toolUses.length && ctx) {
        // Texto que o modelo escreve JUNTO com a chamada de ferramenta (ex.: responde "os mais
        // pedidos sao X e Y" e chama enviar_material) era DESCARTADO: so o texto da ultima rodada
        // ia ao cliente, que recebia so a continuacao ("Disponiveis em 350 e 900 ml...") sem a
        // resposta. Agora esse texto e guardado e sai antes do texto final (16/12/2026).
        const _txtRodada = content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
        if (_txtRodada) _textoAntes.push(_txtRodada);
        conv.push({ role: 'assistant', content });
        const results: any[] = [];
        for (const tu of toolUses) { usedTools.push(tu.name); const out = await execTool(tu.name, tu.input || {}, ctx); results.push({ type: 'tool_result', tool_use_id: tu.id, content: out }); }
        conv.push({ role: 'user', content: results });
        continue;
      }
      const _final = content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
      const reply = [..._textoAntes, _final].filter(Boolean).join('\n\n').trim();
      await _registrar(model, usedTools, true);
      return { ok: true, reply, model, usedTools, uso: await _uso(model) };
    }
    await _registrar(model, usedTools, true, 'limite de 4 rodadas de ferramenta atingido');
    return { ok: true, reply: _textoAntes.join('\n\n').trim(), model, usedTools, uso: await _uso(model) };
  } catch (e: any) {
    await _registrar('', [], false, e?.message || String(e));
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function maybeRunAgent(opts: { phone: string; conversationId: string; incomingText: string; sendText: (to: string, text: string) => Promise<any>; sendImage?: (url: string) => Promise<any>; channel?: string; username?: string; }): Promise<void> {
  try {
    const channel = (opts.channel || 'whatsapp').toLowerCase();
    const isIG = channel === 'instagram';
    const mode = await getSetting(isIG ? 'agents_ig_mode' : 'agents_runtime_mode', 'off');
    // Trilha: cada porta daqui tambem deixa registro. Ver server/ia-takeover.ts (trilha()).
    const _t = async (porta: string, det?: string) => {
      try { const { trilha } = await import('./ia-takeover'); await trilha(opts.conversationId, opts.phone, opts.incomingText, porta, det); } catch {}
    };
    if (mode === 'off') { await _t('agente:modo_off'); return; }
    if (!process.env.ANTHROPIC_API_KEY) { await _t('agente:sem_chave'); return; }
    const phone = onlyDigits(opts.phone);
    const handle = (opts.username || '').replace(/^@/, '').trim().toLowerCase();
    if (mode === 'test') {
      if (isIG) {
        const allow = (await getSetting('agents_ig_test_handles', '')).split(/[,;\n\s]+/).map(s => s.replace(/^@/, '').trim().toLowerCase()).filter(Boolean);
        if (!allow.length || !handle || !allow.includes(handle)) return;
      } else {
        // Compara por DDD + 8 finais: o mesmo celular chega com 13 digitos (com o 9)
        // ou 12 (sem o 9), e a comparacao literal deixava a IA muda em modo teste.
        const { telefoneNaLista } = await import('./ia-fila');
        if (!telefoneNaLista(phone, await getSetting('agents_test_numbers', '5562995782812'))) { await _t('agente:fora_da_lista_de_teste'); return; }
      }
    }
    if (!opts.incomingText || !opts.incomingText.trim()) return;

    // FASE 0 — opt-out em QUALQUER canal. Ate aqui "SAIR" so era registrado dentro do
    // if do canal 1841 (chat-routes): quem escrevia pelo 2630 ou pelo Instagram nao
    // entrava na lista. Aqui e o caminho por onde TODA mensagem recebida passa, entao
    // e o lugar certo para capturar - uma vez, para todos os canais.
    try {
      const { pediuParaSair, registrarOptOut } = await import('./mkt-fase0');
      if (pediuParaSair(opts.incomingText)) {
        const c: any = await db.execute(sql`SELECT customer_id FROM chat_conversations WHERE id = ${opts.conversationId} LIMIT 1`);
        const cid = c.rows?.[0]?.customer_id;
        if (cid && await registrarOptOut(String(cid), channel)) {
          await _t('agente:opt_out_registrado', channel);
          // Confirmar e obrigacao, nao cortesia: sem resposta a pessoa nao sabe se saiu.
          try { await opts.sendText(opts.phone, 'Pronto, você não vai mais receber nossas mensagens de campanha. Se um dia quiser voltar, é só escrever aqui.'); } catch {}
          return;
        }
      }
    } catch (e: any) { console.error('[FASE0] opt-out:', e?.message || e); }

    // DO OUTRO LADO TEM ROBO (robo-detector): porta dura, antes de qualquer excecao.
    // Em 20/10/2026 o detector marcou a conversa da Bella Milao e pausou a IA, mas a
    // excecao "resposta a disparo" logo abaixo reabriu a IA (havia pedido_confirmado
    // na janela de 48h e nenhum humano escreveu) e o sweep do takeover tambem chamava
    // aqui direto — 87 mensagens bot x bot. Finalizar a conversa NAO limpa a marca (o bot
    // responde a despedida e reabre a mesma conversa); so /api/admin/ia-atendimento/retomar.
    try {
      const { roboDetectado } = await import('./robo-detector');
      if (await roboDetectado(opts.conversationId)) { await _t('agente:robo_detectado'); return; }
    } catch {}

    // se a conversa foi transferida p/ humano, não responder mais (expira em ia_pausa_horas).
    // EXCECAO: o cliente esta respondendo a um DISPARO nosso. Quem recebe "recebemos seu
    // pedido" e toca no botao esta falando com a maquina, nao continuando o assunto que foi
    // para o atendente semanas atras — e uma conversa pausada deixava esse toque sem
    // NENHUMA resposta. A excecao so vale se nenhum humano falou aqui nos ultimos minutos,
    // para nao atropelar atendente que esta no meio do atendimento.
    if (await iaPausada(opts.conversationId)) {
      if (!(await respostaADisparo(opts.conversationId, phone))) { await _t('agente:ia_pausada'); return; }
      console.log(`[AGENT] pausa ignorada em ${opts.conversationId}: resposta a disparo recente`);
    }
    const defId = await getSetting(isIG ? 'agents_ig_default' : 'agents_default', isIG ? 'instagram' : 'sdr');
    const routing = await getSetting('agents_routing', 'keyword');
    // contexto do cliente (p/ ferramentas)
    let customerId: string | null = null;
    try { const c: any = await db.execute(sql`SELECT customer_id FROM chat_conversations WHERE id=${opts.conversationId} LIMIT 1`); customerId = c.rows?.[0]?.customer_id || null; } catch {}
    const ctx: any = { conversationId: opts.conversationId, customerId, phone, channel, username: handle, sendText: opts.sendText, sendImage: opts.sendImage };
    // histórico recente (10)
    const h: any = await db.execute(sql`SELECT sender_type, sender_id, content FROM chat_messages WHERE conversation_id = ${opts.conversationId} ORDER BY created_at DESC LIMIT 20`); // 40 -> 20 (16/12/2026, custo)
    // A IA le a conversa inteira recente antes de entrar. O que um ATENDENTE HUMANO escreveu
    // vai marcado, para ela saber o que ja foi combinado com o cliente e seguir dali.
    const hist = (h.rows || []).reverse().map((m: any) => {
      const sid = String(m.sender_id || '');
      const humano = m.sender_type !== 'customer' && !sid.startsWith('agent:') && sid !== 'system';
      const txt = m.sender_type === 'customer' ? textoParaIA(String(m.content || '')) : String(m.content || '');
      return { role: m.sender_type === 'customer' ? 'user' : 'assistant', content: (humano ? '[Atendente humano da Honest escreveu:] ' : '') + txt };
    });
    if (!hist.length || hist[hist.length - 1].role !== 'user') hist.push({ role: 'user', content: opts.incomingText });
    let chosenId = (!isIG && routing === 'keyword') ? pickAgentByKeyword(opts.incomingText, defId) : defId;
    try { const chk: any = await db.execute(sql`SELECT id FROM agentes_config WHERE id = ${chosenId} AND ativo = true LIMIT 1`); if (!chk.rows?.[0]) chosenId = defId; } catch { chosenId = defId; }
    // Quem responde a um disparo fala com o agente DAQUELE assunto.
    // ------------------------------------------------------------------
    // Antes isso valia so para a rota do dia. O problema aparece na cobranca:
    // o cliente recebe "consta 1 titulo em aberto", responde "ja paguei" — e
    // a palavra-chave nao casa com nada, entao caia no agente padrao, que nao
    // enxerga titulo nenhum. Agora o caso de uso do ULTIMO disparo manda: cada
    // agente responde pelo tipo de atendimento que e o dele.
    // O mapa e editavel sem deploy em system_settings.agentes_por_caso.
    try {
      const padrao: Record<string, string> = {
        rota_do_dia: 'Rota_do_Dia', entrega: 'Rota_do_Dia', pipeline: 'Rota_do_Dia',
        cobranca: 'cobranca',
        recompra: 'vendas', retomada: 'vendas', repescagem: 'vendas', sdr: 'vendas',
      };
      let mapa = padrao;
      try {
        const cfg = await getSetting('agentes_por_caso', '');
        if (cfg) mapa = { ...padrao, ...JSON.parse(cfg) };
      } catch {}
      const horas = Number(await getSetting('agentes_por_caso_horas', '48')) || 48;
      const rd: any = await db.execute(sql`SELECT use_case::text AS uc FROM official_dispatches
        WHERE customer_phone = ${phone}
          AND created_at > now() - (${String(horas)} || ' hours')::interval
        ORDER BY created_at DESC LIMIT 1`);
      const alvo = mapa[String(rd.rows?.[0]?.uc || '')];
      if (alvo) {
        const ra: any = await db.execute(sql`SELECT id FROM agentes_config
          WHERE id = ${alvo} AND ativo = true LIMIT 1`);
        if (ra.rows?.[0]) chosenId = alvo;
      }
    } catch {}
    const gen = await generateAgentReply(chosenId, hist, ctx);
    // Resposta VAZIA nao e falha (15/12/2026, casos Eduardo "😉" e Leonardo): o modelo so usou uma
    // ferramenta ou viu que nao havia o que responder (cliente mandou "ok", emoji, despedida). Antes
    // isso disparava "atendimento automatico indisponivel" ao cliente + rodizio + aviso a coordenacao.
    if (gen.ok && !String(gen.reply || '').trim()) {
      await _t('agente:sem_texto', (gen.usedTools || []).join(',') || 'nada a responder');
      return;
    }
    if (!gen.ok || !gen.reply) {
      await _t('agente:modelo_sem_resposta', gen.error || 'resposta vazia');
      // O cliente nao pode ficar no vacuo: aviso fixo (sem modelo), handoff para humano
      // e alerta ao gestor. Ver server/ia-saude.ts (origem: 16 dias mudos por falta de credito).
      try {
        const { alertarFalhaIA } = await import('./ia-saude');
        await alertarFalhaIA({ conversationId: opts.conversationId, phone: opts.phone, erro: gen.error || 'resposta vazia', incomingText: opts.incomingText, sendText: opts.sendText });
      } catch (fe: any) { console.error('[AGENT-RUNTIME] fallback', fe?.message || fe); }
      return;
    }
    // O envio vem ANTES do registro da mensagem: se falhar, sem a trilha nao sobra rastro.
    let sent: any = null;
    try { sent = await opts.sendText(opts.phone, gen.reply); }
    catch (se: any) { await _t('agente:falha_no_envio', se?.message || String(se)); return; }
    await _t('agente:respondeu', 'via ' + JSON.stringify(sent || {}).slice(0, 120));
    try { const { storage } = await import('./storage'); await storage.createChatMessage({ conversationId: opts.conversationId, senderId: 'agent:' + chosenId, senderType: 'system', content: gen.reply, messageType: 'text', metadata: { agent: chosenId, auto: true, tools: gen.usedTools, delivery: sent } as any }); } catch {}
    // Copia em tempo real para o WhatsApp do gestor (ia-espelho.ts). Nao espera, nao lanca.
    try {
      const tools = (gen.usedTools || []).filter(Boolean);
      const nota = tools.length ? (tools.includes('transferir_humano') ? 'TRANSFERIDA PARA HUMANO · ' : '') + 'ferramentas: ' + tools.join(', ') : undefined;
      import('./ia-espelho').then(({ espelharConversa }) => espelharConversa({ conversationId: opts.conversationId, phone: opts.phone, cliente: opts.incomingText, ia: gen.reply, agente: chosenId, nota })).catch(() => {});
    } catch {}
  } catch (e: any) {
    try { const { trilha } = await import('./ia-takeover'); await trilha(opts.conversationId, opts.phone, opts.incomingText, 'agente:excecao', e?.message || String(e)); } catch {}
    console.error('[AGENT-RUNTIME]', e?.message || e);
  }
}

/** Ferramentas que o atendente realmente tem (usado pelo Gestor de Atendimento para nao
 *  tratar como "inventado" o que e funcao legitima do robo). */
export function ferramentasDoAtendente(): Array<{ name: string; description: string }> {
  return [...TOOL_DEFS, ORDER_TOOL, PIX_TOOL, CARD_LINK_TOOL, WHATSAPP_TOOL]
    .filter(Boolean)
    .map((t: any) => ({ name: String(t.name), description: String(t.description || '').slice(0, 400) }));
}


// Audio do cliente: a mensagem fica gravada como "🎤 <transcricao>". So o emoji fazia o modelo
// achar que recebeu um audio que nao consegue ouvir (caso Cinthia, 14/12: "Recebi seu audio,
// mas nao consigo ouvi-lo"). Aqui o texto vai rotulado como transcricao, e o audio sem
// transcricao vai dito claramente, para a IA pedir que o cliente escreva.
export function textoParaIA(conteudo: string): string {
  const t = String(conteudo || '').trim();
  if (/^🎤\s*\(áudio transcrito\)/i.test(t)) return t;
  if (t.startsWith('🎤')) return '🎤 (áudio do cliente, já transcrito — responda ao que ele falou) ' + t.replace(/^🎤\s*/, '');
  if (/^\[Mídia: audio\]$/i.test(t)) return '[O cliente mandou um áudio que não pôde ser transcrito. Peça com gentileza que ele escreva a mensagem.]';
  if (t.startsWith('🎥')) return '🎥 (vídeo do cliente; o texto abaixo é a fala transcrita do vídeo — você não vê as imagens) ' + t.replace(/^🎥\s*/, '');
  if (/^\[(Vídeo|Mídia: video)\]$/i.test(t)) return '[O cliente mandou um VÍDEO (não é áudio) que você não consegue ver. Agradeça e peça que ele escreva o que precisa.]';
  if (t.startsWith('🖼️')) return '🖼️ (o cliente mandou uma IMAGEM; abaixo está a leitura do que aparece nela — use isso na resposta como se você tivesse visto a imagem; não diga que não consegue abrir) ' + t.replace(/^🖼️\s*/, '');
  if (/^\[(Imagem|Mídia: image|Mídia: sticker|Figurinha)\]$/i.test(t)) return '[O cliente mandou uma imagem que não pôde ser aberta. Peça com gentileza que ele descreva por escrito o que mostra.]';
  if (/^\[Mensagem de mídia\]$/i.test(t)) return '[O cliente mandou um arquivo de mídia que você não consegue abrir. Peça que ele escreva o que precisa.]';
  return conteudo;
}
