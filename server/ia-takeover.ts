// ============================================================================
// INTEGRA 2.0 — IA de Atendimento · Fase 3: takeover (assumir após X min)
// Regra #2: se o cliente escreve, há vendedores no ChatCenter mas NINGUÉM responde
// em X min (ia_timeout_min), a IA ASSUME a conversa e segue o atendimento — usando o
// MESMO motor da IA do Instagram (maybeRunAgent). Uma vez assumida, a IA passa a
// responder na hora as próximas mensagens (igual ao Instagram).
//
// Self-contained. Wiring em server/index.ts:
//   import { registerIaTakeover } from "./ia-takeover";
//   registerIaTakeover(app);
// E no chat-routes.ts o disparo imediato passa por shouldRespondNow() (ver abaixo).
//
// Gates (system_settings, editáveis no painel da Fase 1):
//   ia_regra_timeout_on : 'on'|'off'  -> liga/desliga a regra de takeover (default off)
//   ia_timeout_min      : minutos sem resposta antes de assumir (default 10)
//   agents_runtime_mode : 'off'|'test'|'on' -> canal WhatsApp da IA (o próprio maybeRunAgent
//                         reaplica esse gate + a allowlist de teste; cliente real nunca é
//                         respondido em modo test)
//
// COMO shouldRespondNow DECIDE o disparo imediato (chamado pelo chat-routes no inbound):
//   - regra timeout OFF  -> true (comportamento atual: front-line imediato, inalterado)
//   - regra timeout ON:
//       * ninguém respondeu ainda (1º contato)           -> ia_regra_responder_novas ('on' = responde na hora)
//       * última resposta foi da IA ('agent:%')          -> true  (IA já assumiu, continua na hora)
//       * humano respondeu por último                     -> false (espera o humano; o sweep assume em X min)
//     (mensagens 'system' — alertas, avisos automáticos — não contam como resposta)
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}

// Envia reaproveitando a lógica do replyVia (chat-routes.ts): 1841 (texto livre) se a janela
// de 24h estiver aberta; senão 2630 (Umbler Talk). Mesmo caminho que a IA já usa hoje.
// Trava de seguranca: o MESMO texto para a MESMA conversa em menos de 2 min nunca sai de
// novo (cliente mandou varias mensagens seguidas e duas respostas iguais iam ser enviadas).
const _ultimosEnvios = new Map<string, number>();
export async function replyVia(convId: string, toPhone: string, text: string): Promise<any> {
  {
    const chave = convId + '|' + String(text || '').trim();
    const agora = Date.now();
    const antes = _ultimosEnvios.get(chave);
    if (antes && agora - antes < 2 * 60 * 1000) {
      console.log(`[IA-ENVIO] repetido bloqueado ${convId}: ${String(text).slice(0, 40)}`);
      return { success: false, error: 'repetido_bloqueado' };
    }
    _ultimosEnvios.set(chave, agora);
    if (_ultimosEnvios.size > 5000) for (const [k, t] of Array.from(_ultimosEnvios)) if (agora - t > 5 * 60 * 1000) _ultimosEnvios.delete(k);
  }
  try {
    const c: any = await db.execute(sql`SELECT last_inbound_channel, window_open_until FROM chat_conversations WHERE id = ${convId} LIMIT 1`);
    const row = c.rows?.[0];
    if (row && row.last_inbound_channel === 'oficial_1841' && row.window_open_until && new Date(row.window_open_until) > new Date()) {
      try {
        const { sendOfficialText } = await import('./official-dispatch');
        const r = await sendOfficialText(toPhone, text);
        if (r && r.success) return r;
      } catch {}
    }
  } catch {}
  // Fora do 1841 (ou com a janela fechada), responde pelo Umbler Talk — pelo MESMO numero
  // que o cliente usou. Sem o override, toda resposta saia do numero padrao (2630), mesmo
  // para quem escreveu no 7169.
  let from: string | undefined;
  try {
    const c2: any = await db.execute(sql`SELECT channel_phone FROM chat_conversations WHERE id = ${convId} LIMIT 1`);
    from = c2.rows?.[0]?.channel_phone || undefined;
  } catch {}
  const { sendUmblerTalkText } = await import('./chat-routes');
  return sendUmblerTalkText(toPhone, text, from);
}

// ============================================================================
// MODO "IA NA FRENTE" (ia_front_line)
// A IA atende sozinha desde o primeiro "oi": a conversa NAO entra na fila humana
// (round-robin) enquanto ela estiver atendendo, e so e distribuida no momento em que
// a IA chama transferir_humano. Se um humano escrever mesmo assim, a IA recua daquela
// conversa (quem falou por ultimo entre os nao-clientes deixa de ser 'agent:%').
// ============================================================================

// A IA vai mesmo atender esta conversa agora? Usado pelo webhook para decidir se
// pula a distribuicao. Se qualquer gate estiver fechado, a fila humana funciona
// exatamente como hoje — nenhuma conversa fica orfa.
export async function iaAssumeSozinha(conversationId: string, phone: string): Promise<boolean> {
  try {
    if ((await getSetting('ia_front_line', 'off')) !== 'on') return false;
    const mode = await getSetting('agents_runtime_mode', 'off');
    if (mode === 'off') return false;
    if (mode === 'test') {
      const d = String(phone || '').replace(/\D/g, '');
      const allow = (await getSetting('agents_test_numbers', '')).split(/[,;\s]+/).map(x => x.replace(/\D/g, '')).filter(Boolean);
      if (!allow.includes(d)) return false;
    }
    // EQUIPE NAO E CLIENTE (15/12/2026, caso Cinthia no 6422): telefone de usuario ativo do
    // Integra (vendedores, coordenacao, admin) nao recebe resposta da IA.
    if (await ehDaEquipe(phone)) return false;
    // FASE 0: mesma leitura de pausa que o resto do sistema (ver mkt-fase0.ts).
    { const { iaPausadaConsistente } = await import('./mkt-fase0');
      if (await iaPausadaConsistente(conversationId)) return false; } // ja transferida
    // Humano falando ha pouco nesta conversa: ela e dele, vai para a fila humana.
    if (await atendenteAtuando(conversationId)) return false;
    const { avaliarCanal } = await import('./canais-gestao');
    const av = await avaliarCanal(conversationId);
    return !!(av.ativo && av.iaAtiva && av.dentroHorario);
  } catch { return false; } // na duvida, mantem a fila humana de hoje
}

export async function ehDaEquipe(phone: string): Promise<boolean> {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length < 8) return false;
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM users WHERE coalesce(is_active, true) = true
      AND length(regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g')) >= 8
      AND right(regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g'), 8) = right(${d}, 8) LIMIT 1`);
    return !!r.rows?.length;
  } catch { return false; }
}

// Um humano escreveu por ultimo nesta conversa? (mensagens da IA tem sender_id 'agent:%';
// avisos do sistema usam 'system')
async function humanoFalouPorUltimo(conversationId: string): Promise<boolean> {
  try {
    const r: any = await db.execute(sql`SELECT sender_id, created_at FROM chat_messages
      WHERE conversation_id = ${conversationId} AND sender_type <> 'customer'
      ORDER BY created_at DESC LIMIT 1`);
    const id = r.rows?.[0]?.sender_id;
    if (!id) return false;
    const sid = String(id);
    const humano = !sid.startsWith('agent:') && sid !== 'system';
    if (!humano) return false;
    // Conversa devolvida para a IA (captura encerrada): o que o atendente escreveu antes da
    // devolucao nao segura mais a IA.
    try {
      const d: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${'ia_devolvida:' + conversationId} LIMIT 1`);
      const dev = d.rows?.[0]?.value ? new Date(String(d.rows[0].value).replace(/^"|"$/g, '')).getTime() : 0;
      const quando = new Date(String(r.rows[0].created_at) + (String(r.rows[0].created_at).match(/Z|[+-]\d\d:?\d\d$/) ? '' : 'Z')).getTime();
      if (dev && quando <= dev) return false;
    } catch { }
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// ATENDENTE EM CENA — a IA nao entra no meio.
// humanoFalouPorUltimo olhava so a ULTIMA mensagem nao-cliente. Na conversa da AGOSFOOD o
// Robson escreveu 16:03, a propria varredura postou a despedida 16:04 (sender 'system') e,
// quando a cliente respondeu 16:06, a "ultima nao-cliente" ja era a do sistema — a IA se
// achou livre e respondeu por cima do vendedor. Agora a pergunta e outra: TEM atendente
// atuando nesta conversa? Se tem, a IA fica de fora, ponto.
//
// REGRA DE ORIGEM (Flavio, 05/08): conversa INICIADA PELO ATENDENTE a IA nao interfere nem
// captura — nunca, em nenhum minuto. A IA so trabalha o que ENTROU pelo cliente. Nao ha
// janela de tempo que solte essa conversa: ela e do atendente do inicio ao fim, e quem a
// encerra e ele (ou a finalizacao por inatividade, depois de chat_close_atendente_min).
//
// HUMANO ENTROU, IA SAI (Flavio, dez/2026): a janela `ia_respeita_atendente_min` deixou de
// ser o que segura a IA. Assim que um humano escreve — pelo ChatCenter, por mensagem pronta
// ou de dentro do Umbler — `humanoAssumiu` (ia-fila) grava a marca `ia_transferida:<id>`,
// e e ela que vale aqui, no ramo (a), ate a conversa ser FINALIZADA. Antes a pessoa escrevia,
// demorava mais que a janela para responder de novo, e a IA falava por cima: duplicidade de
// atendimento. A janela abaixo fica como rede de seguranca para conversa que ja tinha humano
// falando antes dessa marca existir.
// ---------------------------------------------------------------------------
async function atendenteAtuando(conversationId: string): Promise<boolean> {
  try {
    const mins = Math.max(5, parseInt(await getSetting('ia_respeita_atendente_min', '60'), 10) || 60);
    const r: any = await db.execute(sql`
      SELECT
        -- (a) ORIGEM: conversa aberta pelo atendente, ou transferida pela IA para um humano.
        -- Devolvida para a IA (pendencia do atendente por mais de 1 h): deixa de ser do atendente.
        ((coalesce(c.initiated_by::text, 'customer') = 'user'
         OR EXISTS (SELECT 1 FROM system_settings s WHERE s.key = 'ia_transferida:' || c.id))
         AND NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.key = 'ia_devolvida:' || c.id)) AS do_atendente,
        -- (b) conversa de entrada (do cliente) em que um humano escreveu ha pouco.
        EXISTS (SELECT 1 FROM chat_messages m
                WHERE m.conversation_id = c.id
                  AND m.sender_type <> 'customer'
                  AND coalesce(m.sender_id, '') NOT LIKE 'agent:%'
                  AND coalesce(m.sender_id, '') <> 'system'
                  AND m.created_at > now() - make_interval(mins => ${mins})) AS humano_recente
      FROM chat_conversations c WHERE c.id = ${conversationId} LIMIT 1`);
    const x = r.rows?.[0];
    if (!x) return false;
    // Origem no atendente = sempre dele. Conversa de entrada = da IA, mas ela sai de cena
    // enquanto um humano estiver falando ali (janela ia_respeita_atendente_min).
    return !!(x.do_atendente || x.humano_recente);
  } catch { return false; }   // erro nao pode travar o atendimento
}

// Envio de IMAGEM (QR do PIX). O 1841 nao tem endpoint de midia proprio; como ele tambem e um
// canal do Umbler, a midia sai pelo mesmo numero que o cliente usou (channel_phone da conversa).
export async function replyImageVia(convId: string, toPhone: string, url: string, caption?: string): Promise<any> {
  let from: string | undefined;
  try {
    const c: any = await db.execute(sql`SELECT channel_phone FROM chat_conversations WHERE id = ${convId} LIMIT 1`);
    from = c.rows?.[0]?.channel_phone || undefined;
  } catch {}
  const { sendUmblerTalkMedia } = await import('./chat-routes');
  let r: any;
  try { r = await sendUmblerTalkMedia(toPhone, url, caption || '', from); }
  catch (e: any) { r = { success: false, error: e?.message || String(e) }; }
  // IMAGEM DA IA NO CHAT (15/12/2026): a imagem saia para o cliente mas NAO era gravada em
  // chat_messages — no Integra Chat aparecia so "Tabela enviada! 👆" sem nenhuma tabela acima,
  // e nao dava para saber se ela tinha mesmo saido. Agora: sucesso grava a imagem na conversa
  // (como mensagem da IA) e a trilha registra o envio ou o erro de cada imagem.
  const nome = String(url || '').split('?')[0].split('/').pop() || 'imagem';
  try { await trilha(convId, toPhone, nome, r?.success === false ? 'agente:imagem_falhou' : 'agente:imagem_enviada', r?.success === false ? String(r?.error || 'erro').slice(0, 200) : (r?.messageId ? String(r.messageId).slice(0, 120) : undefined)); } catch {}
  if (r?.success !== false) {
    try {
      await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, media_url, metadata, is_read)
        VALUES (${convId}, 'agent:whatsapp', 'system', ${caption || nome}, 'image', ${url}, ${JSON.stringify({ auto: true, imagemIA: true })}::jsonb, true)`);
    } catch (e: any) { console.error('[IA-IMAGEM] gravar no chat:', e?.message || e); }
  }
  return r;
}

// Enforcement de canal (painel Gestão de Canais). Decide se a IA pode agir nesta conversa:
//   - canal (número inteiro) precisa estar LIGADO (canal_<n>_ativo);
//   - a IA precisa estar LIGADA naquele canal (ia_canal_<n>; mesmas chaves do painel Fase 1);
//   - precisa estar DENTRO DO HORÁRIO de atividade (dias + início/fim, fuso de Brasília).
// Fora do horário: envia o aviso automático 1x (throttle de 4h por conversa) e NÃO aciona a IA.
async function canalLiberaIA(conversationId: string, toPhone: string): Promise<boolean> {
  try {
    const { avaliarCanal, podeEnviarForaMsg, registrarForaMsgEnviado } = await import('./canais-gestao');
    const av = await avaliarCanal(conversationId);
    if (!av.ativo) return false;    // canal inteiro desligado
    if (!av.iaAtiva) return false;  // IA desligada neste canal
    if (!av.dentroHorario) {        // fora do horário -> aviso automático 1x, sem IA
      if (av.foraMsg && (await podeEnviarForaMsg(conversationId))) {
        try { await replyVia(conversationId, toPhone, av.foraMsg); await registrarForaMsgEnviado(conversationId); } catch {}
      }
      return false;
    }
    return true;
  } catch { return true; } // em qualquer erro, não trava o atendimento
}

// Decide se o disparo IMEDIATO (inbound) deve rodar agora. Ver regras no cabeçalho.
export async function shouldRespondNow(conversationId: string): Promise<boolean> {
  try {
    // Modo "IA na frente": se um humano interveio nesta conversa, a IA sai dela
    // (evita os dois respondendo o mesmo cliente).
    // Atendente atuando na conversa: a IA nao interfere (regra do Flavio, 05/08).
    // Vem ANTES de tudo e nao depende de nenhum toggle — desligavel so por
    // ia_respeita_atendente = 'off' se um dia for preciso.
    if ((await getSetting('ia_respeita_atendente', 'on')) === 'on' && (await atendenteAtuando(conversationId))) {
      console.log(`[IA-TAKEOVER] ${conversationId}: atendente atuando — IA fora`);
      return false;
    }
    if ((await getSetting('ia_front_line', 'off')) === 'on' && (await humanoFalouPorUltimo(conversationId))) return false;
    if ((await getSetting('ia_regra_timeout_on', 'off')) !== 'on') return true; // regra off -> comportamento atual
    // Último que RESPONDEU o cliente (humano ou IA). Avisos do sistema (alertas ao gestor,
    // "[IA · indisponível]", etc.) não contam como resposta.
    const r: any = await db.execute(sql`SELECT sender_id, sender_type FROM chat_messages
      WHERE conversation_id = ${conversationId} AND sender_type <> 'customer'
        -- a IA grava sender_type='system' + sender_id='agent:<id>': ESSA conta como resposta;
        -- so o sistema puro (sender_id 'system') fica de fora.
        AND coalesce(sender_id, '') <> 'system'
        AND NOT (sender_type = 'system' AND coalesce(sender_id, '') NOT LIKE 'agent:%')
      ORDER BY created_at DESC LIMIT 1`);
    const row = r.rows?.[0];
    // Ninguém respondeu ainda (primeiro contato): com ia_regra_responder_novas = on a IA
    // responde NA HORA — antes disso todo cliente novo esperava ia_timeout_min pela 1ª resposta
    // (11/10: 15 min), porque o toggle do painel não era lido em lugar nenhum.
    if (!row) return (await getSetting('ia_regra_responder_novas', 'on')) === 'on';
    // IA já falou por último entre os não-clientes -> ela assumiu, continua respondendo na hora.
    // Humano falou por último -> espera o humano; o sweep assume em ia_timeout_min.
    return !!(typeof row.sender_id === 'string' && row.sender_id.startsWith('agent:'));
  } catch { return true; } // em qualquer erro, mantém o comportamento atual (não trava o atendimento)
}

// Cliente tocou no primeiro botao do template de aviso: agradece e ENCERRA a conversa.
// Devolve true quando tratou a mensagem (a IA nao deve mais responder nada).
async function encerrarPeloBotao(conversationId: string, phone: string, texto: string): Promise<boolean> {
  try {
    const { botaoDeEncerramento } = await import('./official-templates');
    const resposta = await botaoDeEncerramento(phone, texto);
    if (!resposta) return false;

    await replyVia(conversationId, phone, resposta);
    try {
      await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
        VALUES (${conversationId}, 'agent:sistema', 'agent', ${resposta}, 'text', true)`);
    } catch {}
    await db.execute(sql`UPDATE chat_conversations SET status = 'resolved', updated_at = now() WHERE id = ${conversationId}`);
    try { const { liberarIA } = await import('./ia-fila'); await liberarIA(conversationId); } catch {}
    try { await db.execute(sql`DELETE FROM chat_conversation_labels WHERE conversation_id = ${conversationId}`); } catch {}
    console.log(`[ENCERRA-BOTAO] conversa ${conversationId} encerrada — cliente respondeu o botao de confirmacao`);
    return true;
  } catch (e: any) {
    console.error('[ENCERRA-BOTAO]', e?.message || e);
    return false;   // qualquer erro: segue o fluxo normal da IA
  }
}

// Gatilho REATIVO do WhatsApp (chamado pelo webhook ao vivo /api/chat/webhook/messages).
// A IA reativa oficial passa a ser a NOVA (Agentes de IA / Claude, mesmo motor do Instagram).
// O porteiro shouldRespondNow aplica a regra de takeover: se ligada e a IA ainda não assumiu,
// espera o humano (o sweep assume em X min); se a IA já assumiu, responde na hora.
// maybeRunAgent reaplica canal/modo/allowlist/paused — cliente real protegido em modo test.

// ---------------------------------------------------------------------------
// TRILHA DA IA — o log que faltava.
// Quando a IA "nao responde", o codigo nao diz onde ela parou: cada porta faz um `return`
// silencioso e o console do Railway rola embora. Aqui cada mensagem que entra deixa uma
// linha no banco com a porta exata em que morreu — e o painel le isso depois, com calma.
// ---------------------------------------------------------------------------
let _trilhaPronta = false;
export async function trilha(conversationId: string, phone: string, texto: string, porta: string, detalhe?: string): Promise<void> {
  try {
    if (!_trilhaPronta) {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS ia_trilha (
        id serial PRIMARY KEY,
        conversation_id varchar(64),
        telefone varchar(20),
        texto varchar(200),
        porta varchar(60),
        detalhe varchar(300),
        criado_at timestamptz DEFAULT now())`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_trilha_at ON ia_trilha (criado_at DESC)`);
      _trilhaPronta = true;
    }
    await db.execute(sql`INSERT INTO ia_trilha (conversation_id, telefone, texto, porta, detalhe)
      VALUES (${conversationId}, ${String(phone || '').replace(/\D/g, '')},
              ${String(texto || '').slice(0, 200)}, ${porta}, ${detalhe ? String(detalhe).slice(0, 300) : null})`);
    // Sem histerese: a trilha guarda os ultimos dias, nao a vida toda.
    if (Math.random() < 0.02) await db.execute(sql`DELETE FROM ia_trilha WHERE criado_at < now() - interval '7 days'`);
  } catch { /* trilha e melhor esforco: nunca pode derrubar o atendimento */ }
}

// Cliente manda varias mensagens seguidas ("oi", "oi", link): a IA espera 6 s sem mensagem
// nova e responde UMA vez a tudo junto. E nunca roda duas vezes ao mesmo tempo na mesma
// conversa (a segunda espera a primeira terminar).
const _ultimaEntrada = new Map<string, number>();
const _filaConversa = new Map<string, Promise<void>>();
export async function reactiveInbound(conversationId: string, phone: string, incomingText: string): Promise<void> {
  const minha = Date.now() + Math.random();
  _ultimaEntrada.set(conversationId, minha);
  await new Promise(r => setTimeout(r, 6000));
  if (_ultimaEntrada.get(conversationId) !== minha) {
    await trilha(conversationId, phone, incomingText, 'agrupada', 'respondida junto com a mensagem seguinte');
    return;
  }
  // Junta as mensagens do cliente desde a ultima resposta.
  try {
    const r: any = await db.execute(sql`SELECT content FROM chat_messages WHERE conversation_id = ${conversationId}
      AND sender_type = 'customer' AND created_at > coalesce((SELECT max(created_at) FROM chat_messages
        WHERE conversation_id = ${conversationId} AND sender_type <> 'customer'), now() - interval '10 minutes')
      ORDER BY created_at`);
    const { textoParaIA } = await import('./agent-runtime');
    const partes = (r.rows || []).map((x: any) => textoParaIA(String(x.content || '').trim())).filter(Boolean);
    if (partes.length > 1) {
      // a ultima pode ser audio com transcricao que ainda nao foi gravada: usa a recebida
      partes[partes.length - 1] = incomingText;
      incomingText = partes.slice(-6).join('\n');
    }
  } catch { }
  const anterior = _filaConversa.get(conversationId) || Promise.resolve();
  const atual = anterior.then(() => _reactiveInbound(conversationId, phone, incomingText)).catch(() => {});
  _filaConversa.set(conversationId, atual);
  await atual;
  if (_filaConversa.get(conversationId) === atual) _filaConversa.delete(conversationId);
}

async function _reactiveInbound(conversationId: string, phone: string, incomingText: string): Promise<void> {
  try {
    if (!incomingText || !incomingText.trim()) { await trilha(conversationId, phone, incomingText, 'texto_vazio'); return; }
    await trilha(conversationId, phone, incomingText, 'entrou');
    if (!(await canalLiberaIA(conversationId, phone))) { await trilha(conversationId, phone, incomingText, 'canal_ou_horario'); return; }
    // Atendente atuando: a IA nao responde NADA aqui — nem as respostas prontas de
    // cobranca/rota/botao. Quem conduz e a pessoa.
    if ((await getSetting('ia_respeita_atendente', 'on')) === 'on' && (await atendenteAtuando(conversationId))) {
      await trilha(conversationId, phone, incomingText, 'atendente_atuando');
      console.log(`[IA-REACTIVE] ${conversationId}: atendente atuando — IA nao responde`);
      return;
    }
    // "Previsao de Pagamento" / "Sera pago hoje": o cliente esta INFORMANDO quando paga.
    try {
      const { respostaDeCobranca } = await import('./promessa-pagamento');
      const rc = await respostaDeCobranca(phone, incomingText);
      if (rc) {
        await trilha(conversationId, phone, incomingText, 'previsao_pagamento');
        await replyVia(conversationId, phone, rc);
        try {
          await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
            VALUES (${conversationId}, 'agent:cobranca', 'agent', ${rc}, 'text', true)`);
        } catch {}
        return;
      }
    } catch (e: any) { console.error('[PROMESSA-PGTO]', e?.message || e); }

    // Botao 1 do template de aviso ("Ok, obrigado.") = assunto encerrado. Agradece e finaliza,
    // em vez de mandar a saudacao padrao e reabrir uma conversa que ja tinha acabado.
    // Do outro lado tem outro robo? Ou o cliente esta repetindo a mesma mensagem?
    // A IA avisa uma vez que aguarda uma pessoa, marca a conversa e sai — dois robos
    // conversando um com o outro so gastam janela e mensagem.
    try {
      const { respostaDeRobo } = await import('./robo-detector');
      const rb = await respostaDeRobo(conversationId, incomingText);
      if (rb !== null) {
        await trilha(conversationId, phone, incomingText, 'detector_robo', rb ? 'avisou' : 'silencio (ja avisado)');
        if (rb) {
          await replyVia(conversationId, phone, rb);
          try {
            await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
              VALUES (${conversationId}, 'agent:robo', 'agent', ${rb}, 'text', false)`);
          } catch {}
        }
        return;
      }
    } catch (e: any) { console.error('[ROBO]', e?.message || e); }

    // Resposta ao aviso de VISITA (rota do dia): "Sim, confirmar" / "Nao" / 1-2-3.
    // Vira decisao registrada e resposta pronta — a IA nao precisa adivinhar o contexto.
    // Resposta ao template de confirmacao de telefone (botoes SIM / NAO, ou o numero novo).
    try {
      const { respostaDaConfirmacao } = await import('./ia-confirmar-telefone');
      const rcf = await respostaDaConfirmacao(phone, incomingText);
      if (rcf) {
        await trilha(conversationId, phone, incomingText, 'confirmacao_telefone');
        await replyVia(conversationId, phone, rcf);
        try {
          await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
            VALUES (${conversationId}, 'agent:confirmacao', 'agent', ${rcf}, 'text', true)`);
        } catch {}
        return;
      }
    } catch (e: any) { console.error('[CONFIRMACAO-TEL]', e?.message || e); }

    // Lead do SDR respondeu -> warm (nao interrompe o fluxo).
    try { const { leadRespondeu } = await import('./ia-sdr-mapa'); await leadRespondeu(phone); } catch {}
    // Resgate por faixa: marca que respondeu; na faixa 61-90 trata o motivo (1/2/3).
    try {
      const { respostaDoResgate } = await import('./ia-resgate');
      const rrs = await respostaDoResgate(phone, incomingText);
      if (rrs) {
        await trilha(conversationId, phone, incomingText, 'resgate_motivo');
        await replyVia(conversationId, phone, rrs);
        try {
          await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
            VALUES (${conversationId}, 'agent:resgate', 'system', ${rrs}, 'text', true)`);
        } catch {}
        return;
      }
    } catch (e: any) { console.error('[IA-RESGATE]', e?.message || e); }

    try {
      const { respostaDaRota } = await import('./rota-respostas');
      const rr = await respostaDaRota(phone, incomingText);
      if (rr) {
        await trilha(conversationId, phone, incomingText, 'resposta_rota');
        await replyVia(conversationId, phone, rr);
        try {
          await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
            VALUES (${conversationId}, 'agent:rota', 'agent', ${rr}, 'text', true)`);
        } catch {}
        return;
      }
    } catch (e: any) { console.error('[ROTA-RESPOSTA]', e?.message || e); }

    if (await encerrarPeloBotao(conversationId, phone, incomingText)) { await trilha(conversationId, phone, incomingText, 'botao_encerramento'); return; }
    if (!(await shouldRespondNow(conversationId))) { await trilha(conversationId, phone, incomingText, 'should_respond_now'); return; }
    await trilha(conversationId, phone, incomingText, 'chamou_a_ia');
    const { maybeRunAgent } = await import('./agent-runtime');
    await maybeRunAgent({
      phone,
      conversationId,
      incomingText,
      sendText: (to: string, text: string) => replyVia(conversationId, to, text),
      sendImage: (url: string) => replyImageVia(conversationId, phone, url),
      channel: 'whatsapp',
    });
  } catch (e: any) {
    await trilha(conversationId, phone, incomingText, 'excecao', e?.message || String(e));
    console.error('[IA-REACTIVE]', e?.message || e);
  }
}

// Candidatos ao takeover: conversa de WhatsApp cuja ÚLTIMA mensagem é do cliente, sem resposta
// de ninguém há >= mins, dentro de uma janela de frescor (evita disparar em backlog antigo ao ligar),
// não pausada e não resolvida.
async function selectTakeover(mins: number, teto: number, limit: number): Promise<Array<{ id: string; customer_phone: string; last_text: string }>> {
  const q: any = await db.execute(sql`
    SELECT c.id, c.customer_phone, m.content AS last_text
    FROM chat_conversations c
    JOIN LATERAL (
      SELECT sender_type, content, created_at FROM chat_messages
      WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1
    ) m ON true
    LEFT JOIN chat_customers cu ON cu.id = c.customer_id
    WHERE c.customer_phone IS NOT NULL
      AND c.customer_phone NOT LIKE 'ig:%'
      AND c.customer_phone NOT LIKE '%@g.us%'
      AND coalesce(cu.tags, '') NOT LIKE '%grupo%'
      AND c.status <> 'resolved'
      -- Conversa ABERTA PELO ATENDENTE nunca entra no takeover: a IA nao captura conversa
      -- iniciada por gente. Ela so assume o que entrou pelo cliente. (regra do Flavio, 05/08)
      AND coalesce(c.initiated_by::text, 'customer') <> 'user'
      AND NOT EXISTS (SELECT 1 FROM system_settings s2 WHERE s2.key = 'ia_transferida:' || c.id)
      AND m.sender_type = 'customer'
      AND m.created_at < now() - make_interval(mins => ${mins})
      AND m.created_at > now() - make_interval(mins => ${teto})
      AND NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.key = ${'chat_ai_paused:'} || c.id AND s.value = '1')
      -- do outro lado tem robo: o sweep nao reabre (robo-detector.ts)
      AND NOT EXISTS (SELECT 1 FROM system_settings s3 WHERE s3.key = ${'ia_robo_avisado:'} || c.id)
    ORDER BY m.created_at ASC
    LIMIT ${limit}`);
  return (q.rows || []) as any;
}

// Um "tick" do takeover. Respeita os gates. O próprio maybeRunAgent reaplica mode/allowlist/paused,
// então cliente real NUNCA é respondido em modo test (defesa em profundidade).
export async function takeoverTick(force = false): Promise<{ ran: boolean; reason?: string; mode?: string; candidatos: number; assumidas: number; detalhes: any[] }> {
  const on = (await getSetting('ia_regra_timeout_on', 'off')) === 'on';
  if (!on && !force) return { ran: false, reason: 'regra_off', candidatos: 0, assumidas: 0, detalhes: [] };
  const mode = await getSetting('agents_runtime_mode', 'off');
  if (mode === 'off' && !force) return { ran: false, reason: 'canal_off', candidatos: 0, assumidas: 0, detalhes: [] };

  const mins = Math.max(1, parseInt(await getSetting('ia_timeout_min', '10'), 10) || 10);
  const teto = mins + 180; // janela de frescor: só assume mensagens de até ~3h atrás (evita backlog antigo ao ligar)
  const rows = await selectTakeover(mins, teto, 8);

  let assumidas = 0;
  const detalhes: any[] = [];
  const { maybeRunAgent, textoParaIA } = await import('./agent-runtime');
  for (const row of rows) {
    try {
      if (!(await canalLiberaIA(row.id, row.customer_phone))) continue; // liga/desliga por número (2630/1841)
      // maybeRunAgent aplica: agents_runtime_mode (off/test/on), allowlist de teste, chat_ai_paused,
      // escolha do agente por palavra-chave, roteamento Rota_do_Dia e loop de ferramentas — igual ao IG.
      await maybeRunAgent({
        phone: row.customer_phone,
        conversationId: row.id,
        incomingText: textoParaIA(String(row.last_text || '')),
        sendText: (to: string, text: string) => replyVia(row.id, to, text),
        sendImage: (url: string) => replyImageVia(row.id, row.customer_phone, url),
        channel: 'whatsapp',
      });
      assumidas++;
      detalhes.push({ conv: row.id });
      console.log(`[IA-TAKEOVER] conv=${row.id} assumida (mode=${mode})`);
    } catch (e: any) {
      console.error('[IA-TAKEOVER] item', row.id, e?.message || e);
    }
  }
  return { ran: true, mode, candidatos: rows.length, assumidas, detalhes };
}

export function registerIaTakeover(app: any) {
  const guard = (req: any) => !process.env.OFICIAL_ADMIN_KEY || req.query.k === process.env.OFICIAL_ADMIN_KEY;

  // Prévia (não age): quantas conversas SERIAM assumidas agora.
  app.get('/api/admin/ia-atendimento/takeover/preview', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const on = (await getSetting('ia_regra_timeout_on', 'off')) === 'on';
    const mode = await getSetting('agents_runtime_mode', 'off');
    const mins = Math.max(1, parseInt(await getSetting('ia_timeout_min', '10'), 10) || 10);
    const rows = await selectTakeover(mins, mins + 180, 50);
    res.json({ regra: on ? 'on' : 'off', canal: mode, timeoutMin: mins, candidatos: rows.length, amostra: rows.slice(0, 20).map((r: any) => ({ conv: r.id })) });
  });

  // Executa 1 varredura AGORA (respeita gates). ?force=1 ignora os gates deste módulo, mas o
  // maybeRunAgent ainda reaplica o gate de canal/test — cliente real segue protegido em modo test.
  app.get('/api/admin/ia-atendimento/takeover/run', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const force = String(req.query.force || '') === '1';
    res.json(await takeoverTick(force));
  });

  // Retomar a IA numa conversa transferida para humano (limpa chat_ai_paused).
  //   ?conv=<id>  -> limpa aquela conversa
  //   ?todas=1    -> limpa todas as pausas LEGADAS (valor '1', que nunca expiravam)
  app.get('/api/admin/ia-atendimento/retomar', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const conv = String(req.query.conv || '').trim();
    const todas = String(req.query.todas || '') === '1';
    if (!conv && !todas) return res.status(400).json({ error: 'informe ?conv=<id> ou ?todas=1' });
    const { limparPausa } = await import('./agent-runtime');
    const n = await limparPausa(conv || undefined);
    res.json({ ok: true, limpas: n, escopo: conv ? conv : 'legadas' });
  });

  // REPROCESSAR uma conversa travada (nov/2026, caso Carolina Lopes): tira a pausa e a marca
  // de robo e faz a IA responder as mensagens do cliente que ficaram sem resposta, com o
  // contexto atual do sistema (cadastro, ferramentas). Sem ?apply=1 so mostra o que faria.
  //   ?conv=<id>  [&apply=1]
  app.get('/api/admin/ia-atendimento/reprocessar', async (req: any, res: any) => {
    try {
      const conv = String(req.query.conv || '').trim();
      if (!conv) return res.status(400).json({ error: 'informe ?conv=<id>' });
      const c: any = await db.execute(sql`SELECT id, customer_phone, coalesce(channel_phone,'') AS channel_phone
        FROM chat_conversations WHERE id = ${conv} LIMIT 1`);
      const row = c.rows?.[0];
      if (!row) return res.status(404).json({ error: 'conversa nao encontrada' });
      const phone = String(row.customer_phone || '').replace(/\D/g, '');
      // Mensagens do cliente depois da ultima resposta de verdade da IA ou de um atendente
      // (o aviso do detector de robo e as notas do sistema nao contam como resposta).
      const p: any = await db.execute(sql`SELECT content FROM chat_messages
        WHERE conversation_id = ${conv} AND sender_type = 'customer'
          AND created_at > COALESCE((SELECT max(created_at) FROM chat_messages
                WHERE conversation_id = ${conv} AND sender_type <> 'customer'
                  AND coalesce(sender_id,'') NOT IN ('system','agent:robo')
                  AND coalesce(content,'') NOT LIKE 'Aguardo a intera%'), to_timestamp(0))
        ORDER BY created_at`);
      const texto = (p.rows || []).map((x: any) => String(x.content || '')).filter(Boolean).join('\n');
      const pausa: any = await db.execute(sql`SELECT key, value FROM system_settings
        WHERE key IN (${'chat_ai_paused:' + conv}, ${'ia_robo_avisado:' + conv}, ${'ia_transferida:' + conv})`);
      const estado = Object.fromEntries((pausa.rows || []).map((x: any) => [String(x.key).split(':')[0], x.value]));
      if (String(req.query.apply || '') !== '1') {
        return res.json({ dryRun: true, conv, phone, estado, mensagensSemResposta: (p.rows || []).length, texto });
      }
      if (!texto.trim()) return res.json({ ok: false, motivo: 'nenhuma mensagem do cliente sem resposta' });
      const { limparPausa, maybeRunAgent } = await import('./agent-runtime');
      await limparPausa(conv);
      try { await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_transferida:' + conv}`); } catch {}
      await trilha(conv, phone, texto, 'reprocessar_admin');
      await maybeRunAgent({
        phone, conversationId: conv, incomingText: texto,
        sendText: (to: string, t: string) => replyVia(conv, to, t),
        sendImage: (url: string) => replyImageVia(conv, phone, url),
        channel: 'whatsapp',
      });
      const u: any = await db.execute(sql`SELECT sender_id, content, created_at FROM chat_messages
        WHERE conversation_id = ${conv} ORDER BY created_at DESC LIMIT 4`);
      res.json({ ok: true, conv, ultimas: (u.rows || []).reverse() });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Quantas conversas estao pausadas hoje (diagnostico).
  app.get('/api/admin/ia-atendimento/pausadas', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const r: any = await db.execute(sql`SELECT count(*) FILTER (WHERE value = '1') AS legadas,
                                               count(*) FILTER (WHERE value <> '1') AS com_data,
                                               count(*) AS total
                                        FROM system_settings WHERE key LIKE 'chat_ai_paused:%'`);
    res.json(r.rows?.[0] || {});
  });

  // Varredura automática a cada 1 min (para o takeover reagir perto do limite de X min).
  try {
    setInterval(() => { takeoverTick(false).catch(e => console.error('[IA-TAKEOVER]', e?.message || e)); }, 60 * 1000);
  } catch {}

  console.log('[IA-TAKEOVER] registrado (regra #2 assumir após X min; sweep 1min + endpoints preview/run)');
}
