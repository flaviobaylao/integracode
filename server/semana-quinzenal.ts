// QUINZENAL ATENDIDO FORA DA SEMANA → TROCA A SEMANA DO MÊS (dez/2026, pedido do Flavio)
// "Todas as vezes que um cliente quinzenal for atendido fora da semana de rota — ex.: é da 1ª e
//  3ª semana e foi atendido na 2ª — a semana do mês dele muda automaticamente: passa a ser 2ª e 4ª."
// E o contrário: cliente "2ª e 4ª" atendido na 1ª ou 3ª semana passa a "1ª e 3ª".
//
// O que conta como ATENDIMENTO (mesmas fontes do "Último Atendimento" de Clientes Ativos):
//   • check-in presencial na Rota do Dia (route_checkpoints, não cancelado);
//   • atendimento virtual registrado (virtual_service_logs) — fora a IA da repescagem e a cobrança
//     de débito vencido;
//   • pedido implantado por uma pessoa (billing_pipeline fora da lixeira);
//   • card fechado como "não venda" (sales_cards.status = 'no_sale').
// FORA DA SEMANA = o dia do atendimento não estava na agenda do cliente (visita deslocada por
// feriado ou mandada pelo admin conta como "na agenda") e cai numa semana do mês que não é a dele.
// 5ª semana do mês não troca nada (não é de nenhum dos dois pares).
// Vale para atendimentos a partir de 14/12/2026 e só depois da última troca de semana do cadastro
// (manual ou automática). A troca vai para o histórico do cadastro e a agenda é refeita na hora;
// visitas que a agenda nova colocaria na MESMA semana do atendimento são canceladas (ele acabou
// de ser atendido). Varredura: 2 min depois de subir o servidor e a cada 15 min.
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { logCustomerChanges } from "./customerAudit";
import { semanaDoMesDaData } from "../shared/visitSchedule";
import { authenticateUser } from "./authMiddleware";

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows || []);
const ATIVACAO = "2026-12-14";
const SEMANAS: Record<string, number[]> = { impar: [1, 3], par: [2, 4] };
const ROTULO: Record<string, string> = { impar: "1ª e 3ª", par: "2ª e 4ª" };

// Pedido lançado por uma PESSOA: tem o e-mail de um usuário (inclusive "auto (fulano@...)", que é o
// pedido gerado pelo card do próprio vendedor). Fica de fora pedido de sistema/canal (hotsite, IA, robôs).
function pedidoDePessoa(createdBy: any): boolean {
  const m = String(createdBy || "").toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+/);
  if (!m) return false;
  const email = m[0];
  if (email.endsWith("@sistema.local")) return false;
  return !/(system|sistema|reconcile|sweep|chatgpt|hotsite|robo|bot|noreply|no-reply)/.test(email.split("@")[0]);
}

function dataLocal(dia: string): Date {
  const [y, m, d] = dia.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Segunda e sexta (YYYY-MM-DD) da semana do dia. */
function semanaSegSex(dia: string): { seg: string; sex: string } {
  const d = new Date(dia + "T12:00:00Z");
  const dow = d.getUTCDay();
  const seg = new Date(d); seg.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  const sex = new Date(seg); sex.setUTCDate(seg.getUTCDate() + 4);
  return { seg: seg.toISOString().slice(0, 10), sex: sex.toISOString().slice(0, 10) };
}

export async function varrerSemanaQuinzenal(): Promise<number> {
  const ev = rows(await db.execute(sql`
    WITH cli AS (
      SELECT id, semana_atendimento AS semana FROM customers
       WHERE is_active = true AND COALESCE(is_lead, false) = false
         AND lower(COALESCE(visit_periodicity::text, '')) LIKE 'quinz%'
         AND semana_atendimento IN ('impar', 'par')
    ), ev AS (
      SELECT v.customer_id, v.attendance_date AS ts, 'atendimento virtual' AS tipo, NULL::text AS por
        FROM virtual_service_logs v JOIN cli ON cli.id = v.customer_id
       WHERE v.entity_type = 'customer' AND v.attendance_date >= now() - interval '21 days'
         AND NOT (COALESCE(v.attendant_id, '') = 'ia' AND COALESCE(v.service_type, '') = 'repescagem_ia')
         AND COALESCE(v.service_type, '') <> 'debito_vencido'
      UNION ALL
      SELECT rc.customer_id, rc.checkpoint_time, 'check-in presencial', NULL::text
        FROM route_checkpoints rc JOIN cli ON cli.id = rc.customer_id
       WHERE rc.checkpoint_type = 'check_in' AND COALESCE(rc.validation_status, '') <> 'cancelled'
         AND rc.checkpoint_time >= now() - interval '21 days'
      UNION ALL
      SELECT bp.customer_id, bp.created_at, 'pedido', bp.created_by
        FROM billing_pipeline bp JOIN cli ON cli.id = bp.customer_id
       WHERE bp.stage::text <> 'lixeira' AND bp.created_at >= now() - interval '21 days'
      UNION ALL
      SELECT sc.customer_id, sc.completed_date, 'não venda', NULL::text
        FROM sales_cards sc JOIN cli ON cli.id = sc.customer_id
       WHERE sc.status = 'no_sale' AND sc.completed_date >= now() - interval '21 days'
    )
    SELECT ev.customer_id, cli.semana, ev.ts, ev.tipo, ev.por,
           ((ev.ts AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date::text AS dia
      FROM ev JOIN cli ON cli.id = ev.customer_id
     ORDER BY ev.customer_id, ev.ts`));
  if (!ev.length) return 0;

  const ids = Array.from(new Set(ev.map((e) => String(e.customer_id))));
  const idsCsv = ids.join(",");
  const agenda = new Map<string, Set<string>>();
  for (const a of rows(await db.execute(sql`
    SELECT customer_id, scheduled_date::date::text AS dia FROM visit_agenda
     WHERE customer_id = ANY(string_to_array(${idsCsv}, ','))
       AND scheduled_date >= now() - interval '28 days'
       AND COALESCE(visit_status, 'pending') <> 'cancelled'`))) {
    const k = String(a.customer_id);
    if (!agenda.has(k)) agenda.set(k, new Set());
    agenda.get(k)!.add(String(a.dia));
  }
  const ultimaTroca = new Map<string, number>();
  try {
    for (const h of rows(await db.execute(sql`
      SELECT customer_id, MAX(created_at) AS em FROM customer_change_history
       WHERE field = 'semanaAtendimento' AND customer_id = ANY(string_to_array(${idsCsv}, ','))
       GROUP BY customer_id`))) {
      const t = new Date(h.em).getTime();
      if (!isNaN(t)) ultimaTroca.set(String(h.customer_id), t);
    }
  } catch { /* tabela de histórico ainda não existe: sem trocas anteriores */ }

  const porCliente = new Map<string, any[]>();
  for (const e of ev) {
    const k = String(e.customer_id);
    if (!porCliente.has(k)) porCliente.set(k, []);
    porCliente.get(k)!.push(e);
  }

  let trocados = 0;
  for (const [id, lista] of Array.from(porCliente.entries())) {
    try {
      const original = String(lista[0].semana);
      let atual = original;
      let ultima = ultimaTroca.get(id) || 0;
      let gatilho: any = null;
      const naAgenda = agenda.get(id) || new Set<string>();
      for (const e of lista) {
        const dia = String(e.dia || "");
        if (!dia || dia < ATIVACAO) continue;
        const ts = new Date(e.ts).getTime();
        if (!isNaN(ts) && ts <= ultima) continue;
        if (e.tipo === "pedido" && !pedidoDePessoa(e.por)) continue;
        if (naAgenda.has(dia)) continue; // estava na agenda desse dia: não é "fora da semana"
        const dl = dataLocal(dia);
        const dow = dl.getDay();
        if (dow < 1 || dow > 5) continue;
        const n = semanaDoMesDaData(dl).n;
        if (n < 1 || n > 4) continue; // 5ª semana não troca
        if (SEMANAS[atual].includes(n)) continue; // atendido na própria semana
        atual = atual === "impar" ? "par" : "impar";
        ultima = isNaN(ts) ? Date.now() : ts;
        gatilho = { dia, n, tipo: e.tipo };
      }
      if (atual === original || !gatilho) continue;

      await db.execute(sql`UPDATE customers SET semana_atendimento = ${atual}, updated_at = now() WHERE id = ${id} AND semana_atendimento = ${original}`);
      const [y, m, d] = String(gatilho.dia).split("-");
      try {
        await logCustomerChanges({
          customerId: id,
          before: { semanaAtendimento: original },
          changes: { semanaAtendimento: atual },
          actor: { id: null, name: `Sistema (quinzenal atendido fora da semana: ${gatilho.tipo} em ${d}/${m}/${y}, ${gatilho.n}ª semana)` },
          source: "auto-semana-quinzenal",
        });
      } catch (_e) { /* histórico é best-effort */ }
      try {
        const { regenerateCustomerAgenda } = await import("./visitScheduleService");
        await regenerateCustomerAgenda(id);
        // A agenda nova não volta ao cliente na MESMA semana em que ele acabou de ser atendido
        // (nem no próprio dia do atendimento).
        const { sex } = semanaSegSex(String(gatilho.dia));
        await db.execute(sql`
          UPDATE visit_agenda SET visit_status = 'cancelled'
           WHERE customer_id = ${id} AND COALESCE(visit_status, 'pending') = 'pending'
             AND scheduled_date::date >= ${String(gatilho.dia)}::date AND scheduled_date::date <= ${sex}::date`);
      } catch (e: any) { console.warn("[semana-quinzenal] agenda", id.slice(0, 12), e?.message); }
      trocados++;
      console.log(`🔁 [semana-quinzenal] ${id}: ${ROTULO[original]} → ${ROTULO[atual]} (${gatilho.tipo} em ${gatilho.dia}, ${gatilho.n}ª semana)`);
    } catch (e: any) {
      console.warn("[semana-quinzenal] cliente", id.slice(0, 12), e?.message);
    }
  }
  return trocados;
}

let ultimaRodada: { em: string; trocados?: number; erro?: string } | null = null;
async function rodarRegistrando(): Promise<{ em: string; trocados?: number; erro?: string }> {
  const em = new Date().toISOString();
  try { const n = await varrerSemanaQuinzenal(); ultimaRodada = { em, trocados: n }; }
  catch (e: any) { ultimaRodada = { em, erro: String(e?.message || e) }; console.warn("[semana-quinzenal] varredura:", e?.message); }
  return ultimaRodada!;
}

/** Admin: GET mostra a última rodada; POST roda agora (para conferir sem esperar os 15 min). */
export function registerSemanaQuinzenalAdmin(app: Express): void {
  app.get("/api/admin/semana-quinzenal", authenticateUser, (req: any, res) => {
    if (req.currentUser?.role !== "admin") return res.status(403).json({ message: "Só admin" });
    res.json({ ultimaRodada });
  });
  app.post("/api/admin/semana-quinzenal/rodar", authenticateUser, async (req: any, res) => {
    if (req.currentUser?.role !== "admin") return res.status(403).json({ message: "Só admin" });
    res.json(await rodarRegistrando());
  });
}

let iniciado = false;
export function iniciarSemanaQuinzenal(): void {
  if (iniciado) return;
  iniciado = true;
  const rodar = () => { void rodarRegistrando(); };
  setTimeout(rodar, 2 * 60 * 1000);
  setInterval(rodar, 15 * 60 * 1000);
}
