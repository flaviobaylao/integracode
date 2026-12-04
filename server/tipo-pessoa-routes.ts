// =============================================================================
//  INTEGRA 2.0 — Tipo de pessoa (PF/PJ) dos clientes da Rota do Dia (dez/2026)
//  Filtro "PF / PJ" da Rota do Dia. Regra: documento manda — CNPJ (14 dígitos) = PJ,
//  CPF (11 dígitos) = PF; sem documento, usa customers.customer_type.
// =============================================================================
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser } from "./authMiddleware";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);
const digits = (v: any) => String(v || "").replace(/\D/g, "");

export function registerTipoPessoaRoutes(app: Express) {
  app.get("/api/rota/tipo-pessoa", authenticateUser, async (req: any, res) => {
    try {
      const ids = Array.from(new Set(String(req.query.ids || "").split(",").map((s) => s.trim()).filter(Boolean))).slice(0, 1500);
      if (!ids.length) return res.json({ tipos: {} });
      const r = rowsOf(await db.execute(sql`
        SELECT id, cnpj, cpf, customer_type::text AS tipo FROM customers
         WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
      const tipos: Record<string, "PF" | "PJ"> = {};
      for (const c of r) {
        const cnpj = digits(c.cnpj), cpf = digits(c.cpf);
        if (cnpj.length === 14) tipos[c.id] = "PJ";
        else if (cpf.length === 11) tipos[c.id] = "PF";
        else if (c.tipo === "pessoa_juridica") tipos[c.id] = "PJ";
        else if (c.tipo === "pessoa_fisica") tipos[c.id] = "PF";
      }
      res.json({ tipos });
    } catch (e: any) {
      console.error("[tipo-pessoa]", e?.message);
      res.status(500).json({ message: "Falha ao buscar tipo de pessoa." });
    }
  });
}
