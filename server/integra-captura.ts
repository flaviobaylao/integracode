// Captura de conversa da IA (regras do Flavio, 14/12/2026).
//
//  1. Conversa que a IA esta conduzindo so recebe mensagem de atendente depois que ele
//     CAPTURA a conversa (botao "Capturar" no Integra Chat). Sem captura, ninguem escreve
//     por cima da IA — nem admin.
//  2. Capturou: a conversa fica com o atendente (responsavel) e a IA sai dela.
//  3. Pendencia do atendente: o cliente escreveu por ultimo e ficou mais de 1 hora sem
//     resposta -> a conversa vai para a IA (vale para capturada, atribuida, transferida pela
//     IA ou iniciada pelo atendente). Pendencia do cliente (atendente falou por ultimo) ->
//     continua com o atendente.
//  4. Ao voltar, a IA le a conversa: se o atendente ja registrou pedido para o cliente e so
//     nao finalizou, ela agradece e finaliza; se o cliente esta esperando resposta, ela
//     responde a partir do que ja foi conversado; senao, fica pronta para a proxima mensagem.
//  5. Finalizar a conversa tira o responsavel e libera a IA para o proximo contato.
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";
import { registerIaContato } from "./ia-contato";
import { registerIntegraPush } from "./integra-push";
import { registerCanalExclusivo } from "./canal-exclusivo";


let tabela: Promise<void> | null = null;
function garantirTabela() {
  if (!tabela) tabela = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_captura (
      conversation_id varchar PRIMARY KEY,
      user_id varchar,
      agent_id varchar,
      agent_nome varchar,
      capturada_em timestamptz NOT NULL DEFAULT now()
    )`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_estado (
      conversation_id varchar PRIMARY KEY,
      finalizada_em timestamptz NOT NULL DEFAULT now(),
      finalizada_por varchar
    )`);
    await db.execute(sql`ALTER TABLE integra_chat_estado ADD COLUMN IF NOT EXISTS ultimo_atendente varchar`);
    // OBSERVACAO (regra do Flavio, 15/12/2026): o atendente acompanha a conversa sem tirar a IA.
    await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_observacao (
      conversation_id varchar PRIMARY KEY,
      user_id varchar,
      agent_id varchar,
      agent_nome varchar,
      desde timestamptz NOT NULL DEFAULT now()
    )`);
  })().catch((e) => { tabela = null; throw e; });
  return tabela;
}

async function msgSistema(conversationId: string, texto: string) {
  try {
    await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
      VALUES (${conversationId}, 'system', 'system', ${texto}, 'text', true)`);
  } catch { }
}

async function historico(conversationId: string, agentId: string | null, nome: string | null, por: string | null, motivo: string) {
  try {
    await db.execute(sql`INSERT INTO chat_assignment_history (conversation_id, assigned_agent_id, assigned_agent_name, assigned_by_user_name, reason)
      VALUES (${conversationId}, ${agentId}, ${nome}, ${por}, ${motivo})`);
  } catch { }
}

// A IA esta com esta conversa agora? (mesma regra que trava o envio)
export async function iaEstaNaConversa(conversationId: string): Promise<boolean> {
  try {
    const r: any = await db.execute(sql`SELECT 1 FROM integra_chat_captura WHERE conversation_id = ${conversationId} LIMIT 1`).catch(() => ({ rows: [] }));
    if (r.rows?.length) return false;
    const { iaComAConversaPublica } = await import("./ia-fila");
    return await iaComAConversaPublica(conversationId);
  } catch { return false; }
}

export async function capturaDe(conversationId: string): Promise<any | null> {
  try {
    await garantirTabela();
    const r: any = await db.execute(sql`SELECT * FROM integra_chat_captura WHERE conversation_id = ${conversationId} LIMIT 1`);
    return r.rows?.[0] || null;
  } catch { return null; }
}

// Fim do atendimento (finalizar): sem responsavel, IA livre para o proximo contato.
export async function encerrarResponsavel(conversationId: string): Promise<void> {
  try { await garantirTabela(); await db.execute(sql`DELETE FROM integra_chat_captura WHERE conversation_id = ${conversationId}`); } catch { }
  try { await db.execute(sql`DELETE FROM integra_chat_observacao WHERE conversation_id = ${conversationId}`); } catch { }
  try { await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = NULL, assigned_agent_color = NULL WHERE id = ${conversationId}`); } catch { }
  try { await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_devolvida:' + conversationId}`); } catch { }
  try { const { liberarIA } = await import("./ia-fila"); await liberarIA(conversationId); } catch { }
}

// FINALIZACAO POR INATIVIDADE (regra do Flavio, 14/12): 2 h (ia_finalizar_min) sem o cliente falar -> finalizada.
// Guarda quem era o atendente: se o cliente voltar a escrever, a conversa cai direto nele.
export async function marcarFinalizadaInatividade(conversationId: string): Promise<void> {
  try {
    await garantirTabela();
    const r: any = await db.execute(sql`SELECT c.assigned_agent_id AS a, k.agent_id AS k FROM chat_conversations c
      LEFT JOIN integra_chat_captura k ON k.conversation_id = c.id WHERE c.id = ${conversationId} LIMIT 1`);
    const x = r.rows?.[0] || {};
    const at = [x.k, x.a].map((v: any) => String(v || '')).find(v => v && v !== 'chatgpt') || null;
    await db.execute(sql`INSERT INTO integra_chat_estado (conversation_id, finalizada_em, finalizada_por, ultimo_atendente)
      VALUES (${conversationId}, now(), 'auto-inativ', ${at})
      ON CONFLICT (conversation_id) DO UPDATE SET finalizada_em = now(), finalizada_por = 'auto-inativ', ultimo_atendente = EXCLUDED.ultimo_atendente`);
  } catch (e: any) { console.error('[FINALIZA-6H] estado', e?.message || e); }
  await encerrarResponsavel(conversationId);
}

// Cliente escreveu numa conversa finalizada por inatividade que tinha atendente: volta para ele
// (o cadastro ATIVO da mesma pessoa, se o antigo foi desativado). A IA fica fora, e a regra de
// 1 h vale normalmente (pendencia do atendente > 1 h -> IA). Devolve o nome, ou null.
export async function reabrirComAtendente(conversationId: string): Promise<string | null> {
  try {
    await garantirTabela();
    const r: any = await db.execute(sql`
      SELECT e.ultimo_atendente,
        (SELECT a2.id FROM chat_agents a1 JOIN chat_agents a2 ON a2.is_active = true
            AND (a2.id = a1.id OR (a1.email IS NOT NULL AND lower(a2.email) = lower(a1.email)))
          WHERE a1.id = e.ultimo_atendente ORDER BY (a2.id = a1.id) DESC, a2.created_at DESC LIMIT 1) AS ativo_id
      FROM integra_chat_estado e
      JOIN chat_conversations c ON c.id = e.conversation_id
      WHERE e.conversation_id = ${conversationId} AND e.finalizada_por = 'auto-inativ'
        AND c.assigned_agent_id IS NULL LIMIT 1`);
    const x = r.rows?.[0];
    if (!x) return null;
    // Numero exclusivo: volta para o dono do numero.
    try { const { agenteDoDono } = await import("./canal-exclusivo"); const d = await agenteDoDono(conversationId); if (d) x.ativo_id = d.id; } catch { }
    if (!x?.ativo_id) return null;
    const a: any = await db.execute(sql`SELECT id, name FROM chat_agents WHERE id = ${x.ativo_id} LIMIT 1`);
    const ag = a.rows?.[0];
    if (!ag) return null;
    await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${ag.id}, status = 'assigned', updated_at = now() WHERE id = ${conversationId}`);
    await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${'ia_transferida:' + conversationId}, ${new Date().toISOString()}, 'reabertura')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = 'reabertura'`);
    await db.execute(sql`UPDATE integra_chat_estado SET finalizada_por = 'auto-inativ-reaberta' WHERE conversation_id = ${conversationId}`);
    await historico(conversationId, String(ag.id), String(ag.name), 'sistema', 'Cliente voltou a escrever: conversa reaberta com o último atendente');
    await msgSistema(conversationId, `🔁 Cliente voltou a escrever. Conversa reaberta com ${ag.name}.`);
    return String(ag.name);
  } catch (e: any) { console.error('[REABRE-ATENDENTE]', e?.message || e); return null; }
}

// Captura (torna a conversa "privada" do atendente): ele assume, a IA sai.
// Usada pelo botao Capturar e pela acao em massa "Tornar conversa privada".
export async function capturarConversa(id: string, userId: string): Promise<{ ok: boolean; status?: number; error?: string; nome?: string }> {
  await garantirTabela();
  {
    const { podeNoCanal } = await import("./canal-exclusivo");
    const ru: any = await db.execute(sql`SELECT role FROM users WHERE id = ${userId} LIMIT 1`);
    const v = await podeNoCanal(id, userId, ru.rows?.[0]?.role);
    if (!v.ok) return { ok: false, status: 403, error: v.message || "Conversa de número exclusivo." };
  }
  const ag = await agenteDoUsuario(userId);
  if (!ag) return { ok: false, status: 403, error: "Seu usuário não é atendente do chat (Telemarketing → Agentes)." };
  const atual = await capturaDe(id);
  if (atual && String(atual.user_id) !== String(userId)) {
    return { ok: false, status: 409, error: `Conversa já capturada por ${atual.agent_nome || "outro atendente"}.` };
  }
  await db.execute(sql`INSERT INTO integra_chat_captura (conversation_id, user_id, agent_id, agent_nome, capturada_em)
    VALUES (${id}, ${userId}, ${ag.id}, ${ag.name}, now())
    ON CONFLICT (conversation_id) DO UPDATE SET user_id = EXCLUDED.user_id, agent_id = EXCLUDED.agent_id, agent_nome = EXCLUDED.agent_nome, capturada_em = now()`);
  await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${ag.id},
    status = CASE WHEN status::text = 'resolved' THEN status ELSE 'in-progress' END, last_attended_at = now(), updated_at = now() WHERE id = ${id}`);
  await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_devolvida:' + id}`);
  try { const { humanoAssumiu } = await import("./ia-fila"); await humanoAssumiu(id, userId); } catch { }
  // Quem observava passa a atender (ou outro atendente assumiu): a observacao acaba.
  try { await db.execute(sql`DELETE FROM integra_chat_observacao WHERE conversation_id = ${id}`); } catch { }
  await historico(id, ag.id, ag.name, ag.name, "captura");
  await msgSistema(id, `[Integra Chat] ${ag.name} capturou a conversa e assumiu o atendimento.`);
  return { ok: true, nome: ag.name };
}

// ---------------------------------------------------------------------------
// OBSERVAR (regra do Flavio, 15/12/2026)
// O atendente "puxa para si" a conversa so para ACOMPANHAR: ela aparece com ele na lista,
// ele recebe os avisos de mensagem nova, mas a IA CONTINUA atendendo (o responsavel da
// conversa nao muda, entao nada na regra da IA e afetado). Se precisar, ele captura de vez
// (botao Capturar, ou escrevendo) e a observacao vira atendimento. Finalizar encerra.
// ---------------------------------------------------------------------------
export async function observacaoDe(conversationId: string): Promise<any | null> {
  try {
    await garantirTabela();
    const r: any = await db.execute(sql`SELECT * FROM integra_chat_observacao WHERE conversation_id = ${conversationId} LIMIT 1`);
    return r.rows?.[0] || null;
  } catch { return null; }
}

export async function observarConversa(id: string, userId: string): Promise<{ ok: boolean; status?: number; error?: string; nome?: string }> {
  await garantirTabela();
  {
    const { podeNoCanal } = await import("./canal-exclusivo");
    const ru: any = await db.execute(sql`SELECT role FROM users WHERE id = ${userId} LIMIT 1`);
    const v = await podeNoCanal(id, userId, ru.rows?.[0]?.role);
    if (!v.ok) return { ok: false, status: 403, error: v.message || "Conversa de número exclusivo." };
  }
  const ag = await agenteDoUsuario(userId);
  if (!ag) return { ok: false, status: 403, error: "Seu usuário não é atendente do chat (Telemarketing → Agentes)." };
  const c: any = await db.execute(sql`SELECT status::text AS status FROM chat_conversations WHERE id = ${id} LIMIT 1`);
  if (!c.rows?.length) return { ok: false, status: 404, error: "Conversa não encontrada." };
  if (String(c.rows[0].status) === "resolved") return { ok: false, status: 409, error: "Conversa finalizada." };
  if (!(await iaEstaNaConversa(id))) return { ok: false, status: 409, error: "A IA não está atendendo esta conversa: não há o que observar. Capture ou responda normalmente." };
  const atual = await observacaoDe(id);
  if (atual && String(atual.user_id) === String(userId)) return { ok: true, nome: ag.name };
  if (atual) return { ok: false, status: 409, error: `${atual.agent_nome || "Outro atendente"} já está observando esta conversa.` };
  await db.execute(sql`INSERT INTO integra_chat_observacao (conversation_id, user_id, agent_id, agent_nome, desde)
    VALUES (${id}, ${userId}, ${ag.id}, ${ag.name}, now())
    ON CONFLICT (conversation_id) DO UPDATE SET user_id = EXCLUDED.user_id, agent_id = EXCLUDED.agent_id, agent_nome = EXCLUDED.agent_nome, desde = now()`);
  await historico(id, ag.id, ag.name, ag.name, "observacao");
  await msgSistema(id, `[Integra Chat] 👁 ${ag.name} está observando a conversa. A IA continua atendendo.`);
  return { ok: true, nome: ag.name };
}

export async function pararObservacao(id: string, userId: string, gestor: boolean): Promise<{ ok: boolean; status?: number; error?: string }> {
  const atual = await observacaoDe(id);
  if (!atual) return { ok: true };
  if (String(atual.user_id) !== String(userId) && !gestor) return { ok: false, status: 403, error: `Quem observa é ${atual.agent_nome}.` };
  await db.execute(sql`DELETE FROM integra_chat_observacao WHERE conversation_id = ${id}`);
  await historico(id, String(atual.agent_id || ""), String(atual.agent_nome || ""), String(atual.agent_nome || ""), "fim_observacao");
  await msgSistema(id, `[Integra Chat] ${atual.agent_nome || "O atendente"} parou de observar a conversa.`);
  return { ok: true };
}

async function agenteDoUsuario(userId: string): Promise<{ id: string; name: string; color: string | null } | null> {
  try {
    const r: any = await db.execute(sql`SELECT id, name FROM chat_agents WHERE user_id = ${userId} AND is_active = true ORDER BY created_at DESC LIMIT 1`);
    const a = r.rows?.[0];
    return a ? { id: String(a.id), name: String(a.name), color: null } : null;
  } catch { return null; }
}

// Devolve a conversa para a IA e faz a IA "entrar" nela.
export async function devolverParaIA(conversationId: string, motivo: "inatividade" | "manual", quem?: string): Promise<{ acao: string }> {
  const cap = await capturaDe(conversationId);
  await garantirTabela();
  await db.execute(sql`DELETE FROM integra_chat_captura WHERE conversation_id = ${conversationId}`);
  await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = NULL, assigned_agent_color = NULL, updated_at = now() WHERE id = ${conversationId}`);
  try { const { liberarIA } = await import("./ia-fila"); await liberarIA(conversationId); } catch { }
  // Marca de devolucao: mensagens humanas ANTERIORES a ela nao seguram mais a IA.
  await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${'ia_devolvida:' + conversationId}, ${new Date().toISOString()}, ${String(quem || 'sistema')})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
  await historico(conversationId, "chatgpt", "IA de Atendimento", quem || "Sistema", motivo === "inatividade" ? "devolvida_ia_inatividade" : "devolvida_ia");
  await msgSistema(conversationId, motivo === "inatividade"
    ? `[Integra Chat] O cliente ficou mais de 1 hora sem resposta do atendente${cap?.agent_nome ? ` (${cap.agent_nome})` : ""}: a conversa passou para a IA.`
    : `[Integra Chat] ${quem || "O atendente"} devolveu a conversa para a IA.`);

  // A IA entra lendo a conversa.
  try {
    const c: any = await db.execute(sql`SELECT customer_id, customer_phone, status FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
    const conv = c.rows?.[0];
    if (!conv || String(conv.status) === "resolved") return { acao: "nada" };
    const desde = cap?.capturada_em ? new Date(cap.capturada_em).toISOString() : new Date(Date.now() - 6 * 3600e3).toISOString();
    // Pedido registrado durante o atendimento (card de venda do cliente ou pedido do chat).
    let pedido = false;
    try {
      const p: any = await db.execute(sql`SELECT 1 FROM sales_cards WHERE customer_id = ${conv.customer_id}
        AND created_at >= ${desde}::timestamptz AND coalesce(status, '') <> 'cancelled' LIMIT 1`);
      pedido = !!p.rows?.length;
    } catch { }
    if (!pedido) {
      try {
        const p: any = await db.execute(sql`SELECT 1 FROM chat_orders WHERE conversation_id = ${conversationId} AND created_at >= ${desde}::timestamptz LIMIT 1`);
        pedido = !!p.rows?.length;
      } catch { }
    }
    const ult: any = await db.execute(sql`SELECT sender_type, content FROM chat_messages WHERE conversation_id = ${conversationId}
      AND NOT (sender_type = 'system' AND coalesce(sender_id, '') = 'system') ORDER BY created_at DESC LIMIT 1`);
    const ultima = ult.rows?.[0];
    if (pedido) {
      const nome: any = await db.execute(sql`SELECT coalesce(nullif(trim(split_part(coalesce(nullif(cu.contact, ''), cu.fantasy_name, cu.name, ''), ' ', 1)), ''), '') AS n
        FROM customers cu WHERE cu.id = ${conv.customer_id} LIMIT 1`).catch(() => ({ rows: [] }));
      const n = nome.rows?.[0]?.n ? `, ${String(nome.rows[0].n).charAt(0).toUpperCase()}${String(nome.rows[0].n).slice(1).toLowerCase()}` : "";
      const texto = `Obrigado pelo seu pedido${n}! 😊 Qualquer coisa, é só chamar por aqui.`;
      const { enviarTexto } = await import("./envio-texto");
      const r = await enviarTexto(conversationId, String(conv.customer_phone || ""), texto);
      if ((r as any)?.success !== false) {
        await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
          VALUES (${conversationId}, 'agent:whatsapp', 'system', ${texto}, 'text', true)`);
      }
      await db.execute(sql`UPDATE chat_conversations SET status = 'resolved', updated_at = now() WHERE id = ${conversationId}`);
      try {
        await db.execute(sql`INSERT INTO integra_chat_estado (conversation_id, finalizada_em, finalizada_por) VALUES (${conversationId}, now(), 'ia')
          ON CONFLICT (conversation_id) DO UPDATE SET finalizada_em = now(), finalizada_por = 'ia'`);
      } catch { }
      await encerrarResponsavel(conversationId);
      return { acao: "agradeceu_e_finalizou" };
    }
    if (ultima && String(ultima.sender_type) === "customer") {
      const { reactiveInbound } = await import("./ia-takeover");
      reactiveInbound(conversationId, String(conv.customer_phone || ""), (await import("./agent-runtime")).textoParaIA(String(ultima.content || ""))).catch(() => { });
      return { acao: "respondeu_cliente" };
    }
    return { acao: "aguardando_cliente" };
  } catch (e: any) {
    console.error("[CAPTURA] IA entrando:", e?.message || e);
    return { acao: "erro" };
  }
}

// Varredura (regra do Flavio, 14/12/2026): conversa com ATENDENTE responsavel (capturada,
// atribuida, transferida pela IA ou iniciada pelo atendente) em que a pendencia e do
// ATENDENTE — o cliente escreveu por ultimo e ninguem respondeu em 1 hora — vai para a IA.
// Se a pendencia e do CLIENTE (o atendente falou por ultimo), a conversa continua com o
// atendente. No maximo 10 por rodada, para nao virar rajada de respostas.
async function inatividadeTick() {
  try {
    await garantirTabela();
    const r: any = await db.execute(sql`
      SELECT c.id FROM chat_conversations c
      WHERE coalesce(c.status::text, '') <> 'resolved'
        AND (
          (c.assigned_agent_id IS NOT NULL AND c.assigned_agent_id <> 'chatgpt')
          OR coalesce(c.initiated_by::text, '') = 'user'
          OR EXISTS (SELECT 1 FROM system_settings s WHERE s.key = 'ia_transferida:' || c.id)
          OR EXISTS (SELECT 1 FROM integra_chat_captura k WHERE k.conversation_id = c.id)
        )
        AND NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.key = 'ia_devolvida:' || c.id)
        AND EXISTS (
          SELECT 1 FROM (
            SELECT m.sender_type, m.created_at FROM chat_messages m
            WHERE m.conversation_id = c.id AND coalesce(m.sender_id, '') <> 'system'
            ORDER BY m.created_at DESC LIMIT 1
          ) ult
          WHERE ult.sender_type = 'customer'
            AND ult.created_at < (now() AT TIME ZONE 'UTC') - interval '60 minutes'
            AND ult.created_at > (now() AT TIME ZONE 'UTC') - interval '20 hours'
        )
      ORDER BY c.updated_at DESC NULLS LAST
      LIMIT 10`);
    for (const row of r.rows || []) {
      const x = await devolverParaIA(String(row.id), "inatividade");
      console.log(`[CAPTURA] ${row.id}: cliente sem resposta do atendente ha mais de 1 h -> IA (${x.acao})`);
    }
    // Finalizada com captura aberta: limpa.
    await db.execute(sql`DELETE FROM integra_chat_captura k USING chat_conversations c WHERE c.id = k.conversation_id AND c.status::text = 'resolved'`);
    await db.execute(sql`DELETE FROM integra_chat_observacao o USING chat_conversations c WHERE c.id = o.conversation_id AND c.status::text = 'resolved'`);
    // Conversa encerrada por outro caminho (status 'resolved') aparece finalizada no Integra Chat.
    await db.execute(sql`INSERT INTO integra_chat_estado (conversation_id, finalizada_em, finalizada_por)
      SELECT c.id, now(), 'sincronia' FROM chat_conversations c
      LEFT JOIN integra_chat_estado e ON e.conversation_id = c.id
      WHERE c.status::text = 'resolved'
        AND (e.conversation_id IS NULL OR e.finalizada_em < (coalesce(c.last_message_time, c.created_at) AT TIME ZONE 'UTC'))
      ON CONFLICT (conversation_id) DO UPDATE SET finalizada_em = now(),
        finalizada_por = CASE WHEN integra_chat_estado.finalizada_por LIKE 'auto-inativ%' THEN integra_chat_estado.finalizada_por ELSE 'sincronia' END`);
  } catch (e: any) { console.error("[CAPTURA] varredura:", e?.message || e); }
}

export function registerIntegraCaptura(app: Express) {
  garantirTabela().catch(() => { });
  registerIaContato(app, authenticateUser);
  registerIntegraPush(app, authenticateUser);
  registerCanalExclusivo(app, authenticateUser);
  setInterval(() => { inatividadeTick(); }, 5 * 60 * 1000);
  setTimeout(() => { inatividadeTick(); }, 60 * 1000);

  // Estado de captura da conversa (para a tela).
  app.get("/api/integra-chat/conversations/:id/captura", authenticateUser, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const cap = await capturaDe(id);
    const obs = await observacaoDe(id);
    res.json({
      captura: cap ? { userId: cap.user_id, agentId: cap.agent_id, nome: cap.agent_nome, em: cap.capturada_em } : null,
      observacao: obs ? { userId: obs.user_id, agentId: obs.agent_id, nome: obs.agent_nome, desde: obs.desde } : null,
      iaAtendendo: await iaEstaNaConversa(id),
    });
  });

  app.post("/api/integra-chat/conversations/:id/observar", authenticateUser, async (req: Request, res: Response) => {
    try {
      const u = (req as any).currentUser || (req as any).user;
      if (!u?.id) return res.status(401).json({ error: "Faça login" });
      const r = await observarConversa(String(req.params.id), String(u.id));
      if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
      res.json({ success: true, nome: r.nome });
    } catch (e: any) {
      console.error("[OBSERVAR]", e?.message || e);
      res.status(500).json({ error: "Não foi possível observar" });
    }
  });

  app.post("/api/integra-chat/conversations/:id/parar-observar", authenticateUser, async (req: Request, res: Response) => {
    try {
      const u = (req as any).currentUser || (req as any).user;
      if (!u?.id) return res.status(401).json({ error: "Faça login" });
      const gestor = ["admin", "administrative", "coordinator"].includes(String(u.role || ""));
      const r = await pararObservacao(String(req.params.id), String(u.id), gestor);
      if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
      res.json({ success: true });
    } catch (e: any) {
      console.error("[OBSERVAR] parar:", e?.message || e);
      res.status(500).json({ error: "Não foi possível parar de observar" });
    }
  });

  app.post("/api/integra-chat/conversations/:id/capturar", authenticateUser, async (req: Request, res: Response) => {
    try {
      const u = (req as any).currentUser || (req as any).user;
      if (!u?.id) return res.status(401).json({ error: "Faça login" });
      const r = await capturarConversa(String(req.params.id), String(u.id));
      if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
      res.json({ success: true, nome: r.nome });
    } catch (e: any) {
      console.error("[CAPTURA] capturar:", e?.message || e);
      res.status(500).json({ error: "Não foi possível capturar" });
    }
  });

  // Conversas presas em cadastro de atendente apagado/desativado (admin). aplicar=false so
  // mostra o que faria. Regra: finalizada -> sem responsavel; aberta -> cadastro ATIVO da
  // mesma pessoa (pelo e-mail/nome do historico); sem dono identificavel -> sem responsavel.
  app.post("/api/integra-chat/admin/reatribuir-orfas", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser || (req as any).user;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    const aplicar = req.body?.aplicar === true;
    try {
      const r: any = await db.execute(sql`
        WITH orfas AS (
          SELECT c.id, c.assigned_agent_id, c.status::text AS status FROM chat_conversations c
          WHERE c.assigned_agent_id IS NOT NULL AND c.assigned_agent_id <> 'chatgpt'
            AND NOT EXISTS (SELECT 1 FROM chat_agents a WHERE a.id = c.assigned_agent_id AND a.is_active = true)),
        quem AS (
          SELECT DISTINCT ON (o.id) o.id, o.status,
            lower(coalesce(ag.email, h.assigned_agent_name, '')) AS chave
          FROM orfas o
          LEFT JOIN chat_agents ag ON ag.id = o.assigned_agent_id
          LEFT JOIN chat_assignment_history h ON h.conversation_id = o.id AND h.assigned_agent_id = o.assigned_agent_id
          ORDER BY o.id, h.created_at DESC NULLS LAST)
        SELECT q.id, q.status, q.chave,
          (SELECT a.id FROM chat_agents a WHERE a.is_active = true AND q.chave <> ''
             AND (lower(a.email) = q.chave OR lower(a.name) = q.chave) ORDER BY a.created_at DESC LIMIT 1) AS novo_id,
          (SELECT a.name FROM chat_agents a WHERE a.is_active = true AND q.chave <> ''
             AND (lower(a.email) = q.chave OR lower(a.name) = q.chave) ORDER BY a.created_at DESC LIMIT 1) AS novo_nome
        FROM quem q`);
      const resumo: Record<string, number> = {};
      let n = 0;
      for (const x of r.rows || []) {
        const destino = String(x.status) === "resolved" ? null : (x.novo_id || null);
        const k = destino ? String(x.novo_nome) : (String(x.status) === "resolved" ? "sem responsável (finalizada)" : "sem responsável (dono não identificado)");
        resumo[k] = (resumo[k] || 0) + 1;
        if (aplicar) {
          await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${destino}, assigned_agent_color = NULL WHERE id = ${String(x.id)}`);
          if (destino) await historico(String(x.id), destino, String(x.novo_nome), u?.name || "admin", "reatribuicao_cadastro_antigo");
          n++;
        }
      }
      res.json({ total: (r.rows || []).length, aplicadas: n, resumo });
    } catch (e: any) {
      console.error("[CAPTURA] reatribuir:", e?.message || e);
      res.status(500).json({ error: e?.message || "falhou" });
    }
  });

  // VINCULOS SUSPEITOS (caso Pizzeria Ripieni): conversa ligada a um cliente inativo ou com outro
  // telefone, quando existe UM cliente ATIVO com exatamente o telefone da conversa (DDD + 8).
  // {aplicar:false} so lista; {aplicar:true, ids:[...]} religa as conversas listadas.
  app.post("/api/integra-chat/admin/vinculos-suspeitos", authenticateUser, async (req: Request, res: Response) => {
    const u = (req as any).currentUser || (req as any).user;
    if (u?.role !== "admin") return res.status(403).json({ error: "Só admin" });
    try {
      const r: any = await db.execute(sql`
        WITH conv AS (
          SELECT c.id, c.customer_id, c.customer_phone,
                 right(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), 8) AS f8,
                 substr(regexp_replace(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), '^55', ''), 1, 2) AS ddd,
                 coalesce(c.last_message_time, c.created_at) AS ult
          FROM chat_conversations c
          WHERE c.customer_phone ~ '^[0-9+() -]+$' AND length(regexp_replace(c.customer_phone,'[^0-9]','','g')) >= 10),
        cli AS (
          SELECT id, coalesce(nullif(trim(fantasy_name),''), name) AS nome, is_active,
                 right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), 8) AS f8,
                 substr(regexp_replace(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), '^55', ''), 1, 2) AS ddd
          FROM customers),
        alvo AS (
          SELECT f8, ddd, min(id) AS id, count(*) AS n FROM cli WHERE is_active = true AND length(f8) = 8 GROUP BY f8, ddd)
        SELECT v.id AS conversa, v.customer_phone AS telefone, v.ult,
               atual.id AS atual_id, atual.nome AS atual_nome, atual.is_active AS atual_ativo,
               novo.id AS novo_id, novo.nome AS novo_nome
        FROM conv v
        JOIN alvo a ON a.f8 = v.f8 AND a.ddd = v.ddd AND a.n = 1
        JOIN cli novo ON novo.id = a.id
        -- So conversa ja ligada a um cliente do Integra (as ligadas so ao contato do chat nao sao erro).
        JOIN cli atual ON atual.id = v.customer_id
        WHERE v.customer_id <> novo.id
          AND (atual.is_active = false OR atual.f8 <> v.f8)
        ORDER BY v.ult DESC NULLS LAST
        LIMIT 500`);
      const linhas = (r.rows || []).map((x: any) => ({
        conversa: x.conversa, telefone: x.telefone, ultimaMensagem: x.ult,
        atual: x.atual_id ? `${x.atual_nome}${x.atual_ativo ? "" : " (inativo)"}` : "(sem cliente)",
        correto: x.novo_nome, atualId: x.atual_id, corretoId: x.novo_id,
      }));
      let aplicadas = 0;
      if (req.body?.aplicar === true && Array.isArray(req.body?.ids)) {
        const ok = new Set(req.body.ids.map(String));
        for (const l of linhas) {
          if (!ok.has(String(l.conversa))) continue;
          await db.execute(sql`UPDATE chat_conversations SET customer_id = ${l.corretoId}, customer_name = ${l.correto}, updated_at = now() WHERE id = ${l.conversa}`);
          aplicadas++;
        }
      }
      res.json({ total: linhas.length, aplicadas, linhas });
    } catch (e: any) {
      console.error("[VINCULOS]", e?.message || e);
      res.status(500).json({ error: e?.message || "falhou" });
    }
  });

  app.post("/api/integra-chat/conversations/:id/devolver-ia", authenticateUser, async (req: Request, res: Response) => {
    try {
      const u = (req as any).currentUser || (req as any).user;
      const r = await devolverParaIA(String(req.params.id), "manual", u?.name || u?.username);
      res.json({ success: true, ...r });
    } catch (e: any) {
      console.error("[CAPTURA] devolver:", e?.message || e);
      res.status(500).json({ error: "Não foi possível devolver" });
    }
  });
}
