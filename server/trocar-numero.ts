// TROCAR NUMERO DA CONVERSA (16/12/2026, pedido do Flavio)
// O atendente que esta falando com o cliente por um numero passa a falar por outro, sem perder
// o historico. A conversa e a mesma; muda o channel_phone (numero de saida) e o numero fica
// FIXADO: se o cliente responder no numero antigo, a conversa nao volta sozinha para ele.
//
// Quem pode usar qual numero:
//  - numero exclusivo (6422, 8875, 9505): so o dono e admin/administrativo/coordenador;
//  - vendedor de numero proprio (Gilmar, Carlos T): so o(s) proprio(s) numero(s);
//  - numeros da Honest (2630, 7169, 2946): qualquer atendente com acesso a conversa.
// So aparecem numeros que estao no ar (QR conectado; 2946 configurado na Meta).
// 2946 (API oficial): so da para escrever livremente ate 24 h depois da ultima mensagem que o
// cliente mandou PARA O 2946 — fora disso a troca e recusada com o motivo.
import { db } from "./db";
import { sql } from "drizzle-orm";

const NUMEROS_HONEST: Array<{ canal: string; telefone: string; nome: string; tipo: "qr" | "oficial" }> = [
  { canal: "2630", telefone: "5562992682630", nome: "Honest 2630", tipo: "qr" },
  { canal: "7169", telefone: "5562993227169", nome: "Honest 7169", tipo: "qr" },
  { canal: "2946", telefone: "5562995702946", nome: "Honest 2946 (oficial)", tipo: "oficial" },
];

const fim8 = (x: any) => String(x || "").replace(/\D/g, "").slice(-8);

export async function numeroFixado(conversationId: string): Promise<string | null> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${"chat_numero_fixo:" + conversationId} LIMIT 1`);
    const v = String(r.rows?.[0]?.value || "").replace(/\D/g, "");
    return v || null;
  } catch { return null; }
}

// Janela de 24 h do 2946: ultima mensagem do cliente recebida pela Cloud API.
async function janela2946(clientePhone: string): Promise<{ aberta: boolean; ate: string | null }> {
  try {
    const r: any = await db.execute(sql`SELECT max(created_at) AS ult FROM wa_cloud_eventos
      WHERE tipo = 'mensagem' AND right(regexp_replace(coalesce(telefone,''),'[^0-9]','','g'), 8) = ${fim8(clientePhone)}`);
    const ult = r.rows?.[0]?.ult ? new Date(r.rows[0].ult) : null;
    if (!ult) return { aberta: false, ate: null };
    const ate = new Date(ult.getTime() + 24 * 3600e3);
    return { aberta: ate.getTime() > Date.now(), ate: ate.toISOString() };
  } catch { return { aberta: false, ate: null }; }
}

async function opcoes(conversationId: string, user: any) {
  const ce = await import("./canal-exclusivo");
  const c: any = await db.execute(sql`SELECT customer_phone, channel_phone FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
  const conv = c.rows?.[0];
  if (!conv) return { erro: "Conversa não encontrada", lista: [] as any[] };
  const v = await ce.podeNoCanal(conversationId, user?.id, user?.role);
  if (!v.ok) return { erro: v.message || "Sem acesso", lista: [] as any[] };
  const livre = !!user?.role && ce.PAPEIS_LIVRES.includes(String(user.role));
  const meus = await ce.numerosDoUsuario(user?.id, user?.role); // exclusivos que o usuario pode usar
  const soProprio = !livre && meus.some((m) => ce.NUMEROS_EXCLUSIVOS[m.canal]?.soProprio);
  let conectados: string[] = [];
  try { const q = await import("./wa-qr"); conectados = q.sessoesConectadas(); } catch { }
  let direto: string | null = null;
  try { const w = await import("./wa-cloud"); const d = await w.numeroDireto(); direto = d?.numero || null; } catch { }

  const lista: Array<{ canal: string; telefone: string; nome: string; disponivel: boolean; motivo?: string; atual: boolean }> = [];
  const atual8 = fim8(conv.channel_phone);
  for (const m of meus) {
    const ok = conectados.includes(m.canal);
    lista.push({ canal: m.canal, telefone: m.telefone, nome: `Número ${m.canal} (${m.dono})`, disponivel: ok, motivo: ok ? undefined : "desconectado", atual: fim8(m.telefone) === atual8 });
  }
  if (!soProprio) {
    for (const n of NUMEROS_HONEST) {
      let ok = true; let motivo: string | undefined;
      if (n.tipo === "qr") { ok = conectados.includes(n.canal); if (!ok) motivo = "desconectado"; }
      else {
        if (!direto || fim8(direto) !== fim8(n.telefone)) { ok = false; motivo = "não configurado"; }
        else { const j = await janela2946(conv.customer_phone); if (!j.aberta) { ok = false; motivo = "cliente não escreveu para o 2946 nas últimas 24 h"; } }
      }
      lista.push({ canal: n.canal, telefone: n.telefone, nome: n.nome, disponivel: ok, motivo, atual: fim8(n.telefone) === atual8 });
    }
  }
  return { erro: null as string | null, lista, conv };
}

export function registerTrocarNumero(app: any, authenticateUser: any) {
  app.get("/api/integra-chat/conversations/:id/numeros", authenticateUser, async (req: any, res: any) => {
    try {
      const o = await opcoes(String(req.params.id), req.currentUser);
      if (o.erro) return res.status(403).json({ error: o.erro });
      res.json({ numeros: o.lista });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  app.post("/api/integra-chat/conversations/:id/trocar-numero", authenticateUser, async (req: any, res: any) => {
    try {
      const id = String(req.params.id);
      const u = req.currentUser || {};
      const alvo = String(req.body?.telefone || "").replace(/\D/g, "");
      const o = await opcoes(id, u);
      if (o.erro) return res.status(403).json({ error: o.erro });
      const op = o.lista.find((x) => fim8(x.telefone) === fim8(alvo));
      if (!op) return res.status(403).json({ error: "Você não pode usar este número nesta conversa." });
      if (op.atual) return res.json({ success: true, semMudanca: true });
      if (!op.disponivel) return res.status(400).json({ error: `Número ${op.canal} indisponível: ${op.motivo}.` });
      await db.execute(sql`UPDATE chat_conversations SET channel_phone = ${op.telefone}, last_inbound_channel = NULL, updated_at = now() WHERE id = ${id}`);
      await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${"chat_numero_fixo:" + id}, ${op.telefone}, ${String(u.id || "trocar-numero")})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
      const quem = [u.firstName, u.lastName].filter(Boolean).join(" ") || "atendente";
      // Nota do sistema na conversa (nao vai para o cliente).
      try {
        await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
          VALUES (${id}, 'system', 'system', ${`[Número trocado] A partir de agora esta conversa sai pelo ${op.nome}, por ${quem}.`}, 'text', true)`);
      } catch { }
      // Conversa que foi para numero exclusivo passa para o dono (como as demais do numero).
      try { const ce = await import("./canal-exclusivo"); await ce.garantirDonoNaConversa(id); } catch { }
      console.log(`[TROCAR-NUMERO] ${id} -> ${op.telefone} por ${quem}`);
      res.json({ success: true, canal: op.canal, telefone: op.telefone });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
}
