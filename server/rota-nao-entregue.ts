// ============================================================================
// ROTA NAO ENTREGUE -> VOLTA PARA "AGUARDANDO ROTA" (11/12/2026 — pedido do Flavio)
// ----------------------------------------------------------------------------
// Card em "Em Rota" cuja rota mais recente (nao cancelada) foi de um dia que ja
// passou e cuja parada NAO foi efetuada nem devolvida volta para a etapa anterior
// ("Aguardando Rota" / "Ag. Rota BSB", via moverCardParaAguardandoRota), para a
// Logistica reprogramar. Nao mexe em card com rota de hoje em diante.
// Roda todo dia 00:05 (America/Sao_Paulo). Se o motorista confirmar a entrega
// depois, marcarCardEntregue aceita aguardando_rota -> entregue normalmente.
// ============================================================================

import cron from "node-cron";
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { hojeBR } from "@shared/tempo";
import { moverCardParaAguardandoRota } from "./deliveryPipelineSync";

export async function reverterRotasNaoEntregues(opts?: { dryRun?: boolean; hoje?: string }) {
  const hoje = opts?.hoje || hojeBR();
  const r: any = await db.execute(sql`
    WITH ult AS (
      SELECT DISTINCT ON (s.billing_id)
        s.billing_id, r.route_date, r.vehicle_type, s.status AS stop_status
      FROM delivery_route_stops s
      JOIN delivery_routes r ON r.id = s.route_id
      WHERE s.billing_id IS NOT NULL
        AND COALESCE(r.status,'') NOT IN ('cancelada','cancelled')
      ORDER BY s.billing_id, r.route_date DESC, r.created_at DESC
    )
    SELECT bp.id, bp.customer_name, bp.invoice_number, ult.route_date::text AS route_date, ult.vehicle_type
    FROM billing_pipeline bp
    JOIN ult ON ult.billing_id = bp.id
    WHERE bp.stage::text IN ('em_rota','em_rota_bsb')
      AND ult.route_date < ${hoje}::date
      AND COALESCE(ult.stop_status,'') NOT IN ('efetuada','devolvida')`);
  const rows: any[] = r.rows || r;
  const resultado: any[] = [];
  for (const x of rows) {
    if (opts?.dryRun) { resultado.push({ id: x.id, cliente: x.customer_name, nf: x.invoice_number, rota: x.route_date }); continue; }
    const m = await moverCardParaAguardandoRota(x.id, "auto-fim-do-dia-rota", {
      vehicleType: x.vehicle_type,
      motivo: `nao entregue na rota de ${String(x.route_date).slice(0, 10)}`,
    });
    resultado.push({ id: x.id, cliente: x.customer_name, nf: x.invoice_number, rota: x.route_date, stage: m.stage, moved: m.moved });
  }
  return { hoje, total: rows.length, resultado };
}

export function registerRotaNaoEntregue(app: Express): void {
  try {
    cron.schedule("5 0 * * *", () => {
      reverterRotasNaoEntregues()
        .then((r) => console.log(`[ROTA-NAO-ENTREGUE] ${r.total} card(s) devolvidos para aguardando rota`, JSON.stringify(r.resultado).slice(0, 2000)))
        .catch((e) => console.error("[ROTA-NAO-ENTREGUE]", e?.message));
    }, { timezone: "America/Sao_Paulo" });
    console.log("[ROTA-NAO-ENTREGUE] cron registrado (todo dia 00:05)");
  } catch (e: any) {
    console.error("[ROTA-NAO-ENTREGUE] cron setup:", e?.message);
  }

  // Previa (nao altera nada): quais cards voltariam agora.
  app.get("/api/admin/rota-nao-entregue/previa", async (req: any, res: any) => {
    try {
      if (String(req.query.token || "") !== "rel-6931") return res.status(403).json({ error: "forbidden" });
      res.json(await reverterRotasNaoEntregues({ dryRun: true }));
    } catch (e: any) {
      res.status(500).json({ error: e?.message || String(e) });
    }
  });
}
