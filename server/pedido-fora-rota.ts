// =============================================================================
//  INTEGRA 2.0 — Pedido implantado FORA da rota (dez/2026, pedido do Flavio)
//  Quando o vendedor implanta um pedido (Clientes Ativos, Gestão de Clientes...) para um
//  cliente que NÃO está na Rota do Dia dele, o cliente entra na rota de HOJE como se tivesse
//  sido incluído manualmente (sales_card source='manual_route_addition'). O card mostra o
//  valor do pedido (pedidos do dia vêm do billing_pipeline) e o rodapé "Incluído manualmente".
//  Nunca lança: falha aqui não pode atrapalhar a implantação do pedido.
// =============================================================================
import { db } from "./db";
import { sql } from "drizzle-orm";
import { storage } from "./storage";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);
const hojeBRIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sab"];
// Carteiras-canal (não são vendedores de rota).
const CANAIS = new Set<string>([
  "a0903a77-a217-4989-8e0c-7d9ca2ac36cf", // HOTSITE
  "bcdda258-90cb-408a-9d40-dfc0ced2d481", // INSTAGRAM
  "c5868c11-790a-46d1-ba87-2023452c8303", // Honest Colaboradores
  "f87166f7-0431-4bd1-8c8c-074d13b2c861", // Honest Fornecedores
  "58f7ba0b-dcd1-4d0e-abc2-458cdddb2794", // Honest Admin
]);

/** O pedido foi implantado por uma PESSOA (e-mail de usuário), não por rotina/sistema/IA. */
function implantadoPorUsuario(createdBy: string): boolean {
  const s = String(createdBy || "").toLowerCase();
  if (!s.includes("@")) return false;
  return !/(system|auto|reconcile|sweep|chatgpt|hotsite|robo|bot)/.test(s);
}

export async function incluirNaRotaPorPedido(p: {
  customerId: string | null | undefined;
  sellerId: string | null | undefined;
  createdBy: string;
  saleValue?: any;
  operationType?: string | null;
}): Promise<{ incluido: boolean; motivo: string }> {
  try {
    const customerId = String(p.customerId || "");
    const sellerId = String(p.sellerId || "");
    if (!customerId || !sellerId) return { incluido: false, motivo: "sem cliente/vendedor" };
    if (CANAIS.has(sellerId)) return { incluido: false, motivo: "carteira-canal" };
    if (!implantadoPorUsuario(p.createdBy)) return { incluido: false, motivo: "não implantado por usuário" };
    const op = String(p.operationType || "venda").toLowerCase();
    if (op && op !== "venda") return { incluido: false, motivo: "não é venda" };
    if (!(Number(p.saleValue) > 0)) return { incluido: false, motivo: "sem valor" };

    const u = rowsOf(await db.execute(sql`SELECT role::text AS role, is_active, email FROM users WHERE id = ${sellerId} OR omie_vendor_code = ${sellerId} LIMIT 1`))[0];
    if (!u || !["vendedor", "telemarketing"].includes(String(u.role)) || u.is_active === false) return { incluido: false, motivo: "não é vendedor" };
    // Só quando o PRÓPRIO vendedor implanta o pedido (não admin/escritório lançando por ele).
    if (String(u.email || "").trim().toLowerCase() !== String(p.createdBy || "").trim().toLowerCase()) return { incluido: false, motivo: "implantado por outra pessoa" };

    const hoje = hojeBRIso();
    // Já está na rota de hoje? (agenda do dia, rota gravada, inclusão manual ou repescagem do vendedor)
    const naAgenda = rowsOf(await db.execute(sql`
      SELECT 1 FROM visit_agenda WHERE customer_id = ${customerId} AND seller_id = ${sellerId}
         AND scheduled_date::date = ${hoje}::date AND COALESCE(visit_status, 'pending') <> 'cancelled' LIMIT 1`)).length > 0;
    if (naAgenda) return { incluido: false, motivo: "já na agenda do dia" };
    const manual = rowsOf(await db.execute(sql`
      SELECT 1 FROM sales_cards WHERE customer_id = ${customerId} AND seller_id = ${sellerId}
         AND source = 'manual_route_addition' AND DATE(scheduled_date) = ${hoje}::date LIMIT 1`)).length > 0;
    if (manual) return { incluido: false, motivo: "já incluído manualmente" };
    const rota = rowsOf(await db.execute(sql`
      SELECT id, optimized_order, visit_stops FROM daily_routes
       WHERE seller_id = ${sellerId} AND route_date::date = ${hoje}::date
       ORDER BY updated_at DESC NULLS LAST LIMIT 1`))[0];
    if (rota) {
      const ord: string[] = Array.isArray(rota.optimized_order) ? rota.optimized_order : [];
      const stops: any = rota.visit_stops || {};
      const presente = ord.some((s) => s === customerId || s === `customer:${customerId}` || stops?.[s]?.entityId === customerId);
      if (presente) return { incluido: false, motivo: "já na rota gravada" };
    }
    try {
      const rep = rowsOf(await db.execute(sql`
        SELECT 1 FROM repescagem_assignments WHERE customer_id = ${customerId} AND assigned_user_id = ${sellerId}
           AND draw_date = ${hoje} AND status = 'in_route' LIMIT 1`)).length > 0;
      if (rep) return { incluido: false, motivo: "na repescagem do dia" };
    } catch { /* tabela pode não existir em ambientes antigos */ }

    const cust: any = await storage.getCustomer(customerId);
    if (!cust || cust.isActive === false) return { incluido: false, motivo: "cliente inativo" };
    const dataRota = new Date(`${hoje}T12:00:00.000Z`);
    const valor = Number(p.saleValue).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
    await storage.createSalesCard({
      customerId,
      sellerId,
      scheduledDate: dataRota,
      status: "pending",
      routeDay: DIAS[dataRota.getUTCDay()],
      recurrenceType: ({ semanal: "semanal", quinzenal: "quinzenal", mensal: "mensal" } as any)[String(cust.visitPeriodicity || "")] || "semanal",
      source: "manual_route_addition",
      notes: `Incluído manualmente na rota: pedido de ${valor} implantado fora da rota por ${p.createdBy} em ${quando}.`,
    } as any);

    // Entra na rota já gravada (se ainda não existir, a rota é montada ao abrir e o GET injeta).
    if (rota) {
      const ord: string[] = Array.isArray(rota.optimized_order) ? [...rota.optimized_order] : [];
      const stops: any = { ...(rota.visit_stops || {}) };
      const stopId = `customer:${customerId}`;
      ord.push(stopId);
      stops[stopId] = { entityType: "customer", entityId: customerId };
      await storage.updateDailyRoute(String(rota.id), { optimizedOrder: ord, visitStops: stops, totalVisits: ord.length } as any);
    }
    console.log(`➕ [PEDIDO-FORA-ROTA] ${cust.fantasyName || cust.name} incluído na rota de ${hoje} do vendedor ${sellerId} (pedido ${valor}).`);
    return { incluido: true, motivo: "ok" };
  } catch (e: any) {
    console.warn("[PEDIDO-FORA-ROTA] falhou (ignorado):", e?.message);
    return { incluido: false, motivo: "erro" };
  }
}
