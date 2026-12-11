// Conexao direta por QR code (como o WhatsApp Web) para os numeros 2630 e 7169 — opcao (b)
// do plano "WhatsApp direto no Integra", aprovada pelo Flavio em 11/12/2026.
//
// MODO TESTE: o Integra entra como mais um aparelho conectado ao numero (o Umbler continua
// conectado). Mensagens recebidas e enviadas pelo celular/Umbler sao so GUARDADAS em
// wa_qr_eventos para comparar; nada entra no chat e o Integra nao envia nada.
//
// A sessao fica no banco (wa_qr_auth), porque o disco do Railway se perde a cada deploy.
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { authenticateUser } from "./authMiddleware";

type Estado = "desconectado" | "conectando" | "aguardando_qr" | "conectado" | "erro";
interface Sessao { sock: any; estado: Estado; qr: string | null; qrEm: number; erro: string | null; numero: string | null; tentativas: number; parar: boolean }
const sessoes = new Map<string, Sessao>();
const NOMES = ["7169", "2630"]; // ordem: 7169 primeiro (menos movimento)

let tabelas: Promise<void> | null = null;
function garantirTabelas() {
  if (!tabelas) tabelas = (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_auth (sessao varchar NOT NULL, chave varchar NOT NULL, valor text NOT NULL, PRIMARY KEY (sessao, chave))`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_eventos (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      sessao varchar NOT NULL, tipo varchar NOT NULL, wamid varchar, remoto varchar, de_mim boolean,
      corpo jsonb, created_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS wa_qr_eventos_s ON wa_qr_eventos (sessao, created_at)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wa_qr_config (sessao varchar PRIMARY KEY, ativo boolean NOT NULL DEFAULT false)`);
  })().catch((e) => { tabelas = null; throw e; });
  return tabelas;
}

// Estado de autenticacao do Baileys guardado no Postgres.
async function authNoBanco(sessao: string) {
  const { BufferJSON, initAuthCreds, proto } = await import("baileys");
  const ler = async (chave: string) => {
    const r: any = await db.execute(sql`SELECT valor FROM wa_qr_auth WHERE sessao = ${sessao} AND chave = ${chave}`);
    const v = r?.rows?.[0]?.valor; return v ? JSON.parse(v, BufferJSON.reviver) : null;
  };
  const gravar = async (chave: string, valor: any) => {
    if (valor == null) { await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao} AND chave = ${chave}`); return; }
    const txt = JSON.stringify(valor, BufferJSON.replacer);
    await db.execute(sql`INSERT INTO wa_qr_auth (sessao, chave, valor) VALUES (${sessao}, ${chave}, ${txt})
      ON CONFLICT (sessao, chave) DO UPDATE SET valor = EXCLUDED.valor`);
  };
  const creds = (await ler("creds")) || initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (tipo: string, ids: string[]) => {
          const out: Record<string, any> = {};
          for (const id of ids) {
            let v = await ler(`${tipo}-${id}`);
            if (tipo === "app-state-sync-key" && v) v = (proto as any).Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }
          return out;
        },
        set: async (dados: Record<string, Record<string, any>>) => {
          for (const tipo of Object.keys(dados)) for (const id of Object.keys(dados[tipo])) await gravar(`${tipo}-${id}`, dados[tipo][id]);
        },
      },
    },
    salvarCreds: () => gravar("creds", creds),
  };
}

async function registrar(sessao: string, tipo: string, m: any) {
  try {
    await db.execute(sql`INSERT INTO wa_qr_eventos (sessao, tipo, wamid, remoto, de_mim, corpo)
      VALUES (${sessao}, ${tipo}, ${m?.key?.id || null}, ${m?.key?.remoteJid || null}, ${!!m?.key?.fromMe}, ${JSON.stringify(m ?? {})}::jsonb)`);
  } catch (e: any) { console.error("[WA-QR] evento:", e?.message || e); }
}

async function conectar(sessao: string) {
  await garantirTabelas();
  const atual = sessoes.get(sessao);
  if (atual?.sock && (atual.estado === "conectado" || atual.estado === "conectando" || atual.estado === "aguardando_qr")) return atual;
  const s: Sessao = atual || { sock: null, estado: "conectando", qr: null, qrEm: 0, erro: null, numero: null, tentativas: 0, parar: false };
  s.estado = "conectando"; s.erro = null; s.parar = false;
  sessoes.set(sessao, s);
  try {
    const baileys: any = await import("baileys");
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const { DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;
    const pino = (await import("pino")).default;
    const { state, salvarCreds } = await authNoBanco(sessao);
    let version: any;
    try { version = (await fetchLatestBaileysVersion()).version; } catch { }
    const sock = makeWASocket({
      auth: state, version, printQRInTerminal: false,
      browser: Browsers ? Browsers.ubuntu("Integra Honest") : ["Integra Honest", "Chrome", "1.0"],
      logger: pino({ level: "silent" }), markOnlineOnConnect: false, syncFullHistory: false,
    });
    s.sock = sock;
    sock.ev.on("creds.update", () => { salvarCreds().catch(() => {}); });
    sock.ev.on("connection.update", async (u: any) => {
      if (u.qr) {
        const QR = (await import("qrcode")).default as any;
        s.qr = await QR.toDataURL(u.qr, { margin: 1, width: 300 }); s.qrEm = Date.now(); s.estado = "aguardando_qr";
      }
      if (u.connection === "open") {
        s.estado = "conectado"; s.qr = null; s.tentativas = 0; s.erro = null;
        s.numero = String(sock.user?.id || "").split(":")[0].split("@")[0] || null;
        await db.execute(sql`INSERT INTO wa_qr_config (sessao, ativo) VALUES (${sessao}, true) ON CONFLICT (sessao) DO UPDATE SET ativo = true`).catch(() => {});
        console.log(`[WA-QR] ${sessao} conectado (${s.numero})`);
      }
      if (u.connection === "close") {
        const codigo = (u.lastDisconnect?.error as any)?.output?.statusCode;
        s.sock = null; s.qr = null;
        if (codigo === DisconnectReason.loggedOut) {
          // Saiu pelo celular (Aparelhos conectados > sair): apaga a sessao, precisa de QR novo.
          s.estado = "desconectado"; s.erro = "Sessão encerrada pelo celular";
          await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao}`).catch(() => {});
          await db.execute(sql`UPDATE wa_qr_config SET ativo = false WHERE sessao = ${sessao}`).catch(() => {});
          return;
        }
        if (s.parar) { s.estado = "desconectado"; return; }
        s.tentativas++;
        s.estado = "conectando"; s.erro = `Conexão caiu (código ${codigo ?? "?"}); reconectando`;
        const espera = Math.min(60000, 2000 * 2 ** Math.min(s.tentativas, 5));
        setTimeout(() => { if (!s.parar) conectar(sessao).catch(() => {}); }, espera);
      }
    });
    // MODO TESTE: so registra.
    sock.ev.on("messages.upsert", async (ev: any) => {
      for (const m of ev.messages || []) {
        if (m?.key?.remoteJid === "status@broadcast") continue;
        await registrar(sessao, m.key?.fromMe ? "enviada" : "recebida", m);
      }
    });
    sock.ev.on("messages.update", async (ups: any[]) => {
      for (const u of ups || []) if (u?.update?.status !== undefined) await registrar(sessao, "status", u);
    });
  } catch (e: any) {
    s.estado = "erro"; s.erro = e?.message || String(e);
    console.error(`[WA-QR] ${sessao}:`, s.erro);
  }
  return s;
}

async function desconectar(sessao: string, sair: boolean) {
  const s = sessoes.get(sessao);
  if (s) s.parar = true;
  try {
    if (sair && s?.sock) await s.sock.logout();
    else s?.sock?.end?.(undefined);
  } catch { }
  if (sair) await db.execute(sql`DELETE FROM wa_qr_auth WHERE sessao = ${sessao}`).catch(() => {});
  await db.execute(sql`UPDATE wa_qr_config SET ativo = false WHERE sessao = ${sessao}`).catch(() => {});
  if (s) { s.sock = null; s.estado = "desconectado"; s.qr = null; }
}

function soAdmin(req: Request, res: Response) {
  const u = (req as any).currentUser;
  if (u?.role !== "admin") { res.status(403).json({ error: "Só admin" }); return false; }
  return true;
}

export function registerWaQr(app: Express) {
  // Religa sozinho as sessoes que estavam conectadas antes do deploy/reinicio.
  setTimeout(async () => {
    try {
      await garantirTabelas();
      const r: any = await db.execute(sql`SELECT sessao FROM wa_qr_config WHERE ativo = true`);
      for (const x of r?.rows || []) if (NOMES.includes(x.sessao)) conectar(x.sessao).catch(() => {});
    } catch (e: any) { console.error("[WA-QR] religar:", e?.message || e); }
  }, 15000);

  app.get("/api/wa-qr/status", authenticateUser, async (req: Request, res: Response) => {
    if (!soAdmin(req, res)) return;
    await garantirTabelas().catch(() => {});
    const cont: any = await db.execute(sql`SELECT sessao, tipo, count(*)::int AS n, max(created_at) AS ultimo FROM wa_qr_eventos
      WHERE created_at > now() - interval '24 hours' GROUP BY sessao, tipo`).catch(() => ({ rows: [] }));
    res.json({
      modo: "teste",
      sessoes: NOMES.map((n) => {
        const s = sessoes.get(n);
        return {
          nome: n, estado: s?.estado || "desconectado", numero: s?.numero || null, erro: s?.erro || null,
          qr: s?.estado === "aguardando_qr" ? s.qr : null, qrEm: s?.qrEm || null,
          eventos24h: (cont?.rows || []).filter((x: any) => x.sessao === n).map((x: any) => ({ tipo: x.tipo, n: x.n, ultimo: x.ultimo })),
        };
      }),
    });
  });
  app.post("/api/wa-qr/:nome/conectar", authenticateUser, async (req: Request, res: Response) => {
    if (!soAdmin(req, res)) return;
    const nome = String(req.params.nome);
    if (!NOMES.includes(nome)) return res.status(400).json({ error: "Número desconhecido" });
    const s = await conectar(nome);
    res.json({ estado: s.estado, erro: s.erro });
  });
  app.post("/api/wa-qr/:nome/desconectar", authenticateUser, async (req: Request, res: Response) => {
    if (!soAdmin(req, res)) return;
    const nome = String(req.params.nome);
    if (!NOMES.includes(nome)) return res.status(400).json({ error: "Número desconhecido" });
    await desconectar(nome, req.body?.sair === true);
    res.json({ success: true });
  });
}
