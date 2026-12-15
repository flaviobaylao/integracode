// QUEM ESTA FALANDO (dez/2026, regra do Flavio): toda conversa tem o ESTABELECIMENTO e o
// CONTATO (a pessoa). Caso Pizzeria Ripieni: o cadastro e da pizzaria, quem escreve e o
// Andre — a IA deve chamar "Andre" e saber que fala pela pizzaria.
//
// O nome do contato fica na agenda (phonebook_contacts.contact_name, a mesma coluna que o
// modal da agenda ja usa), por telefone. O resto do que a IA aprende sobre o cliente (cargo,
// quem recebe, horario de entrega, preferencias) fica em ia_cliente_notas. Pedidos, titulos,
// pagamentos e notas fiscais NAO entram aqui: a IA consulta direto no sistema pelas ferramentas.
import { db } from "./db";
import { sql } from "drizzle-orm";

let _pronto = false;
async function garantir(): Promise<void> {
  if (_pronto) return;
  await db.execute(sql`ALTER TABLE phonebook_contacts ADD COLUMN IF NOT EXISTS contact_name text`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS ia_cliente_notas (
    id serial PRIMARY KEY,
    telefone varchar(20),
    customer_id varchar(80),
    conversation_id varchar(64),
    tipo varchar(30),
    texto varchar(400),
    autor varchar(80),
    criado_at timestamptz DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ia_cli_notas_fone ON ia_cliente_notas (right(telefone, 8))`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ia_cli_notas_cli ON ia_cliente_notas (customer_id)`);
  _pronto = true;
}

const dig = (s: any) => String(s || "").replace(/\D/g, "");
// Casa telefone por DDD + 8 ultimos digitos (com ou sem o 9).
const chave = (fone: string) => { const d = dig(fone).replace(/^55/, ""); return { ddd: d.slice(0, 2), fim: d.slice(-8) }; };

export function primeiroNome(nome: string): string {
  const p = String(nome || "").trim().split(/\s+/)[0] || "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}

export async function contatoDoTelefone(fone: string): Promise<string | null> {
  try {
    await garantir();
    const k = chave(fone);
    if (k.fim.length < 8) return null;
    const r: any = await db.execute(sql`SELECT contact_name FROM phonebook_contacts
      WHERE right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), 8) = ${k.fim}
        AND coalesce(trim(contact_name), '') <> ''
      ORDER BY updated_at DESC NULLS LAST LIMIT 1`);
    return r.rows?.[0]?.contact_name ? String(r.rows[0].contact_name).trim() : null;
  } catch { return null; }
}

export async function salvarContato(o: { fone: string; nome: string; customerId?: string | null; estabelecimento?: string | null }): Promise<boolean> {
  const nome = String(o.nome || "").trim().slice(0, 80);
  const k = chave(o.fone);
  if (!nome || k.fim.length < 8) return false;
  await garantir();
  const up: any = await db.execute(sql`UPDATE phonebook_contacts SET contact_name = ${nome}, updated_at = now()
    WHERE right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), 8) = ${k.fim} RETURNING id`);
  if (!(up.rows || []).length) {
    await db.execute(sql`INSERT INTO phonebook_contacts (name, phone, customer_id, contact_name)
      VALUES (${String(o.estabelecimento || nome).slice(0, 120)}, ${"55" + dig(o.fone).replace(/^55/, "")}, ${o.customerId || null}, ${nome})`);
  }
  return true;
}

export async function salvarNota(o: { fone: string; texto: string; tipo?: string; customerId?: string | null; conversationId?: string | null; autor?: string }): Promise<boolean> {
  const texto = String(o.texto || "").trim().slice(0, 400);
  if (!texto) return false;
  await garantir();
  // A mesma informacao dita de novo nao vira linha nova.
  const ja: any = await db.execute(sql`SELECT 1 FROM ia_cliente_notas
    WHERE right(telefone, 8) = ${chave(o.fone).fim} AND lower(texto) = lower(${texto}) LIMIT 1`);
  if ((ja.rows || []).length) return true;
  await db.execute(sql`INSERT INTO ia_cliente_notas (telefone, customer_id, conversation_id, tipo, texto, autor)
    VALUES (${dig(o.fone).slice(-13)}, ${o.customerId || null}, ${o.conversationId || null}, ${o.tipo || "info"}, ${texto}, ${o.autor || "ia"})`);
  return true;
}

export async function notasDoCliente(fone: string, customerId?: string | null): Promise<Array<{ tipo: string; texto: string; dia: string }>> {
  try {
    await garantir();
    const r: any = await db.execute(sql`SELECT tipo, texto, to_char(criado_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YY') AS dia
      FROM ia_cliente_notas
      WHERE right(telefone, 8) = ${chave(fone).fim} OR (${customerId || ""} <> '' AND customer_id = ${customerId || ""})
      ORDER BY criado_at DESC LIMIT 25`);
    return (r.rows || []) as any;
  } catch { return []; }
}

async function estabelecimentoDe(customerId?: string | null): Promise<string | null> {
  if (!customerId) return null;
  try {
    const r: any = await db.execute(sql`SELECT coalesce(nullif(trim(fantasy_name), ''), name) AS n FROM customers WHERE id = ${customerId} LIMIT 1`);
    return r.rows?.[0]?.n ? String(r.rows[0].n) : null;
  } catch { return null; }
}

// Bloco do prompt: quem esta falando + o que ja sabemos dele.
export async function blocoContato(fone: string, customerId?: string | null): Promise<string> {
  if (!fone || dig(fone).length < 10) return "";
  const [contato, notas, estab] = await Promise.all([contatoDoTelefone(fone), notasDoCliente(fone, customerId), estabelecimentoDe(customerId)]);
  const l: string[] = ["# QUEM ESTA FALANDO"];
  if (estab) l.push(`Estabelecimento: ${estab}.`);
  if (contato) {
    l.push(`Contato (a pessoa que escreve): ${contato}. Chame-o pelo primeiro nome ("${primeiroNome(contato)}") — nunca pelo nome do estabelecimento nem pela razao social.`);
  } else {
    l.push("Ainda NAO sabemos o nome de quem escreve. Na primeira oportunidade natural, pergunte com quem voce fala (uma vez so) e salve com salvar_dados_cliente (nome_contato). Ate la, nao chame a pessoa pelo nome do cadastro.");
  }
  if (notas.length) {
    l.push("Ja sabemos (anotado em conversas anteriores — use para atender bem, sem repetir ao cliente que esta anotado):");
    for (const n of notas) l.push(`- ${n.texto} (${n.dia})`);
  }
  l.push("Sempre que o cliente disser algo util e duradouro — nome, cargo/funcao, quem recebe as entregas, horario ou dia de entrega, como prefere pagar, preferencias de produto, outro contato da empresa — salve com salvar_dados_cliente na hora. Pedidos, titulos, pagamentos e notas fiscais NAO precisam ser salvos: consulte pelas ferramentas.");
  return l.join("\n");
}

// Rotas da tela (painel do contato no Integra Chat): ver e corrigir o contato e as anotacoes.
export function registerIaContato(app: any, authenticateUser: any) {
  const conversa = async (id: string) => {
    const r: any = await db.execute(sql`SELECT customer_phone, customer_id FROM chat_conversations WHERE id = ${id} LIMIT 1`);
    return r.rows?.[0] || null;
  };
  app.get("/api/integra-chat/conversations/:id/contato", authenticateUser, async (req: any, res: any) => {
    try {
      const c = await conversa(String(req.params.id));
      if (!c) return res.status(404).json({ error: "Conversa não encontrada" });
      const [contato, notas, estab] = await Promise.all([contatoDoTelefone(c.customer_phone), notasDoCliente(c.customer_phone, c.customer_id), estabelecimentoDe(c.customer_id)]);
      res.json({ estabelecimento: estab, contato, notas });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
  app.post("/api/integra-chat/conversations/:id/contato", authenticateUser, async (req: any, res: any) => {
    try {
      const c = await conversa(String(req.params.id));
      if (!c) return res.status(404).json({ error: "Conversa não encontrada" });
      const u = req.currentUser || req.user || {};
      const autor = String(u.name || u.email || "equipe").slice(0, 80);
      if (req.body?.contato !== undefined && String(req.body.contato).trim())
        await salvarContato({ fone: c.customer_phone, nome: String(req.body.contato), customerId: c.customer_id, estabelecimento: await estabelecimentoDe(c.customer_id) });
      if (req.body?.nota && String(req.body.nota).trim())
        await salvarNota({ fone: c.customer_phone, texto: String(req.body.nota), customerId: c.customer_id, conversationId: String(req.params.id), autor });
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // NOME DO CLIENTE da conversa (15/12, Flavio): conversa iniciada pela equipe ficava com o
  // nome do nosso proprio WhatsApp ("vendas honest") e nao dava para trocar. Grava o nome na
  // agenda (que manda no nome exibido na lista), no cliente do chat e na conversa. Se vier
  // customerId, a agenda fica vinculada ao cliente do Integra.
  app.post("/api/integra-chat/conversations/:id/nome", authenticateUser, async (req: any, res: any) => {
    try {
      const c = await conversa(String(req.params.id));
      if (!c) return res.status(404).json({ error: "Conversa não encontrada" });
      const nome = String(req.body?.nome || "").trim().slice(0, 120);
      if (!nome) return res.status(400).json({ error: "Informe o nome" });
      const k = chave(c.customer_phone);
      if (k.fim.length < 8) return res.status(400).json({ error: "Conversa sem telefone válido" });
      await garantir();
      let customerId: string | null = null;
      if (req.body?.customerId) {
        const cr: any = await db.execute(sql`SELECT id FROM customers WHERE id = ${String(req.body.customerId)} LIMIT 1`);
        customerId = cr.rows?.[0]?.id ? String(cr.rows[0].id) : null;
        if (!customerId) return res.status(400).json({ error: "Cliente do Integra não encontrado" });
      }
      const up: any = customerId
        ? await db.execute(sql`UPDATE phonebook_contacts SET name = ${nome}, customer_id = ${customerId}, updated_at = now()
            WHERE right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), 8) = ${k.fim} RETURNING id`)
        : await db.execute(sql`UPDATE phonebook_contacts SET name = ${nome}, updated_at = now()
            WHERE right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'), 8) = ${k.fim} RETURNING id`);
      if (!(up.rows || []).length) {
        await db.execute(sql`INSERT INTO phonebook_contacts (name, phone, customer_id)
          VALUES (${nome}, ${"55" + dig(c.customer_phone).replace(/^55/, "")}, ${customerId})`);
      }
      await db.execute(sql`UPDATE chat_conversations SET customer_name = ${nome} WHERE id = ${String(req.params.id)}`);
      if (c.customer_id) { try { await db.execute(sql`UPDATE chat_customers SET name = ${nome} WHERE id = ${String(c.customer_id)}`); } catch { } }
      res.json({ ok: true, nome, customerId });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Busca de clientes do Integra para vincular a conversa (nome, fantasia, razao social ou CPF/CNPJ).
  app.get("/api/integra-chat/clientes-busca", authenticateUser, async (req: any, res: any) => {
    try {
      const q = String(req.query?.q || "").trim();
      if (q.length < 2) return res.json({ clientes: [] });
      const d = dig(q);
      const like = "%" + q + "%";
      const r: any = await db.execute(sql`SELECT id, name, fantasy_name, coalesce(nullif(cnpj,''), cpf) AS documento, city
        FROM customers
        WHERE coalesce(is_active, true) = true AND (
          name ILIKE ${like} OR fantasy_name ILIKE ${like} OR company_name ILIKE ${like}
          OR (${d.length >= 5} AND regexp_replace(coalesce(cnpj, cpf, ''), '[^0-9]', '', 'g') LIKE ${"%" + d + "%"}))
        ORDER BY (fantasy_name ILIKE ${q + "%"} OR name ILIKE ${q + "%"}) DESC, coalesce(nullif(fantasy_name,''), name)
        LIMIT 8`);
      res.json({ clientes: (r.rows || []).map((x: any) => ({ id: x.id, nome: String(x.fantasy_name || "").trim() || x.name, razao: x.name, documento: x.documento, cidade: x.city })) });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });
}
