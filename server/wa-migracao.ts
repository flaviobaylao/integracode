// MIGRACAO DO 1841 para a conta propria em reais (15/dez/2026, pedido do Flavio).
// Conta de origem: 1039937845260921 (INR, linha de credito ODCEM/Umbler).
// Conta de destino: 1018154190864488 (BRL, Mastercard da Honest).
// Cada passo e um botao separado na tela /chat/migracao-1841 (so admin). Codigo SMS e PIN
// sao digitados pelo Flavio na tela; nada disso fica gravado nem aparece em log.
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";

const GV = () => process.env.WA_GRAPH_VERSION || "v21.0";
const ORIGEM = "1039937845260921";
const DESTINO = "1018154190864488";
const CC = "55", NUMERO = "62994981841";

async function graph(metodo: "GET" | "POST", caminho: string, corpo?: any): Promise<{ ok: boolean; status: number; json: any }> {
  const token = process.env.WA_CLOUD_TOKEN;
  if (!token) return { ok: false, status: 0, json: { error: { message: "WA_CLOUD_TOKEN ausente" } } };
  try {
    const r = await fetch(`https://graph.facebook.com/${GV()}/${caminho}`, {
      method: metodo, headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(30000),
    });
    let json: any = null; try { json = await r.json(); } catch { json = null; }
    return { ok: r.ok, status: r.status, json };
  } catch (e: any) { return { ok: false, status: 0, json: { error: { message: e?.message || String(e) } } }; }
}
function soAdmin(req: Request, res: Response): boolean {
  const u = (req as any).currentUser;
  if (u?.role !== "admin") { res.status(403).json({ error: "Só admin" }); return false; }
  return true;
}
async function registrarPasso(passo: string, r: any) {
  try {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_migracao_log (id serial PRIMARY KEY, passo text, resultado jsonb, em timestamptz DEFAULT now())`);
    await db.execute(sql`INSERT INTO wa_migracao_log (passo, resultado) VALUES (${passo}, ${JSON.stringify(r)}::jsonb)`);
  } catch {}
}
async function idNovo(): Promise<string | null> {
  try { const v: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_migracao_phone_id' LIMIT 1`); return v.rows?.[0]?.value || null; } catch { return null; }
}

export function registerWaMigracao(app: Express) {
  // Estado das duas contas e do numero (so leitura).
  app.get("/api/wa/migracao/estado", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const pid = process.env.WA_PHONE_NUMBER_ID;
    const [origem, destino, numsOrigem, numsDestino, appsDestino, numero] = await Promise.all([
      graph("GET", `${ORIGEM}?fields=id,name,currency,account_review_status`),
      graph("GET", `${DESTINO}?fields=id,name,currency,account_review_status`),
      graph("GET", `${ORIGEM}/phone_numbers?fields=id,display_phone_number,verified_name,name_status,status`),
      graph("GET", `${DESTINO}/phone_numbers?fields=id,display_phone_number,verified_name,name_status,status,code_verification_status`),
      graph("GET", `${DESTINO}/subscribed_apps`),
      pid ? graph("GET", `${pid}?fields=display_phone_number,verified_name,name_status,new_name_status,new_display_name,status,code_verification_status,platform_type`) : Promise.resolve(null as any),
    ]);
    const log: any = await db.execute(sql`SELECT passo, resultado, em FROM wa_migracao_log ORDER BY id DESC LIMIT 20`).catch(() => ({ rows: [] }));
    const dir: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_direto' LIMIT 1`).catch(() => ({ rows: [] }));
    res.json({ origem, destino, numsOrigem, numsDestino, appsDestino, numero, idNovo: await idNovo(), direto: dir.rows?.[0]?.value || null, log: log.rows || [] });
  });

  // 1) Liga o app (webhook) a conta nova.
  app.post("/api/wa/migracao/assinar", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const r = await graph("POST", `${DESTINO}/subscribed_apps`);
    await registrarPasso("assinar_app_destino", r); res.json(r);
  });

  // 2) Pede a migracao do 1841 para a conta nova (nao derruba o numero; so prepara).
  app.post("/api/wa/migracao/iniciar", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const r = await graph("POST", `${DESTINO}/phone_numbers`, { cc: CC, phone_number: NUMERO, migrate_phone_number: true });
    if (r.ok && r.json?.id) {
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('wa_migracao_phone_id', ${String(r.json.id)}, 'migracao')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`).catch(() => {});
    }
    await registrarPasso("iniciar_migracao", r); res.json(r);
  });

  // NUMERO NOVO (15/12/2026): cadastra um numero novo direto na conta em reais (ex.: 2946).
  app.post("/api/wa/migracao/novo-numero", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    let num = String(req.body?.numero || "").replace(/\D/g, "");
    if (num.startsWith("55") && num.length >= 12) num = num.slice(2);
    const nome = String(req.body?.nome || "Honest Sucos Naturais").trim();
    if (num.length < 10 || num.length > 11) return res.status(400).json({ error: "Número inválido (DDD + número)." });
    const r = await graph("POST", `${DESTINO}/phone_numbers`, { cc: CC, phone_number: num, verified_name: nome });
    if (r.ok && r.json?.id) {
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('wa_migracao_phone_id', ${String(r.json.id)}, 'migracao')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`).catch(() => {});
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('wa_migracao_numero', ${"55" + num}, 'migracao')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`).catch(() => {});
    }
    await registrarPasso("novo_numero", r); res.json(r);
  });

  // Usa um numero ja cadastrado pela tela da Meta (sem chamar a Meta): grava id e numero.
  app.post("/api/wa/migracao/usar-numero", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const id = String(req.body?.phoneId || "").replace(/\D/g, "");
    let num = String(req.body?.numero || "").replace(/\D/g, "");
    if (num && !num.startsWith("55")) num = "55" + num;
    if (!id || num.length < 12) return res.status(400).json({ error: "Informe phoneId e numero." });
    for (const [k, v] of [["wa_migracao_phone_id", id], ["wa_migracao_numero", num]]) {
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${k}, ${v}, 'migracao') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    }
    await registrarPasso("usar_numero", { ok: true, id, num }); res.json({ ok: true, status: 200, json: { id, numero: num } });
  });

  // 3) Pede o codigo por SMS ou ligacao para o chip do 1841.
  app.post("/api/wa/migracao/pedir-codigo", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const id = (req.body?.phoneId as string) || await idNovo();
    if (!id) return res.status(400).json({ error: "Faça antes o passo 'iniciar migração'." });
    const metodo = req.body?.metodo === "VOICE" ? "VOICE" : "SMS";
    const r = await graph("POST", `${id}/request_code`, { code_method: metodo, language: "pt_BR" });
    await registrarPasso("pedir_codigo_" + metodo, r); res.json(r);
  });

  // 4) Confirma o codigo recebido (digitado pelo Flavio).
  app.post("/api/wa/migracao/verificar", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const id = (req.body?.phoneId as string) || await idNovo();
    const code = String(req.body?.code || "").replace(/\D/g, "");
    if (!id || !code) return res.status(400).json({ error: "Informe o código." });
    const r = await graph("POST", `${id}/verify_code`, { code });
    await registrarPasso("verificar_codigo", r); res.json(r);
  });

  // 5) Registra o numero na conta nova com um PIN novo (digitado pelo Flavio). A partir daqui
  // o 1841 passa a funcionar na conta nova (o Umbler deixa de enviar por ele).
  app.post("/api/wa/migracao/registrar", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const id = (req.body?.phoneId as string) || await idNovo();
    const pin = String(req.body?.pin || "");
    if (!id || !/^\d{6}$/.test(pin)) return res.status(400).json({ error: "PIN deve ter 6 dígitos." });
    const r = await graph("POST", `${id}/register`, { messaging_product: "whatsapp", pin });
    // Numero novo registrado: passa a entrar e sair direto pela Meta (wa_direto).
    if (r.ok) {
      try {
        const v: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'wa_migracao_numero' LIMIT 1`);
        const numero = String(v.rows?.[0]?.value || "");
        if (numero) {
          const cfg = JSON.stringify({ id: String(id), numero, sessao: numero.slice(-4) });
          await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('wa_direto', ${cfg}, 'migracao')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
          (await import("./wa-cloud")).limparCacheDireto();
        }
      } catch (e: any) { console.error("[WA-MIGRACAO] wa_direto:", e?.message || e); }
    }
    await registrarPasso("registrar", r); res.json(r);
  });

  // Caminho 2: troca o PIN do 1841 na conta ATUAL (nao precisa do PIN antigo). Digitado pelo Flavio.
  app.post("/api/wa/migracao/trocar-pin", authenticateUser, async (req, res) => {
    if (!soAdmin(req, res)) return;
    const pid = process.env.WA_PHONE_NUMBER_ID;
    const pin = String(req.body?.pin || "");
    if (!pid) return res.status(400).json({ error: "WA_PHONE_NUMBER_ID ausente" });
    if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: "PIN deve ter 6 dígitos." });
    const r = await graph("POST", `${pid}`, { pin });
    await registrarPasso("trocar_pin_origem", r); res.json(r);
  });
}
