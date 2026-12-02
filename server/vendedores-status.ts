// VENDEDORES ATIVOS × INATIVOS (dez/2026)
// Pedido do Flavio: tirar de TODOS os picklists de vendedor do Integra quem está inativo.
// GET /api/sellers/status → { ativos: [{id,nome,codigos}], inativos: [{id,nome,codigos}] }
// Considera usuários com papel vendedor ou telemarketing. "codigos" traz os códigos
// Omie (omie-vendor-XXXX e o número cru), porque há listas que usam o código no lugar do id.
// O cliente usa isso em client/src/lib/vendedoresAtivos.ts para esconder o inativo.
// Somente leitura; qualquer usuário logado pode consultar (não expõe e-mail nem telefone).
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser } from "./authMiddleware";

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows || []);

export function registerVendedoresStatus(app: Express): void {
  app.get("/api/sellers/status", authenticateUser, async (_req: any, res) => {
    try {
      const r = rows(await db.execute(sql`
        SELECT id, first_name, last_name, is_active, omie_vendor_codes
          FROM users
         WHERE role IN ('vendedor', 'telemarketing')`));
      const ativos: any[] = [];
      const inativos: any[] = [];
      for (const u of r) {
        const nome = `${u.first_name || ""} ${u.last_name || ""}`.trim();
        const codigos = new Set<string>();
        const id = String(u.id);
        const m = id.match(/^omie-vendor-(.+)$/);
        if (m) codigos.add(m[1]);
        const oc = u.omie_vendor_codes;
        const lista = Array.isArray(oc) ? oc : oc && typeof oc === "object" ? Object.values(oc) : [];
        for (const c of lista) if (c) { codigos.add(String(c)); codigos.add("omie-vendor-" + String(c)); }
        (u.is_active ? ativos : inativos).push({ id, nome, codigos: Array.from(codigos) });
      }
      res.set("Cache-Control", "no-store");
      res.json({ ativos, inativos });
    } catch (e: any) {
      console.error("[sellers/status]", e?.message);
      res.status(500).json({ message: "Falha ao listar vendedores" });
    }
  });
}
