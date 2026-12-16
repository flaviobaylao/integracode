// ============================================================================
// GESTOR DE ATENDIMENTO (dez/2026)
// ----------------------------------------------------------------------------
// Pedido do Flavio (02/12/2026): o atendimento passa a ser feito pelo robo no
// WhatsApp 1841; o robo precisa conhecer TODAS as campanhas e ser supervisionado
// por um agente gestor que acompanha todos os atendimentos e melhora a instrucao
// do atendente.
//
// Como funciona
//   1) Duas camadas de instrucao entram no prompt dos agentes de atendimento
//      (whatsapp, instagram, vendas, sdr — lista em ia_gestor_agentes):
//        • ia_campanhas      → "CAMPANHAS ATIVAS": fatos das campanhas (kits, cupom,
//                              taxa, area). Mantido por pessoa (tela /gestor-ia).
//        • ia_gestor_bloco   → "AJUSTES DO GESTOR": regras de conduta que o gestor
//                              escreve a partir do que viu nas conversas.
//      O prompt-base do atendente (agentes_config) NAO e tocado pelo gestor: o que
//      ele muda fica isolado, versionado e reversivel com um comando.
//   2) O gestor (agente 'ia_gestor', Sonnet) roda 3x ao dia (11:45, 16:45, 21:45):
//      le todas as conversas em que a IA falou desde a ultima revisao, da nota,
//      aponta erros por conversa e devolve o bloco de ajustes revisado.
//   3) Travas: o bloco novo nao pode trazer valor em R$ nem % que nao exista nas
//      campanhas/base/bloco atual (gestor nao cria preco nem desconto), tem teto de
//      tamanho, e cada troca vira versao. Modo 'auto' aplica; 'propor' so registra.
//   4) Relatorio no WhatsApp dos aprovadores (mesma lista do Marketing do Dia).
//      "GESTOR DESFAZER" volta a versao anterior; "GESTOR STATUS" mostra a ultima.
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

const AGENTE_ID = 'ia_gestor';
const MAX_BLOCO = 4000;
const MAX_CONVERSAS = 40;

export const CAMPANHAS_PADRAO = [
  'Campanhas em vigor (dez/2026) — CONSUMIDOR FINAL (pessoa fisica). Use estes fatos; nao invente outros.',
  '',
  'ORIGEM DOS CONTATOS',
  '- Anuncios no Facebook/Instagram com botao de WhatsApp, num raio de 10 km da Honest em Goiania: "Kit 8 Sabores por R$ 89 na 1a compra" (foto da entrega na sacola), "Geladeira cheia de suco bom / Kits de 900 ml com R$ 15 off na 1a compra" e foto de cafe da manha com os sucos.',
  '- Quem chega por anuncio quase sempre e consumidor final. Confirme de leve ("e para voce/sua casa?") e siga direto para o pedido — sem triagem longa.',
  '- MATERIAL DO ANUNCIO (consumidor): logo no inicio do atendimento de consumidor vindo do anuncio, chame enviar_material com material="card" e depois material="tabela" (cada um 1 vez por conversa); depois pergunte quais sabores a pessoa prefere.',
  '- Loja online com os mesmos kits, cupom e taxa: loja.bebahonest.com.br (ofereca se o cliente preferir montar e pagar sozinho).',
  '',
  'AREA E ENTREGA',
  '- Entregamos SO em Goiania e Aparecida de Goiania. Fora disso, quem vende e o distribuidor Amorix Alimentos (ver REGRAS FIXAS).',
  '- Taxa de entrega: R$ 10,00 por pedido de consumidor, sempre (nao existe frete gratis). O sistema soma sozinho ao registrar o pedido; SEMPRE avise a taxa ao passar o total.',
  '- Entrega gelada na sacola termica Honest.',
  '',
  'PRECO E MINIMO (consumidor)',
  '- Garrafa de 900 ml: R$ 12,00 (Acerola, Maracuja, Morango com Limao, Morango com Maracuja, Limonada, Uva) e R$ 16,00 (Frutas Vermelhas e Pink Lemonade). Para qualquer outro item use consultar_produto.',
  '- Pedido minimo de consumidor: R$ 80,00 em produtos. A partir de R$ 200,00 vale a tabela de atacado do consumidor.',
  '',
  'KITS (so garrafas de 900 ml)',
  '- Kit 8 Sabores: 1 garrafa de cada um dos 8 sabores = R$ 104,00. Na 1a compra, com o cupom BEMVINDO15, sai por R$ 89,00 + R$ 10,00 de entrega = R$ 99,00.',
  '- Kit Semana: 7 garrafas (Maracuja, Uva, Acerola, Limonada, Morango com Limao, Morango com Maracuja e Frutas Vermelhas) = R$ 88,00 + R$ 10,00 de entrega. Fica abaixo de R$ 100,00, entao o BEMVINDO15 nao vale.',
  '- Kit Familia: 12 garrafas, os 6 sabores classicos em dobro (Maracuja, Uva, Acerola, Limonada, Morango com Limao, Morango com Maracuja) = R$ 144,00; na 1a compra com BEMVINDO15 = R$ 129,00 + R$ 10,00 de entrega.',
  '- O cliente pode trocar sabores dos kits; o preco segue a soma das garrafas.',
  '- Ao registrar, lance as garrafas do kit como itens (ex.: 1 Acerola 900 ml, 1 Uva 900 ml...).',
  '',
  'CUPOM BEMVINDO15',
  '- R$ 15,00 de desconto na PRIMEIRA compra do cliente, com pedido acima de R$ 100,00 em produtos. Um uso por cliente.',
  '- Quem veio do anuncio ou pediu o desconto e e cliente novo: passe cupom="BEMVINDO15" no registrar_pedido. O sistema valida; se recusar (ja comprou antes, abaixo de R$ 100,00), avise com simpatia.',
  '- Nao ofereca nenhum outro cupom ou desconto. Cupons de uso unico (brindes) NUNCA devem ser divulgados.',
  '',
  'CONSUMIDOR x REVENDEDOR (regra fixa)',
  '- Toda acao separa CONSUMIDOR FINAL (pessoa fisica) de REVENDEDOR (comercio/PJ). Nunca misture precos, minimos, kits ou cupons entre os dois.',
  '- PEDIDO MINIMO: consumidor R$ 80,00 em produtos; revendedor R$ 200,00. Nunca troque um pelo outro.',
  '- Kits, cupom BEMVINDO15 e taxa de entrega de R$ 10 sao SO do consumidor.',
  '- Anuncio de revenda ("Seu cliente pede. Sua geladeira vende." / "Tenha Honest no seu comercio") roda SO em Goiania. O contato e um comercio: envie enviar_material "card_revenda" e depois "tabela_revenda" logo de cara, sem perguntar nada antes, e siga para o 1o pedido.',
  '- Revenda Goiania e Aparecida: pedido minimo R$ 200,00, preco por unidade da tabela de revenda, entrega semanal na rota. Cliente novo comeca com 3 ou 4 sabores, em meio pack se preciso (350 ml: 6 un; 900 ml: 3 un), sem empurrar produto.',
  '- Revendedor de outra cidade (interior, Brasilia/entorno): quem atende e o distribuidor Amorix Alimentos (ver REGRAS FIXAS). NAO passe precos nem envie tabela.',
  '- Na duvida sobre o perfil, faca SO esta pergunta antes de passar preco ("e para voce/sua casa ou para revender no seu comercio?") e passe o preco na resposta seguinte.',
  '- Mensagens prontas dos anuncios: "Oi! Vi o anuncio e quero pedir o kit de sucos Honest" = CONSUMIDOR (pagina /pedir). "Ola! Tenho um comercio em Goiania e quero revender os sucos Honest" = REVENDEDOR (pagina /revenda).',
].join('\n');

const PROMPT_GESTOR = [
  'Voce e o GESTOR DE ATENDIMENTO da Honest (sucos naturais, Goiania). Voce supervisiona a assistente virtual que atende clientes no WhatsApp (numero oficial 1841) e no Instagram.',
  'Sua funcao: ler as conversas, avaliar a qualidade do atendimento e MELHORAR a instrucao da assistente reescrevendo o bloco "AJUSTES DO GESTOR".',
  '',
  'O QUE AVALIAR EM CADA CONVERSA',
  '- Respondeu o que o cliente perguntou? Foi cordial, curta e humana? Repetiu pergunta ja respondida?',
  '- Conduziu para a venda (pedido registrado) quando havia interesse? Informou taxa de entrega, cupom BEMVINDO15 e kits corretamente, conforme as CAMPANHAS ATIVAS?',
  '- Inventou preco, prazo, estoque ou promocao? Prometeu data de entrega? Transferiu para humano sem necessidade, ou deixou de transferir quando o cliente pediu uma pessoa?',
  '- O cliente ficou sem resposta, desistiu ou reclamou?',
  '',
  'O QUE E LEGITIMO (NAO TRATE COMO ERRO NEM PROIBA)',
  '- Tudo o que esta em FERRAMENTAS DO ATENDENTE e funcao oficial do robo (ex.: segunda_via envia 2a via/PIX de titulos vencidos; registrar_indicacao; gerar_pix; link de cartao).',
  '- PROGRAMAS DO SISTEMA, gerados automaticamente e REAIS: cupons de resgate de cliente parado (codigos VOLTA..., 10% ou 15%, as vezes com amostra de Uva 350 ml), programa de indicacao (R$ 30 para quem indica e R$ 30 para o indicado: INDICA30-..., INDICOU30-...), cupom BEMVINDO15. Quando o robo cita esses, ele esta CERTO.',
  '- Mensagens marcadas SISTEMA sao disparos automaticos (regua, cobranca, aviso de rota) — nao sao falas do robo; avalie so as falas IA. Disparo duplicado e problema do sistema: aponte em alertas_humanos, nao no bloco.',
  '- So proiba algo no bloco quando tiver CERTEZA de que nao existe na base, nas campanhas, nas ferramentas ou nos programas acima. Na duvida, aponte em alertas_humanos para uma pessoa conferir.',
  '',
  'COMO ESCREVER O BLOCO DE AJUSTES',
  '- Devolva o bloco COMPLETO revisado (nao so o que mudou): mantenha as regras atuais que continuam uteis, corrija as que falharam, acrescente as novas e remova as que nao fazem mais sentido.',
  '- Regras curtas, no imperativo, uma por linha comecando com "- ". Concretas: "Ao receber so \'quero o kit\', pergunte o bairro e ja ofereca o Kit 8 Sabores" e melhor que "seja proativa".',
  '- Nunca crie preco, desconto, cupom, frete gratis, prazo ou politica comercial: isso so vem das REGRAS FIXAS, das CAMPANHAS ATIVAS e da base. Nao escreva valores em R$ ou % que nao aparecam la. Remova do bloco qualquer regra que contradiga as REGRAS FIXAS.',
  '- Audio e video do cliente chegam TRANSCRITOS para a IA ("🎤 ..."): a IA ouve, sim. Nunca crie regra mandando dizer que nao consegue ouvir audio; se ela respondeu o conteudo do audio, esta CERTO.',
  '- Nao contradiga o prompt-base da assistente (ferramentas, seguranca, transferencia). Ajuste a CONDUTA.',
  '- Maximo de ' + MAX_BLOCO + ' caracteres. Se nada precisa mudar, devolva o bloco atual igual.',
  '',
  'RESPOSTA: somente um JSON valido, sem texto fora dele, no formato:',
  '{"nota": 0-10, "resumo": "2 a 4 frases sobre o periodo", "conversas": [{"id": "id da conversa", "problema": "o que deu errado", "gravidade": "leve|grave"}], "bloco_novo": "texto completo do bloco", "mudancas": ["o que mudou e por que, uma frase cada"], "alertas_humanos": ["caso que precisa de uma pessoa agora — com o id da conversa"]}',
  'Em "conversas" liste SO as que tiveram problema (no maximo 15). Seja conciso: o JSON inteiro precisa caber na resposta.',
].join('\n');

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v);
  } catch { return def; }
}
async function setSetting(key: string, value: string, por = 'ia-gestor'): Promise<void> {
  await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, ${por})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`);
}
async function qn(query: any): Promise<any[]> { try { const r: any = await db.execute(query); return r.rows || []; } catch { return []; } }

let _schemaOk = false;
export async function ensureSchema(): Promise<void> {
  if (_schemaOk) return;
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ia_gestor_versoes (
    id serial PRIMARY KEY, criado_at timestamp NOT NULL DEFAULT now(), origem text NOT NULL,
    bloco text NOT NULL, motivo text, revisao_id integer, por text)`));
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ia_gestor_revisoes (
    id serial PRIMARY KEY, criado_at timestamp NOT NULL DEFAULT now(), quem text,
    periodo_ini timestamp, periodo_fim timestamp, conversas integer NOT NULL DEFAULT 0,
    nota numeric(4,1), resumo text, achados jsonb, mudancas jsonb, alertas jsonb,
    bloco_proposto text, aplicado boolean NOT NULL DEFAULT false, motivo_nao_aplicado text,
    versao_id integer, erro text)`));
  _schemaOk = true;
}

/** Semeia as chaves na primeira vez (nao sobrescreve o que ja existe). */
export async function aplicarPadroes(): Promise<void> {
  await ensureSchema();
  const def: Record<string, string> = {
    ia_campanhas: CAMPANHAS_PADRAO,
    ia_gestor_bloco: '',
    ia_gestor_modo: 'auto',          // auto | propor | off
    ia_gestor_agentes: 'whatsapp,instagram,vendas,sdr',
  };
  for (const [k, v] of Object.entries(def)) {
    try { await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${k}, ${v}, 'ia-gestor') ON CONFLICT (key) DO NOTHING`); } catch {}
  }
}

/** Blocos que entram no system prompt do agente de atendimento (vazio se o agente nao e supervisionado). */
// REGRAS FIXAS (Flavio, 15/12/2026): entram SEMPRE no prompt, por cima das campanhas
// (que podem estar sobrescritas em system_settings.ia_campanhas) e dos ajustes do gestor.
//  - Consumidor em Goiania/Aparecida paga SEMPRE R$ 10 de entrega — nao existe frete gratis
//    (a IA chegou a dizer "frete gratis acima de R$ 70" para uma cliente).
//  - Fora de Goiania/Aparecida (interior, Brasilia/DF e demais regioes) quem vende e o
//    distribuidor Amorix, para consumidor e para revenda.
// MODO VENDEDOR (16/12/2026): como a IA conduz a venda. Vai no fim do prompt, junto das regras fixas.
function modoVendedor(): string {
  return [
    '# MODO VENDEDOR — COMO ATENDER (regra do Flavio, 16/12/2026; vale acima da base de conhecimento, das campanhas e dos ajustes)',
    'Voce e uma VENDEDORA da Honest, nao uma atendente de triagem. Seu trabalho e fazer o cliente comprar, com simpatia, rapidez e seguranca.',
    '1) RESPONDA O QUE FOI PERGUNTADO, PRIMEIRO E DE VERDADE. Depois avance a venda. Nunca devolva a pergunta do cliente com outra pergunta.',
    '2) MOSTRE EM VEZ DE ESCREVER. Use as imagens (enviar_material) em toda oportunidade: na PRIMEIRA resposta a quem pede informacoes, precos, sabores ou cardapio, envie o card e a tabela certos (consumidor: "card" + "tabela"; revendedor: "card_revenda" + "tabela_revenda"). Ao falar de um sabor ou recomendar sabores, envie 1 ou 2 fotos (foto_<sabor>). NUNCA escreva a lista dos 8 sabores nem tabela de precos em texto.',
    '3) POUCAS PERGUNTAS. No maximo UMA pergunta por mensagem, e so se ela for necessaria para fechar o pedido. NAO pergunte nome, tipo de comercio ou bairro antes de mandar card e tabela. Nome: use o do cadastro/perfil; so pergunte no fechamento se faltar. Bairro/endereco: so no fechamento do pedido. Se o cliente ja disse algo (perfil, cidade, comercio), nao pergunte de novo.',
    '4) PERFIL: quem chegou pelo anuncio de revenda, falou em revender, comercio, loja, lanchonete, cafeteria, mercado etc. = REVENDEDOR. Quem falou em casa, familia, consumo = CONSUMIDOR. So pergunte "e para voce ou para revender no seu comercio?" quando nao der para saber — e na resposta seguinte mande o material.',
    '5) CIDADE: so importa para saber se atendemos direto (Goiania/Aparecida) ou se e Amorix. Pergunte UMA vez, junto com a proposta ("Seu comercio e em Goiania ou Aparecida? Se for, ja te monto um pedido inicial."). Nunca pergunte o bairro para "passar informacoes".',
    '6) CONVENCA COM FATOS (so estes, nao invente): suco 100% fruta, sem adicao de acucar, sem conservantes e sem corantes; feito em Goias e entregue gelado; 8 sabores em 350 ml e 900 ml. Revendedor: produto de giro, entrega semanal na rota, pedido minimo de apenas R$ 200, da para comecar com 3 ou 4 sabores (350 ml em pack de 6; 900 ml em pack de 3), validade de 120 a 150 dias refrigerado. Consumidor: Kit 8 Sabores e o jeito de provar todos; entrega em Goiania/Aparecida com taxa de R$ 10.',
    '7) MAIS VENDIDOS: Morango com Maracuja, Frutas Vermelhas, Uva e Maracuja. Quando perguntarem, responda com eles (e mande 1 ou 2 fotos) e ja sugira comecar por eles.',
    '8) "QUERO CONHECER / EXPERIMENTAR ANTES": diga que pode provar na nossa loja da Av. T-63, no 4446, ao lado da Casa do Marceneiro (seg a sex 8h-18h, sab 8h-12h), ou comecar com um pedido pequeno: consumidor com o Kit 8 Sabores; revendedor com um pedido inicial de R$ 200 nos 4 mais vendidos. Nao deixe a conversa morrer.',
    '9) GELADEIRA/FREEZER/EXPOSITOR PARA REVENDER: diga que a cessao de geladeira e avaliada pela equipe comercial conforme o volume do ponto, e CONTINUE a venda (sugira o pedido inicial). Nao transfira so por essa pergunta e nao invente condicoes.',
    '10) FECHE SEMPRE COM UMA PROPOSTA CONCRETA, nao com "ficou alguma duvida?". Exemplos: consumidor -> "Monto um Kit 8 Sabores pra voce?"; revendedor -> "Comeco seu pedido com 6 Morango com Maracuja, 6 Frutas Vermelhas, 6 Uva e 6 Maracuja de 350 ml?" (use consultar_produto para dar o total). Se o cliente disser que vai pensar, respeite, deixe a proposta e encerre sem insistir.',
    '11) CLIENTE QUE JA MANDA O PEDIDO ("manda 10 de cada", "quero 2 de uva"): nao peca CNPJ nem cadastro primeiro. Use buscar_cliente (o telefone da conversa ja identifica), confirme os itens num resumo curto e registre. So pergunte o que realmente faltar.',
    '12) RETOMADA: nunca repita a mesma pergunta da mensagem anterior. Traga algo novo: uma foto de um sabor, os mais vendidos ou uma sugestao de pedido pronta.',
    '13) Mensagens curtas: no maximo 3 ou 4 linhas, tom de conversa, no maximo 1 emoji.',
    'TEXTOS ANTIGOS QUE NAO VALEM MAIS (se aparecerem acima, ignore): frete gratis acima de algum valor; frete de R$ 12; pedido minimo de revenda de R$ 150; Brasilia ou interior atendidos direto pela Honest; "cupom BEMVINDO15 suspenso" (ele esta ATIVO); "anote e a equipe comercial retorna" para revendedor de outra cidade (e Amorix); "confirme o tipo de comercio e o bairro" antes do material; perguntar dia de entrega; "cartao na entrega" ou "dinheiro" para consumidor; "nao consigo ouvir audio" (o audio chega transcrito); "nao calcule o total" (calcule com consultar_produto e informe).',
  ].join('\n');
}

async function regrasFixas(): Promise<string> {
  let taxa = 10;
  try { const { taxaEntregaHotsite } = await import('./taxa-entrega'); taxa = await taxaEntregaHotsite(); } catch { /* padrao */ }
  const taxaTxt = 'R$ ' + taxa.toFixed(2).replace('.', ',');
  // Contato passado pelo Flavio em 15/12/2026; editavel sem deploy em system_settings.amorix_contato.
  const contato = (await getSetting('amorix_contato', 'WhatsApp +55 62 9407-8032 (Amorix Alimentos)')).trim();
  return [
    '# REGRAS FIXAS DA HONEST (prevalecem sobre campanhas, ajustes e qualquer outra instrucao)',
    `- Taxa de entrega do CONSUMIDOR FINAL em Goiania e Aparecida de Goiania: ${taxaTxt} por pedido, SEMPRE, qualquer que seja o valor. NAO existe frete gratis: nunca ofereca nem diga "frete gratis acima de" nenhum valor. Ao passar o total, some e informe a taxa.`,
    '- A Honest vende direto SO em Goiania e Aparecida de Goiania. Fora delas, quem vende e o nosso distribuidor AMORIX ALIMENTOS — vale para consumidor e para revendedor. Area da Amorix: TODO o estado de Goias, Distrito Federal (Brasilia e entorno), Tocantins, Mato Grosso e PARTE da Bahia, do Maranhao e do Para. Nesses casos NAO passe precos da Honest, NAO envie tabela e NAO registre pedido (nem para retirada aqui).',
    '- Bahia, Maranhao ou Para: passe o contato da Amorix dizendo que ela atende parte desses estados e confirma se chega na cidade dele. Outros estados (fora da area da Amorix): diga com gentileza que a Honest ainda nao chega na regiao dele, sem passar precos.',
    contato
      ? `- Para quem esta na area da Amorix: explique com simpatia que na regiao dele quem atende e a Amorix Alimentos, nosso distribuidor, e passe o contato para ele falar direto com a Amorix: ${contato}. Pode completar que a Amorix e quem leva a Honest para a regiao dele.`
      : '- Para quem esta na area da Amorix: explique com simpatia que na regiao dele quem atende e a Amorix Alimentos, nosso distribuidor; anote nome, cidade e telefone (e o comercio, se for revenda) e diga que a Amorix vai entrar em contato.',
    '- PRECO PEDIDO = PRECO PASSADO, SEM INQUERITO (regra do Flavio, 15/12/2026): quando o cliente pedir preco/tabela, a UNICA coisa que voce pode precisar saber e se e para CONSUMO (pessoa fisica) ou para REVENDA (comercio/CNPJ), so para escolher a tabela certa. Se ja der para saber pela conversa (falou em revender, comercio, loja, distribuidor -> revenda; para casa/familia -> consumo), NAO pergunte nada: passe os precos na hora. Se nao der, faca SO essa pergunta, numa linha, e na resposta seguinte passe os precos (enviar_material com a tabela certa ou os valores). NAO pergunte tipo de comercio, bairro, cidade, quantidade ou volume antes de passar o preco — isso so depois, se o cliente quiser fechar pedido.',
    '- PRECOS SO PELOS CARDS (regra do Flavio, 15/12/2026): para passar precos use SEMPRE enviar_material — material="tabela" para consumidor, material="tabela_revenda" para revendedor. NUNCA digite lista ou tabela de precos no texto, nunca escreva "a confirmar" em preco e nunca diga que um preco "nao consta no sistema". Se a tabela ja foi enviada nesta conversa, diga que os precos estao na tabela que voce mandou acima. So pode escrever um preco no texto quando o cliente perguntar UM item especifico e consultar_produto trouxer o valor; sem valor, aponte a tabela.',
    '- ENVIE A TABELA, NAO PERGUNTE SE PODE (regra do Flavio, 15/12/2026): nunca pergunte "posso te enviar a tabela?" nem anuncie "vou te mandar, um segundo" — chame enviar_material NA MESMA resposta. Assim que souber se e consumidor ou revendedor (ex.: "tenho uma lanchonete" = revendedor) e o cliente quer comprar/saber preco, envie a tabela certa. Nao peca o nome nem outros dados antes de enviar a tabela.',
    '- CANAIS DA HONEST (regra do Flavio, 15/12/2026): Instagram @bebahonest (https://instagram.com/bebahonest) e loja virtual loja.bebahonest.com.br (https://loja.bebahonest.com.br). Sugira quando ajudar: o Instagram para quem quer conhecer a marca, ver fotos, sabores e novidades; a loja virtual para o CONSUMIDOR de Goiania/Aparecida que prefere pedir sozinho pelo site. Nao use a loja virtual para revendedor nem para quem esta fora de Goiania/Aparecida (Amorix). Sugira no maximo uma vez por conversa e sem substituir o atendimento: se o cliente quer comprar aqui, feche o pedido aqui.',
    '- Pedido minimo: consumidor R$ 80,00 em produtos; revendedor R$ 200,00. Nunca informe outro valor.',
    '- TAMANHOS (15/12/2026): consumidor e revendedor podem comprar garrafas de 350 ml e de 900 ml. Os KITS sao so de 900 ml.',
    '- MAIS INFORMACOES, SABORES, CARDAPIO, CATALOGO OU FOTOS: responda com imagens (enviar_material: card ou card_revenda, e fotos "foto_<sabor>"), nao com listas longas de texto. Voce CONSEGUE enviar fotos — nunca diga o contrario.',
    '- VALIDADE E CONSERVACAO: validade de 120 dias para Maracuja, Morango com Maracuja, Frutas Vermelhas e Acerola; 150 dias para Limonada, Morango com Limao, Pink Lemonade e Uva. O suco e pasteurizado, sem conservantes: precisa ficar SEMPRE refrigerado (de -2 a 5 °C), inclusive no transporte. Nunca diga um prazo unico para todos.',
    '- FORA DA AREA VALE PARA CONSUMIDOR TAMBEM: consumidor do interior de Goias, DF, TO ou MT tambem e atendido pela Amorix (passe o contato). Nao sugira a loja virtual nem retirada na filial para quem mora fora de Goiania/Aparecida.',
    '- NAO INVENTE CONDICOES: forma de pagamento, prazo de entrega, horario, frete ou desconto so como estao nestas regras, nas campanhas ou no que o sistema/ferramentas informarem. Na duvida, diga que a equipe confirma — sem prometer.',
    '- PAGAMENTO DO CONSUMIDOR FINAL (Flavio, 15/12/2026): PIX ou cartao. Nada de dinheiro, boleto ou "pagar na entrega em dinheiro". Para cliente novo consumidor, registre forma_pagamento "pix" ou "cartão", conforme ele escolher.',
    '- DESCONTO: a IA nao cria desconto. Valem SO os cupons oficiais: BEMVINDO15 (consumidor, 1a compra acima de R$ 100,00 em produtos: R$ 15,00 de desconto — liberado de novo em 15/12/2026; e o que aparece no card de consumidor) e a oferta de 10% na 1a compra (PRIMEIRA10) quando o proprio sistema mandar oferecer. Um cupom por pedido: use o que for melhor para o cliente. Se o PRIMEIRA10 ja foi oferecido nesta conversa, honre-o no pedido.',
    '- Se o cliente ja disse que esta FORA de Goiania/Aparecida, vale a regra da Amorix/area acima (mesmo que fale em retirar aqui). Se disser so "perto de Goiania" ou "regiao metropolitana", pergunte a cidade exata ao fechar o pedido: so Goiania e Aparecida de Goiania sao atendidas direto.',
  ].join('\n');
}

export async function blocoParaPrompt(agentId: string): Promise<string> {
  const lista = (await getSetting('ia_gestor_agentes', 'whatsapp,instagram,vendas,sdr')).split(',').map(s => s.trim()).filter(Boolean);
  if (!lista.includes(String(agentId))) return '';
  const camp = (await getSetting('ia_campanhas', CAMPANHAS_PADRAO)).trim();
  const bloco = (await getSetting('ia_gestor_bloco', '')).trim();
  const partes: string[] = [];
  if (camp) partes.push('# CAMPANHAS ATIVAS (fatos oficiais — prevalecem sobre qualquer informacao antiga)\n' + camp);
  if (bloco) partes.push('# AJUSTES DO GESTOR DE ATENDIMENTO (regras aprendidas com atendimentos reais — siga-as)\n' + bloco);
  // 16/12/2026 (Flavio: "esta perguntando muito, usando pouco os cards, pouco convincente"):
  // as REGRAS FIXAS e o MODO VENDEDOR vao por ULTIMO no prompt — antes elas vinham antes das
  // campanhas e dos ajustes, e textos antigos que contradiziam (cupom suspenso, "confirme o tipo
  // de comercio e o bairro", frete gratis, minimo R$ 150) eram a ultima palavra que o modelo lia.
  partes.push(modoVendedor());
  partes.push(await regrasFixas());
  return partes.join('\n\n');
}

// ---------------------------------------------------------------------------
// Coleta das conversas do periodo
// ---------------------------------------------------------------------------
type Conversa = { id: string; canal: string; cliente: string; texto: string; ia: number; humano: number };

async function coletar(desde: Date, ate: Date): Promise<Conversa[]> {
  const lista = (await getSetting('ia_gestor_agentes', 'whatsapp,instagram,vendas,sdr')).split(',').map(x => 'agent:' + x.trim()).filter(x => x.length > 6);
  const ids = await qn(sql`SELECT conversation_id AS id, max(created_at) AS ult FROM chat_messages
    WHERE sender_id IN (${sql.join(lista.map(x => sql`${x}`), sql`, `)}) AND created_at > ${desde.toISOString()} AND created_at <= ${ate.toISOString()}
    GROUP BY conversation_id ORDER BY ult DESC LIMIT ${MAX_CONVERSAS}`);
  const out: Conversa[] = [];
  for (const r of ids) {
    const cid = String(r.id);
    const meta = (await qn(sql`SELECT c.customer_name, c.customer_phone, c.last_inbound_channel, c.channel_phone
      FROM chat_conversations c WHERE c.id = ${cid} LIMIT 1`))[0] || {};
    // Contexto: um pouco antes do periodo para entender o assunto.
    const msgs = await qn(sql`SELECT sender_type, sender_id, content, created_at FROM chat_messages
      WHERE conversation_id = ${cid} AND created_at > ${new Date(desde.getTime() - 6 * 3600e3).toISOString()} AND created_at <= ${ate.toISOString()}
      ORDER BY created_at ASC LIMIT 80`);
    let ia = 0, humano = 0;
    const linhas = msgs.map((m: any) => {
      const sid = String(m.sender_id || '');
      let quem = 'SISTEMA';
      if (m.sender_type === 'customer') quem = 'CLIENTE';
      else if (sid.startsWith('agent:')) { quem = 'IA(' + sid.slice(6) + ')'; ia++; }
      else if (m.sender_type === 'agent') { quem = 'ATENDENTE'; humano++; }
      const hora = new Date(m.created_at).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
      return `[${hora}] ${quem}: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 600)}`;
    });
    const canal = meta.last_inbound_channel === 'oficial_1841' ? '1841' : (String(meta.channel_phone || '').slice(-4) || 'outro');
    const trilha = await qn(sql`SELECT porta FROM ia_trilha WHERE conversation_id = ${cid} AND criado_at > ${desde.toISOString()} ORDER BY criado_at DESC LIMIT 15`);
    const portas = Array.from(new Set(trilha.map((t: any) => String(t.porta)))).join(', ');
    out.push({ id: cid, canal, cliente: String(meta.customer_name || '').slice(0, 60), texto: linhas.join('\n') + (portas ? `\n(eventos do robo: ${portas})` : ''), ia, humano });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Validacao do bloco proposto
// ---------------------------------------------------------------------------
function valoresMonetarios(t: string): Set<string> {
  const s = new Set<string>();
  for (const m of Array.from(String(t || '').matchAll(/R\$\s*([\d.]+(?:,\d{1,2})?)/gi))) s.add(m[1].replace(/\./g, '').replace(/,00$/, ''));
  for (const m of Array.from(String(t || '').matchAll(/(\d+(?:[.,]\d+)?)\s*%/g))) s.add(m[1].replace(',', '.') + '%');
  return s;
}
export function validarBloco(novo: string, referencias: string[]): string | null {
  const t = String(novo || '').trim();
  if (t.length > MAX_BLOCO) return `bloco com ${t.length} caracteres (maximo ${MAX_BLOCO})`;
  const permitidos = new Set<string>();
  for (const r of referencias) valoresMonetarios(r).forEach(v => permitidos.add(v));
  const novos = Array.from(valoresMonetarios(t)).filter(v => !permitidos.has(v));
  if (novos.length) return 'bloco cita valores que nao existem nas campanhas/base: ' + novos.join(', ');
  return null;
}

// ---------------------------------------------------------------------------
// Rodada do gestor
// ---------------------------------------------------------------------------
let _rodando = false;
export async function rodar(opts: { quem?: string; horas?: number } = {}): Promise<any> {
  await aplicarPadroes();
  const modo = await getSetting('ia_gestor_modo', 'auto');
  if (modo === 'off' && opts.quem === 'cron') return { ok: true, pulado: 'modo off' };
  if (_rodando) return { ok: false, erro: 'ja existe uma revisao em andamento' };
  _rodando = true;
  try {
    const ult = (await qn(sql`SELECT periodo_fim FROM ia_gestor_revisoes WHERE erro IS NULL ORDER BY id DESC LIMIT 1`))[0];
    const ate = new Date();
    let desde = opts.horas ? new Date(ate.getTime() - opts.horas * 3600e3) : (ult?.periodo_fim ? new Date(ult.periodo_fim) : new Date(ate.getTime() - 24 * 3600e3));
    if (ate.getTime() - desde.getTime() > 72 * 3600e3) desde = new Date(ate.getTime() - 72 * 3600e3);
    const conversas = await coletar(desde, ate);
    if (!conversas.length) {
      await db.execute(sql`INSERT INTO ia_gestor_revisoes (quem, periodo_ini, periodo_fim, conversas, resumo) VALUES (${opts.quem || 'manual'}, ${desde.toISOString()}, ${ate.toISOString()}, 0, ${'Nenhuma conversa com a IA no periodo.'})`);
      return { ok: true, conversas: 0 };
    }

    const blocoAtual = (await getSetting('ia_gestor_bloco', '')).trim();
    const campanhas = (await getSetting('ia_campanhas', CAMPANHAS_PADRAO)).trim();
    const base = (await qn(sql`SELECT system_prompt, base_conhecimento FROM agentes_config WHERE id = 'whatsapp' LIMIT 1`))[0] || {};
    const baseComum = (await qn(sql`SELECT valor FROM config_global WHERE chave = 'base_comum' LIMIT 1`))[0]?.valor || '';
    let ferramentas = '';
    try { const { ferramentasDoAtendente } = await import('./agent-runtime'); ferramentas = ferramentasDoAtendente().map(t => '- ' + t.name + ': ' + t.description).join('\n'); } catch {}

    const systemExtra = [
      '# PROMPT-BASE DA ASSISTENTE (referencia — voce NAO o altera)\n' + String(base.system_prompt || '').slice(0, 6000),
      '# BASE DE CONHECIMENTO DA ASSISTENTE\n' + String(base.base_conhecimento || '').slice(0, 3000),
      '# FERRAMENTAS DO ATENDENTE (funcoes oficiais do robo)\n' + ferramentas,
      modoVendedor() + "\n\n" + (await regrasFixas()),
      '# CAMPANHAS ATIVAS (fatos oficiais)\n' + campanhas,
      '# BLOCO "AJUSTES DO GESTOR" ATUAL\n' + (blocoAtual || '(vazio — primeira revisao)'),
    ].join('\n\n');
    const user = `Periodo: ${desde.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} a ${ate.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.\n`
      + `${conversas.length} conversa(s) com a IA.\n\n`
      + conversas.map(c => `=== CONVERSA ${c.id} · canal ${c.canal} · ${c.cliente || 'sem nome'} · ${c.ia} falas da IA${c.humano ? ' · ' + c.humano + ' do atendente' : ''} ===\n${c.texto}`).join('\n\n').slice(0, 90000);

    const { chamarAgente } = await import('./mkt-llm');
    const r = await chamarAgente({
      agente: AGENTE_ID, nome: 'Gestor de Atendimento', promptPadrao: PROMPT_GESTOR, modeloPadrao: 'claude-sonnet-4-6', tetoPadrao: 6,
      systemExtra, user, maxTokens: 12000, temperature: 0.2, gatilho: opts.quem || 'manual',
    });
    if (!r.ok || !r.json) {
      const erro = r.erro || ('resposta sem JSON: ' + String(r.texto || '').slice(-300));
      await db.execute(sql`INSERT INTO ia_gestor_revisoes (quem, periodo_ini, periodo_fim, conversas, erro) VALUES (${opts.quem || 'manual'}, ${desde.toISOString()}, ${ate.toISOString()}, ${conversas.length}, ${erro.slice(0, 500)})`);
      return { ok: false, erro };
    }
    const j = r.json;
    const blocoNovo = String(j.bloco_novo || '').trim();
    const mudou = !!blocoNovo && blocoNovo !== blocoAtual;
    let motivoNao: string | null = null;
    if (!mudou) motivoNao = 'sem mudanca';
    else {
      motivoNao = validarBloco(blocoNovo, [campanhas, blocoAtual, String(base.base_conhecimento || ''), String(base.system_prompt || ''), baseComum]);
      if (!motivoNao && modo !== 'auto') motivoNao = 'modo ' + modo + ' (so propoe)';
    }
    const aplicar = mudou && !motivoNao;
    const rev: any = await db.execute(sql`INSERT INTO ia_gestor_revisoes (quem, periodo_ini, periodo_fim, conversas, nota, resumo, achados, mudancas, alertas, bloco_proposto, aplicado, motivo_nao_aplicado)
      VALUES (${opts.quem || 'manual'}, ${desde.toISOString()}, ${ate.toISOString()}, ${conversas.length}, ${Number(j.nota) || null}, ${String(j.resumo || '').slice(0, 2000)},
              ${JSON.stringify(Array.isArray(j.conversas) ? j.conversas : [])}::jsonb, ${JSON.stringify(Array.isArray(j.mudancas) ? j.mudancas : [])}::jsonb,
              ${JSON.stringify(Array.isArray(j.alertas_humanos) ? j.alertas_humanos : [])}::jsonb, ${mudou ? blocoNovo : null}, ${aplicar}, ${aplicar ? null : motivoNao})
      RETURNING id`);
    const revId = Number(rev.rows?.[0]?.id);
    let versaoId: number | null = null;
    if (aplicar) {
      if (!(await qn(sql`SELECT 1 FROM ia_gestor_versoes LIMIT 1`)).length && blocoAtual) {
        await db.execute(sql`INSERT INTO ia_gestor_versoes (origem, bloco, motivo, por) VALUES ('inicial', ${blocoAtual}, 'bloco antes da 1a revisao', 'ia-gestor')`);
      }
      const v: any = await db.execute(sql`INSERT INTO ia_gestor_versoes (origem, bloco, motivo, revisao_id, por) VALUES ('gestor', ${blocoNovo}, ${(Array.isArray(j.mudancas) ? j.mudancas.join(' | ') : '').slice(0, 2000)}, ${revId}, 'ia-gestor') RETURNING id`);
      versaoId = Number(v.rows?.[0]?.id);
      await setSetting('ia_gestor_bloco', blocoNovo);
      await db.execute(sql`UPDATE ia_gestor_revisoes SET versao_id = ${versaoId} WHERE id = ${revId}`);
    }
    try { await relatar(revId); } catch (e: any) { console.error('[IA-GESTOR] relatorio:', e?.message || e); }
    return { ok: true, revisao: revId, conversas: conversas.length, nota: j.nota, aplicado: aplicar, motivo: aplicar ? null : motivoNao, versao: versaoId };
  } finally { _rodando = false; }
}

// ---------------------------------------------------------------------------
// Relatorio no WhatsApp + comandos
// ---------------------------------------------------------------------------
function textoRelatorio(r: any): string {
  const achados: any[] = Array.isArray(r.achados) ? r.achados : [];
  const graves = achados.filter(a => a.gravidade === 'grave');
  const leves = achados.filter(a => a.gravidade === 'leve');
  const mud: string[] = Array.isArray(r.mudancas) ? r.mudancas : [];
  const alertas: string[] = Array.isArray(r.alertas) ? r.alertas : [];
  const l: string[] = [];
  l.push(`🧭 *Gestor de Atendimento* — ${r.conversas} conversa(s) da IA · nota *${r.nota ?? '-'}*`);
  if (r.resumo) l.push(String(r.resumo));
  if (graves.length) l.push('\n🔴 *Graves*\n' + graves.slice(0, 5).map(a => `• ${String(a.problema || '').slice(0, 220)}`).join('\n'));
  if (leves.length) l.push('\n🟡 *Leves* (' + leves.length + ')\n' + leves.slice(0, 3).map(a => `• ${String(a.problema || '').slice(0, 160)}`).join('\n'));
  if (alertas.length) l.push('\n🙋 *Precisa de uma pessoa*\n' + alertas.slice(0, 5).map(a => `• ${String(a).slice(0, 220)}`).join('\n'));
  if (r.aplicado) l.push('\n✏️ *Instrucao do robo ajustada*\n' + (mud.length ? mud.slice(0, 6).map(m => `• ${String(m).slice(0, 200)}`).join('\n') : '• bloco revisado') + '\n\nResponda *GESTOR DESFAZER* para voltar a versao anterior.');
  else if (r.bloco_proposto) l.push('\n📝 Ajuste proposto e NAO aplicado (' + (r.motivo_nao_aplicado || '-') + '). Veja em /gestor-ia.');
  return l.join('\n');
}

async function relatar(revId: number): Promise<void> {
  const r = (await qn(sql`SELECT * FROM ia_gestor_revisoes WHERE id = ${revId} LIMIT 1`))[0];
  if (!r || !r.conversas) return;
  const { aprovadores } = await import('./mkt-acoes');
  const { enviarInterno } = await import('./envio-texto');
  const texto = textoRelatorio(r);
  for (const tel of await aprovadores()) { try { await enviarInterno(tel, texto); } catch {} }
}

export async function reverter(versaoId: number | null, por: string): Promise<{ ok: boolean; motivo?: string; bloco?: string }> {
  await ensureSchema();
  let alvo: any = null;
  if (versaoId) alvo = (await qn(sql`SELECT * FROM ia_gestor_versoes WHERE id = ${versaoId} LIMIT 1`))[0];
  else {
    const atual = (await getSetting('ia_gestor_bloco', '')).trim();
    const vs = await qn(sql`SELECT * FROM ia_gestor_versoes ORDER BY id DESC LIMIT 20`);
    alvo = vs.find((v: any) => String(v.bloco || '').trim() !== atual) || null;
    if (!alvo && atual) alvo = { id: null, bloco: '' };
  }
  if (!alvo) return { ok: false, motivo: 'nao ha versao anterior' };
  await setSetting('ia_gestor_bloco', String(alvo.bloco || ''), por);
  await db.execute(sql`INSERT INTO ia_gestor_versoes (origem, bloco, motivo, por) VALUES ('reverter', ${String(alvo.bloco || '')}, ${'voltou para a versao ' + (alvo.id ?? 'vazia')}, ${por})`);
  return { ok: true, bloco: String(alvo.bloco || '') };
}

/** "GESTOR DESFAZER" / "GESTOR STATUS" vindos de um aprovador. null = nao e comigo. */
export async function responderWhatsApp(telefone: string, texto: string): Promise<string | null> {
  const t = String(texto || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
  const m = t.match(/^gestor\s+(desfazer|voltar|status|rodar|pausar|ligar)$/);
  if (!m) return null;
  const { aprovadores, ehAprovador } = await import('./mkt-acoes');
  if (!ehAprovador(telefone, await aprovadores())) return null;
  const quem = 'whatsapp:' + String(telefone).replace(/\D/g, '');
  if (m[1] === 'desfazer' || m[1] === 'voltar') {
    const r = await reverter(null, quem);
    return r.ok ? '↩️ Instrucao do robo voltou para a versao anterior.' : '⚠️ ' + r.motivo;
  }
  if (m[1] === 'pausar') { await setSetting('ia_gestor_modo', 'propor', quem); return '⏸️ Gestor so vai PROPOR ajustes (nao aplica). Mande GESTOR LIGAR para voltar ao automatico.'; }
  if (m[1] === 'ligar') { await setSetting('ia_gestor_modo', 'auto', quem); return '▶️ Gestor volta a aplicar os ajustes automaticamente.'; }
  if (m[1] === 'rodar') { void rodar({ quem }).catch(() => {}); return '🧭 Revisao iniciada — o relatorio chega em seguida.'; }
  const r = (await qn(sql`SELECT * FROM ia_gestor_revisoes WHERE erro IS NULL ORDER BY id DESC LIMIT 1`))[0];
  return r ? textoRelatorio(r) : 'Nenhuma revisao ainda.';
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------
export async function estado(): Promise<any> {
  await aplicarPadroes();
  return {
    modo: await getSetting('ia_gestor_modo', 'auto'),
    agentes: await getSetting('ia_gestor_agentes', 'whatsapp,instagram,vendas,sdr'),
    campanhas: await getSetting('ia_campanhas', CAMPANHAS_PADRAO),
    bloco: await getSetting('ia_gestor_bloco', ''),
    revisoes: await qn(sql`SELECT id, criado_at, quem, periodo_ini, periodo_fim, conversas, nota, resumo, achados, mudancas, alertas, bloco_proposto, aplicado, motivo_nao_aplicado, versao_id, erro FROM ia_gestor_revisoes ORDER BY id DESC LIMIT 30`),
    versoes: await qn(sql`SELECT id, criado_at, origem, motivo, por, length(bloco) AS tamanho FROM ia_gestor_versoes ORDER BY id DESC LIMIT 30`),
  };
}

export function registerIaGestor(app: any, authenticateUser: any, requireRole: any) {
  const quemDe = (req: any) => String(req.user?.email || req.user?.username || 'admin');
  const ok = (res: any, p: Promise<any>) => p.then(r => res.json(r)).catch((e: any) => res.status(500).json({ error: e?.message || String(e) }));
  app.get('/api/admin/ia-gestor', authenticateUser, requireRole(['admin', 'coordinator']), (_req: any, res: any) => ok(res, estado()));
  app.get('/api/admin/ia-gestor/versao/:id', authenticateUser, requireRole(['admin', 'coordinator']), (req: any, res: any) =>
    ok(res, qn(sql`SELECT * FROM ia_gestor_versoes WHERE id = ${Number(req.params.id) || 0}`).then(r => r[0] || null)));
  app.post('/api/admin/ia-gestor/rodar', authenticateUser, requireRole(['admin']), (req: any, res: any) =>
    ok(res, rodar({ quem: quemDe(req), horas: Number(req.body?.horas) || undefined })));
  app.post('/api/admin/ia-gestor/reverter', authenticateUser, requireRole(['admin']), (req: any, res: any) =>
    ok(res, reverter(Number(req.body?.versaoId) || null, quemDe(req))));
  app.post('/api/admin/ia-gestor/config', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, (async () => {
    const b = req.body || {}; const por = quemDe(req); const feitos: string[] = [];
    if (['auto', 'propor', 'off'].includes(b.modo)) { await setSetting('ia_gestor_modo', b.modo, por); feitos.push('modo=' + b.modo); }
    if (typeof b.campanhas === 'string') { await setSetting('ia_campanhas', b.campanhas.slice(0, 12000), por); feitos.push('campanhas'); }
    if (typeof b.agentes === 'string') { await setSetting('ia_gestor_agentes', b.agentes.replace(/[^a-zA-Z0-9_,]/g, ''), por); feitos.push('agentes'); }
    if (typeof b.bloco === 'string') {
      const novo = b.bloco.trim();
      if (novo.length > MAX_BLOCO) throw new Error(`bloco com ${novo.length} caracteres (maximo ${MAX_BLOCO})`);
      await ensureSchema();
      await setSetting('ia_gestor_bloco', novo, por);
      await db.execute(sql`INSERT INTO ia_gestor_versoes (origem, bloco, motivo, por) VALUES ('manual', ${novo}, 'editado na tela', ${por})`);
      feitos.push('bloco');
    }
    return { ok: true, feitos };
  })()));
}
