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
  try { await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = NULL, assigned_agent_color = NULL WHERE id = ${conversationId}`); } catch { }
  try { await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_devolvida:' + conversationId}`); } catch { }
  try { const { liberarIA } = await import("./ia-fila"); await liberarIA(conversationId); } catch { }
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
  await db.execute(sql`INSERT INTO system_settings (key, value) VALUES (${'ia_devolvida:' + conversationId}, ${new Date().toISOString()})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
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
  } catch (e: any) { console.error("[CAPTURA] varredura:", e?.message || e); }
}

export function registerIntegraCaptura(app: Express) {
  garantirTabela().catch(() => { });
  registerIaContato(app, authenticateUser);
  setInterval(() => { inatividadeTick(); }, 5 * 60 * 1000);
  setTimeout(() => { inatividadeTick(); }, 60 * 1000);

  // Estado de captura da conversa (para a tela).
  app.get("/api/integra-chat/conversations/:id/captura", authenticateUser, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const cap = await capturaDe(id);
    res.json({ captura: cap ? { userId: cap.user_id, agentId: cap.agent_id, nome: cap.agent_nome, em: cap.capturada_em } : null, iaAtendendo: await iaEstaNaConversa(id) });
  });

  app.post("/api/integra-chat/conversations/:id/capturar", authenticateUser, async (req: Request, res: Response) => {
    try {
      await garantirTabela();
      const id = String(req.params.id);
      const u = (req as any).currentUser || (req as any).user;
      if (!u?.id) return res.status(401).json({ error: "Faça login" });
      const ag = await agenteDoUsuario(String(u.id));
      if (!ag) return res.status(403).json({ error: "Seu usuário não é atendente do chat (Telemarketing → Agentes)." });
      const atual = await capturaDe(id);
      if (atual && String(atual.user_id) !== String(u.id)) {
        return res.status(409).json({ error: `Conversa já capturada por ${atual.agent_nome || "outro atendente"}.` });
      }
      await db.execute(sql`INSERT INTO integra_chat_captura (conversation_id, user_id, agent_id, agent_nome, capturada_em)
        VALUES (${id}, ${String(u.id)}, ${ag.id}, ${ag.name}, now())
        ON CONFLICT (conversation_id) DO UPDATE SET user_id = EXCLUDED.user_id, agent_id = EXCLUDED.agent_id, agent_nome = EXCLUDED.agent_nome, capturada_em = now()`);
      await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${ag.id},
        status = CASE WHEN status::text = 'resolved' THEN status ELSE 'in-progress' END, last_attended_at = now(), updated_at = now() WHERE id = ${id}`);
      await db.execute(sql`DELETE FROM system_settings WHERE key = ${'ia_devolvida:' + id}`);
      try { const { humanoAssumiu } = await import("./ia-fila"); await humanoAssumiu(id, String(u.id)); } catch { }
      await historico(id, ag.id, ag.name, ag.name, "captura");
      await msgSistema(id, `[Integra Chat] ${ag.name} capturou a conversa e assumiu o atendimento.`);
      res.json({ success: true, nome: ag.name });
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
