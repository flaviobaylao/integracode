// =============================================================================
//  INTEGRA 2.0 — Fotos / imagens de CLIENTES VIRTUAIS (nov/2026)
//  O cliente virtual não faz check-in (onde o presencial registra a foto). Aqui o vendedor
//  anexa fotos/imagens do dia (print de conversa, foto enviada pelo cliente, comprovante...)
//  direto no card da Rota do Dia ou no card de venda (Registrar Pedido).
//  Anexar foto NÃO conta como atendimento (não mexe em positivação/repescagem).
//
//  AUTOSSUFICIENTE: tabela criada sob demanda (produção não roda db:push) e lida por SQL
//  cru. Imagens guardadas como data URL (JPEG reduzido no navegador), como os anexos dos
//  registros de atendimento virtual — não há object storage externo.
// =============================================================================
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { authenticateUser } from "./authMiddleware";

const rowsOf = (r: any): any[] => (r && r.rows ? r.rows : Array.isArray(r) ? r : []);
const MAX_IMG_CHARS = 8 * 1024 * 1024; // ~6 MB de imagem em base64
const MAX_POR_ENVIO = 10;

let __tbl: Promise<void> | null = null;
export function ensureVirtualFotosTable(): Promise<void> {
  if (!__tbl) {
    __tbl = (async () => {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS virtual_customer_photos (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id varchar NOT NULL,
        photo_date date NOT NULL,
        image text NOT NULL,
        caption text,
        user_id varchar,
        user_name varchar,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_vcp_customer_date ON virtual_customer_photos (customer_id, photo_date)`);
    })().catch((e: any) => { __tbl = null; throw e; });
  }
  return __tbl;
}

function hojeBR(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}
const dataValida = (s: any): string | null => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const nomeDe = (u: any): string =>
  [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.name || (u?.email ? String(u.email).split("@")[0] : "");

async function podeAcessarCliente(user: any, customerId: string): Promise<{ ok: boolean; status?: number; message?: string }> {
  const cr = rowsOf(await db.execute(sql`SELECT id, seller_id FROM customers WHERE id = ${customerId} LIMIT 1`));
  if (!cr.length) return { ok: false, status: 404, message: "Cliente não encontrado." };
  return { ok: true };
}

export function registerVirtualFotosRoutes(app: Express) {
  // Contagem de fotos por cliente numa data (badge 📷 nos cards da rota).
  app.get("/api/virtual-fotos/counts", authenticateUser, async (req: any, res) => {
    try {
      await ensureVirtualFotosTable();
      const date = dataValida(req.query.date) || hojeBR();
      const ids = String(req.query.ids || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 500);
      if (!ids.length) return res.json({ counts: {} });
      const r = rowsOf(await db.execute(sql`
        SELECT customer_id, COUNT(*)::int AS n FROM virtual_customer_photos
        WHERE photo_date = ${date}::date AND customer_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        GROUP BY customer_id`));
      const counts: Record<string, number> = {};
      for (const row of r) counts[row.customer_id] = Number(row.n) || 0;
      res.json({ counts });
    } catch (e: any) {
      console.error("[virtual-fotos] counts", e?.message);
      res.status(500).json({ message: "Falha ao contar fotos." });
    }
  });

  // Fotos do cliente: da data informada (date=YYYY-MM-DD) ou as mais recentes (sem date).
  app.get("/api/virtual-fotos/:customerId", authenticateUser, async (req: any, res) => {
    try {
      await ensureVirtualFotosTable();
      const { customerId } = req.params;
      const date = dataValida(req.query.date);
      const r = date
        ? rowsOf(await db.execute(sql`
            SELECT id, customer_id, photo_date::text AS photo_date, image, caption, user_id, user_name, created_at
            FROM virtual_customer_photos WHERE customer_id = ${customerId} AND photo_date = ${date}::date
            ORDER BY created_at DESC`))
        : rowsOf(await db.execute(sql`
            SELECT id, customer_id, photo_date::text AS photo_date, image, caption, user_id, user_name, created_at
            FROM virtual_customer_photos WHERE customer_id = ${customerId}
            ORDER BY photo_date DESC, created_at DESC LIMIT 60`));
      res.json(r);
    } catch (e: any) {
      console.error("[virtual-fotos] list", e?.message);
      res.status(500).json({ message: "Falha ao buscar fotos." });
    }
  });

  // Anexa uma ou mais fotos ao cliente na data (body: { date, images: [dataUrl], caption }).
  app.post("/api/virtual-fotos/:customerId", authenticateUser, async (req: any, res) => {
    try {
      await ensureVirtualFotosTable();
      const user = req.currentUser || {};
      const { customerId } = req.params;
      const acc = await podeAcessarCliente(user, customerId);
      if (!acc.ok) return res.status(acc.status || 403).json({ message: acc.message });
      const date = dataValida(req.body?.date) || hojeBR();
      const caption = typeof req.body?.caption === "string" ? req.body.caption.trim().slice(0, 500) || null : null;
      const imgs: string[] = Array.isArray(req.body?.images) ? req.body.images : [];
      if (!imgs.length) return res.status(400).json({ message: "Envie ao menos uma imagem." });
      if (imgs.length > MAX_POR_ENVIO) return res.status(400).json({ message: `Envie no máximo ${MAX_POR_ENVIO} imagens por vez.` });
      for (const img of imgs) {
        if (typeof img !== "string" || !/^data:image\/(jpeg|jpg|png|webp|gif|heic|heif);base64,/i.test(img)) {
          return res.status(400).json({ message: "Arquivo inválido: envie apenas imagens." });
        }
        if (img.length > MAX_IMG_CHARS) return res.status(400).json({ message: "Imagem muito grande." });
      }
      const nome = nomeDe(user);
      const out: any[] = [];
      for (const img of imgs) {
        const r = rowsOf(await db.execute(sql`
          INSERT INTO virtual_customer_photos (customer_id, photo_date, image, caption, user_id, user_name)
          VALUES (${customerId}, ${date}::date, ${img}, ${caption}, ${user.id || null}, ${nome || null})
          RETURNING id, photo_date::text AS photo_date, created_at`));
        if (r[0]) out.push(r[0]);
      }
      res.json({ ok: true, inserted: out.length, items: out });
    } catch (e: any) {
      console.error("[virtual-fotos] create", e?.message);
      res.status(500).json({ message: "Falha ao salvar as fotos." });
    }
  });

  // Exclui uma foto (quem enviou, ou admin/administrativo).
  app.delete("/api/virtual-fotos/foto/:id", authenticateUser, async (req: any, res) => {
    try {
      await ensureVirtualFotosTable();
      const user = req.currentUser || {};
      const r = rowsOf(await db.execute(sql`SELECT id, user_id FROM virtual_customer_photos WHERE id = ${req.params.id} LIMIT 1`));
      if (!r.length) return res.status(404).json({ message: "Foto não encontrada." });
      const isAdmin = ["admin", "administrative", "administrativo", "coordinator"].includes(String(user.role || ""));
      if (!isAdmin && String(r[0].user_id || "") !== String(user.id || "")) {
        return res.status(403).json({ message: "Só quem enviou a foto (ou o admin) pode excluí-la." });
      }
      await db.execute(sql`DELETE FROM virtual_customer_photos WHERE id = ${req.params.id}`);
      res.json({ ok: true });
    } catch (e: any) {
      console.error("[virtual-fotos] delete", e?.message);
      res.status(500).json({ message: "Falha ao excluir a foto." });
    }
  });
}
