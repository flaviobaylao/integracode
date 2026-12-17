import { registerIntegraChatGestao } from "./integra-chat-gestao";
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";
import { registerIntegraCaptura } from "./integra-captura";
import multer from "multer";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import os from "os";
import path from "path";

const uploadAudio = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } });

// O navegador grava em webm/opus; o WhatsApp so toca como mensagem de voz em ogg/opus.
async function paraOggOpus(entrada: Buffer): Promise<Buffer> {
  const ff: string | null = (await import("ffmpeg-static")).default as any;
  if (!ff) throw new Error("Conversor de áudio indisponível no servidor");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ichat-"));
  const ent = path.join(dir, "in.webm"), sai = path.join(dir, "out.ogg");
  try {
    await fs.writeFile(ent, entrada);
    await new Promise<void>((ok, erro) => execFile(ff, ["-y", "-i", ent, "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", sai],
      { timeout: 60000 }, (e) => (e ? erro(e) : ok())));
    return await fs.readFile(sai);
  } finally { fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

// Integra Chat (tela no estilo Umbler).
//
// Abas como no Umbler:
//  - Entrada     = toda conversa aberta;
//  - Esperando   = aberta e com a ultima mensagem do cliente (esperando resposta nossa);
//  - Finalizados = finalizada por um atendente no Integra Chat.
// O status do chat antigo (chat_conversations.status) e mudado sozinho por rotinas da IA
// e nao serve para isso; por isso o estado fica numa tabela propria. Mensagem do cliente
// depois da finalizacao reabre a conversa (como no Umbler).
//
// Notas internas ficam em tabela propria, fora de chat_messages: varias rotinas da IA leem
// chat_messages para saber quem respondeu por ultimo, e uma nota nao e resposta ao cliente.

let pronto: Promise<void> | null = null;
function garantirTabelas() {
  if (!pronto) {
    pronto = (async () => {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_estado (
        conversation_id varchar PRIMARY KEY,
        finalizada_em timestamptz NOT NULL DEFAULT now(),
        finalizada_por varchar
      )`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_notas (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id varchar NOT NULL,
        autor_id varchar,
        autor_nome varchar,
        texto text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS integra_chat_notas_conv ON integra_chat_notas (conversation_id, created_at)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_agendadas (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id varchar NOT NULL,
        texto text NOT NULL,
        enviar_em timestamptz NOT NULL,
        criado_por varchar,
        criado_por_nome varchar,
        status varchar NOT NULL DEFAULT 'pendente',
        erro text,
        enviada_em timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS integra_chat_agendadas_pend ON integra_chat_agendadas (status, enviar_em)`);
      // Carga inicial, uma vez so: conversa sem movimento ha mais de 30 dias comeca finalizada,
      // para a Entrada nao abrir com todo o historico.
      await db.execute(sql`CREATE TABLE IF NOT EXISTS integra_chat_meta (chave varchar PRIMARY KEY, valor text)`);
      const ja: any = await db.execute(sql`SELECT 1 FROM integra_chat_meta WHERE chave = 'carga_inicial'`);
      if (!ja?.rows?.length) {
        await db.execute(sql`INSERT INTO integra_chat_estado (conversation_id, finalizada_em, finalizada_por)
          SELECT id, now(), 'carga-inicial'
            FROM chat_conversations
           WHERE COALESCE(last_message_time, created_at) < now() - interval '30 days'
          ON CONFLICT (conversation_id) DO NOTHING`);
        await db.execute(sql`INSERT INTO integra_chat_meta (chave, valor) VALUES ('carga_inicial', now()::text) ON CONFLICT DO NOTHING`);
      }
      // Correcao unica: a primeira carga gravou a hora da ultima mensagem de chat_conversations,
      // que fica 3h atras do horario real; com isso conversas finalizadas pareciam reabertas.
      // A marca passa a ser o momento da carga.
      const fix: any = await db.execute(sql`SELECT 1 FROM integra_chat_meta WHERE chave = 'fix_carga_hora'`);
      if (!fix?.rows?.length) {
        await db.execute(sql`UPDATE integra_chat_estado SET finalizada_em = COALESCE((SELECT valor::timestamptz FROM integra_chat_meta WHERE chave = 'carga_inicial'), now())
          WHERE finalizada_por = 'carga-inicial'`);
        await db.execute(sql`INSERT INTO integra_chat_meta (chave, valor) VALUES ('fix_carga_hora', now()::text) ON CONFLICT DO NOTHING`);
      }
    })().catch((e) => { pronto = null; throw e; });
  }
  return pronto;
}

// chat_messages.created_at e "timestamp sem fuso" gravado em UTC; o driver devolve
// "2026-12-11 18:00:03" e o navegador leria como hora local (3h no futuro). Sai sempre em ISO UTC.
function isoUtc(v: any): string | null {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
  let t = String(v).trim().replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const m = t.match(/([+-]\d{2})(:?(\d{2}))?$/);
  if (/[zZ]$/.test(t)) { /* ja e UTC */ }
  else if (m && t.indexOf("T") > 0 && t.lastIndexOf(m[0]) > t.indexOf("T")) t = t.slice(0, -m[0].length) + m[1] + ":" + (m[3] || "00");
  else t += "Z";
  const d = new Date(t);
  return isNaN(d.getTime()) ? String(v) : d.toISOString();
}

function nomeUsuario(u: any) {
  return (`${u?.firstName || ""} ${u?.lastName || ""}`.trim()) || u?.name || u?.username || u?.email || "Atendente";
}

// Envia as mensagens agendadas que venceram. Usa o mesmo caminho de envio do chat
// (enviarTexto) e grava a mensagem como enviada pelo atendente que agendou.
let rodando = false;
async function enviarAgendadas() {
  if (rodando) return; rodando = true;
  try {
    await garantirTabelas();
    // Envio interrompido (servidor reiniciou no meio): nao reenvia sozinho para nao duplicar.
    await db.execute(sql`UPDATE integra_chat_agendadas SET status = 'erro', erro = 'Envio interrompido; confira a conversa antes de reagendar'
      WHERE status = 'enviando' AND enviar_em < now() - interval '10 minutes'`);
    const r: any = await db.execute(sql`UPDATE integra_chat_agendadas SET status = 'enviando'
      WHERE id IN (SELECT id FROM integra_chat_agendadas WHERE status = 'pendente' AND enviar_em <= now() ORDER BY enviar_em LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING id, conversation_id, texto, criado_por`);
    for (const a of (r?.rows || [])) {
      try {
        const c: any = await db.execute(sql`SELECT customer_phone FROM chat_conversations WHERE id = ${a.conversation_id} LIMIT 1`);
        const fone = c?.rows?.[0]?.customer_phone;
        if (!fone) throw new Error("Conversa sem telefone");
        const { enviarTexto } = await import("./envio-texto");
        const res: any = await enviarTexto(String(a.conversation_id), String(fone), String(a.texto));
        if (!res?.success) throw new Error(res?.error || "Envio recusado");
        const { storage } = await import("./storage");
        await storage.createChatMessage({ conversationId: a.conversation_id, senderId: a.criado_por || "system", senderType: "agent", content: a.texto, messageType: "text" } as any);
        await db.execute(sql`UPDATE chat_conversations SET last_message_time = now(), updated_at = now() WHERE id = ${a.conversation_id}`);
        await db.execute(sql`UPDATE integra_chat_agendadas SET status = 'enviada', enviada_em = now(), erro = NULL WHERE id = ${a.id}`);
      } catch (e: any) {
        console.error("[INTEGRA-CHAT] agendada", a.id, e?.message || e);
        await db.execute(sql`UPDATE integra_chat_agendadas SET status = 'erro', erro = ${String(e?.message || e).slice(0, 500)} WHERE id = ${a.id}`);
      }
    }
  } catch (e: any) {
    console.error("[INTEGRA-CHAT] agendadas:", e?.message || e);
  } finally { rodando = false; }
}

export function registerIntegraChat(app: Express): void {
  import("./chat-imutavel").then(m => m.garantirMensagensImutaveis()).catch(() => {});
  registerIntegraCaptura(app);
  registerIntegraChatGestao(app);
  garantirTabelas().catch((e) => console.error("[INTEGRA-CHAT] tabelas:", e?.message || e));
  setInterval(() => { enviarAgendadas(); }, 30000);

  // Audio gravado no Integra Chat: converte para ogg/opus e guarda como as demais midias do chat.
  app.post("/api/integra-chat/audio", authenticateUser, uploadAudio.single("file"), async (req, res) => {
    try {
      const f = (req as any).file;
      if (!f?.buffer?.length) return res.status(400).json({ error: "Áudio vazio" });
      const ogg = /ogg/i.test(f.mimetype || "") ? f.buffer : await paraOggOpus(f.buffer);
      const { uploadChatMediaToStorage } = await import("./chat-routes");
      const url = await uploadChatMediaToStorage(ogg, "audio/ogg", `audio-${Date.now()}.ogg`);
      if (!url) return res.status(500).json({ error: "Não foi possível salvar o áudio" });
      res.json({ success: true, url, bytes: ogg.length });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] audio:", e?.message || e);
      res.status(500).json({ error: "Não foi possível converter o áudio" });
    }
  });

  app.get("/api/integra-chat/conversations/:id/agendadas", authenticateUser, async (req, res) => {
    try {
      await garantirTabelas();
      const r: any = await db.execute(sql`SELECT id, texto, enviar_em, criado_por_nome, status, erro, enviada_em FROM integra_chat_agendadas
        WHERE conversation_id = ${String(req.params.id)} AND (status IN ('pendente','enviando','erro') OR enviada_em > now() - interval '1 day')
        ORDER BY enviar_em`);
      res.json({ agendadas: (r?.rows || []).map((x: any) => ({ id: x.id, texto: x.texto, enviarEm: isoUtc(x.enviar_em), autor: x.criado_por_nome, status: x.status, erro: x.erro, enviadaEm: isoUtc(x.enviada_em) })) });
    } catch (e: any) { res.status(500).json({ error: "Erro ao carregar agendadas" }); }
  });
  app.post("/api/integra-chat/conversations/:id/agendadas", authenticateUser, async (req, res) => {
    try {
      await garantirTabelas();
      const texto = String(req.body?.texto || "").trim();
      const quando = new Date(String(req.body?.enviarEm || ""));
      if (!texto) return res.status(400).json({ error: "Escreva a mensagem" });
      if (isNaN(quando.getTime())) return res.status(400).json({ error: "Data e hora inválidas" });
      if (quando.getTime() < Date.now() + 60000) return res.status(400).json({ error: "Escolha um horário pelo menos 1 minuto à frente" });
      if (quando.getTime() > Date.now() + 90 * 864e5) return res.status(400).json({ error: "Agende para no máximo 90 dias" });
      try {
        const _cu: any = (req as any).currentUser;
        const { podeNoCanal } = await import('./canal-exclusivo');
        const _v = await podeNoCanal(String(req.params.id), _cu?.id, _cu?.role);
        if (!_v.ok) return res.status(403).json({ error: _v.message || 'Conversa de número exclusivo', code: 'NUMERO_EXCLUSIVO' });
      } catch {}

      const user = (req as any).currentUser || (req as any).user;
      await db.execute(sql`INSERT INTO integra_chat_agendadas (conversation_id, texto, enviar_em, criado_por, criado_por_nome)
        VALUES (${String(req.params.id)}, ${texto}, ${quando.toISOString()}::timestamptz, ${user?.id || null}, ${nomeUsuario(user)})`);
      res.json({ success: true });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] agendar:", e?.message || e);
      res.status(500).json({ error: "Não foi possível agendar" });
    }
  });
  app.delete("/api/integra-chat/agendadas/:id", authenticateUser, async (req, res) => {
    try {
      const r: any = await db.execute(sql`DELETE FROM integra_chat_agendadas WHERE id = ${String(req.params.id)} AND status IN ('pendente','erro') RETURNING id`);
      if (!r?.rows?.length) return res.status(409).json({ error: "Essa mensagem já foi enviada" });
      res.json({ success: true });
    } catch (e: any) { res.status(500).json({ error: "Não foi possível cancelar" }); }
  });

  let cachePrev: { em: number; dados: any } | null = null;
  app.get("/api/integra-chat/previews", authenticateUser, async (req, res) => {
    try {
      if (cachePrev && Date.now() - cachePrev.em < 4000) return res.json(await semExclusivasAlheias(req, cachePrev.dados));
      await garantirTabelas();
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
          senderType: m.sender_type, senderId: m.sender_id, messageType: m.message_type,
          ack: m.ack ?? 0, createdAt: isoUtc(m.created_at), content: m.content || "", filename: m.filename || "",
        };
      }
      // Esperando (como no Umbler): a ultima mensagem que conta e do cliente. Avisos automaticos
      // ("[Mensagem automática ...]", "[IA · ...]") nao sao resposta ao cliente e ficam de fora.
      const u: any = await db.execute(sql`
        SELECT DISTINCT ON (conversation_id) conversation_id, sender_type
          FROM chat_messages
         WHERE created_at > now() - make_interval(days => ${dias})
           AND NOT (sender_type <> 'customer' AND (content LIKE '[Mensagem autom%' OR content LIKE '[IA ·%' OR content LIKE '[IA -%'))
         ORDER BY conversation_id, created_at DESC`);
      const esperando: Record<string, boolean> = {};
      for (const x of (u?.rows || [])) if (x.sender_type === 'customer') esperando[x.conversation_id] = true;
      const e: any = await db.execute(sql`SELECT conversation_id, finalizada_em FROM integra_chat_estado`);
      const finalizadas: Record<string, string> = {};
      for (const x of (e?.rows || [])) finalizadas[x.conversation_id] = isoUtc(x.finalizada_em) as string;
      // ORIGEM da conversa ativa (pedido do Flavio, 14/12): quem mandou a 1a mensagem desde a
      // ultima finalizacao — cliente, atendente (Integra Chat/Umbler/celular) ou IA. Avisos
      // automaticos do sistema nao contam. Conversa finalizada sem mensagem nova: sem origem.
      const o: any = await db.execute(sql`
        SELECT DISTINCT ON (m.conversation_id) m.conversation_id,
               CASE WHEN m.sender_type::text = 'customer' THEN 'cliente'
                    WHEN m.sender_id LIKE 'agent:%' THEN 'ia' ELSE 'atendente' END AS origem
          FROM chat_messages m
          LEFT JOIN integra_chat_estado e ON e.conversation_id = m.conversation_id
         WHERE m.created_at > now() - make_interval(days => ${dias})
           AND (e.finalizada_em IS NULL OR m.created_at > (e.finalizada_em AT TIME ZONE 'UTC') + interval '1 second')
           AND (m.sender_type::text IN ('customer', 'agent') OR m.sender_id LIKE 'agent:%')
         ORDER BY m.conversation_id, m.created_at`);
      const origem: Record<string, string> = {};
      for (const x of (o?.rows || [])) origem[x.conversation_id] = x.origem;
      const dados = { previews: out, finalizadas, esperando, origem };
      cachePrev = { em: Date.now(), dados };
      res.json(await semExclusivasAlheias(req, dados));
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] previews:", e?.message || e);
      res.status(500).json({ error: "Erro ao carregar prévias" });
    }
  });

  // Mensagens paginadas. A rota antiga devolve a conversa INTEIRA (ha conversas internas com
  // mais de 11 mil mensagens, ~6 MB) e a tela travava consultando isso a cada 2 s.
  //   ?limite=N            ultimas N (padrao 200, max 500)
  //   ?antes=ISO           as N anteriores a essa data (botao "carregar anteriores")
  app.get("/api/integra-chat/conversations/:id/mensagens", authenticateUser, async (req, res) => {
    try {
      const id = String(req.params.id);
      { const u = (req as any).currentUser || {}; const { podeLer } = await import("./ia-fila"); const v = await podeLer(id, u.id, u.role); if (!v.ok) return res.status(403).json({ error: (v as any).message, code: (v as any).code }); }
      const limite = Math.min(Math.max(parseInt(String(req.query.limite || "200"), 10) || 200, 1), 500);
      const antes = req.query.antes ? new Date(String(req.query.antes)) : null;
      const r: any = antes && !isNaN(antes.getTime())
        ? await db.execute(sql`SELECT id, conversation_id, sender_id, sender_type, content, message_type, media_url, metadata, is_read, external_id, ack, created_at
            FROM chat_messages WHERE conversation_id = ${id} AND created_at < (${antes.toISOString()}::timestamptz AT TIME ZONE 'UTC')
            ORDER BY created_at DESC LIMIT ${limite + 1}`)
        : await db.execute(sql`SELECT id, conversation_id, sender_id, sender_type, content, message_type, media_url, metadata, is_read, external_id, ack, created_at
            FROM chat_messages WHERE conversation_id = ${id} ORDER BY created_at DESC LIMIT ${limite + 1}`);
      const rows = r?.rows || [];
      const temMais = rows.length > limite;
      const msgs = rows.slice(0, limite).reverse().map((m: any) => ({
        id: m.id, conversationId: m.conversation_id, senderId: m.sender_id, senderType: m.sender_type,
        content: m.content, messageType: m.message_type, mediaUrl: m.media_url, metadata: m.metadata,
        isRead: m.is_read, externalId: m.external_id, ack: m.ack, createdAt: isoUtc(m.created_at),
      }));
      res.json({ mensagens: msgs, temMais });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] mensagens:", e?.message || e);
      res.status(500).json({ error: "Erro ao carregar mensagens" });
    }
  });

  // ✏️🗑️ Editar / apagar uma mensagem enviada pelo proprio atendente (15/12, Flavio): so nos
  // primeiros 3 minutos. Apagar tira a mensagem do WhatsApp do cliente, mas ela FICA guardada
  // no Integra (regra: nada que passou pelo Integra Chat e apagado de verdade).
  const LIMITE_ALTERAR_S = 3 * 60;
  async function prepararAlteracao(req: any, res: any) {
    const u = req.currentUser || {};
    const r: any = await db.execute(sql`SELECT m.id, m.sender_id, m.sender_type, m.message_type, m.content, m.metadata, m.external_id,
        EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - m.created_at)) AS idade,
        c.channel_phone, c.customer_phone
      FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.id = ${String(req.params.id)}`);
    const m = r?.rows?.[0];
    if (!m) { res.status(404).json({ error: "Mensagem não encontrada" }); return null; }
    if (m.sender_type !== "agent" || String(m.sender_id || "") !== String(u.id || "")) { res.status(403).json({ error: "Só quem enviou a mensagem pode alterá-la." }); return null; }
    const meta = m.metadata || {};
    if (meta.apagadaPeloAtendente) { res.status(409).json({ error: "Esta mensagem já foi apagada." }); return null; }
    if (Number(m.idade) > LIMITE_ALTERAR_S + 10) { res.status(409).json({ error: "Passaram os 3 minutos: a mensagem não pode mais ser alterada." }); return null; }
    const idQr = [m.external_id, meta?.delivery?.providerStatus].map((x: any) => String(x || "")).find(x => x.startsWith("qr-")) || "";
    const entregue = meta?.delivery ? !!meta.delivery.success : !!m.external_id;
    return { m, meta, u, idQr, entregue };
  }
  async function alterarNoWhatsapp(p: any, acao: "apagar" | "editar", texto?: string): Promise<string | null> {
    if (!p.entregue) return null; // nunca chegou ao cliente: so altera no Integra
    if (!p.idQr) return "Este número envia pela API oficial do WhatsApp, que não permite apagar nem editar mensagens já enviadas.";
    const { alterarPeloQr } = await import("./wa-qr");
    const r = await alterarPeloQr(p.m.channel_phone, p.m.customer_phone, p.idQr, acao, texto);
    return r.success ? null : (r.error || "O WhatsApp recusou a alteração.");
  }
  app.post("/api/integra-chat/mensagens/:id/apagar", authenticateUser, async (req, res) => {
    try {
      const p = await prepararAlteracao(req, res); if (!p) return;
      const erro = await alterarNoWhatsapp(p, "apagar");
      if (erro) return res.status(409).json({ error: erro });
      const marca = { em: new Date().toISOString(), por: p.u.id, nome: p.u.name || p.u.firstName || p.u.email || "" };
      await db.execute(sql`UPDATE chat_messages SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('apagadaPeloAtendente', ${JSON.stringify(marca)}::jsonb) WHERE id = ${p.m.id}`);
      res.json({ success: true });
    } catch (e: any) { console.error("[INTEGRA-CHAT] apagar msg:", e?.message || e); res.status(500).json({ error: "Erro ao apagar a mensagem" }); }
  });
  app.post("/api/integra-chat/mensagens/:id/editar", authenticateUser, async (req, res) => {
    try {
      const texto = String(req.body?.texto || "").trim();
      if (!texto) return res.status(400).json({ error: "Escreva o novo texto." });
      const p = await prepararAlteracao(req, res); if (!p) return;
      if (p.m.message_type !== "text") return res.status(409).json({ error: "Só mensagens de texto podem ser editadas." });
      if (texto === String(p.m.content || "")) return res.json({ success: true, semMudanca: true });
      const erro = await alterarNoWhatsapp(p, "editar", texto);
      if (erro) return res.status(409).json({ error: erro });
      const anteriores = Array.isArray(p.meta?.editada?.anteriores) ? p.meta.editada.anteriores : [];
      const marca = { em: new Date().toISOString(), por: p.u.id, anteriores: [...anteriores, { texto: p.m.content, ate: new Date().toISOString() }] };
      await db.execute(sql`UPDATE chat_messages SET content = ${texto}, metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('editada', ${JSON.stringify(marca)}::jsonb) WHERE id = ${p.m.id}`);
      res.json({ success: true });
    } catch (e: any) { console.error("[INTEGRA-CHAT] editar msg:", e?.message || e); res.status(500).json({ error: "Erro ao editar a mensagem" }); }
  });

  // Finalizar / reabrir (botao do topo da conversa)
  app.post("/api/integra-chat/conversations/:id/finalizar", authenticateUser, async (req, res) => {
    try {
      const user = (req as any).currentUser || (req as any).user;
      const finalizar = req.body?.finalizar !== false;
      await finalizarConversa(String(req.params.id), user?.id || null, finalizar);
      res.json({ success: true, finalizada: finalizar });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] finalizar:", e?.message || e);
      res.status(500).json({ error: "Não foi possível alterar a conversa" });
    }
  });

  // ACOES EM MASSA (selecao de varias conversas na lista, como no Umbler).
  // acao: finalizar | adicionar_etiqueta | remover_etiqueta | marcar_lida | marcar_nao_lida |
  //       tornar_privada | liberar | executar_bot. Devolve quantas deram certo e os erros.
  app.post("/api/integra-chat/acoes-em-massa", authenticateUser, async (req, res) => {
    const user = (req as any).currentUser || (req as any).user;
    if (!user?.id) return res.status(401).json({ error: "Faça login" });
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map((x: any) => String(x)).filter(Boolean).slice(0, 500) : [];
    const acao = String(req.body?.acao || "");
    const labelId = req.body?.labelId ? String(req.body.labelId) : "";
    const validas = ["finalizar", "adicionar_etiqueta", "remover_etiqueta", "marcar_lida", "marcar_nao_lida", "tornar_privada", "liberar", "executar_bot"];
    if (!ids.length) return res.status(400).json({ error: "Selecione ao menos uma conversa" });
    if (!validas.includes(acao)) return res.status(400).json({ error: "Ação inválida" });
    if ((acao === "adicionar_etiqueta" || acao === "remover_etiqueta") && !labelId) return res.status(400).json({ error: "Escolha a etiqueta" });
    const gestor = ["admin", "coordinator"].includes(String(user.role || ""));
    if (acao === "remover_etiqueta" && !gestor) {
      // atendente so tira as proprias etiquetas (mesma regra da tela da conversa)
      try {
        const own: any = await db.execute(sql`SELECT 1 FROM chat_labels WHERE id = ${labelId} AND created_by = ${String(user.id)} LIMIT 1`);
        if (!own.rows?.length) return res.status(403).json({ error: "Você só pode remover as suas próprias etiquetas" });
      } catch { }
    }
    let ok = 0; const erros: { id: string; erro: string }[] = [];
    for (const id of ids) {
      try {
        if (acao === "finalizar") await finalizarConversa(id, String(user.id), true);
        else if (acao === "adicionar_etiqueta") await db.execute(sql`INSERT INTO chat_conversation_labels (conversation_id, label_id) VALUES (${id}, ${labelId}) ON CONFLICT DO NOTHING`);
        else if (acao === "remover_etiqueta") await db.execute(sql`DELETE FROM chat_conversation_labels WHERE conversation_id = ${id} AND label_id = ${labelId}`);
        else if (acao === "marcar_lida") {
          await db.execute(sql`UPDATE chat_messages SET is_read = true WHERE conversation_id = ${id} AND sender_type = 'customer' AND is_read = false`);
          await db.execute(sql`UPDATE chat_conversations SET unread_count = 0 WHERE id = ${id}`);
        } else if (acao === "marcar_nao_lida") {
          // a ultima mensagem do cliente volta a contar como nao lida
          await db.execute(sql`UPDATE chat_messages SET is_read = false WHERE id = (
            SELECT id FROM chat_messages WHERE conversation_id = ${id} AND sender_type = 'customer' ORDER BY created_at DESC LIMIT 1)`);
          await db.execute(sql`UPDATE chat_conversations SET unread_count = GREATEST(COALESCE(unread_count, 0), 1) WHERE id = ${id}`);
        } else if (acao === "tornar_privada") {
          const { capturarConversa } = await import("./integra-captura");
          const r = await capturarConversa(id, String(user.id));
          if (!r.ok) throw new Error(r.error || "não foi possível");
        } else if (acao === "liberar") {
          const { encerrarResponsavel } = await import("./integra-captura");
          await encerrarResponsavel(id);
        } else if (acao === "executar_bot") {
          const { devolverParaIA } = await import("./integra-captura");
          await devolverParaIA(id, "manual", user.name || user.username || user.email);
        }
        ok++;
      } catch (e: any) { erros.push({ id, erro: e?.message || "falhou" }); }
    }
    console.log(`[INTEGRA-CHAT] acao em massa ${acao}: ${ok}/${ids.length} por ${user.email || user.id}`);
    res.json({ success: true, acao, ok, total: ids.length, erros });
  });

  registrarRotasNotas(app);
}

// Previas sem as conversas de numero exclusivo de outro vendedor (6422/8875).
async function semExclusivasAlheias(req: any, dados: any): Promise<any> {
  try {
    const u = req.currentUser || {};
    const ce = await import("./canal-exclusivo");
    if (ce.PAPEIS_LIVRES.includes(String(u.role || ""))) return dados;
    const r: any = await db.execute(sql`SELECT id, channel_phone AS "channelPhone" FROM chat_conversations
      WHERE right(regexp_replace(coalesce(channel_phone,''),'[^0-9]','','g'), 8) IN (${sql.join(Object.values(ce.NUMEROS_EXCLUSIVOS).map(x => sql`${x.telefone.slice(-8)}`), sql`, `)})`);
    const todas = (r.rows || []) as any[];
    const minhas = new Set((await ce.filtrarListaPorCanal(todas, u.id, u.role)).map((c: any) => c.id));
    const fora = todas.filter(c => !minhas.has(c.id)).map(c => c.id);
    if (!fora.length) return dados;
    const tira = (o: any) => { const x = { ...(o || {}) }; for (const id of fora) delete x[id]; return x; };
    return { previews: tira(dados.previews), finalizadas: tira(dados.finalizadas), esperando: tira(dados.esperando), origem: tira(dados.origem) };
  } catch { return dados; }
}

// Finalizar / reabrir uma conversa (botao do topo e acao em massa).
async function finalizarConversa(id: string, userId: string | null, finalizar: boolean): Promise<void> {
      await garantirTabelas();
      const user = { id: userId };
      if (finalizar) {
        await db.execute(sql`INSERT INTO integra_chat_estado (conversation_id, finalizada_em, finalizada_por)
          VALUES (${id}, now(), ${user?.id || null})
          ON CONFLICT (conversation_id) DO UPDATE SET finalizada_em = now(), finalizada_por = EXCLUDED.finalizada_por`);
        await db.execute(sql`UPDATE chat_conversations SET status = 'resolved', updated_at = now() WHERE id = ${id}`);
        // Finalizou: registra o atendimento de quem era o responsavel e tira o responsavel;
        // a IA fica livre para o proximo contato do cliente.
        try {
          const r: any = await db.execute(sql`SELECT a.user_id FROM chat_conversations c JOIN chat_agents a ON a.id = c.assigned_agent_id WHERE c.id = ${id} LIMIT 1`);
          const uid = r.rows?.[0]?.user_id;
          if (uid) { const { storage } = await import("./storage"); await storage.logVirtualAttendance(id, String(uid), new Date()); }
        } catch { }
        try { const { encerrarResponsavel } = await import("./integra-captura"); await encerrarResponsavel(id); } catch { }
      } else {
        await db.execute(sql`DELETE FROM integra_chat_estado WHERE conversation_id = ${id}`);
        await db.execute(sql`UPDATE chat_conversations SET status = 'in-progress', updated_at = now() WHERE id = ${id} AND status = 'resolved'`);
        // Reabertura (15/12/2026): qualquer usuario reabre, e a conversa fica com QUEM reabriu
        // (senao, sem responsavel, ela sumia da lista de quem nao e admin logo apos reabrir).
        if (userId) {
          try {
            const a: any = await db.execute(sql`SELECT id, name FROM chat_agents WHERE user_id = ${userId} AND is_active = true ORDER BY created_at DESC LIMIT 1`);
            const ag = a.rows?.[0];
            if (ag) {
              await db.execute(sql`UPDATE chat_conversations SET assigned_agent_id = ${ag.id}, last_attended_at = now(), updated_at = now() WHERE id = ${id}`);
              try { await db.execute(sql`INSERT INTO chat_assignment_history (conversation_id, assigned_agent_id, assigned_agent_name, assigned_by_user_name, reason)
                VALUES (${id}, ${ag.id}, ${ag.name}, ${ag.name}, 'reabertura')`); } catch { }
              try { await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
                VALUES (${id}, 'system', 'system', ${`[Integra Chat] ${ag.name} reabriu a conversa e assumiu o atendimento.`}, 'text', true)`); } catch { }
              try { const { humanoAssumiu } = await import("./ia-fila"); await humanoAssumiu(id, userId); } catch { }
            }
          } catch (e: any) { console.error("[INTEGRA-CHAT] reabrir:", e?.message || e); }
        }
      }
}

// Notas internas e demais rotas (continuacao do registerIntegraChat).
function registrarRotasNotas(app: Express): void {

  // Notas internas (aba "Notas" do campo de envio). Nao vao para o cliente.
  app.get("/api/integra-chat/conversations/:id/notas", authenticateUser, async (req, res) => {
    try {
      await garantirTabelas();
      const r: any = await db.execute(sql`SELECT id, autor_id, autor_nome, texto, created_at FROM integra_chat_notas
        WHERE conversation_id = ${String(req.params.id)} ORDER BY created_at`);
      res.json({ notas: (r?.rows || []).map((n: any) => ({ id: n.id, autorId: n.autor_id, autorNome: n.autor_nome, texto: n.texto, createdAt: isoUtc(n.created_at) })) });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao carregar notas" });
    }
  });
  app.post("/api/integra-chat/conversations/:id/notas", authenticateUser, async (req, res) => {
    try {
      await garantirTabelas();
      const texto = String(req.body?.texto || "").trim();
      if (!texto) return res.status(400).json({ error: "Escreva a nota" });
      if (texto.length > 5000) return res.status(400).json({ error: "Nota muito longa" });
      const user = (req as any).currentUser || (req as any).user;
      const r: any = await db.execute(sql`INSERT INTO integra_chat_notas (conversation_id, autor_id, autor_nome, texto)
        VALUES (${String(req.params.id)}, ${user?.id || null}, ${nomeUsuario(user)}, ${texto})
        RETURNING id, created_at`);
      res.json({ success: true, id: r?.rows?.[0]?.id });
    } catch (e: any) {
      console.error("[INTEGRA-CHAT] nota:", e?.message || e);
      res.status(500).json({ error: "Nota não salva" });
    }
  });
}
