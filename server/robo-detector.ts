// ============================================================================
// INTEGRA 2.0 — Do outro lado tem outro robô
// Muitos clientes usam bot no WhatsApp. Quando a Honest escreve, quem responde e a
// URA deles: "nao foi possivel processar sua ultima mensagem", "aguarde que estou te
// transferindo". Nossa IA lia aquilo como cliente e respondia — e os dois robos ficavam
// conversando um com o outro, gastando janela, mensagem e paciencia.
//
// Aqui a conversa PARA: a IA responde uma vez avisando que aguarda uma pessoa, marca a
// conversa como aguardando resposta e sai. Quem retoma e um atendente.
//
// Wiring: chamado pelo reactiveInbound (ia-takeover), antes de qualquer outra regra.
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

function normalizar(s: string): string {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Frases de resposta automatica. Sao TRECHOS longos de proposito: "bot" ou "menu"
// sozinhos apareceriam em conversa de gente ("vou ver no menu do sistema").
const FRASES_ROBO = [
  'nao foi possivel processar sua ultima mensagem',
  'nao foi possivel processar a sua mensagem',
  'formato enviado nao e compativel',
  'envie sua solicitacao em texto',
  'aguarde um momento que estou te transferindo',
  'estou te transferindo para um de nossos atendentes',
  'esta e uma mensagem automatica',
  'mensagem automatica',
  'atendimento automatico',
  'sou o assistente virtual',
  'assistente virtual',
  'digite o numero da opcao',
  'digite uma das opcoes',
  'responda com uma das opcoes',
  'para falar com um atendente digite',
  'escolha uma das opcoes abaixo',
  'menu principal',
  'este numero nao recebe',
  'nao recebemos mensagens neste numero',
  'sua mensagem foi recebida e sera respondida',
  'estamos fora do horario de atendimento',
  'nosso horario de atendimento e',
  // 20/10/2026 — bot "Thera" (farmacia) conversou 87 mensagens com a nossa IA variando
  // o texto a cada volta; nenhuma frase acima casava. Trechos tipicos de assistente LLM:
  'estou aqui para ajudar por favor informe',
  'informe o que voce gostaria de saber',
  'como posso lhe ajudar hoje',
  'fico feliz em saber que voce',
  'sou a assistente virtual',
  'sou o assistente virtual',
  'a assistente virtual da',
  'o assistente virtual da',
  'aguarde a interacao de um humano',
  // 14/12/2026 — saudacao automatica do WhatsApp Business ("Rick Tenis Performance agradece
  // seu contato. Como podemos ajudar?") e o assistente da Empirica Burger, que conversou
  // 6 vezes com a nossa IA ("este e o atendimento da Empirica Burger", "esta fechada agora").
  'agradece seu contato',
  'agradecemos seu contato',
  'agradecemos o seu contato',
  'este e o atendimento da',
  'este atendimento e da',
  'parece que houve um engano',
  'esta fechada agora e reabre',
  'estamos fechados no momento',
  'em breve retornaremos',
  'retornaremos o seu contato',
  'retornaremos seu contato',
];

// Laco bot x bot sem frase conhecida: nos ultimos `ia_robo_laco_min` minutos o "cliente"
// mandou >= `ia_robo_laco_qtd` mensagens, a nossa IA respondeu >= a mesma quantidade e
// NENHUM humano nosso escreveu. Gente nao troca 5 mensagens com uma IA em 40 min sem
// que a IA resolva ou transfira; quando acontece, e robo dos dois lados.
async function lacoSemHumano(conversationId: string): Promise<boolean> {
  try {
    const min = Math.max(5, parseInt(await getSetting('ia_robo_laco_min', '40'), 10) || 40);
    const qtd = Math.max(3, parseInt(await getSetting('ia_robo_laco_qtd', '5'), 10) || 5);
    const r: any = await db.execute(sql`
      SELECT count(*) FILTER (WHERE sender_type = 'customer') AS cli,
             count(*) FILTER (WHERE sender_type <> 'customer'
                                AND (COALESCE(sender_id,'') LIKE 'agent:%' OR COALESCE(sender_id,'') = 'system')) AS ia,
             count(*) FILTER (WHERE sender_type <> 'customer'
                                AND COALESCE(sender_id,'') NOT LIKE 'agent:%'
                                AND COALESCE(sender_id,'') <> 'system') AS humano
      FROM chat_messages
      WHERE conversation_id = ${conversationId}
        AND created_at > now() - make_interval(mins => ${min})`);
    const x = r.rows?.[0] || {};
    if (!(Number(x.humano || 0) === 0 && Number(x.cli || 0) >= qtd && Number(x.ia || 0) >= qtd)) return false;
    // nov/2026 (caso Carolina Lopes): contagem sozinha confundia CLIENTE REAL fazendo pedido
    // (5 trocas em 40 min e normal num pedido) com robo. Robo responde em SEGUNDOS, sempre;
    // gente leva de 20 s a minutos. So e laco se a grande maioria das respostas do "cliente"
    // chegou ate ia_robo_laco_seg (padrao 15 s) depois da nossa mensagem.
    // 14/12: o assistente da Empirica Burger (LLM) respondia em 17-22 s — passava do limite
    // de 15 s e o laco nao era visto. 30 s ainda separa robo de gente, que digita.
    const seg = Math.max(3, parseInt(await getSetting('ia_robo_laco_seg', '30'), 10) || 30);
    const c: any = await db.execute(sql`
      WITH m AS (
        SELECT sender_type, created_at,
               lag(sender_type) OVER (ORDER BY created_at) AS prev_type,
               lag(created_at) OVER (ORDER BY created_at) AS prev_at
          FROM chat_messages
         WHERE conversation_id = ${conversationId}
           AND created_at > now() - make_interval(mins => ${min}))
      SELECT count(*) FILTER (WHERE sender_type = 'customer' AND prev_type IS NOT NULL AND prev_type <> 'customer') AS respostas,
             count(*) FILTER (WHERE sender_type = 'customer' AND prev_type IS NOT NULL AND prev_type <> 'customer'
                                AND created_at - prev_at <= make_interval(secs => ${seg})) AS rapidas
        FROM m`);
    const y = c.rows?.[0] || {};
    const respostas = Number(y.respostas || 0), rapidas = Number(y.rapidas || 0);
    return rapidas >= qtd - 1 && rapidas >= Math.ceil(respostas * 0.8);
  } catch { return false; }
}

/** A conversa ja foi marcada como "do outro lado tem robo"? (ia_robo_avisado:<id>) */
export async function roboDetectado(conversationId: string): Promise<boolean> {
  if (!conversationId) return false;
  return (await getSetting('ia_robo_avisado:' + conversationId, '')) !== '';
}

/** Limpa a marca de robo (conversa finalizada, humano assumiu, IA retomada). */
export async function limparRobo(conversationId: string): Promise<void> {
  if (!conversationId) return;
  try { await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_robo_avisado:' + conversationId}`); } catch {}
}

export function pareceRobo(texto: string): boolean {
  const t = normalizar(texto);
  if (!t || t.length < 12) return false;               // "ok", "sim" nao sao robo
  return FRASES_ROBO.some(f => t.includes(f));
}

const AVISO_PADRAO = 'Aguardo a interação de um humano na resposta. 🧡';

/**
 * A conversa deve parar aqui? Devolve o texto a responder (uma unica vez) ou null.
 * Dispara quando: (a) a mensagem tem cara de resposta automatica, ou (b) o cliente
 * repetiu exatamente a mesma mensagem que ja tinha mandado — sinal de laco.
 */
export async function respostaDeRobo(conversationId: string, texto: string): Promise<string | null> {
  try {
    if ((await getSetting('ia_para_com_robo', 'on')) !== 'on') return null;

    let motivo = '';
    if (pareceRobo(texto)) motivo = 'resposta automatica do outro lado';
    else {
      // Laco: a mesma mensagem do cliente chegando de novo, seguida.
      const r: any = await db.execute(sql`SELECT content FROM chat_messages
        WHERE conversation_id = ${conversationId} AND sender_type = 'customer'
        ORDER BY created_at DESC LIMIT 3`);
      const ultimas = (r.rows || []).map((x: any) => normalizar(x.content));
      const atual = normalizar(texto);
      if (atual.length > 15 && ultimas.filter((x: string) => x === atual).length >= 2) motivo = 'cliente repetindo a mesma mensagem';
      // So emoji ("😊", "😊", "😊"): normalizar() apaga tudo e a regra acima nao via. O mesmo
      // emoji 3 vezes seguidas, cada uma respondida pela IA, e laco de robo (Empirica Burger).
      const cru = (r.rows || []).map((x: any) => String(x.content || '').trim());
      const atualCru = String(texto || '').trim();
      if (!motivo && atualCru && !atual && cru.length >= 3 && cru.slice(0, 3).every((x: string) => x === atualCru)) motivo = 'mesmo emoji repetido (laco)';
    }
    if (!motivo && await lacoSemHumano(conversationId)) motivo = 'troca automatica sem humano (laco bot x bot)';
    if (!motivo) return null;

    // Avisa UMA vez por conversa: sem isso, dois robos trocariam o mesmo aviso sem fim.
    const chave = 'ia_robo_avisado:' + conversationId;
    if ((await getSetting(chave, '')) !== '') {
      console.log(`[ROBO] ${conversationId}: ${motivo} — ja avisado, seguindo em silencio`);
      return '';   // string vazia = nao responde, mas TAMBEM nao chama a IA
    }
    await db.execute(sql`INSERT INTO system_settings (key, value, updated_by)
      VALUES (${chave}, ${new Date().toISOString()}, 'robo-detector')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

    // Tira a IA da conversa e chama gente: quem responde robo e humano.
    // Valor '1' (legado, sem vencimento) de proposito: a pausa com data era ignorada
    // pelo sweep do takeover (so exclui value = '1') e pela excecao "resposta a disparo"
    // em maybeRunAgent — foi assim que o laco de 20/10/2026 atravessou a pausa.
    // A marca ia_robo_avisado e conferida em maybeRunAgent ANTES de qualquer excecao.
    try {
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by)
        VALUES (${'chat_ai_paused:' + conversationId}, '1', 'robo-detector')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = 'robo-detector'`);
    } catch {}
    try {
      const { marcarAguardando } = await import('./ia-fila');
      await marcarAguardando(conversationId, `🤖 Do outro lado parece haver um robô (${motivo}). A IA parou de responder nesta conversa — um atendente precisa assumir.`);
    } catch { /* etiqueta e melhor esforco */ }

    console.log(`[ROBO] ${conversationId}: ${motivo} — IA parou e marcou para atendimento humano`);
    return await getSetting('ia_robo_texto', AVISO_PADRAO);
  } catch (e: any) {
    console.error('[ROBO]', e?.message || e);
    return null;
  }
}

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}
