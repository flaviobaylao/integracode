// INTEGRA CHAT — GESTAO (dez/2026, pedido do Flavio): resumos graficos dos atendimentos por
// periodo, dia, hora, canal, atendente e cliente, e o detalhe de tudo que aconteceu num dia.
//
// GET /api/integra-chat/gestao?de=YYYY-MM-DD&ate=YYYY-MM-DD&canal=1841|7169|2630
//   (admin/administrativo). Datas no horario de Brasilia; chat_messages.created_at e UTC.
// GET /api/integra-chat/gestao/dia?dia=YYYY-MM-DD&canal=  -> conversas do dia, uma por linha.
//
// Reguas (as mesmas da tela, para nao haver duas verdades):
// - Quem escreveu: cliente = sender_type 'customer'; IA = sender_id 'agent:*' (IA de atendimento,
//   repescagem, sdr...); humano = sender_type 'agent' (Integra Chat, Umbler, celular:7169/2630);
//   aviso = o resto do 'system' (avisos internos, confirmacoes de pedido, disparos).
// - Turno de atendimento = mensagem do cliente que vem depois de uma nossa (ou a primeira). A
//   resposta do turno e a 1a mensagem da IA ou de humano em ate 24 h. Sem isso: sem resposta.
// - Pedido da IA = sales_cards.seller_id 'chatgpt-ai'. Pedido "do chat" = pedido de um cliente que
//   escreveu no chat nas 24 h antes do pedido (casando por cliente ou por telefone, DDD + 8).
// - Grupos (@g.us) ficam fora.
import type { Express, Request, Response } from "express";
import { db, pool } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser, requireRole } from "./authMiddleware";

const PAPEIS = ["admin", "administrative"];
const TZ = "America/Sao_Paulo";

const hojeBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const okData = (s: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
function addDias(d: string, n: number) { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

let _indice = false;
async function garantirIndice() {
  if (_indice) return;
  _indice = true;
  // Varredura por periodo (a tela olha dias inteiros de todas as conversas).
  db.execute(sql.raw(`CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_messages_created ON chat_messages (created_at)`))
    .catch((e: any) => console.error("[CHAT-GESTAO] indice", e?.message || e));
}

// Assinatura do celular/Umbler ("*Letícia Nunes:*") vira o nome do atendente cadastrado com o
// mesmo primeiro nome ("Leticia N"), para a mesma pessoa nao aparecer em duas linhas.
const SEM_ACENTO = (x: string) => `translate(lower(split_part(${x}, ' ', 1)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`;
const canon = (x: string) => `coalesce((SELECT a2.name FROM chat_agents a2 WHERE a2.is_active = true AND ${SEM_ACENTO("a2.name")} = ${SEM_ACENTO(x)} ORDER BY a2.created_at LIMIT 1), ${x})`;

const SEP = "/*__SEP__*/";
// Base: mensagens do periodo, ja classificadas. de/ate/canal JA VALIDADOS (so digitos e datas).
function base(de: string, ate: string, canal: string) {
  const fimExcl = addDias(ate, 1);
  const filtroCanal = canal ? `AND regexp_replace(coalesce(c.channel_phone,''),'[^0-9]','','g') LIKE '%${canal}'` : "";
  return `
  lim AS (SELECT (DATE '${de}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC' AS lo,
                 (DATE '${fimExcl}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC' AS hi),
  m AS (
    SELECT m.id, m.conversation_id AS cid, m.sender_type::text AS st, m.sender_id AS sid,
           m.message_type::text AS mt, coalesce(m.ack, 0) AS ack, m.created_at AS t,
           (m.created_at AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}' AS tl,
           right(regexp_replace(coalesce(c.channel_phone,''),'[^0-9]','','g'), 4) AS canal,
           CASE WHEN m.sender_type::text = 'customer' THEN 'cliente'
                WHEN m.sender_id LIKE 'agent:%' THEN 'ia'
                WHEN m.sender_type::text = 'agent' THEN 'humano'
                ELSE 'aviso' END AS quem,
           CASE WHEN m.sender_type::text = 'agent' THEN substring(m.content from '^\\*([^*]{2,40}):\\*') END AS assin
    FROM chat_messages m
    JOIN chat_conversations c ON c.id = m.conversation_id, lim
    WHERE m.created_at >= lim.lo AND m.created_at < lim.hi
      AND coalesce(c.customer_phone,'') NOT LIKE '%@g.us' ${filtroCanal}),
  ${SEP}turnos AS (
    SELECT x.cid, x.t, x.tl, x.canal FROM (
      SELECT cid, t, tl, canal, quem, lag(quem) OVER (PARTITION BY cid ORDER BY t) AS ant
      FROM m WHERE quem <> 'aviso') x
    WHERE x.quem = 'cliente' AND (x.ant IS NULL OR x.ant <> 'cliente')),
  resp AS (
    SELECT tu.cid, tu.t, tu.tl, tu.canal, r.quem, r.sid, r.t AS rt,
           EXTRACT(EPOCH FROM (r.t - tu.t))::int AS seg
    FROM turnos tu
    LEFT JOIN LATERAL (
      SELECT CASE WHEN mm.sender_id LIKE 'agent:%' THEN 'ia' ELSE 'humano' END AS quem, mm.sender_id AS sid, mm.created_at AS t
      FROM chat_messages mm
      WHERE mm.conversation_id = tu.cid AND mm.created_at > tu.t AND mm.created_at < tu.t + interval '24 hours'
        AND (mm.sender_type::text = 'agent' OR mm.sender_id LIKE 'agent:%')
      ORDER BY mm.created_at LIMIT 1) r ON true)`;
}

async function q(texto: string): Promise<any[]> {
  const r: any = await db.execute(sql.raw(texto));
  return r.rows || [];
}

// DESEMPENHO (teste de 14/12: 30 dias levava 15-20 s e travava com outras telas abertas).
// Antes, cada um dos ~12 graficos recalculava a base inteira (mensagens + quem respondeu) em
// paralelo, ocupando ate 12 das 10 conexoes do pool. Agora: UMA conexao, a base e gravada uma
// vez em tabelas temporarias (m, turnos, resp) e os graficos so leem dela. Mais um cache curto.
async function comBase<T>(de: string, ate: string, canal: string, fn: (q: (t: string) => Promise<any[]>, W: string) => Promise<T>): Promise<T> {
  const cli = await pool.connect();
  const qc = async (t: string) => { const r: any = await cli.query(t); return r.rows || []; };
  const [partM, partTR] = base(de, ate, canal).split(SEP);
  const limpar = "DROP TABLE IF EXISTS pg_temp.resp, pg_temp.turnos, pg_temp.m, pg_temp.m_at, pg_temp.m0";
  const t0 = Date.now();
  try {
    await cli.query(limpar);
    await cli.query(`CREATE TEMP TABLE m0 AS WITH ${partM.trim().replace(/,$/, "")} SELECT * FROM m`);
    // Nome do atendente: resolvido UMA vez por (remetente, assinatura), nao por mensagem.
    await cli.query(`CREATE TEMP TABLE m_at AS SELECT sid, assin,
        CASE WHEN sid LIKE 'celular:%' THEN coalesce(${canon("assin")}, 'Celular ' || substring(sid from 9))
             ELSE coalesce((SELECT a.name FROM chat_agents a WHERE a.id = x.sid OR a.user_id = x.sid ORDER BY a.is_active DESC LIMIT 1),
                           (SELECT nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') FROM users u WHERE u.id = x.sid LIMIT 1),
                           ${canon("assin")}, 'Atendente') END AS atendente
      FROM (SELECT DISTINCT sid, assin FROM m0 WHERE st = 'agent') x`);
    await cli.query(`CREATE TEMP TABLE m AS SELECT m0.*, a.atendente FROM m0 LEFT JOIN m_at a ON m0.st = 'agent' AND a.sid = m0.sid AND a.assin IS NOT DISTINCT FROM m0.assin`);
    await cli.query(`CREATE INDEX ON pg_temp.m (cid, t)`);
    await cli.query(`ANALYZE pg_temp.m`);
    const [partT, partR] = partTR.split(/,\s*resp AS \(/);
    await cli.query(`CREATE TEMP TABLE turnos AS WITH ${partT} SELECT * FROM turnos`);
    await cli.query(`CREATE TEMP TABLE resp AS WITH resp AS (${partR} SELECT * FROM resp`);
    const tBase = Date.now() - t0;
    const out = await fn(qc, "WITH _g AS (SELECT 1)");
    console.log(`[CHAT-GESTAO] ${de}..${ate} canal=${canal || "todos"} base ${tBase} ms, graficos ${Date.now() - t0 - tBase} ms`);
    return out;
  } finally {
    await cli.query(limpar).catch(() => {});
    cli.release();
  }
}

const CACHE = new Map<string, { em: number; ttl: number; p: Promise<any> }>();
function emCache<T>(chave: string, ttlMs: number, fazer: () => Promise<T>): Promise<T> {
  const agora = Date.now();
  CACHE.forEach((v, k) => { if (agora - v.em > v.ttl) CACHE.delete(k); });
  const c = CACHE.get(chave);
  if (c) return c.p;
  const p = fazer();
  CACHE.set(chave, { em: agora, ttl: ttlMs, p });
  p.catch(() => CACHE.delete(chave));
  return p;
}
// Periodo que ja acabou quase nao muda: 15 min. Periodo com hoje: 1 min.
const ttlDe = (ate: string) => (ate < hojeBR() ? 15 * 60 * 1000 : 60 * 1000);

function lerFiltros(req: Request) {
  const hoje = hojeBR();
  let de = okData(req.query.de) ? String(req.query.de) : addDias(hoje, -29);
  let ate = okData(req.query.ate) ? String(req.query.ate) : hoje;
  if (de > ate) [de, ate] = [ate, de];
  // No maximo 120 dias por consulta.
  if (addDias(de, 120) < ate) de = addDias(ate, -120);
  const canal = String(req.query.canal || "").replace(/\D/g, "").slice(-4);
  const agrupar = (["semana", "mes"].includes(String(req.query.agrupar)) ? String(req.query.agrupar) : "dia") as Agrupar;
  return { de, ate, canal, agrupar };
}

// Agrupamento do eixo do tempo (dia, semana comecando na segunda, mes). O mesmo no SQL e no JS.
type Agrupar = "dia" | "semana" | "mes";
const BUCKET = (ag: Agrupar, expr: string) =>
  ag === "semana" ? `date_trunc('week', ${expr})::date::text` : ag === "mes" ? `date_trunc('month', ${expr})::date::text` : `(${expr})::date::text`;
function bucketJS(ag: Agrupar, dia: string): string {
  if (ag === "mes") return dia.slice(0, 8) + "01";
  if (ag === "semana") { const x = new Date(dia + "T12:00:00Z"); const dow = (x.getUTCDay() + 6) % 7; return addDias(dia, -dow); }
  return dia;
}

// Pedidos do periodo: da IA e "do chat" (cliente escreveu nas 24 h antes).
function pedidosSql(de: string, ate: string, canal: string) {
  const fimExcl = addDias(ate, 1);
  const filtroCanal = canal ? `AND regexp_replace(coalesce(c.channel_phone,''),'[^0-9]','','g') LIKE '%${canal}'` : "";
  return `
  WITH lim AS (SELECT (DATE '${de}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC' AS lo,
                      (DATE '${fimExcl}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC' AS hi),
  p AS (
    SELECT sc.id, sc.customer_id, sc.seller_id, coalesce(sc.sale_value, 0)::numeric AS valor, sc.created_at AS t,
           ((sc.created_at AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')::date AS dia,
           right(regexp_replace(coalesce(cu.phone,''),'[^0-9]','','g'), 8) AS f8,
           coalesce(nullif(trim(cu.fantasy_name),''), cu.name, sc.customer_id) AS cliente
    FROM sales_cards sc LEFT JOIN customers cu ON cu.id = sc.customer_id, lim
    WHERE sc.created_at >= lim.lo AND sc.created_at < lim.hi
      AND coalesce(sc.operation_type, 'venda') = 'venda'
      AND sc.status NOT IN ('cancelled'))
  SELECT p.id, p.dia::text AS dia, p.valor, p.seller_id, p.cliente,
         (p.seller_id = 'chatgpt-ai') AS da_ia,
         x.cid, x.canal,
         coalesce((SELECT nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') FROM users u WHERE u.id = p.seller_id), CASE WHEN p.seller_id = 'chatgpt-ai' THEN 'IA' ELSE p.seller_id END) AS vendedor
  FROM p
  LEFT JOIN LATERAL (
    SELECT c.id AS cid, right(regexp_replace(coalesce(c.channel_phone,''),'[^0-9]','','g'), 4) AS canal
    FROM chat_conversations c
    WHERE (c.customer_id = p.customer_id OR (length(p.f8) = 8 AND right(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), 8) = p.f8))
      AND coalesce(c.customer_phone,'') NOT LIKE '%@g.us' ${filtroCanal}
      AND EXISTS (SELECT 1 FROM chat_messages mm WHERE mm.conversation_id = c.id AND mm.sender_type::text = 'customer'
                    AND mm.created_at <= p.t AND mm.created_at > p.t - interval '24 hours')
    LIMIT 1) x ON true
  WHERE x.cid IS NOT NULL OR (p.seller_id = 'chatgpt-ai' AND '${canal}' = '')`;
}

export function registerIntegraChatGestao(app: Express) {
  garantirIndice();

  app.get("/api/integra-chat/gestao", authenticateUser, requireRole(PAPEIS), async (req: Request, res: Response) => {
    const { de, ate, canal, agrupar } = lerFiltros(req);
    const B = (expr: string) => BUCKET(agrupar, expr);
    try {
      const dados = await emCache(`g|${de}|${ate}|${canal}|${agrupar}`, ttlDe(ate), () => comBase(de, ate, canal, async (q, W) => {
      const [porDia, turnosDia, porHora, porCanal, porAtendente, respAtendente, porCliente, tipos, pedidos, eventos, portas, novas] = await Promise.all([
        q(`${W} SELECT ${B("tl")} AS dia,
              count(DISTINCT cid) AS conversas,
              count(DISTINCT cid) FILTER (WHERE quem = 'cliente') AS conversas_cliente,
              count(*) FILTER (WHERE quem = 'cliente') AS recebidas,
              count(*) FILTER (WHERE quem = 'ia') AS ia,
              count(*) FILTER (WHERE quem = 'humano') AS humano,
              count(*) FILTER (WHERE quem = 'aviso') AS avisos,
              count(*) FILTER (WHERE quem IN ('ia','humano') AND ack >= 3) AS lidas,
              count(*) FILTER (WHERE quem IN ('ia','humano') AND ack >= 1) AS rastreadas
            FROM m GROUP BY 1 ORDER BY 1`),
        q(`${W} SELECT ${B("tl")} AS dia, count(*) AS turnos,
              count(*) FILTER (WHERE quem = 'ia') AS resp_ia,
              count(*) FILTER (WHERE quem = 'humano') AS resp_humano,
              count(*) FILTER (WHERE quem IS NULL AND t < now() AT TIME ZONE 'UTC' - interval '30 minutes') AS sem_resposta,
              count(*) FILTER (WHERE quem IS NULL AND t >= now() AT TIME ZONE 'UTC' - interval '30 minutes') AS aguardando,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'ia') AS med_ia,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'humano') AS med_humano,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'humano') AS p90_humano
            FROM resp GROUP BY 1 ORDER BY 1`),
        q(`${W} SELECT extract(isodow FROM tl)::int AS dow, extract(hour FROM tl)::int AS hora, count(*) AS n
            FROM m WHERE quem = 'cliente' GROUP BY 1, 2`),
        q(`${W}, rc AS (SELECT canal, count(*) AS turnos, count(*) FILTER (WHERE quem IS NULL) AS sem_resposta,
                 count(*) FILTER (WHERE quem = 'ia') AS resp_ia, count(*) FILTER (WHERE quem = 'humano') AS resp_humano
                 FROM resp GROUP BY 1)
            SELECT coalesce(nullif(m.canal,''),'?') AS canal, count(DISTINCT m.cid) AS conversas,
              count(*) FILTER (WHERE m.quem = 'cliente') AS recebidas,
              count(*) FILTER (WHERE m.quem = 'ia') AS ia, count(*) FILTER (WHERE m.quem = 'humano') AS humano,
              count(*) FILTER (WHERE m.quem = 'aviso') AS avisos,
              max(rc.turnos) AS turnos, max(rc.sem_resposta) AS sem_resposta, max(rc.resp_ia) AS resp_ia, max(rc.resp_humano) AS resp_humano
            FROM m LEFT JOIN rc ON rc.canal = m.canal GROUP BY 1 ORDER BY 3 DESC`),
        q(`${W} SELECT atendente AS nome, count(*) AS mensagens, count(DISTINCT cid) AS conversas,
              count(DISTINCT tl::date) AS dias, min(tl)::text AS primeira, max(tl)::text AS ultima
            FROM m WHERE quem = 'humano' GROUP BY 1 ORDER BY 2 DESC`),
        q(`${W} SELECT coalesce(
                CASE WHEN r.sid LIKE 'celular:%' THEN coalesce(${canon("substring(mm.content from '^\\*([^*]{2,40}):\\*')")}, 'Celular ' || substring(r.sid from 9)) END,
                (SELECT a.name FROM chat_agents a WHERE a.id = r.sid OR a.user_id = r.sid ORDER BY a.is_active DESC LIMIT 1),
                (SELECT nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), '') FROM users u WHERE u.id = r.sid LIMIT 1),
                ${canon("substring(mm.content from '^\\*([^*]{2,40}):\\*')")}, 'Atendente') AS nome,
              count(*) AS turnos, percentile_cont(0.5) WITHIN GROUP (ORDER BY r.seg) AS med_seg
            FROM resp r LEFT JOIN chat_messages mm ON mm.conversation_id = r.cid AND mm.created_at = r.rt AND mm.sender_id = r.sid
            WHERE r.quem = 'humano' GROUP BY 1`),
        q(`${W}, porc AS (
              SELECT cid, max(canal) AS canal, count(*) FILTER (WHERE quem = 'cliente') AS recebidas,
                count(*) FILTER (WHERE quem = 'ia') AS ia, count(*) FILTER (WHERE quem = 'humano') AS humano,
                count(DISTINCT tl::date) FILTER (WHERE quem = 'cliente') AS dias, max(tl) FILTER (WHERE quem = 'cliente') AS ultima
              FROM m GROUP BY cid HAVING count(*) FILTER (WHERE quem = 'cliente') > 0
              ORDER BY 3 DESC LIMIT 100),
            rr AS (SELECT cid, count(*) FILTER (WHERE quem IS NULL) AS sem_resposta, count(*) AS turnos FROM resp GROUP BY cid)
            SELECT porc.*, porc.ultima::text AS ultima, c.customer_phone AS telefone,
              coalesce((SELECT coalesce(nullif(trim(cu.fantasy_name),''), cu.name) FROM customers cu WHERE cu.id = c.customer_id), c.customer_name, c.customer_phone) AS nome,
              (SELECT p.contact_name FROM phonebook_contacts p WHERE right(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'), 8) = right(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), 8) AND coalesce(trim(p.contact_name),'') <> '' LIMIT 1) AS contato,
              (SELECT a.name FROM chat_agents a WHERE a.id = c.assigned_agent_id) AS responsavel,
              rr.turnos, rr.sem_resposta
            FROM porc JOIN chat_conversations c ON c.id = porc.cid LEFT JOIN rr ON rr.cid = porc.cid
            ORDER BY porc.recebidas DESC`),
        q(`${W} SELECT mt AS tipo, count(*) AS n FROM m WHERE quem = 'cliente' GROUP BY 1 ORDER BY 2 DESC`),
        q(pedidosSql(de, ate, canal)),
        q(`WITH lim AS (SELECT (DATE '${de}'::timestamp AT TIME ZONE '${TZ}') AS lo, (DATE '${addDias(ate, 1)}'::timestamp AT TIME ZONE '${TZ}') AS hi)
            SELECT 'historico' AS fonte, coalesce(h.reason, 'sem motivo') AS tipo, ${B(`((h.created_at AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')`)} AS dia, count(*) AS n
              FROM chat_assignment_history h, lim WHERE (h.created_at AT TIME ZONE 'UTC') >= lim.lo AND (h.created_at AT TIME ZONE 'UTC') < lim.hi GROUP BY 1, 2, 3
            UNION ALL
            SELECT 'estado', CASE WHEN e.finalizada_por LIKE 'auto-inativ%' THEN 'finalizada_auto'
                                  WHEN e.finalizada_por IN ('sincronia','carga-inicial') THEN 'finalizada_outra'
                                  ELSE 'finalizada_manual' END,
                   ${B(`(e.finalizada_em AT TIME ZONE '${TZ}')`)}, count(*)
              FROM integra_chat_estado e, lim WHERE e.finalizada_em >= lim.lo AND e.finalizada_em < lim.hi GROUP BY 1, 2, 3`).catch(() => []),
        q(`SELECT porta, count(*) AS n FROM ia_trilha
            WHERE criado_at >= (DATE '${de}'::timestamp AT TIME ZONE '${TZ}') AND criado_at < (DATE '${addDias(ate, 1)}'::timestamp AT TIME ZONE '${TZ}')
            GROUP BY 1 ORDER BY 2 DESC`).catch(() => []),
        q(`SELECT ${B(`((c.created_at AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')`)} AS dia, count(*) AS n
            FROM chat_conversations c
            WHERE c.created_at >= (DATE '${de}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC'
              AND c.created_at < (DATE '${addDias(ate, 1)}'::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC'
              AND coalesce(c.customer_phone,'') NOT LIKE '%@g.us'
              ${canal ? `AND regexp_replace(coalesce(c.channel_phone,''),'[^0-9]','','g') LIKE '%${canal}'` : ""}
            GROUP BY 1`),
      ]);

      // Junta tudo por dia (todos os dias do periodo, inclusive os zerados).
      const num = (v: any) => Number(v || 0);
      const dias: any[] = [];
      for (let d = de; d <= ate; d = addDias(d, 1)) { const b = bucketJS(agrupar, d); if (!dias.length || dias[dias.length - 1].dia !== b) dias.push({ dia: b }); }
      const porD: Record<string, any> = Object.fromEntries(dias.map(x => [x.dia, x]));
      for (const r of porDia) Object.assign(porD[r.dia] || {}, { conversas: num(r.conversas), conversasCliente: num(r.conversas_cliente), recebidas: num(r.recebidas), ia: num(r.ia), humano: num(r.humano), avisos: num(r.avisos), lidas: num(r.lidas), rastreadas: num(r.rastreadas) });
      for (const r of turnosDia) Object.assign(porD[r.dia] || {}, { turnos: num(r.turnos), respIa: num(r.resp_ia), respHumano: num(r.resp_humano), semResposta: num(r.sem_resposta), aguardando: num(r.aguardando), medIaSeg: r.med_ia == null ? null : Math.round(r.med_ia), medHumanoSeg: r.med_humano == null ? null : Math.round(r.med_humano), p90HumanoSeg: r.p90_humano == null ? null : Math.round(r.p90_humano) });
      for (const r of novas) if (porD[r.dia]) porD[r.dia].novas = num(r.n);
      const pedIa = pedidos.filter((p: any) => p.da_ia);
      const pedChat = pedidos.filter((p: any) => !p.da_ia && p.cid);
      for (const p of pedidos) {
        const d = porD[bucketJS(agrupar, String(p.dia))]; if (!d) continue;
        if (p.da_ia) { d.pedidosIa = (d.pedidosIa || 0) + 1; d.valorIa = (d.valorIa || 0) + num(p.valor); }
        else { d.pedidosChat = (d.pedidosChat || 0) + 1; d.valorChat = (d.valorChat || 0) + num(p.valor); }
      }
      // Eventos por dia e total.
      const evTot: Record<string, number> = {};
      for (const e of eventos as any[]) {
        const chave = e.fonte === "historico" ? "hist:" + e.tipo : e.tipo;
        evTot[chave] = (evTot[chave] || 0) + num(e.n);
        const d = porD[e.dia];
        if (d && e.fonte === "estado") d[e.tipo] = (d[e.tipo] || 0) + num(e.n);
        if (d && e.fonte === "historico" && /captura/.test(e.tipo)) d.capturas = (d.capturas || 0) + num(e.n);
        if (d && e.fonte === "historico" && /devolvida_ia/.test(e.tipo)) d.devolvidasIa = (d.devolvidasIa || 0) + num(e.n);
      }

      const soma = (k: string) => dias.reduce((s, d) => s + num(d[k]), 0);
      const turnosTot = soma("turnos");
      // Medianas do periodo: recalculadas sobre todos os turnos (nao media das medianas).
      const med: any = (await q(`${W} SELECT
          percentile_cont(0.5) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'ia') AS med_ia,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'humano') AS med_humano,
          percentile_cont(0.9) WITHIN GROUP (ORDER BY seg) FILTER (WHERE quem = 'humano') AS p90_humano,
          count(DISTINCT cid) AS conversas_atendidas
        FROM resp`))[0] || {};
      const clientesUnicos: any = (await q(`${W} SELECT count(DISTINCT cid) AS n FROM m WHERE quem = 'cliente'`))[0] || {};

      const respMap: Record<string, any> = Object.fromEntries(respAtendente.map((r: any) => [r.nome, r]));
      const vendasPorVendedor: Record<string, { n: number; v: number }> = {};
      for (const p of pedChat) { const k = String(p.vendedor || "?"); vendasPorVendedor[k] = vendasPorVendedor[k] || { n: 0, v: 0 }; vendasPorVendedor[k].n++; vendasPorVendedor[k].v += num(p.valor); }

      return ({
        filtros: { de, ate, canal: canal || null, agrupar },
        resumo: {
          clientesQueEscreveram: num(clientesUnicos.n),
          conversasNovas: soma("novas"),
          recebidas: soma("recebidas"), enviadasIa: soma("ia"), enviadasHumano: soma("humano"), avisos: soma("avisos"),
          turnos: turnosTot, respIa: soma("respIa"), respHumano: soma("respHumano"), semResposta: soma("semResposta"), aguardando: soma("aguardando"),
          medIaSeg: med.med_ia == null ? null : Math.round(med.med_ia),
          medHumanoSeg: med.med_humano == null ? null : Math.round(med.med_humano),
          p90HumanoSeg: med.p90_humano == null ? null : Math.round(med.p90_humano),
          taxaLeitura: soma("rastreadas") ? soma("lidas") / soma("rastreadas") : null,
          pedidosIa: pedIa.length, valorIa: pedIa.reduce((s: number, p: any) => s + num(p.valor), 0),
          pedidosChat: pedChat.length, valorChat: pedChat.reduce((s: number, p: any) => s + num(p.valor), 0),
          capturas: soma("capturas"), devolvidasIa: soma("devolvidasIa"),
          finalizadasManual: soma("finalizada_manual"), finalizadasAuto: soma("finalizada_auto"),
        },
        dias,
        heatmap: porHora.map((r: any) => ({ dow: num(r.dow), hora: num(r.hora), n: num(r.n) })),
        canais: porCanal.map((r: any) => ({ canal: r.canal, conversas: num(r.conversas), recebidas: num(r.recebidas), ia: num(r.ia), humano: num(r.humano), avisos: num(r.avisos), turnos: num(r.turnos), semResposta: num(r.sem_resposta), respIa: num(r.resp_ia), respHumano: num(r.resp_humano) })),
        atendentes: porAtendente.map((r: any) => ({
          nome: r.nome, mensagens: num(r.mensagens), conversas: num(r.conversas), dias: num(r.dias),
          turnosRespondidos: num(respMap[r.nome]?.turnos), medSeg: respMap[r.nome]?.med_seg == null ? null : Math.round(respMap[r.nome].med_seg),
          pedidos: vendasPorVendedor[r.nome]?.n || 0, valor: vendasPorVendedor[r.nome]?.v || 0,
        })),
        clientes: porCliente.map((r: any) => ({ cid: r.cid, nome: r.nome, contato: r.contato, telefone: r.telefone, canal: r.canal, recebidas: num(r.recebidas), ia: num(r.ia), humano: num(r.humano), dias: num(r.dias), ultima: r.ultima, responsavel: r.responsavel, turnos: num(r.turnos), semResposta: num(r.sem_resposta) })),
        tiposRecebidos: tipos.map((r: any) => ({ tipo: r.tipo, n: num(r.n) })),
        pedidos: pedidos.map((p: any) => ({ id: p.id, dia: p.dia, valor: num(p.valor), cliente: p.cliente, vendedor: p.vendedor, daIa: !!p.da_ia, cid: p.cid, canal: p.canal })),
        vendasPorVendedor: Object.entries(vendasPorVendedor).map(([nome, x]) => ({ nome, pedidos: x.n, valor: x.v })).sort((a, b) => b.valor - a.valor),
        eventos: evTot,
        portasIa: portas.map((r: any) => ({ porta: r.porta, n: num(r.n) })),
      });
      }));
      res.json(dados);
    } catch (e: any) {
      console.error("[CHAT-GESTAO]", e?.message || e);
      res.status(500).json({ error: e?.message || "falhou" });
    }
  });

  // Tudo que aconteceu num dia: uma linha por conversa.
  app.get("/api/integra-chat/gestao/dia", authenticateUser, requireRole(PAPEIS), async (req: Request, res: Response) => {
    const dia = okData(req.query.dia) ? String(req.query.dia) : hojeBR();
    const canal = String(req.query.canal || "").replace(/\D/g, "").slice(-4);
    try {
      const dados = await emCache(`d|${dia}|${canal}`, ttlDe(dia), () => comBase(dia, dia, canal, async (q, W) => {
      const linhas = await q(`${W},
        pc AS (SELECT cid, max(canal) AS canal,
            min(tl) AS primeira, max(tl) AS ultima,
            count(*) FILTER (WHERE quem = 'cliente') AS recebidas,
            count(*) FILTER (WHERE quem = 'ia') AS ia, count(*) FILTER (WHERE quem = 'humano') AS humano,
            count(*) FILTER (WHERE quem = 'aviso') AS avisos,
            string_agg(DISTINCT atendente, ', ') FILTER (WHERE quem = 'humano') AS atendentes,
            (array_agg(mt ORDER BY t) FILTER (WHERE quem = 'cliente'))[1] AS primeiro_tipo
          FROM m GROUP BY cid),
        pr AS (SELECT cid, count(*) AS turnos, count(*) FILTER (WHERE quem IS NULL) AS sem_resposta,
            (array_agg(quem ORDER BY t))[1] AS primeiro_quem, (array_agg(seg ORDER BY t))[1] AS primeiro_seg,
            max(seg) AS max_seg
          FROM resp GROUP BY cid)
        SELECT pc.cid, pc.canal, pc.primeira::text AS primeira, pc.ultima::text AS ultima, pc.recebidas, pc.ia, pc.humano, pc.avisos, pc.atendentes,
          pr.turnos, pr.sem_resposta, pr.primeiro_quem, pr.primeiro_seg, pr.max_seg,
          c.customer_phone AS telefone, c.customer_id,
          coalesce((SELECT coalesce(nullif(trim(cu.fantasy_name),''), cu.name) FROM customers cu WHERE cu.id = c.customer_id), c.customer_name, c.customer_phone) AS nome,
          (SELECT p.contact_name FROM phonebook_contacts p WHERE right(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'), 8) = right(regexp_replace(coalesce(c.customer_phone,''),'[^0-9]','','g'), 8) AND coalesce(trim(p.contact_name),'') <> '' LIMIT 1) AS contato,
          (SELECT a.name FROM chat_agents a WHERE a.id = c.assigned_agent_id) AS responsavel,
          (SELECT e.finalizada_por FROM integra_chat_estado e WHERE e.conversation_id = c.id AND e.finalizada_em >= (pc.ultima AT TIME ZONE '${TZ}')) AS finalizada_por,
          (SELECT string_agg(h.reason, ', ') FROM chat_assignment_history h WHERE h.conversation_id = c.id
             AND ((h.created_at AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')::date = DATE '${dia}') AS eventos
        FROM pc JOIN chat_conversations c ON c.id = pc.cid LEFT JOIN pr ON pr.cid = pc.cid
        ORDER BY pc.ultima DESC`);
      const ped = await q(pedidosSql(dia, dia, canal));
      const pedPorConv: Record<string, { n: number; v: number; ia: boolean }> = {};
      for (const p of ped) if (p.cid) { const k = String(p.cid); pedPorConv[k] = pedPorConv[k] || { n: 0, v: 0, ia: false }; pedPorConv[k].n++; pedPorConv[k].v += Number(p.valor || 0); if (p.da_ia) pedPorConv[k].ia = true; }
      const num = (v: any) => Number(v || 0);
      return ({
        dia, canal: canal || null,
        conversas: linhas.map((r: any) => {
          const fp = String(r.finalizada_por || "");
          return {
            cid: r.cid, nome: r.nome, contato: r.contato, telefone: r.telefone, canal: r.canal,
            primeira: r.primeira, ultima: r.ultima,
            recebidas: num(r.recebidas), ia: num(r.ia), humano: num(r.humano), avisos: num(r.avisos),
            atendentes: r.atendentes || null, responsavel: r.responsavel || null,
            turnos: num(r.turnos), semResposta: num(r.sem_resposta),
            primeiraResposta: r.primeiro_quem || null, primeiraRespostaSeg: r.primeiro_seg == null ? null : num(r.primeiro_seg), maiorEsperaSeg: r.max_seg == null ? null : num(r.max_seg),
            finalizada: fp ? (fp.startsWith("auto-inativ") ? "automática" : fp === "sincronia" || fp === "carga-inicial" ? "sim" : "manual") : null,
            eventos: r.eventos || null,
            pedidos: pedPorConv[r.cid]?.n || 0, valorPedidos: pedPorConv[r.cid]?.v || 0, pedidoIa: !!pedPorConv[r.cid]?.ia,
          };
        }),
      });
      }));
      res.json(dados);
    } catch (e: any) {
      console.error("[CHAT-GESTAO] dia", e?.message || e);
      res.status(500).json({ error: e?.message || "falhou" });
    }
  });
}
