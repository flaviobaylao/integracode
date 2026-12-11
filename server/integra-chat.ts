import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";

// Integra Chat (tela no estilo Umbler).
// A lista de conversas do Umbler mostra a previa da ultima mensagem, quem mandou e o
// status de entrega. A rota /api/chat/conversations nao traz isso, e mexer nela afeta o
// chat antigo; por isso a previa vem desta rota separada, consultada junto com a lista.
export function registerIntegraChat(app: Express): void {
  app.get("/api/integra-chat/previews", authenticateUser, async (req, res) => {
    try {
      const dias = Math.min(Math.max(parseInt(String(req.query.dias || "120"), 10) || 120, 1), 730);
      const r: any = await db.execute(sql`
        SELECT DISTINCT ON (conversation_id)
               conversation_id, sender_type, sender_id, message_type, ack, created_at,
               LEFT(content, 160) AS content,
               COALESCE(metadata->>'mediaFilename', '') AS filename
          FROM chat_messages
         WHERE created_at > now() - make_interval(days => ${dias})
         ORDER BY conversation_id, created_at DESC`);
      const out: Record<string, any> = {};
      for (const m of (r?.rows || [])) {
        out[m.conversation_id] = {
          senderType: m.sender_type,
          senderId: m.sender_id,
          messageType: m.message_type,
          ack: m.ack ?? 0,
          createdAt: m.created_at,
          content: m.content || "",
          filename: m.filename || "",
        };
      }
      res.json({ previews: out });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] previews:", e?.message || e);
      res.status(500).json({ error: "Erro ao carregar prévias" });
    }
  });
}
