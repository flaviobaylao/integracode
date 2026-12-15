// =============================================================================
//  INTEGRA 2.0 — Prospectar vizinhos pela Consulta Local (dez/2026)
//  Pedido do Flavio (15/12/2026): na Consulta Local, escolher um cliente de
//  referencia (ex.: DOLCCI T3), selecionar os pontos novos/leads no raio e:
//    1) registrar os leads no nome de quem usou o botao (por enquanto so a Cinthia);
//    2) abrir a conversa no Chat com a etiqueta de quem usou o botao (ex.: Cinthia);
//    3) mandar a 1a mensagem pelo canal oficial 1841 com o modelo aprovado
//       `sdr_amostra` (MARKETING). Quem responder cai no atendente de IA do 1841,
//       que manda o portfolio de revenda (card da geladeira + tabela de revenda).
//
//  Acesso: system_settings.prospectar_vizinhos_emails (CSV; padrao = Cinthia).
//  Etiqueta: a de quem usou o botao (mesma regra da auto-etiqueta do Chat).
//  Rotas: GET /api/prospectar-vizinhos/acesso · POST /api/prospectar-vizinhos
// =============================================================================
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser } from "./authMiddleware";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);
const dig = (v: any) => String(v || "").replace(/\D/g, "");
const TEMPLATE = "sdr_amostra";
const FONE_1841 = "5562994981841";
const EMAILS_PADRAO = "cinthiamarque90@gmail.com";
const MAX_POR_ENVIO = 10;

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null || v === "" ? def : String(v).replace(/^"|"$/g, "");
  } catch { return def; }
}

async function temAcesso(user: any): Promise<boolean> {
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email) return false;
  const lista = (await getSetting("prospectar_vizinhos_emails", EMAILS_PADRAO))
    .split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return lista.includes(email);
}

const norm = (t: any) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
function titulo(t: string): string {
  return String(t || "").toLowerCase().replace(/(^|\s)(\p{L})/gu, (m) => m.toUpperCase())
    .replace(/\b(Ltda|Me|Epp|Eireli|S\/a)\b\.?/gi, "").replace(/\s+/g, " ").replace(/[\s.,;:!-]+$/g, "").trim();
}
// Celular brasileiro com 55 (WhatsApp). Completa DDD pelo endereco (DF → 61; padrao 62).
function celular(tel: any, endereco?: string): string | null {
  let d = dig(tel);
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 8 || d.length === 9) d = (/\bDF\b|Bras[ií]lia/i.test(endereco || "") ? "61" : "62") + d;
  if (d.length === 10 && /^[1-9][0-9][6-9]/.test(d)) d = d.slice(0, 2) + "9" + d.slice(2);
  if (/(\d)\1{6,}/.test(d)) return null;
  return /^[1-9][0-9]9[0-9]{8}$/.test(d) ? "55" + d : null;
}

// Etiqueta de QUEM USOU O BOTAO (Flavio, 15/12): mesma regra da auto-etiqueta do Chat —
// a etiqueta com o nome da pessoa ("Cinthia" casa com "Cinthia Marques"; vale a de nome mais
// longo), senao a mais antiga criada por ela; sem nenhuma, cria uma com o primeiro nome.
async function etiquetaDoUsuario(u: any): Promise<{ id: string; nome: string } | null> {
  try {
    const nomeCompleto = [u?.firstName, u?.lastName].filter(Boolean).join(" ").trim() || String(u?.email || "").split("@")[0];
    const nm = norm(nomeCompleto);
    const todas = rowsOf(await db.execute(sql`SELECT id, name, created_by FROM chat_labels ORDER BY created_at ASC`));
    const porNome = nm ? todas
      .filter((l: any) => { const ln = norm(l.name); return ln.length >= 3 && (nm === ln || nm.startsWith(ln + " ")); })
      .sort((a: any, b: any) => norm(b.name).length - norm(a.name).length)[0] : null;
    const achou = porNome || todas.find((l: any) => String(l.created_by) === String(u?.id));
    if (achou) return { id: String(achou.id), nome: String(achou.name) };
    const primeiro = String(u?.firstName || nomeCompleto).trim().split(/\s+/)[0] || "Prospecção";
    const ins = rowsOf(await db.execute(sql`INSERT INTO chat_labels (name, color, created_by, created_by_name)
      VALUES (${primeiro}, '#7C3AED', ${String(u?.id || "sistema")}, ${nomeCompleto}) RETURNING id`));
    return ins[0]?.id ? { id: String(ins[0].id), nome: primeiro } : null;
  } catch (e: any) { console.warn("[PROSPECTAR-VIZINHOS] etiqueta:", e?.message || e); return null; }
}

async function corpoDoModelo(nome: string): Promise<string> {
  try {
    const r = rowsOf(await db.execute(sql`SELECT corpo FROM whatsapp_templates WHERE label = ${TEMPLATE} LIMIT 1`));
    const c = String(r[0]?.corpo || "").trim();
    if (c) return c.replace(/\{\{\s*1\s*\}\}/g, nome);
  } catch {}
  return `(modelo ${TEMPLATE})`;
}

// ---------------------------------------------------------------------------
// PORTFOLIO EM PDF (15/12): o prospecto da Honest vai junto com a abordagem.
// O arquivo e o "Portfolio Honest 2026" do Marketing de Vendas (categoria portfolio),
// servido numa rota PUBLICA (o WhatsApp/Umbler busca o arquivo pela URL, sem login).
// Regra do WhatsApp oficial: midia livre so sai DENTRO da janela de 24 h, ou seja,
// depois que o lead responde. Por isso o envio fica PENDENTE por conversa e sai
// sozinho na primeira resposta do lead no 1841 (gancho em chat-routes, inbound 1841).
// Se a janela ja estiver aberta, sai na hora.
// ---------------------------------------------------------------------------
const APP_URL = process.env.APP_URL || "https://integracode-production.up.railway.app";
export const PORTFOLIO_URL = `${APP_URL}/api/publico/portfolio-honest.pdf`;
const LEGENDA_PORTFOLIO = "Portfólio Honest 2026 — nossos sucos, tamanhos e condições para revenda.";
let _anexosOk = false;
async function ensureAnexos() {
  if (_anexosOk) return;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS prospeccao_anexos (
    conversation_id varchar PRIMARY KEY, phone varchar NOT NULL, status varchar NOT NULL DEFAULT 'pendente',
    tentativas integer NOT NULL DEFAULT 0, erro text, criado_por varchar, created_at timestamptz DEFAULT now(), sent_at timestamptz)`);
  _anexosOk = true;
}

// Envia o portfolio se houver pendencia para a conversa. Nunca lanca.
export async function enviarPortfolioPendente(conversationId: string, phone?: string): Promise<{ enviado: boolean; erro?: string }> {
  try {
    await ensureAnexos();
    const p = rowsOf(await db.execute(sql`SELECT phone, status, tentativas FROM prospeccao_anexos WHERE conversation_id = ${conversationId} LIMIT 1`))[0];
    if (!p || p.status === "enviado" || Number(p.tentativas) >= 3) return { enviado: false, erro: p ? "nada pendente" : "sem pendencia" };
    const tel = dig(phone || p.phone);
    const { sendUmblerTalkMedia } = await import("./chat-routes");
    const r: any = await sendUmblerTalkMedia(tel, PORTFOLIO_URL, LEGENDA_PORTFOLIO, FONE_1841);
    if (r && r.success) {
      await db.execute(sql`UPDATE prospeccao_anexos SET status = 'enviado', sent_at = now(), tentativas = tentativas + 1, erro = NULL WHERE conversation_id = ${conversationId}`);
      try {
        const { storage } = await import("./storage");
        await storage.createChatMessage({ conversationId, senderId: "system", senderType: "system", messageType: "document", mediaUrl: PORTFOLIO_URL,
          content: `📎 Portfólio Honest 2026 (PDF) enviado ao lead pelo 1841.`, isRead: true } as any);
      } catch {}
      console.log(`[PROSPECTAR-VIZINHOS] portfolio enviado conv=${conversationId}`);
      return { enviado: true };
    }
    const erro = String(r?.error || "erro").slice(0, 200);
    await db.execute(sql`UPDATE prospeccao_anexos SET status = 'falha', tentativas = tentativas + 1, erro = ${erro} WHERE conversation_id = ${conversationId}`);
    return { enviado: false, erro };
  } catch (e: any) { return { enviado: false, erro: e?.message || String(e) }; }
}

// Deixa o portfolio pendente para a conversa; com a janela de 24 h aberta, ja envia.
async function agendarPortfolio(conversationId: string, phone: string, por: string): Promise<string> {
  await ensureAnexos();
  await db.execute(sql`INSERT INTO prospeccao_anexos (conversation_id, phone, criado_por) VALUES (${conversationId}, ${phone}, ${por})
    ON CONFLICT (conversation_id) DO UPDATE SET status = CASE WHEN prospeccao_anexos.status = 'enviado' THEN 'enviado' ELSE 'pendente' END,
      tentativas = CASE WHEN prospeccao_anexos.status = 'enviado' THEN prospeccao_anexos.tentativas ELSE 0 END, phone = EXCLUDED.phone`);
  const j = rowsOf(await db.execute(sql`SELECT (window_open_until IS NOT NULL AND window_open_until > now()) AS aberta FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`))[0];
  if (j?.aberta) { const r = await enviarPortfolioPendente(conversationId, phone); return r.enviado ? "enviado" : "pendente"; }
  return "pendente";
}

type Ponto = { placeId?: string; nome: string; categoria?: string; endereco?: string; lat: number; lng: number; leadId?: string | null; telefone?: string | null };

export function registerProspectarVizinhos(app: Express) {
  // Arquivo PUBLICO do portfolio (o WhatsApp busca por URL). So o material ativo da categoria portfolio.
  app.get("/api/publico/portfolio-honest.pdf", async (_req: any, res) => {
    try {
      const row = rowsOf(await db.execute(sql`SELECT file_name, mimetype, data FROM marketing_vendas_materiais
        WHERE categoria = 'portfolio' AND ativo = true AND mimetype ILIKE '%pdf%' ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT 1`))[0];
      if (!row?.data) return res.status(404).send("Portfólio indisponível");
      const buf = Buffer.from(String(row.data), "base64");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Length", String(buf.length));
      res.setHeader("Content-Disposition", 'inline; filename="Portfolio-Honest-2026.pdf"');
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.end(buf);
    } catch (e: any) { console.error("[PROSPECTAR-VIZINHOS] portfolio:", e?.message || e); res.status(500).send("erro"); }
  });

  // Anexa o portfolio nas conversas ja abertas pelo botao (pendente ate o lead responder).
  app.post("/api/prospectar-vizinhos/anexar-portfolio", authenticateUser, async (req: any, res) => {
    const u = req.currentUser;
    try {
      if (!(await temAcesso(u)) && u?.role !== "admin") return res.status(403).json({ ok: false, message: "Sem acesso." });
      const convs = rowsOf(await db.execute(sql`SELECT DISTINCT c.id, c.customer_name AS nome, c.customer_phone AS phone FROM chat_messages m
        JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.content LIKE '[Prospecção vizinhos]%'`));
      const out: any[] = [];
      for (const c of convs) {
        const st = await agendarPortfolio(String(c.id), String(c.phone), u?.email || "");
        if (st !== "enviado") {
          try {
            const { storage } = await import("./storage");
            const ja = rowsOf(await db.execute(sql`SELECT 1 FROM chat_messages WHERE conversation_id = ${c.id} AND content LIKE '📎 Portfólio Honest 2026 (PDF) anexado%' LIMIT 1`));
            if (!ja.length) await storage.createChatMessage({ conversationId: String(c.id), senderId: "system", senderType: "system", messageType: "document", mediaUrl: PORTFOLIO_URL,
              content: `📎 Portfólio Honest 2026 (PDF) anexado. Sai pelo 1841 assim que o lead responder (regra do WhatsApp oficial).`, isRead: true } as any);
          } catch {}
        }
        out.push({ nome: c.nome, telefone: c.phone, status: st });
      }
      res.json({ ok: true, url: PORTFOLIO_URL, conversas: out });
    } catch (e: any) { res.status(500).json({ ok: false, message: e?.message || String(e) }); }
  });

  app.get("/api/prospectar-vizinhos/acesso", authenticateUser, async (req: any, res) => {
    res.json({ ok: await temAcesso(req.currentUser) });
  });

  app.post("/api/prospectar-vizinhos", authenticateUser, async (req: any, res) => {
    const u = req.currentUser;
    try {
      if (!(await temAcesso(u))) return res.status(403).json({ ok: false, message: "Recurso liberado só para a Cinthia por enquanto." });
      const pontos: Ponto[] = (Array.isArray(req.body?.pontos) ? req.body.pontos : []).slice(0, MAX_POR_ENVIO);
      if (!pontos.length) return res.status(400).json({ ok: false, message: "Selecione pelo menos um ponto." });
      const refNome = String(req.body?.referencia?.nome || "").slice(0, 120);
      const uNome = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email || "Usuário";
      const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

      const { storage } = await import("./storage");
      const { enqueueOfficialDispatch } = await import("./official-dispatch");
      const etq = await etiquetaDoUsuario(u);
      const resultados: any[] = [];

      for (const p of pontos) {
        const nome = String(p.nome || "").trim().slice(0, 150);
        const lat = Number(p.lat), lng = Number(p.lng);
        const r: any = { placeId: p.placeId || null, nome };
        try {
          if (!nome || !isFinite(lat) || !isFinite(lng)) { r.status = "erro"; r.msg = "Ponto sem nome ou coordenada"; resultados.push(r); continue; }
          // Telefone: o que veio da tela ou o cache do "Ver telefone"
          let telBruto = p.telefone || null;
          if (!telBruto && p.placeId) {
            const c = rowsOf(await db.execute(sql`SELECT national_phone FROM places_phone_cache WHERE place_id = ${p.placeId} LIMIT 1`));
            telBruto = c[0]?.national_phone || null;
          }
          if (!telBruto && p.leadId) {
            const l = rowsOf(await db.execute(sql`SELECT phone FROM leads WHERE id = ${p.leadId} LIMIT 1`));
            telBruto = l[0]?.phone || null;
          }
          const tel = celular(telBruto, p.endereco);
          r.telefone = tel;

          // Ja e cliente (mesmo celular)? Nao prospecta.
          if (tel) {
            const cli = rowsOf(await db.execute(sql`SELECT COALESCE(NULLIF(fantasy_name,''), name) AS nm FROM customers
              WHERE right(regexp_replace(COALESCE(phone,''),'[^0-9]','','g'), 8) = ${tel.slice(-8)} LIMIT 1`));
            if (cli.length) { r.status = "cliente"; r.msg = `Já é cliente (${cli[0].nm})`; resultados.push(r); continue; }
          }

          // 1) Lead no nome de quem usou o botao
          const obs = `Prospecção vizinhos${refNome ? ` de ${refNome}` : ""} · ${uNome} · ${quando}${p.categoria ? ` · ${p.categoria}` : ""}${p.placeId ? ` · Google Place ID ${p.placeId}` : ""}${p.endereco ? ` · ${p.endereco}` : ""}`;
          let leadId: string | null = p.leadId || null;
          if (!leadId && tel) {
            const l = rowsOf(await db.execute(sql`SELECT id FROM leads WHERE right(regexp_replace(COALESCE(phone,''),'[^0-9]','','g'), 8) = ${tel.slice(-8)}
              AND status::text NOT IN ('converted') ORDER BY created_at DESC LIMIT 1`));
            leadId = l[0]?.id || null;
          }
          if (leadId) {
            const l = rowsOf(await db.execute(sql`SELECT assigned_to, status::text AS st FROM leads WHERE id = ${leadId} LIMIT 1`))[0];
            if (l && (!l.assigned_to || String(l.assigned_to) === String(u.id))) {
              await db.execute(sql`UPDATE leads SET assigned_to = ${u.id},
                status = CASE WHEN status::text = 'discarded' THEN 'pending'::lead_status ELSE status END,
                phone = COALESCE(NULLIF(phone, ''), ${tel}),
                observation = trim(both E'\n' from COALESCE(observation, '') || E'\n' || ${obs}), updated_at = now()
                WHERE id = ${leadId}`);
              r.lead = "assumido";
            } else {
              await db.execute(sql`UPDATE leads SET observation = trim(both E'\n' from COALESCE(observation, '') || E'\n' || ${obs}), updated_at = now() WHERE id = ${leadId}`);
              r.lead = "de outro vendedor (mantido)";
            }
          } else {
            const lead: any = await storage.createLead({
              fantasyName: titulo(nome) || nome, latitude: lat, longitude: lng, coordinatesLocked: true,
              phone: tel || (telBruto ? dig(telBruto) : null), observation: obs,
              status: "pending", temperature: "cold", createdBy: u.id, createdByName: uNome,
              assignedTo: u.id, routeType: "prospeccao",
            } as any);
            leadId = lead?.id || null;
            if (leadId) { try { await db.execute(sql`UPDATE leads SET origin = 'radar' WHERE id = ${leadId}`); } catch {} }
            r.lead = "criado";
          }
          r.leadId = leadId;

          if (!tel) { r.status = "sem_celular"; r.msg = "Lead registrado · sem celular (WhatsApp) para mandar mensagem"; resultados.push(r); continue; }

          // 2) Mensagem oficial pelo 1841 (modelo aprovado). Quem RECEBEU (entregue) o modelo
          //    nos ultimos 30 dias nao recebe de novo; tentativas que falharam nao contam.
          const nomeMsg = titulo(nome) || "seu estabelecimento";
          const recente = rowsOf(await db.execute(sql`SELECT to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM') AS d FROM official_dispatches
            WHERE right(customer_phone, 8) = ${tel.slice(-8)} AND template_label = ${TEMPLATE}
              AND status::text IN ('fila', 'enviada', 'entregue', 'lida', 'resposta')
              AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 1`))[0];
          const dr = recente ? "recente:" + recente.d : await enqueueOfficialDispatch({
            customerPhone: tel, templateLabel: TEMPLATE, params: [nomeMsg],
            useCase: "sdr", campaign: "vizinhos:" + (p.placeId || leadId || tel), category: "MARKETING",
          });
          r.dispatch = dr;

          // 3) Conversa no Chat, pelo 1841, com a etiqueta de quem usou o botao
          let conversaId: string | null = null;
          try {
            let cc: any = await storage.getChatCustomerByPhone(tel);
            if (!cc) cc = await storage.createChatCustomer({ name: nomeMsg, phone: tel } as any).catch(() => null) || await storage.getChatCustomerByPhone(tel);
            if (cc) {
              const conv: any = await storage.upsertChatConversation({ customerId: cc.id, customerName: nomeMsg, customerPhone: tel, status: "new", priority: "normal" } as any);
              conversaId = conv?.id || null;
              if (conversaId) {
                await db.execute(sql`UPDATE chat_conversations SET channel_phone = ${FONE_1841} WHERE id = ${conversaId} AND (channel_phone IS NULL OR channel_phone = '')`).catch(() => {});
                if (etq) await db.execute(sql`INSERT INTO chat_conversation_labels (conversation_id, label_id) VALUES (${conversaId}, ${etq.id}) ON CONFLICT DO NOTHING`);
                const enviado = dr === "enfileirado";
                const corpo = await corpoDoModelo(nomeMsg);
                await storage.createChatMessage({
                  conversationId: conversaId, senderId: "system", senderType: "system", messageType: "text", isRead: true,
                  content: `[Prospecção vizinhos] ${uNome} registrou este lead${refNome ? ` (vizinho de ${refNome})` : ""}.\n`
                    + (enviado ? `Mensagem oficial na fila do 1841 (modelo ${TEMPLATE}):\n${corpo}\n\n📎 Portfólio Honest 2026 (PDF) anexado: sai pelo 1841 assim que o lead responder (regra do WhatsApp oficial).`
                               : `Mensagem NÃO enviada: ${dr}.`),
                } as any);
              }
            }
          } catch (e: any) { r.chatErro = e?.message || String(e); }
          r.conversaId = conversaId;
          if (conversaId && (dr === "enfileirado" || String(dr).startsWith("recente:"))) {
            try { r.portfolio = await agendarPortfolio(conversaId, tel, u.email || ""); } catch {}
          }

          // Registro para o SDR semanal nao repetir o contato
          if (p.placeId) {
            try {
              await db.execute(sql`INSERT INTO ia_sdr_contatos (place_id, nome, categoria, telefone, endereco, latitude, longitude, seller_id, lead_id, semana, status, dispatch_result)
                VALUES (${p.placeId}, ${nome}, ${p.categoria || ""}, ${tel}, ${p.endereco || ""}, ${lat}, ${lng}, ${u.id}, ${leadId}, ${"vizinhos"}, ${dr === "enfileirado" ? "enfileirado" : "lead"}, ${String(dr).slice(0, 60)})
                ON CONFLICT (place_id) DO NOTHING`);
            } catch {}
          }

          const MOTIVOS: Record<string, string> = {
            enfileirado: "Mensagem na fila do 1841", duplicado: "Já recebeu esta mensagem antes", optout: "Pediu para não receber mensagens",
            desligado: "Envio oficial (SDR) desligado no painel", invalido: "Celular inválido", sem_notificacao: "Número bloqueado para notificações", fornecedor: "É fornecedor",
          };
          r.status = dr === "enfileirado" ? "enviado" : "nao_enviado";
          r.msg = dr.startsWith("recente:") ? `Já recebeu este modelo em ${dr.slice(8)} (últimos 30 dias)` : (MOTIVOS[dr] || dr);
          resultados.push(r);
        } catch (e: any) {
          r.status = "erro"; r.msg = e?.message || String(e); resultados.push(r);
        }
      }
      console.log(`[PROSPECTAR-VIZINHOS] ${u.email} ref=${refNome} pontos=${pontos.length} enviados=${resultados.filter((x) => x.status === "enviado").length}`);
      res.json({ ok: true, etiqueta: etq?.nome || null, resultados });
    } catch (e: any) {
      console.error("[PROSPECTAR-VIZINHOS] erro:", e);
      res.status(500).json({ ok: false, message: e?.message || String(e) });
    }
  });
}
