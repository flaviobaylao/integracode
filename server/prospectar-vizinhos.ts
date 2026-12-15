// =============================================================================
//  INTEGRA 2.0 — Prospectar vizinhos pela Consulta Local (dez/2026)
//  Pedido do Flavio (15/12/2026): na Consulta Local, escolher um cliente de
//  referencia (ex.: DOLCCI T3), selecionar os pontos novos/leads no raio e:
//    1) registrar os leads no nome de quem usou o botao (por enquanto so a Cinthia);
//    2) abrir a conversa no Chat com a etiqueta "Cinthia" (pedido do Flavio, 15/12);
//    3) mandar a 1a mensagem pelo canal oficial 1841 com o modelo aprovado
//       `sdr_amostra` (MARKETING). Quem responder cai no atendente de IA do 1841,
//       que manda o portfolio de revenda (card da geladeira + tabela de revenda).
//
//  Acesso: system_settings.prospectar_vizinhos_emails (CSV; padrao = Cinthia).
//  Etiqueta: system_settings.prospectar_vizinhos_etiqueta (padrao "Cinthia").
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

// Etiqueta com o nome configurado (ex.: "Cinthia"); cria se ainda nao existir, no nome do dono.
async function etiquetaId(): Promise<{ id: string; nome: string } | null> {
  const nome = await getSetting("prospectar_vizinhos_etiqueta", "Cinthia");
  const alvo = norm(nome);
  try {
    const todas = rowsOf(await db.execute(sql`SELECT id, name FROM chat_labels ORDER BY created_at ASC`));
    const achou = todas.find((l: any) => norm(l.name) === alvo) || todas.find((l: any) => norm(l.name).startsWith(alvo + " "));
    if (achou) return { id: String(achou.id), nome: String(achou.name) };
    const dono = rowsOf(await db.execute(sql`SELECT id, first_name, last_name FROM users
      WHERE role::text = 'admin' AND lower(first_name) IN ('flavio', 'flávio') ORDER BY created_at ASC LIMIT 1`))[0];
    const ins = rowsOf(await db.execute(sql`INSERT INTO chat_labels (name, color, created_by, created_by_name)
      VALUES (${nome}, '#7C3AED', ${dono?.id || "sistema"}, ${dono ? [dono.first_name, dono.last_name].filter(Boolean).join(" ") : "Sistema"}) RETURNING id`));
    return ins[0]?.id ? { id: String(ins[0].id), nome } : null;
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

type Ponto = { placeId?: string; nome: string; categoria?: string; endereco?: string; lat: number; lng: number; leadId?: string | null; telefone?: string | null };

export function registerProspectarVizinhos(app: Express) {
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
      const etq = await etiquetaId();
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

          // 3) Conversa no Chat, pelo 1841, com a etiqueta configurada (Cinthia)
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
                    + (enviado ? `Mensagem oficial na fila do 1841 (modelo ${TEMPLATE}):\n${corpo}\n\nSe responder, a IA do 1841 manda o portfólio de revenda.`
                               : `Mensagem NÃO enviada: ${dr}.`),
                } as any);
              }
            }
          } catch (e: any) { r.chatErro = e?.message || String(e); }
          r.conversaId = conversaId;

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
