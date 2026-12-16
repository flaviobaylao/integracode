// ============================================================================
// IA RETOMA O DIÁLOGO (regra do Flavio, 15/12/2026 — caso Jaque, número 2946)
//
// O cliente parou de responder no meio do atendimento da IA. Isso NÃO é motivo para
// chamar gente (ninguém é avisado se o cliente não pediu uma pessoa — ver
// iniciarCadeiaEntrada em ia-fila.ts). Quem age é a própria IA:
//
//   1ª retomada — `ia_reengajar_min` (15) min depois da última mensagem da IA:
//      uma mensagem curta, comercial, retomando de onde a conversa parou. Sem desconto.
//   2ª retomada — mais `ia_reengajar_min` min sem resposta (a "terceira mensagem"):
//      cliente NOVO (nunca comprou) ganha 10% na primeira compra, apresentado como uma
//      conquista especial ("para fazer de você nossa cliente, consegui excepcionalmente
//      10%…"). Cliente que já compra recebe só mais uma retomada, sem desconto.
//   Depois disso a IA não insiste mais. Qualquer resposta do cliente zera a contagem.
//
// O desconto é o cupom PRIMEIRA10 (10%, só 1ª compra, uma vez por cliente, mínimo
// R$ 80, canal "vendedor" — não vale digitado no hotsite). A conversa fica marcada com
// `ia_desconto_ofertado:<conv>` e o prompt da IA passa a mandar usar o cupom no pedido.
// É a ÚNICA exceção à regra "o robô não dá desconto".
//
// Nunca duplica: cada retomada reserva uma chave em system_settings antes do envio.
// Desligável sem deploy: ia_reengajar_on = off (tudo) / ia_reengajar_desconto_on = off.
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

const CUPOM = 'PRIMEIRA10';

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}

/** Reserva uma chave única. true = esta instância ganhou (pode enviar). */
async function reservar(key: string, value: string): Promise<boolean> {
  try {
    const r: any = await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, 'ia-reengajar')
      ON CONFLICT (key) DO NOTHING RETURNING key`);
    return !!r.rows?.length;
  } catch { return false; }
}

async function garantirCupom(): Promise<boolean> {
  try {
    const ex: any = await db.execute(sql`SELECT is_active FROM coupons WHERE upper(code) = ${CUPOM} LIMIT 1`);
    if (ex.rows?.length) return !!ex.rows[0].is_active;
    await db.execute(sql`INSERT INTO coupons (code, description, discount_type, discount_value, valid_from, valid_until, is_active, max_uses, min_order_value, once_per_customer, first_order_only, channels, enabled_2_0, created_by_user_id)
      VALUES (${CUPOM}, 'IA: 10% na primeira compra, oferecido ao cliente novo que parou de responder (regra 15/12/2026)', 'percent', 10, now(), NULL, true, NULL, 80, true, true, 'vendedor', true, 'ia-reengajar')`);
    return true;
  } catch (e: any) { console.error('[IA-REENGAJAR] cupom', e?.message || e); return false; }
}

/** Cliente novo = sem cadastro, ou cadastro sem nenhum pedido com valor. */
async function clienteNovo(conversationId: string, phone: string): Promise<boolean> {
  try {
    const { resolveCustomerId } = await import('./agent-runtime');
    const c: any = await db.execute(sql`SELECT customer_id FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
    const cid = await resolveCustomerId({ conversationId, customerId: c.rows?.[0]?.customer_id || null, phone, channel: 'whatsapp' });
    if (!cid) return true;
    const p: any = await db.execute(sql`SELECT 1 FROM sales_cards WHERE customer_id = ${cid} AND COALESCE(sale_value, 0) > 0 LIMIT 1`);
    return !p.rows?.length;
  } catch { return false; } // na dúvida, sem desconto
}

/** Bloco para o prompt da IA: nesta conversa o desconto de 1ª compra foi oferecido. */
export async function blocoDescontoOfertado(conversationId: string): Promise<string> {
  const v = await getSetting('ia_desconto_ofertado:' + conversationId, '');
  if (!v) return '';
  return `DESCONTO JÁ OFERECIDO NESTA CONVERSA: você ofereceu a este cliente novo 10% de desconto na PRIMEIRA compra (exceção autorizada pela Honest; vale só para ele, só nesta primeira compra). Ao registrar o pedido, passe cupom="${CUPOM}" no registrar_pedido. Não ofereça nenhum outro desconto além deste.`;
}

type Candidata = { id: string; customer_phone: string; agente: string | null; ultima_ia: string; ultimo_cliente: string; n: number };

async function candidatas(mins: number, max: number): Promise<Candidata[]> {
  const r: any = await db.execute(sql`
    WITH u AS (
      SELECT c.id, c.customer_phone,
        (SELECT max(created_at) FROM chat_messages WHERE conversation_id = c.id AND sender_type = 'customer') AS ultimo_cliente,
        (SELECT m.created_at FROM chat_messages m WHERE m.conversation_id = c.id AND coalesce(m.sender_id,'') <> 'system'
           ORDER BY m.created_at DESC LIMIT 1) AS ultima_real_em,
        (SELECT m.sender_id FROM chat_messages m WHERE m.conversation_id = c.id AND coalesce(m.sender_id,'') <> 'system'
           ORDER BY m.created_at DESC LIMIT 1) AS ultima_real_de,
        (SELECT m.metadata FROM chat_messages m WHERE m.conversation_id = c.id AND coalesce(m.sender_id,'') <> 'system'
           ORDER BY m.created_at DESC LIMIT 1) AS ultima_real_meta
      FROM chat_conversations c
      WHERE c.status::text <> 'resolved'
        AND c.customer_phone IS NOT NULL
        AND c.customer_phone NOT LIKE 'ig:%' AND c.customer_phone NOT LIKE '%@g.us%'
        AND coalesce(c.initiated_by::text, 'customer') <> 'user'
        AND c.last_message_time > now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.key IN ('ia_transferida:' || c.id, 'ia_robo_avisado:' || c.id))
    )
    SELECT u.id, u.customer_phone, u.ultimo_cliente, u.ultima_real_em AS ultima_ia,
      replace(u.ultima_real_de, 'agent:', '') AS agente,
      (SELECT count(*)::int FROM chat_messages m WHERE m.conversation_id = u.id
         AND m.created_at > u.ultimo_cliente AND m.metadata->>'reengajar' = 'true') AS n,
      u.ultima_real_meta AS meta
    FROM u
    WHERE u.ultimo_cliente IS NOT NULL
      -- janela de 24 h do WhatsApp (margem de 1 h)
      AND u.ultimo_cliente > now() - interval '23 hours'
      -- quem falou por último foi a IA (nenhum humano depois do cliente)
      AND u.ultima_real_de LIKE 'agent:%'
      AND u.ultima_real_em < now() - make_interval(mins => ${mins})
      AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = u.id AND m.created_at > u.ultimo_cliente
           AND m.sender_type <> 'customer' AND coalesce(m.sender_id,'') <> 'system' AND coalesce(m.sender_id,'') NOT LIKE 'agent:%')
    ORDER BY u.ultima_real_em ASC
    LIMIT 15`);
  return ((r.rows || []) as any[])
    .filter(x => Number(x.n) < max)
    // Conversa que terminou com pedido registrado ou transferência não é retomada.
    .filter(x => {
      const tools: string[] = (x.meta && Array.isArray(x.meta.tools)) ? x.meta.tools : [];
      return !tools.includes('registrar_pedido') && !tools.includes('transferir_humano');
    })
    .map(x => ({ id: String(x.id), customer_phone: String(x.customer_phone), agente: x.agente ? String(x.agente) : null, ultima_ia: String(x.ultima_ia), ultimo_cliente: String(x.ultimo_cliente), n: Number(x.n) }));
}

function instrucao(tentativa: number, comDesconto: boolean): string {
  const base = '[INSTRUÇÃO INTERNA DO SISTEMA — NÃO é mensagem do cliente] O cliente parou de responder. ';
  const regras = ' Escreva só o texto da mensagem, curta (1 a 3 frases), natural e comercial, chamando pelo nome se souber. Não diga que é mensagem automática nem que ele sumiu. Não use ferramentas. Se a conversa já terminou (pedido registrado, cliente se despediu, disse que não quer, ou pediu para não receber mensagens), responda exatamente: NADA';
  if (tentativa === 1) {
    return base + 'Retome o diálogo de onde parou para trazê-lo de volta: por exemplo, perguntar se ficou alguma dúvida, sugerir a opção que combina com o que ele perguntou ou pedir o dado que falta para o pedido. Não fale de desconto, preço especial ou política de descontos.' + regras;
  }
  if (comDesconto) {
    return base + 'Ele é cliente NOVO (nunca comprou). Ofereça, como uma conquista especial para ele, 10% de desconto nesta PRIMEIRA compra — conte de forma comercial que você conseguiu isso excepcionalmente para fazer dele cliente da Honest. Exemplo do tom: "Jaque, para fazer de você nossa cliente, consegui excepcionalmente 10% de desconto nessa sua primeira compra! Quer que eu já monte o pedido?". Não cite código de cupom. É a única vez que você oferece desconto.' + regras;
  }
  return base + 'Faça uma última retomada gentil, deixando a porta aberta (ex.: "fico à disposição quando quiser fazer seu pedido"). Não fale de desconto, preço especial ou política de descontos.' + regras;
}

export async function reengajarTick(): Promise<{ ran: boolean; enviadas: number; detalhes: any[] }> {
  const detalhes: any[] = [];
  let enviadas = 0;
  try {
    if ((await getSetting('ia_reengajar_on', 'on')) !== 'on') return { ran: false, enviadas, detalhes };
    if ((await getSetting('ia_front_line', 'off')) !== 'on') return { ran: false, enviadas, detalhes };
    const mode = await getSetting('agents_runtime_mode', 'off');
    if (mode === 'off' || !process.env.ANTHROPIC_API_KEY) return { ran: false, enviadas, detalhes };
    const mins = Math.max(5, parseInt(await getSetting('ia_reengajar_min', '15'), 10) || 15);
    const max = Math.min(3, Math.max(1, parseInt(await getSetting('ia_reengajar_max', '2'), 10) || 2));
    const descontoOn = (await getSetting('ia_reengajar_desconto_on', 'on')) === 'on';

    const lista = await candidatas(mins, max);
    if (!lista.length) return { ran: true, enviadas, detalhes };
    const { iaComAConversaPublica, telefoneNaLista } = await import('./ia-fila');
    const { avaliarCanal } = await import('./canais-gestao');
    const { generateAgentReply, textoParaIA } = await import('./agent-runtime');
    const { replyVia } = await import('./ia-takeover');
    const { roboDetectado } = await import('./robo-detector');

    for (const c of lista) {
      try {
        const phone = c.customer_phone.replace(/\D/g, '');
        if (mode === 'test' && !telefoneNaLista(phone, await getSetting('agents_test_numbers', '5562995782812'))) continue;
        if (!(await iaComAConversaPublica(c.id))) continue;
        if (await roboDetectado(c.id)) continue;
        // Cliente que saiu da lista de campanhas também não é cutucado.
        try {
          const oo: any = await db.execute(sql`SELECT 1 FROM chat_conversations cc JOIN chat_customers cu ON cu.id = cc.customer_id
            WHERE cc.id = ${c.id} AND coalesce(cu.whatsapp_opt_out, false) = true LIMIT 1`);
          if (oo.rows?.length) continue;
        } catch { /* coluna pode não existir */ }
        const av = await avaliarCanal(c.id);
        if (!(av.ativo && av.iaAtiva)) continue;

        const tentativa = c.n + 1;
        const comDesconto = tentativa >= 2 && descontoOn && !(await getSetting('ia_desconto_ofertado:' + c.id, '')) && (await clienteNovo(c.id, phone)) && (await garantirCupom());

        // Reserva ANTES de gerar/enviar: duas instâncias nunca mandam a mesma retomada.
        const chave = `ia_reengajar:${c.id}:${new Date(c.ultimo_cliente).getTime() || c.ultimo_cliente}:${tentativa}`;
        if (!(await reservar(chave, new Date().toISOString()))) continue;

        const h: any = await db.execute(sql`SELECT sender_type, sender_id, content FROM chat_messages WHERE conversation_id = ${c.id} ORDER BY created_at DESC LIMIT 40`);
        const hist = (h.rows || []).reverse()
          .filter((m: any) => String(m.sender_id || '') !== 'system')
          .map((m: any) => {
            const sid = String(m.sender_id || '');
            const humano = m.sender_type !== 'customer' && !sid.startsWith('agent:');
            const txt = m.sender_type === 'customer' ? textoParaIA(String(m.content || '')) : String(m.content || '');
            return { role: m.sender_type === 'customer' ? 'user' : 'assistant', content: (humano ? '[Atendente humano da Honest escreveu:] ' : '') + txt };
          });
        hist.push({ role: 'user', content: instrucao(tentativa, comDesconto) });

        const agente = c.agente || await getSetting('agents_default', 'sdr');
        // ctx sem sendText: a retomada não executa ação nenhuma, só escreve.
        const gen = await generateAgentReply(agente, hist, { conversationId: c.id, phone, channel: 'whatsapp', semFerramentas: true });
        let texto = String(gen.reply || '').trim();
        // A oferta de 10% PRECISA sair (15/12/2026: o modelo recebia a ordem e ignorava, por causa da
        // regra geral "a IA nao da desconto"). Sem "10%" no texto, vai a frase padrao do Flavio.
        if (comDesconto && texto && !/^NADA\.?$/i.test(texto) && !/10\s*%/.test(texto)) {
          let nome = '';
          try { const { contatoDoTelefone } = await import('./ia-contato'); nome = String((await contatoDoTelefone(phone)) || '').trim().split(/\s+/)[0] || ''; } catch {}
          texto = (nome ? nome + ', p' : 'P') + 'ara fazer de você nosso cliente, consegui excepcionalmente *10% de desconto* nessa sua primeira compra! 🎉 Quer que eu já monte o seu pedido?';
        }
        if (!gen.ok || !texto || /^NADA\.?$/i.test(texto) || texto.length > 700) {
          detalhes.push({ conv: c.id, tentativa, pulou: gen.ok ? (texto ? 'NADA/longa' : 'vazia') : gen.error });
          continue;
        }
        const sent = await replyVia(c.id, phone, texto);
        if (!sent || sent.success === false) { detalhes.push({ conv: c.id, tentativa, erro: sent?.error || 'envio' }); continue; }
        if (comDesconto) {
          await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${'ia_desconto_ofertado:' + c.id}, ${CUPOM}, 'ia-reengajar')
            ON CONFLICT (key) DO NOTHING`);
        }
        const { storage } = await import('./storage');
        await storage.createChatMessage({ conversationId: c.id, senderId: 'agent:' + agente, senderType: 'system', content: texto, messageType: 'text',
          metadata: { agent: agente, auto: true, reengajar: 'true', tentativa, desconto: comDesconto ? CUPOM : undefined, delivery: sent } as any });
        enviadas++;
        detalhes.push({ conv: c.id, tentativa, desconto: comDesconto });
        console.log(`[IA-REENGAJAR] conv=${c.id} retomada ${tentativa}${comDesconto ? ' (10% 1a compra)' : ''}`);
      } catch (e: any) { console.error('[IA-REENGAJAR] item', c.id, e?.message || e); }
    }
  } catch (e: any) { console.error('[IA-REENGAJAR]', e?.message || e); }
  return { ran: true, enviadas, detalhes };
}

export function registerIaReengajar(app: any) {
  const guard = (req: any) => !process.env.OFICIAL_ADMIN_KEY || req.query.k === process.env.OFICIAL_ADMIN_KEY;
  app.get('/api/admin/ia-atendimento/reengajar/preview', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const mins = Math.max(5, parseInt(await getSetting('ia_reengajar_min', '15'), 10) || 15);
    const max = Math.min(3, Math.max(1, parseInt(await getSetting('ia_reengajar_max', '2'), 10) || 2));
    const l = await candidatas(mins, max);
    res.json({ mins, max, candidatas: l.length, amostra: l.slice(0, 15).map(x => ({ conv: x.id, proxima: x.n + 1 })) });
  });
  try {
    setTimeout(() => {
      setInterval(() => { reengajarTick().catch(e => console.error('[IA-REENGAJAR]', e?.message || e)); }, 60 * 1000);
    }, 3 * 60 * 1000);
  } catch {}
  console.log('[IA-REENGAJAR] registrado (IA retoma o dialogo apos silencio do cliente)');
}
