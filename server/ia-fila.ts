// ============================================================================
// INTEGRA 2.0 — IA de Atendimento · Fila e repasse dirigido (ia-fila)
//
// Regra de negocio implementada aqui:
//   1. Enquanto a IA esta atendendo, NENHUM atendente pode interromper a conversa.
//   2. A conversa so e liberada quando a IA chama transferir_humano.
//   3. Ao liberar, o caso vai para a PRIMEIRA LINHA em rodizio: um pedido para a
//      Leticia, o proximo para o Joao Pedro, o seguinte para a Leticia de novo. So quem
//      esta da vez recebe o aviso no WhatsApp; o outro pode assumir se quiser.
//   4. Se quem foi notificado nao responder em ia_handoff_min (padrao 15 min),
//      o caso sobe para a COORDENACAO (Cinthia e Flavio), que sao avisados juntos.
//      A conversa nao muda de dono: continua aberta para a primeira linha.
//   5. Dia nao util, ou primeira linha toda offline: a conversa fica reservada ao dono
//      da carteira, que e avisado, e o cliente ouve que o retorno vem em breve.
//
// Presenca: o sistema tem DOIS mecanismos independentes (chat_agents.status, do
// heartbeat do ChatCenter, e users.last_seen_at, do ping do Layout). Aqui vale
// online em QUALQUER um dos dois — evita conversa parada porque o atendente
// fechou a aba do ChatCenter mas continua trabalhando no Integra.
//
// Wiring em server/index.ts:  import { registerIaFila } from "./ia-fila";  registerIaFila(app);
//
// Chaves (system_settings):
//   ia_front_line     : 'on'|'off'  -> IA atende sozinha (trava o atendente)
//   ia_handoff_min    : minutos ate escalar para a coordenacao (padrao 15)
//   ia_handoff_rodizio: user_id de quem levou o ultimo aviso (ponteiro do rodizio)
//   ia_carteira_padrao: users.id que vira dono do cliente NOVO cadastrado pela IA
//   ia_notifica_wa    : 'on'|'off'  -> avisa o atendente por WhatsApp (padrao on)
//   ia_trava_admin    : 'on'|'off'  -> se 'on', nem admin escreve por cima da IA (padrao off)
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

const ONLINE_MIN_DEFAULT = 3; // mesma janela usada pelo lead-capture

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}

async function setSetting(key: string, value: string): Promise<void> {
  try {
    await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, 'ia-fila')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`);
  } catch {}
}

// Marca a conversa como "ja transferida pela IA para um humano". A partir dai a
// responsabilidade de FINALIZAR e do atendente: a conversa deixa de ser encerrada
// automaticamente e passa a receber o lembrete de finalizacao.
// Fica em system_settings (tabela que sempre existe) para os SELECTs de outros
// modulos nao dependerem da tabela ia_handoff, que e criada sob demanda.
async function marcarTransferida(conversationId: string): Promise<void> {
  await setSetting('ia_transferida:' + conversationId, new Date().toISOString());
}

// Conversa FINALIZADA encerra o ciclo: a IA volta a poder atender esse cliente na
// proxima mensagem dele. Sem isso, uma conversa transferida ficava sem IA por 24h
// (ia_pausa_horas) mesmo depois de finalizada — o cliente escrevia de novo e ninguem
// respondia automaticamente.
export async function liberarIA(conversationId: string): Promise<void> {
  if (!conversationId) return;
  try {
    await db.execute(sql`DELETE FROM system_settings WHERE key IN (${'chat_ai_paused:' + conversationId}, ${'ia_transferida:' + conversationId}, ${'ia_lembrete_ts:' + conversationId})`);
    // ia_robo_avisado NAO e limpo aqui de proposito: a conversa reaberta pelo bot do
    // cliente e a mesma conversa, e a IA precisa continuar muda nela (robo-detector.ts).
  } catch { /* noop */ }
  try {
    await db.execute(sql`DELETE FROM ia_handoff WHERE conversation_id = ${conversationId}`);
  } catch { /* a tabela pode ainda nao existir */ }
}

// ---------------------------------------------------------------------------
// Telefone: leitura canonica
// ---------------------------------------------------------------------------
// No Brasil o mesmo celular chega de tres jeitos: 5562999883656 (13, com o 9),
// 556299883656 (12, sem o 9) e as vezes 62999883656 / 99883656 (sem o 55).
// Comparar string com string quebra. A chave canonica e DDD + ULTIMOS 8 DIGITOS,
// que e igual nas duas formas.
export function chaveTelefone(v: any): string {
  let d = String(v || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2); // tira o pais
  if (d.length < 10) return d.slice(-8);                    // sem DDD: so os 8
  return d.slice(0, 2) + d.slice(-8);                       // DDD + 8 finais
}

// Dois numeros sao o mesmo celular? (ignora +55, 9o digito, mascara e espacos)
export function mesmoTelefone(a: any, b: any): boolean {
  const x = chaveTelefone(a), y = chaveTelefone(b);
  return !!x && x.length >= 8 && x === y;
}

// Algum da lista bate com o telefone?
export function telefoneNaLista(phone: any, lista: string): boolean {
  const alvo = chaveTelefone(phone);
  if (!alvo) return false;
  return String(lista || '').split(/[,;\s]+/).map(x => chaveTelefone(x)).filter(Boolean).includes(alvo);
}

const PLACEHOLDERS = ['chatgpt-ai', 'instagram', 'system', 'auto', 'reconcile', 'unknown-vendor', ''];

export async function ensureFilaTable(): Promise<void> {
  try {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS ia_handoff (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id varchar UNIQUE,
      customer_phone varchar,
      owner_user_id varchar,
      target_user_id varchar,
      target_agent_id varchar,
      exclusivo boolean DEFAULT false,
      motivo text,
      status varchar DEFAULT 'waiting',
      notified_at timestamptz DEFAULT now(),
      deadline_at timestamptz,
      answered_at timestamptz,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    )`);
    // Cadeia de ENTRADA (14/12/2026): etapa = 'dono' | 'rodizio'; origem = 'entrada' | null (pedido da IA).
    await db.execute(sql`ALTER TABLE ia_handoff ADD COLUMN IF NOT EXISTS etapa varchar`);
    await db.execute(sql`ALTER TABLE ia_handoff ADD COLUMN IF NOT EXISTS origem varchar`);
  } catch (e: any) { console.error('[IA-FILA] ensure table', e?.message || e); }
}

// ---------------------------------------------------------------------------
// Presenca
// ---------------------------------------------------------------------------

// Online = heartbeat do ChatCenter (chat_agents.status) OU ping do Layout
// (users.last_seen_at dentro da janela). Basta um dos dois.
export async function usuarioOnline(userId: string): Promise<boolean> {
  if (!userId) return false;
  const mins = Math.max(1, parseInt(process.env.LEAD_ONLINE_MINUTES || String(ONLINE_MIN_DEFAULT), 10) || ONLINE_MIN_DEFAULT);
  try {
    const r: any = await db.execute(sql`
      SELECT 1 FROM chat_agents WHERE user_id = ${userId} AND status = 'online' AND coalesce(is_active, true) = true
      UNION ALL
      SELECT 1 FROM users WHERE id = ${userId} AND coalesce(is_active, true) = true
        AND last_seen_at IS NOT NULL AND last_seen_at > now() - make_interval(mins => ${mins})
      LIMIT 1`);
    return !!r.rows?.[0];
  } catch { return false; }
}

// Atendentes disponiveis agora (chat_agents online, ou com dono online pelo ping do Layout).
async function agentesDisponiveis(excluirAgentId?: string): Promise<Array<{ agent_id: string; user_id: string | null; name: string; phone: string | null }>> {
  const mins = Math.max(1, parseInt(process.env.LEAD_ONLINE_MINUTES || String(ONLINE_MIN_DEFAULT), 10) || ONLINE_MIN_DEFAULT);
  try {
    const r: any = await db.execute(sql`
      SELECT a.id AS agent_id, a.user_id, a.name, coalesce(a.phone, u.phone) AS phone, t.ult
      FROM chat_agents a
      LEFT JOIN users u ON u.id = a.user_id
      LEFT JOIN LATERAL (
        SELECT max(last_attended_at) AS ult FROM chat_conversations WHERE assigned_agent_id = a.id
      ) t ON true
      WHERE coalesce(a.is_active, true) = true
        AND (
          a.status = 'online'
          OR (u.id IS NOT NULL AND coalesce(u.is_active, true) = true
              AND u.last_seen_at IS NOT NULL AND u.last_seen_at > now() - make_interval(mins => ${mins}))
        )
      ORDER BY t.ult ASC NULLS FIRST, a.name`);
    const rows = (r.rows || []) as any[];
    return rows.filter(x => !excluirAgentId || String(x.agent_id) !== String(excluirAgentId));
  } catch { return []; }
}

// chat_agents correspondente a um usuario do sistema.
async function agentDoUsuario(userId: string): Promise<{ agent_id: string; name: string; phone: string | null } | null> {
  try {
    const r: any = await db.execute(sql`SELECT a.id AS agent_id, a.name, coalesce(a.phone, u.phone) AS phone
      FROM chat_agents a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.user_id = ${userId} AND coalesce(a.is_active, true) = true LIMIT 1`);
    return r.rows?.[0] || null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Equipe de atendimento (nov/2026)
// ---------------------------------------------------------------------------
// Decisao do Flavio: o pedido de "falar com uma pessoa" NAO vai para quem estiver
// online nem para o dono da carteira. Vai para a PRIMEIRA LINHA, UM DE CADA VEZ,
// alternando (ver `proximoDaVez`). Se em `ia_handoff_min` minutos ninguem atender, o
// caso sobe para a ESCALACAO (Cinthia e Flavio, os dois juntos). Vendedor de carteira
// externo e administrativo nao entram nesse fluxo.
//
// DEZ/2026 — a primeira linha deixou de ser uma dupla fixa. Antes era so a Leticia e o
// Joao Pedro; agora e TODO O TELEMARKETING (users.role = 'telemarketing', ativo e com
// chat_agent). O rodizio continua igual: um pedido para cada pessoa, na ordem do nome,
// e quem esta offline perde a vez. Entra alguem novo no time, entra no rodizio sozinho.
//
// As duas listas sao configuraveis sem deploy (aceitam e-mail, user_id, ou a palavra
// `telemarketing`, que se expande no time inteiro): `ia_handoff_equipe` e
// `ia_handoff_escalacao`. Misturar vale: 'telemarketing,fulano@...' poe o fulano no fim.
// Regra do Flavio (14/12/2026): primeira linha = Robson, Leticia, Maria Clara, Maria Elisa e
// Luiza (lista FIXA, por e-mail: a palavra 'telemarketing' puxava tambem um admin marcado como
// telemarketing). Escalacao = Flavio, Cinthia e Lanusse.
const EQUIPE_PADRAO = 'robsonpuc1@gmail.com,leticia@bebahonest.com.br,mariaclara.solersilva@gmail.com,mariaelisa.solersilva@gmail.com,luiza@bebahonest.com.br';
const ESCALACAO_PADRAO = 'flavio@bebahonest.com.br,cinthiamarque90@gmail.com,lanucy@bebahonest.com.br';

export type MembroEquipe = { user_id: string; agent_id: string | null; name: string; phone: string | null; online: boolean };

/** Monta um membro da equipe (chat_agent, telefone, nome, presenca) a partir do user_id. */
async function montaMembro(userId: string, rotulo: string): Promise<MembroEquipe> {
  const a = await agentDoUsuario(userId);
  let phone = a?.phone || null;
  let name = a?.name || '';
  if (!phone || !name) {
    try {
      const uu: any = await db.execute(sql`SELECT coalesce(first_name,'') || ' ' || coalesce(last_name,'') AS n, phone, email FROM users WHERE id = ${userId} LIMIT 1`);
      name = name || String(uu.rows?.[0]?.n || '').trim() || String(uu.rows?.[0]?.email || '');
      phone = phone || uu.rows?.[0]?.phone || null;
    } catch { /* sem dados extras, segue com o que tem */ }
  }
  return { user_id: userId, agent_id: a?.agent_id ? String(a.agent_id) : null, name: name || rotulo, phone, online: await usuarioOnline(userId) };
}

/**
 * Todo o telemarketing ativo, em ordem de nome (ordem ESTAVEL — e ela que da a vez).
 *
 * MESMA REGRA do lead-capture (`ehTelemarketing`): vale o papel OU o tipo de vendedor.
 * Muita gente do time esta cadastrada como role 'vendedor' com seller_type
 * 'telemarketing' — e o que a etiqueta "Telemarketing" da tela de usuarios mostra.
 * Olhar so o `role` deixava Luiza, Maria Clara e Maria Elisa de fora.
 */
async function usuariosTelemarketing(): Promise<string[]> {
  try {
    const r: any = await db.execute(sql`SELECT id FROM users
      WHERE (role = 'telemarketing' OR seller_type = 'telemarketing')
        AND coalesce(is_active, true) = true
      ORDER BY lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), lower(coalesce(email, '')), id`);
    return (r.rows || []).map((x: any) => String(x.id));
  } catch (e: any) { console.error('[IA-FILA] telemarketing:', e?.message || e); return []; }
}

/**
 * Resolve uma lista de e-mails/ids/`telemarketing` em pessoas com chat_agent e telefone.
 * Quem nao for encontrado e simplesmente ignorado — a lista nunca derruba o handoff.
 */
async function resolverEquipe(chave: string, padrao: string): Promise<MembroEquipe[]> {
  const bruto = String(await getSetting(chave, padrao) || padrao);
  const itens = bruto.split(',').map(x => x.trim()).filter(Boolean);
  const out: MembroEquipe[] = [];
  for (const item of itens) {
    try {
      // Palavra-chave: o time de telemarketing inteiro, na ordem do nome.
      if (/^telemarketing$/i.test(item)) {
        const ids = await usuariosTelemarketing();
        if (!ids.length) console.warn(`[IA-FILA] ${chave}: nenhum usuario com role 'telemarketing' ativo`);
        for (const id of ids) {
          if (out.some(m => m.user_id === id)) continue;
          out.push(await montaMembro(id, 'telemarketing'));
        }
        continue;
      }
      const u: any = item.includes('@')
        ? await db.execute(sql`SELECT id FROM users WHERE lower(email) = ${item.toLowerCase()} AND coalesce(is_active, true) = true LIMIT 1`)
        : await db.execute(sql`SELECT id FROM users WHERE id = ${item} AND coalesce(is_active, true) = true LIMIT 1`);
      const userId = u.rows?.[0]?.id ? String(u.rows[0].id) : null;
      if (!userId) { console.warn(`[IA-FILA] ${chave}: "${item}" nao encontrado ou inativo`); continue; }
      if (out.some(m => m.user_id === userId)) continue;
      out.push(await montaMembro(userId, item));
    } catch (e: any) { console.error(`[IA-FILA] ${chave} "${item}":`, e?.message || e); }
  }
  // A ORDEM DA CONFIGURACAO E PRESERVADA de proposito (nov/2026). Antes esta lista era
  // reordenada por "online primeiro, depois quem atendeu ha mais tempo" — o que torna o
  // rodizio imprevisivel. Quem decide a vez agora e `proximoDaVez()`, que anda na ordem
  // configurada em `ia_handoff_equipe`. Mexer na ordenacao aqui quebra o rodizio.
  return out;
}

export async function primeiraLinha(): Promise<MembroEquipe[]> { return resolverEquipe('ia_handoff_equipe', EQUIPE_PADRAO); }
export async function escalacao(): Promise<MembroEquipe[]> { return resolverEquipe('ia_handoff_escalacao', ESCALACAO_PADRAO); }

// ---------------------------------------------------------------------------
// Rodizio da primeira linha (decisao do Flavio, nov/2026)
// ---------------------------------------------------------------------------
//
// UM DE CADA VEZ, dando a volta no time de telemarketing na ordem do nome: o primeiro
// pedido para a primeira pessoa, o proximo para a segunda, e quando a lista acaba volta
// ao começo. SO UMA pessoa e avisada por pedido; antes a dupla inteira recebia todos os
// avisos e ninguem sabia de quem era a vez. A volta e CONTINUA: nao reinicia a cada dia,
// para a divisao fechar justa no mes.
//
// Quem esta offline PERDE A VEZ: o aviso vai para o proximo online e a vez conta como
// usada, senao o rodizio travava esperando quem faltou. Quando NINGUEM do time esta
// online, ninguem e avisado aqui — a conversa cai na regra de "sem atendente", que
// reserva o caso ao dono da carteira e, passados `ia_handoff_min`, avisa a coordenacao.
//
// A conversa NAO fica trancada: quem nao foi avisado tambem pode assumir se quiser
// (exclusivo = false). O rodizio decide quem RECEBE O TOQUE, nao quem tem permissao.
//
// O ponteiro fica em system_settings['ia_handoff_rodizio'] = user_id de quem levou a
// ultima. Gravar ali o id de alguem faz a vez seguinte ser da proxima pessoa da lista;
// apagar a chave faz o proximo pedido voltar para o primeiro nome do time.
const CHAVE_RODIZIO = 'ia_handoff_rodizio';

async function proximoDaVez(equipe: MembroEquipe[]): Promise<MembroEquipe | null> {
  const fila = equipe.filter(m => m.agent_id);
  if (!fila.length) return null;
  const ultimo = await getSetting(CHAVE_RODIZIO, '');
  const i = fila.findIndex(m => m.user_id === ultimo);
  // Comeca LOGO DEPOIS de quem levou a ultima. Se o ponteiro nao casa com ninguem da
  // lista (primeira vez, ou a equipe mudou), i = -1 e a volta comeca no primeiro.
  for (let p = 1; p <= fila.length; p++) {
    const cand = fila[(i + p) % fila.length];
    if (cand.online) return cand;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Carteira
// ---------------------------------------------------------------------------

// Dono da carteira a partir do telefone do cliente (casa pelos ultimos 8 digitos,
// mesma regra do storage.getCustomerByPhone). Retorna users.id ou null.
export async function donoDaCarteira(phone: string): Promise<string | null> {
  const alvo = chaveTelefone(phone);
  if (alvo.length < 8) return null;
  const last8 = alvo.slice(-8);
  try {
    // Busca pelos 8 finais (indice barato) e confere DDD no JS — 8 digitos sozinhos
    // repetem entre DDDs diferentes e casariam o cliente errado.
    const r: any = await db.execute(sql`SELECT c.seller_id, c.phone FROM customers c
      WHERE RIGHT(REGEXP_REPLACE(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = ${last8}
        AND c.seller_id IS NOT NULL
      ORDER BY c.updated_at DESC NULLS LAST LIMIT 20`);
    const cand = (r.rows || []).find((x: any) => mesmoTelefone(x.phone, phone));
    const s = cand?.seller_id;
    if (!s) return null;
    const sid = String(s);
    if (PLACEHOLDERS.includes(sid)) return null;
    // Precisa ser um usuario real do sistema (codigos omie-vendor-* nao logam no ChatCenter).
    const u: any = await db.execute(sql`SELECT id FROM users WHERE id = ${sid} AND coalesce(is_active, true) = true LIMIT 1`);
    return u.rows?.[0]?.id ? sid : null;
  } catch { return null; }
}

// Carteira padrao para cliente NOVO cadastrado pela IA (decisao do Flavio: Honest 1).
export async function carteiraPadrao(): Promise<string> {
  return await getSetting('ia_carteira_padrao', '58f7ba0b-dcd1-4d0e-abc2-458cdddb2794');
}

// Atendente padrao quando o cliente NAO tem dono de carteira (excecao pedida pelo Flavio):
// a conversa vai para a Leticia N. Config 'ia_atendente_sem_dono' aceita user_id OU email
// (padrao: leticia@bebahonest.com.br) e pode ser trocado sem deploy.
export async function atendenteSemDonoUserId(): Promise<string | null> {
  try {
    const v = String(await getSetting('ia_atendente_sem_dono', 'leticia@bebahonest.com.br')).trim();
    if (!v) return null;
    if (v.includes('@')) {
      const u: any = await db.execute(sql`SELECT id FROM users WHERE lower(email) = ${v.toLowerCase()} AND coalesce(is_active, true) = true LIMIT 1`);
      return u.rows?.[0]?.id ? String(u.rows[0].id) : null;
    }
    return v;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Dia util / feriado
// ---------------------------------------------------------------------------

// Feriados nacionais de data FIXA (MM-DD). Os moveis (Carnaval, Sexta-Santa,
// Corpus Christi) e os municipais entram na lista 'ia_feriados' (YYYY-MM-DD).
const FERIADOS_FIXOS = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '12-25'];

function partesBR(d: Date): { iso: string; dow: number } {
  const iso = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); // YYYY-MM-DD
  const nome = d.toLocaleDateString('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { iso, dow: map[nome] ?? 1 };
}

export async function ehDiaUtil(d: Date = new Date()): Promise<boolean> {
  const { iso, dow } = partesBR(d);
  const dias = (await getSetting('ia_dias_uteis', '1,2,3,4,5')).split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  if (!dias.includes(String(dow))) return false;
  if (FERIADOS_FIXOS.includes(iso.slice(5))) return false;
  const extras = (await getSetting('ia_feriados', '')).split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  return !extras.includes(iso);
}

// Nome amigavel do proximo dia util ("amanha", "na segunda-feira", ...).
export async function proximoDiaUtilTexto(): Promise<string> {
  const nomes = ['domingo', 'segunda-feira', 'terca-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sabado'];
  for (let i = 1; i <= 10; i++) {
    const d = new Date(Date.now() + i * 24 * 3600 * 1000);
    if (await ehDiaUtil(d)) {
      const { dow } = partesBR(d);
      return i === 1 ? 'amanha' : ('na ' + nomes[dow]);
    }
  }
  return 'no proximo dia util';
}

// ---------------------------------------------------------------------------
// Etiqueta "Aguardando resposta"
// ---------------------------------------------------------------------------

const LABEL_AGUARDANDO = '\u23F3 Aguardando resposta';

async function labelAguardandoId(): Promise<string | null> {
  try {
    const r: any = await db.execute(sql`SELECT id FROM chat_labels WHERE name = ${LABEL_AGUARDANDO} LIMIT 1`);
    if (r.rows?.[0]?.id) return String(r.rows[0].id);
    const ins: any = await db.execute(sql`INSERT INTO chat_labels (name, color, created_by, created_by_name)
      VALUES (${LABEL_AGUARDANDO}, '#f59e0b', 'system', 'IA') RETURNING id`);
    return ins.rows?.[0]?.id ? String(ins.rows[0].id) : null;
  } catch { return null; }
}

// Marca a conversa como "aguardando resposta" (etiqueta) e deixa a mensagem de
// sistema NAO lida, para o atendente ver o badge no ChatCenter.
export async function marcarAguardando(conversationId: string, texto: string): Promise<void> {
  try {
    const lid = await labelAguardandoId();
    if (lid) await db.execute(sql`INSERT INTO chat_conversation_labels (conversation_id, label_id)
      VALUES (${conversationId}, ${lid}) ON CONFLICT DO NOTHING`);
  } catch {}
  try {
    await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
      VALUES (${conversationId}, 'system', 'system', ${texto}, 'text', false)`);
  } catch {}
}

// ---------------------------------------------------------------------------
// Lembrete: conversa aberta pelo atendente que ficou esquecida
// ---------------------------------------------------------------------------

export async function lembreteTick(): Promise<{ ran: boolean; lembradas: number; detalhes: any[] }> {
  const detalhes: any[] = [];
  let lembradas = 0;
  try {
    if ((await getSetting('ia_lembrete_on', 'on')) !== 'on') return { ran: false, lembradas: 0, detalhes };
    await ensureFilaTable();
    const mins = Math.max(5, parseInt(await getSetting('ia_lembrete_min', '120'), 10) || 120);
    const repeteH = Math.max(1, parseInt(await getSetting('ia_lembrete_repete_h', '24'), 10) || 24);
    // Duas origens entram no lembrete: (a) conversa ABERTA pelo atendente e
    // (b) conversa TRANSFERIDA pela IA — nos dois casos quem finaliza e a pessoa.
    const r: any = await db.execute(sql`SELECT c.id, c.customer_name, c.customer_phone,
        (s.key IS NOT NULL) AS veio_da_ia
      FROM chat_conversations c
      LEFT JOIN system_settings s ON s.key = 'ia_transferida:' || c.id
      WHERE (coalesce(c.initiated_by::text, 'customer') = 'user' OR s.key IS NOT NULL)
        AND c.status <> 'resolved'
        AND c.last_message_time IS NOT NULL
        -- ⏰ last_message_time agora guarda o INSTANTE em UTC (Fase 3 do fuso), igual a
        -- chat_messages.created_at. Comparacao com now() puro, sem conversao de fuso.
        AND c.last_message_time < now() - make_interval(mins => ${mins})
        -- E ninguem escreveu nada na conversa nesse periodo (created_at aqui e UTC de verdade).
        AND NOT EXISTS (
          SELECT 1 FROM chat_messages m
          WHERE m.conversation_id = c.id
            AND m.created_at > now() - make_interval(mins => ${mins}))
      ORDER BY c.last_message_time ASC LIMIT 20`);
    for (const c of (r.rows || []) as any[]) {
      const k = 'ia_lembrete_ts:' + c.id;
      const ultimo = await getSetting(k, '');
      if (ultimo) {
        const t = Date.parse(ultimo);
        if (!isNaN(t) && (Date.now() - t) < repeteH * 3600 * 1000) continue;
      }
      const origem = c.veio_da_ia ? 'transferida pela IA' : 'aberta por voce';
      await marcarAguardando(String(c.id),
        `[IA] Esta conversa com ${c.customer_name || c.customer_phone || 'o cliente'} (${origem}) continua aberta e sem movimento. Se o atendimento terminou, finalize a conversa; se ainda falta algo, retome com o cliente.`);
      try {
        await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${k}, ${new Date().toISOString()}, 'ia-fila')
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`);
      } catch {}
      lembradas++;
      detalhes.push({ conv: c.id });
      console.log(`[IA-FILA] lembrete de finalizacao conv=${c.id}`);
    }
  } catch (e: any) { console.error('[IA-FILA] lembrete', e?.message || e); }
  return { ran: true, lembradas, detalhes };
}

// ---------------------------------------------------------------------------
// Notificacao
// ---------------------------------------------------------------------------

/**
 * Telefone para o atendente CHAMAR o cliente, ja formatado. Prefere o que veio no handoff;
 * se ali estiver um id do Instagram (`ig:` ou digitos demais), busca o WhatsApp que o
 * cliente informou na conversa. Devolve null quando nao existe contato nenhum — e nesse
 * caso o aviso sai sem a linha, em vez de mandar o atendente ligar para um id.
 */
async function contatoParaAtendente(conversationId: string, phone: string): Promise<string | null> {
  const { normalizarWhatsappBR, formatarFoneBR, whatsappDaConversa } = await import('./ig-whatsapp');
  const direto = normalizarWhatsappBR(String(phone || '').replace(/^ig:/i, ''));
  if (direto) return formatarFoneBR(direto);
  try {
    const wa = await whatsappDaConversa(conversationId);
    if (wa) return formatarFoneBR(wa);
  } catch { /* sem numero, o aviso vai sem a linha de contato */ }
  return null;
}

/**
 * Manda o aviso no WhatsApp de quem vai atender.
 *
 * DEZ/2026 — duas coisas que faltavam aqui:
 *
 * 1. ROTA DE AVISO INTERNO. Ia direto pelo `sendUmblerTalkText`, que cai no canal de
 *    saida padrao. Aviso interno nao e conversa com cliente: usa `enviarInterno`, que
 *    tenta os canais comuns primeiro, pula canal fora do ar, e deixa o oficial por
 *    ultimo — atendente nao tem janela de 24h aberta com o numero oficial.
 *
 * 2. O NONO DIGITO. Varios cadastros estao com DDD + 8 digitos (ex.: 62 9941-9122),
 *    formato antigo de celular. O envio so acrescenta o 55 na frente, nao insere o 9,
 *    e o aviso morria calado. Aqui, se a primeira tentativa falha e o numero tem cara
 *    de celular antigo (10 digitos, o primeiro depois do DDD e 9), tenta de novo com o
 *    nono digito. Nao adivinha nada no cadastro: so tenta a segunda forma e registra
 *    qual funcionou, para dar para corrigir o cadastro depois com certeza.
 */
async function avisarPorWhatsapp(phone: string, texto: string, quem: string): Promise<boolean> {
  const { enviarInterno } = await import('./envio-texto');
  const digitos = String(phone || '').replace(/\D/g, '');
  if (!digitos) return false;
  try {
    const r = await enviarInterno(digitos, texto);
    if (r?.success) return true;
    // Celular no formato antigo: 55 + DDD + 8 digitos (ou DDD + 8, sem o 55).
    const sem55 = digitos.startsWith('55') ? digitos.slice(2) : digitos;
    if (sem55.length === 10 && sem55[2] === '9') {
      const comNove = '55' + sem55.slice(0, 2) + '9' + sem55.slice(2);
      const r2 = await enviarInterno(comNove, texto);
      if (r2?.success) {
        console.warn(`[IA-FILA] aviso de ${quem} so passou com o nono digito: cadastro ${digitos} -> ${comNove}. Corrigir o telefone no cadastro.`);
        return true;
      }
      console.error(`[IA-FILA] aviso de ${quem} falhou nas duas formas (${digitos} e ${comNove}): ${r2?.error || r?.error}`);
      return false;
    }
    console.error(`[IA-FILA] aviso de ${quem} falhou (${digitos}): ${r?.error}`);
    return false;
  } catch (e: any) { console.error('[IA-FILA] aviso', e?.message || e); return false; }
}

async function avisarAtendente(phone: string | null, nome: string, clienteNome: string, exclusivo: boolean, contatoCliente?: string | null): Promise<void> {
  if (!phone) return;
  if ((await getSetting('ia_notifica_wa', 'on')) !== 'on') return;
  // O contato vai NO AVISO (nov/2026). Antes o atendente recebia so o nome e tinha de
  // caçar o telefone na tela — e numa conversa vinda do Instagram nao havia telefone
  // nenhum para achar. Agora o numero que o cliente informou viaja junto.
  const comoFalar = contatoCliente ? `\n📱 Chame no WhatsApp: ${contatoCliente}` : '';
  const msg = exclusivo
    ? `🔔 ${nome}, o cliente *${clienteNome}* pediu para falar com uma pessoa e a conversa é SUA (carteira). Ela está aguardando atendimento no ChatCenter.${comoFalar}`
    : `🔔 ${nome}, o cliente *${clienteNome}* pediu para falar com uma pessoa. A conversa está aguardando atendimento no ChatCenter.${comoFalar}`;
  await avisarPorWhatsapp(phone, msg, nome);
}

/** Aviso da ESCALACAO: a primeira linha nao respondeu no prazo. */
async function avisarEscalacao(phone: string | null, nome: string, clienteNome: string, minutos: number, contatoCliente?: string | null): Promise<void> {
  if (!phone) return;
  if ((await getSetting('ia_notifica_wa', 'on')) !== 'on') return;
  const comoFalar = contatoCliente ? `\n📱 Chame no WhatsApp: ${contatoCliente}` : '';
  const msg = `⏫ ${nome}, o cliente *${clienteNome}* pediu para falar com uma pessoa e ninguem da primeira linha respondeu em ${minutos} min. A conversa está no ChatCenter.${comoFalar}`;
  await avisarPorWhatsapp(phone, msg, nome + ' (escalacao)');
}

async function nomeDoCliente(conversationId: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT coalesce(customer_name, customer_phone, 'cliente') AS n FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
    return String(r.rows?.[0]?.n || 'cliente');
  } catch { return 'cliente'; }
}

async function msgSistema(conversationId: string, texto: string): Promise<void> {
  try {
    await db.execute(sql`INSERT INTO chat_messages (conversation_id, sender_id, sender_type, content, message_type, is_read)
      VALUES (${conversationId}, 'system', 'system', ${texto}, 'text', true)`);
  } catch {}
}

// ---------------------------------------------------------------------------
// Repasse dirigido (chamado pela ferramenta transferir_humano)
// ---------------------------------------------------------------------------

async function atribuir(conversationId: string, agentId: string): Promise<void> {
  try {
    await db.execute(sql`UPDATE chat_conversations
      SET assigned_agent_id = ${agentId}, status = 'assigned',
          last_attended_at = now(),
          updated_at = now()
      WHERE id = ${conversationId}`);
  } catch (e: any) { console.error('[IA-FILA] atribuir', e?.message || e); }
}

export async function handoffParaHumano(conversationId: string, phone: string, motivo?: string): Promise<{ ok: boolean; alvo?: string; exclusivo?: boolean; erro?: string; foraExpediente?: boolean; retorno?: string; semAtendente?: boolean }> {
  try {
    await ensureFilaTable();
    const minutos = Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15);
    const cliente = await nomeDoCliente(conversationId);
    // Contato para o atendente chamar. Vem formatado no aviso; `ig:` nunca e contato.
    const contato = await contatoParaAtendente(conversationId, phone);

    // Numero exclusivo de vendedor: o pedido de atendimento vai SO para o dono do numero.
    const excl = await donoExclusivo(conversationId);
    if (excl) {
      await atribuir(conversationId, excl.agent_id);
      await db.execute(sql`INSERT INTO ia_handoff (conversation_id, customer_phone, owner_user_id, target_user_id, target_agent_id, exclusivo, motivo, status, notified_at, deadline_at)
        VALUES (${conversationId}, ${phone}, ${excl.user_id}, ${excl.user_id}, ${excl.agent_id}, true, ${motivo || null}, 'waiting', now(), NULL)
        ON CONFLICT (conversation_id) DO UPDATE SET customer_phone = EXCLUDED.customer_phone, owner_user_id = EXCLUDED.owner_user_id,
          target_user_id = EXCLUDED.target_user_id, target_agent_id = EXCLUDED.target_agent_id, exclusivo = true,
          motivo = EXCLUDED.motivo, status = 'waiting', notified_at = now(), deadline_at = NULL,
          answered_at = NULL, updated_at = now()`);
      await marcarTransferida(conversationId);
      await msgSistema(conversationId, `[IA] Aguardando atendimento de ${excl.name} (número exclusivo).`);
      await avisarAtendente(excl.phone, excl.name, cliente, true, contato);
      await pushUsuario(excl.user_id, conversationId, `Cliente pediu atendimento: ${cliente}`, 'Número exclusivo — aguardando você');
      console.log(`[IA-FILA] conv=${conversationId} -> ${excl.name} (numero exclusivo)`);
      return { ok: true, alvo: excl.name, exclusivo: true };
    }

    const owner = await donoDaCarteira(phone);

    // Sabado, domingo ou feriado: ninguem para assumir agora. A conversa fica marcada
    // como "aguardando resposta" para o dono da carteira (ou para a fila) e a IA avisa
    // o cliente que o retorno acontece no proximo dia util.
    if (!(await ehDiaUtil())) {
      const retorno = await proximoDiaUtilTexto();
      let agentId: string | null = null;
      let nomeAlvo = '';
      if (owner) { const a = await agentDoUsuario(owner); if (a) { agentId = a.agent_id; nomeAlvo = a.name; } }
      if (agentId) await atribuir(conversationId, agentId);
      await db.execute(sql`INSERT INTO ia_handoff (conversation_id, customer_phone, owner_user_id, target_user_id, target_agent_id, exclusivo, motivo, status, notified_at, deadline_at)
        VALUES (${conversationId}, ${phone}, ${owner}, ${owner}, ${agentId}, false, ${motivo || null}, 'proximo_dia_util', now(), NULL)
        ON CONFLICT (conversation_id) DO UPDATE SET customer_phone = EXCLUDED.customer_phone, owner_user_id = EXCLUDED.owner_user_id,
          target_user_id = EXCLUDED.target_user_id, target_agent_id = EXCLUDED.target_agent_id, exclusivo = false,
          motivo = EXCLUDED.motivo, status = 'proximo_dia_util', notified_at = now(), deadline_at = NULL,
          answered_at = NULL, updated_at = now()`);
      await marcarTransferida(conversationId);
      await marcarAguardando(conversationId,
        `[IA] ${cliente} pediu para falar com uma pessoa fora do expediente (fim de semana/feriado). Foi informado que o retorno acontece ${retorno}.${nomeAlvo ? ' Carteira: ' + nomeAlvo + '.' : ''} Entrar em contato no proximo dia util.`);
      console.log(`[IA-FILA] conv=${conversationId} fora de expediente, retorno ${retorno}`);
      return { ok: true, foraExpediente: true, retorno, alvo: nomeAlvo || undefined };
    }
    let alvoUserId: string | null = null;
    let alvoAgent: { agent_id: string; name: string; phone: string | null } | null = null;
    let exclusivo = false;

    // 👥 PRIMEIRA LINHA — Leticia e Joao Pedro, UM DE CADA VEZ (ver `proximoDaVez`).
    // So quem esta da vez recebe o aviso; o outro continua podendo assumir a conversa
    // se quiser, por isso `exclusivo = false`. O dono da carteira nao entra aqui, nem
    // quem estiver online por acaso.
    const equipe = await primeiraLinha();
    const temEquipe = equipe.some(m => m.agent_id);
    const daVez = await proximoDaVez(equipe);
    if (daVez && daVez.agent_id) {
      alvoUserId = daVez.user_id;
      alvoAgent = { agent_id: daVez.agent_id, name: daVez.name, phone: daVez.phone };
    }

    // Rede de seguranca: SO quando a primeira linha esta vazia ou mal configurada
    // (ninguem com cadastro valido). Se a equipe existe mas ninguem esta online, NAO
    // caimos aqui de proposito — o caso desce para a regra de "sem atendente", que
    // reserva a conversa ao dono da carteira. Pedido de atendimento continua sendo
    // assunto da primeira linha, nao de quem estiver logado por acaso.
    if (!alvoAgent && !temEquipe) {
      if (owner && (await usuarioOnline(owner))) {
        const a = await agentDoUsuario(owner);
        if (a) { alvoUserId = owner; alvoAgent = a; exclusivo = true; }
      }
      if (!alvoAgent) {
        const lista = await agentesDisponiveis();
        if (lista.length) {
          const esc = lista[0];
          alvoUserId = esc.user_id ? String(esc.user_id) : null;
          alvoAgent = { agent_id: String(esc.agent_id), name: esc.name, phone: esc.phone };
        }
      }
      if (alvoAgent) console.warn('[IA-FILA] primeira linha indisponivel — caiu na regra antiga');
    }

    // Ninguem online em dia util: a conversa fica reservada ao DONO da carteira e ele
    // e notificado do mesmo jeito (WhatsApp + etiqueta). O cliente ouve que os
    // atendentes estao ocupados e que sera atendido em breve.
    // DEZ/2026: esta linha tambem ganhou PRAZO. Antes ficava com deadline nulo e nunca
    // escalava — o pedido sumia num limbo silencioso (foi assim que 10 conversas do
    // Instagram ficaram dois meses em espera). Agora, se o time todo estiver offline,
    // a coordenacao e avisada em `ia_handoff_min` igual a qualquer outro caso.
    if (!alvoAgent) {
      let agentId: string | null = null;
      let nomeDono = '';
      let foneDono: string | null = null;
      if (owner) {
        const a = await agentDoUsuario(owner);
        if (a) { agentId = a.agent_id; nomeDono = a.name; foneDono = a.phone; }
        else {
          try {
            const u: any = await db.execute(sql`SELECT coalesce(first_name,'') || ' ' || coalesce(last_name,'') AS n, phone FROM users WHERE id = ${owner} LIMIT 1`);
            nomeDono = String(u.rows?.[0]?.n || '').trim();
            foneDono = u.rows?.[0]?.phone || null;
          } catch {}
        }
      }
      if (agentId) await atribuir(conversationId, agentId);
      await db.execute(sql`INSERT INTO ia_handoff (conversation_id, customer_phone, owner_user_id, target_user_id, target_agent_id, exclusivo, motivo, status, notified_at, deadline_at)
        VALUES (${conversationId}, ${phone}, ${owner}, ${owner}, ${agentId}, false, ${motivo || null}, 'sem_atendente', now(), now() + make_interval(mins => ${minutos}))
        ON CONFLICT (conversation_id) DO UPDATE SET customer_phone = EXCLUDED.customer_phone, owner_user_id = EXCLUDED.owner_user_id,
          target_user_id = EXCLUDED.target_user_id, target_agent_id = EXCLUDED.target_agent_id, exclusivo = false,
          motivo = EXCLUDED.motivo, status = 'sem_atendente', notified_at = now(), deadline_at = EXCLUDED.deadline_at,
          answered_at = NULL, updated_at = now()`);
      await marcarTransferida(conversationId);
      await marcarAguardando(conversationId,
        `[IA] ${cliente} pediu para falar com uma pessoa e nao havia nenhum atendente online. O cliente foi avisado que sera atendido em breve.${nomeDono ? ' Carteira: ' + nomeDono + '.' : ''} Entrar em contato.`);
      await avisarAtendente(foneDono, nomeDono || 'atendente', cliente, false, contato);
      console.log(`[IA-FILA] conv=${conversationId} sem atendente online (dono=${nomeDono || '-'})`);
      return { ok: true, semAtendente: true, alvo: nomeDono || undefined };
    }

    await atribuir(conversationId, alvoAgent.agent_id);
    await db.execute(sql`INSERT INTO ia_handoff (conversation_id, customer_phone, owner_user_id, target_user_id, target_agent_id, exclusivo, motivo, status, notified_at, deadline_at)
      VALUES (${conversationId}, ${phone}, ${owner}, ${alvoUserId}, ${alvoAgent.agent_id}, ${exclusivo}, ${motivo || null}, 'waiting', now(), now() + make_interval(mins => ${minutos}))
      ON CONFLICT (conversation_id) DO UPDATE SET customer_phone = EXCLUDED.customer_phone, owner_user_id = EXCLUDED.owner_user_id,
        target_user_id = EXCLUDED.target_user_id, target_agent_id = EXCLUDED.target_agent_id, exclusivo = EXCLUDED.exclusivo,
        motivo = EXCLUDED.motivo, status = 'waiting', notified_at = now(), deadline_at = EXCLUDED.deadline_at,
        answered_at = NULL, updated_at = now()`);

    await marcarTransferida(conversationId);
    await msgSistema(conversationId, exclusivo
      ? `[IA] Aguardando atendimento de ${alvoAgent.name} (dono da carteira).`
      : `[IA] Aguardando atendimento de ${alvoAgent.name} (vez do rodizio). Sem resposta em ${minutos} min, sobe para a coordenacao.`);
    // SO quem esta da vez recebe o toque. O outro da primeira linha continua podendo
    // assumir a conversa — o rodizio decide quem e avisado, nao quem pode responder.
    await avisarAtendente(alvoAgent.phone, alvoAgent.name, cliente, exclusivo, contato);
    // A vez so e marcada como usada DEPOIS do aviso sair, e so quando quem atendeu veio
    // do rodizio — a rede de seguranca (regra antiga) nao mexe no ponteiro.
    if (daVez) await setSetting(CHAVE_RODIZIO, daVez.user_id);

    console.log(`[IA-FILA] conv=${conversationId} -> ${alvoAgent.name}${daVez ? ' (rodizio)' : ''} prazo=${minutos}min`);
    return { ok: true, alvo: alvoAgent.name, exclusivo };
  } catch (e: any) {
    console.error('[IA-FILA] handoff', e?.message || e);
    return { ok: false, erro: e?.message || String(e) };
  }
}

// ---------------------------------------------------------------------------
// CADEIA DE ENTRADA (regra do Flavio, 14/12/2026)
// ---------------------------------------------------------------------------
//
// Toda conversa que ENTRA pelo cliente (1841, 7169, 2630...) e atendida pela IA. Em
// paralelo, a conversa ganha a tag de um humano responsavel, que e avisado:
//   1) DONO DA CARTEIRA (vendedor externo ou interno) — tag + aviso na hora;
//   2) sem resposta em `ia_handoff_min` (15) min -> RODIZIO da primeira linha online
//      (Robson, Leticia, Maria Clara, Maria Elisa, Luiza);
//   3) sem resposta em mais 15 min -> ESCALACAO (Flavio, Cinthia, Lanusse).
// Cliente sem dono (ou carteira de admin) comeca direto no rodizio. Ninguem do rodizio
// online -> escalacao na hora. Quem ESCREVER na conversa assume (humanoAssumiu encerra a
// cadeia) e a IA sai. A tag nao tira a IA: ver iaComAConversa (origem = 'entrada').
// Desligavel sem deploy: chat_cadeia_entrada = off.

const PAPEIS_SEM_CARTEIRA = ['admin', 'coordinator', 'administrative', 'industria', 'motorista'];

async function donoComAgente(phone: string): Promise<{ user_id: string; agent_id: string; name: string; phone: string | null } | null> {
  const owner = await donoDaCarteira(phone);
  if (!owner) return null;
  try {
    const u: any = await db.execute(sql`SELECT role FROM users WHERE id = ${owner} LIMIT 1`);
    if (PAPEIS_SEM_CARTEIRA.includes(String(u.rows?.[0]?.role || ''))) return null;
  } catch { return null; }
  const a = await agentDoUsuario(owner);
  if (!a?.agent_id) return null;
  let phoneU = a.phone;
  if (!phoneU) { try { const x: any = await db.execute(sql`SELECT phone FROM users WHERE id = ${owner} LIMIT 1`); phoneU = x.rows?.[0]?.phone || null; } catch {} }
  return { user_id: owner, agent_id: String(a.agent_id), name: a.name, phone: phoneU };
}

// Numero exclusivo de vendedor (6422 Leticia, 8875 Gilmar): o "dono" da conversa e o dono do
// numero, sempre — nao entra rodizio nem escalacao para outros atendentes.
async function donoExclusivo(conversationId: string): Promise<{ user_id: string; agent_id: string; name: string; phone: string | null } | null> {
  try {
    const { agenteDoDono } = await import('./canal-exclusivo');
    const a = await agenteDoDono(conversationId);
    if (!a) return null;
    let phoneU: string | null = null;
    try { const x: any = await db.execute(sql`SELECT phone FROM users WHERE id = ${a.userId} LIMIT 1`); phoneU = x.rows?.[0]?.phone || null; } catch {}
    return { user_id: a.userId, agent_id: a.id, name: a.name, phone: phoneU };
  } catch { return null; }
}

async function pushUsuario(userId: string | null, conversationId: string, titulo: string, corpo: string): Promise<void> {
  if (!userId) return;
  try { const { avisarUsuario } = await import('./integra-push'); await avisarUsuario(userId, conversationId, titulo, corpo); } catch {}
}

async function avisarPendente(m: { user_id: string | null; phone: string | null; name: string }, conversationId: string, cliente: string, contato: string | null, etapa: string): Promise<void> {
  const quando = etapa === 'dono' ? 'cliente da SUA carteira' : 'vez do rodizio';
  const comoFalar = contato ? `\n📱 ${contato}` : '';
  if (m.phone && (await getSetting('ia_notifica_wa', 'on')) === 'on') {
    await avisarPorWhatsapp(m.phone, `🔔 ${m.name}, conversa pendente aguardando atendimento: *${cliente}* (${quando}). A IA ja esta atendendo; responda no Integra Chat para assumir.${comoFalar}`, m.name);
  }
  await pushUsuario(m.user_id, conversationId, `Conversa pendente: ${cliente}`, `${quando} — aguardando seu atendimento`);
}

async function gravarCadeia(conversationId: string, phone: string, owner: string | null, alvo: { user_id: string | null; agent_id: string | null }, status: string, etapa: string, minutos: number | null): Promise<void> {
  await db.execute(sql`INSERT INTO ia_handoff (conversation_id, customer_phone, owner_user_id, target_user_id, target_agent_id, exclusivo, motivo, status, notified_at, deadline_at, etapa, origem)
    VALUES (${conversationId}, ${phone}, ${owner}, ${alvo.user_id}, ${alvo.agent_id}, false, 'entrada', ${status}, now(),
      ${minutos ? sql`now() + make_interval(mins => ${minutos})` : sql`NULL`}, ${etapa}, 'entrada')
    ON CONFLICT (conversation_id) DO UPDATE SET customer_phone = EXCLUDED.customer_phone, owner_user_id = EXCLUDED.owner_user_id,
      target_user_id = EXCLUDED.target_user_id, target_agent_id = EXCLUDED.target_agent_id, exclusivo = false,
      motivo = 'entrada', status = EXCLUDED.status, notified_at = now(), deadline_at = EXCLUDED.deadline_at,
      answered_at = NULL, etapa = EXCLUDED.etapa, origem = 'entrada', updated_at = now()`);
}

/** Escalacao imediata (Flavio, Cinthia, Lanusse) — usada quando ninguem do rodizio esta online ou o rodizio venceu. */
async function escalarCadeia(conversationId: string, phone: string, motivoTxt: string): Promise<string[]> {
  { const ex = await donoExclusivo(conversationId); if (ex) return [ex.name]; } // numero exclusivo: fica com o dono
  const chefes = await escalacao();
  const cli = await nomeDoCliente(conversationId);
  const contato = await contatoParaAtendente(conversationId, phone);
  const minutos = Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15);
  await db.execute(sql`UPDATE ia_handoff SET status = 'escalado', etapa = 'escalacao', notified_at = now(), deadline_at = NULL, updated_at = now()
    WHERE conversation_id = ${conversationId}`);
  await msgSistema(conversationId, `[Integra Chat] ${motivoTxt} — avisei ${chefes.length ? chefes.map(c => c.name).join(', ') : 'a coordenacao'}.`);
  for (const c of chefes) {
    await avisarEscalacao(c.phone, c.name, cli, minutos, contato);
    await pushUsuario(c.user_id, conversationId, `Sem atendimento: ${cli}`, `Ninguem respondeu em ${minutos} min`);
  }
  return chefes.map(c => c.name);
}

/** Passa a conversa para o proximo da primeira linha ONLINE (rodizio). Sem ninguem online -> escalacao. */
async function rodizioCadeia(conversationId: string, phone: string, owner: string | null, motivoTxt: string): Promise<string> {
  { const ex = await donoExclusivo(conversationId); if (ex) return ex.name; } // numero exclusivo: fica com o dono
  const minutos = Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15);
  const equipe = await primeiraLinha();
  const daVez = await proximoDaVez(equipe);
  if (!daVez || !daVez.agent_id) {
    // mantem o registro e vai direto para a coordenacao
    await gravarCadeia(conversationId, phone, owner, { user_id: null, agent_id: null }, 'escalado', 'escalacao', null);
    const quem = await escalarCadeia(conversationId, phone, `${motivoTxt} Ninguem da primeira linha online`);
    return quem.join(', ');
  }
  await atribuir(conversationId, String(daVez.agent_id));
  await gravarCadeia(conversationId, phone, owner, { user_id: daVez.user_id, agent_id: String(daVez.agent_id) }, 'waiting', 'rodizio', minutos);
  await setSetting(CHAVE_RODIZIO, daVez.user_id);
  await msgSistema(conversationId, `[Integra Chat] ${motivoTxt} Conversa com ${daVez.name} (vez do rodizio). Sem resposta em ${minutos} min, vai para a coordenacao.`);
  const cli = await nomeDoCliente(conversationId);
  await avisarPendente({ user_id: daVez.user_id, phone: daVez.phone, name: daVez.name }, conversationId, cli, await contatoParaAtendente(conversationId, phone), 'rodizio');
  return daVez.name;
}

/**
 * Inicia a cadeia para uma conversa de ENTRADA sem responsavel. Idempotente: se ja ha
 * cadeia aberta para a conversa, nao faz nada. Nunca lanca.
 */
export async function iniciarCadeiaEntrada(conversationId: string, phone: string): Promise<{ etapa: string; alvo?: string } | null> {
  try {
    if ((await getSetting('chat_cadeia_entrada', 'on')) !== 'on') return null;
    const fone = String(phone || '');
    if (!fone || fone.includes('@g.us')) return null;
    await ensureFilaTable();
    const ab: any = await db.execute(sql`SELECT 1 FROM ia_handoff WHERE conversation_id = ${conversationId}
      AND status IN ('waiting', 'escalado', 'sem_atendente', 'sem_atendente_escalado', 'proximo_dia_util', 'silencioso') LIMIT 1`);
    if (ab.rows?.length) return null;
    const minutos = Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15);
    const cli = await nomeDoCliente(conversationId);
    const contato = await contatoParaAtendente(conversationId, fone);
    const util = await ehDiaUtil();
    const excl = await donoExclusivo(conversationId);
    if (excl) {
      // Sem prazo: nao sobe para rodizio nem coordenacao — o numero e so do dono.
      await atribuir(conversationId, excl.agent_id);
      await gravarCadeia(conversationId, fone, excl.user_id, excl, util ? 'waiting' : 'proximo_dia_util', 'exclusivo', null);
      await msgSistema(conversationId, `[Integra Chat] Número exclusivo de ${excl.name} — avisado(a). A IA está atendendo até ${excl.name} responder.`);
      await avisarPendente(excl, conversationId, cli, contato, 'dono');
      console.log(`[CADEIA] ${conversationId} -> numero exclusivo de ${excl.name}`);
      return { etapa: 'exclusivo', alvo: excl.name };
    }
    const dono = fone.startsWith('ig:') ? null : await donoComAgente(fone);

    // 🔕 REGRA DO FLAVIO (15/12/2026, caso Jaque): o cliente que NAO pediu para falar com
    // uma pessoa nao gera aviso a ninguem. Cliente que so ficou em silencio nao e motivo
    // para chamar rodizio nem coordenacao — quem cuida disso e a propria IA, que retoma o
    // dialogo (server/ia-reengajar.ts). Aqui a cadeia so poe a etiqueta do dono da
    // carteira, sem WhatsApp, sem push e sem prazo. Avisos so pelo transferir_humano
    // (cliente pediu). Volta ao comportamento antigo com chat_cadeia_entrada_avisar = on.
    if ((await getSetting('chat_cadeia_entrada_avisar', 'off')) !== 'on') {
      if (dono) {
        await atribuir(conversationId, dono.agent_id);
        await gravarCadeia(conversationId, fone, dono.user_id, dono, 'proximo_dia_util', 'dono', null);
        await db.execute(sql`UPDATE ia_handoff SET status = 'silencioso', updated_at = now() WHERE conversation_id = ${conversationId}`);
        console.log(`[CADEIA] ${conversationId} -> etiqueta de ${dono.name} (sem aviso)`);
        return { etapa: 'dono_silencioso', alvo: dono.name };
      }
      return null;
    }

    if (dono) {
      await atribuir(conversationId, dono.agent_id);
      if (!util) {
        await gravarCadeia(conversationId, fone, dono.user_id, dono, 'proximo_dia_util', 'dono', null);
        await msgSistema(conversationId, `[Integra Chat] Cliente da carteira de ${dono.name}. Fora do expediente: a IA atende e ${dono.name} foi avisado(a).`);
      } else {
        await gravarCadeia(conversationId, fone, dono.user_id, dono, 'waiting', 'dono', minutos);
        await msgSistema(conversationId, `[Integra Chat] Cliente da carteira de ${dono.name} — avisado(a). A IA esta atendendo; sem resposta em ${minutos} min, vai para o rodizio.`);
      }
      await avisarPendente(dono, conversationId, cli, contato, 'dono');
      console.log(`[CADEIA] ${conversationId} -> dono ${dono.name}`);
      return { etapa: 'dono', alvo: dono.name };
    }
    if (!util) return null; // sem dono e fora do expediente: so a IA
    const alvo = await rodizioCadeia(conversationId, fone, null, 'Cliente sem vendedor responsavel.');
    console.log(`[CADEIA] ${conversationId} -> rodizio ${alvo}`);
    return { etapa: 'rodizio', alvo };
  } catch (e: any) { console.error('[CADEIA] iniciar', e?.message || e); return null; }
}

/**
 * Conversa de entrada sem responsavel em que um HUMANO falou por ultimo (interrompeu a IA
 * ou estava atendendo): a tag vai para essa pessoa. Devolve o nome ou null.
 */
export async function atribuirAoUltimoHumano(conversationId: string): Promise<string | null> {
  try {
    const mins = Math.max(5, parseInt(await getSetting('ia_respeita_atendente_min', '60'), 10) || 60);
    const r: any = await db.execute(sql`SELECT a.id, a.name, m.sender_id FROM chat_messages m
      JOIN chat_agents a ON a.user_id = m.sender_id AND a.is_active = true
      WHERE m.conversation_id = ${conversationId} AND m.sender_type <> 'customer'
        AND coalesce(m.sender_id, '') NOT LIKE 'agent:%' AND coalesce(m.sender_id, '') <> 'system'
        AND m.created_at > now() - make_interval(mins => ${mins})
      ORDER BY m.created_at DESC, (a.status = 'online') DESC, a.created_at DESC LIMIT 1`);
    const x = r.rows?.[0];
    if (!x) return null;
    await atribuir(conversationId, String(x.id));
    await marcarAtendida(conversationId, String(x.sender_id));
    return String(x.name);
  } catch (e: any) { console.error('[CADEIA] ultimo humano', e?.message || e); return null; }
}

// ---------------------------------------------------------------------------
// Permissoes (usadas pelo chat-routes)
// ---------------------------------------------------------------------------

// A IA esta com a conversa agora? (modo front-line ligado e conversa nao transferida)
async function iaComAConversa(conversationId: string): Promise<boolean> {
  if ((await getSetting('ia_front_line', 'off')) !== 'on') return false;
  if ((await getSetting('agents_runtime_mode', 'off')) === 'off') return false;
  // A pausa (setada pelo transferir_humano) e o que tira a conversa da IA. Ela expira em
  // ia_pausa_horas — quando expirar, a IA volta a ser a linha de frente daquela conversa.
  // FASE 0: leitura UNICA da pausa. Antes aqui era `!== ''`, que trata qualquer valor
  // como pausa eterna - enquanto o agente ja voltava a responder apos ia_pausa_horas.
  // As duas partes discordavam sobre a mesma conversa, e ninguem conseguia depurar.
  { const { iaPausadaConsistente } = await import('./mkt-fase0');
    if (await iaPausadaConsistente(conversationId)) return false; }
  // A IA so "esta com" a conversa quando ninguem assumiu e ela esta aberta.
  // Sem esta checagem, QUALQUER conversa sem pausa era considerada da IA — inclusive
  // as ja FINALIZADAS e as que tem um atendente atribuido — e o atendente levava
  // 403 IA_ATENDENDO num chat que a IA nem estava conduzindo.
  try {
    const r: any = await db.execute(sql`SELECT status, assigned_agent_id FROM chat_conversations WHERE id = ${conversationId} LIMIT 1`);
    const row = r.rows?.[0];
    if (!row) return false;
    if (String(row.status || '') === 'resolved') return false;
    const dono = String(row.assigned_agent_id || '');
    if (dono && dono !== 'chatgpt') {
      // Tag colocada pela CADEIA DE ENTRADA (dono da carteira / rodizio avisado) nao e
      // humano atendendo: a IA segue com o cliente ate alguem escrever.
      const e: any = await db.execute(sql`SELECT 1 FROM ia_handoff WHERE conversation_id = ${conversationId}
        AND origem = 'entrada' AND status IN ('waiting', 'escalado', 'proximo_dia_util', 'silencioso') LIMIT 1`);
      if (!e.rows?.length) return false;
    }

    // 👤 QUEM FALOU MANDA. Nem toda mensagem de atendente atribui a conversa a ele: a
    // "Abordagem Pessoa Fisica" e as outras mensagens prontas saem sem dono, e a conversa
    // continuava marcada como da IA — o atendente escrevia com o cliente e no lance
    // seguinte levava "IA atendendo este cliente, ninguem pode escrever por cima dela".
    // Regra do Flavio: a IA nao interfere no atendimento humano; ela so volta pela regra
    // de INATIVIDADE, passados ia_respeita_atendente_min sem ninguem falar.
    const mins = Math.max(5, parseInt(await getSetting('ia_respeita_atendente_min', '60'), 10) || 60);
    const h: any = await db.execute(sql`SELECT 1 FROM chat_messages
      WHERE conversation_id = ${conversationId}
        AND sender_type <> 'customer'
        AND coalesce(sender_id, '') NOT LIKE 'agent:%'
        AND coalesce(sender_id, '') <> 'system'
        AND created_at > now() - make_interval(mins => ${mins})
      LIMIT 1`);
    if (h.rows?.length) return false;
  } catch { return false; } // na duvida, nao trava o atendente
  return true;
}

export async function iaComAConversaPublica(conversationId: string): Promise<boolean> { return iaComAConversa(conversationId); }

export type Veredito = { ok: true } | { ok: false; code: string; message: string };

// Pode ESCREVER nesta conversa?
export async function podeEnviar(conversationId: string, userId: string, role?: string): Promise<Veredito> {
  try {
    { const { podeNoCanal } = await import('./canal-exclusivo'); const v = await podeNoCanal(conversationId, userId, role); if (!v.ok) return { ok: false, code: 'NUMERO_EXCLUSIVO', message: v.message || 'Conversa de número exclusivo.' }; }
    const isAdmin = role === 'admin' || role === 'coordinator';
    // Regra do Flavio (14/12/2026): conversa com a IA so aceita atendente que CAPTURAR
    // a conversa (botao "Capturar" no Integra Chat). Vale para todos, inclusive admin.
    // Regra NOVA (14/12/2026): qualquer atendente/vendedor pode interromper a IA; quem
    // escreve assume a conversa e a tag passa a ser dele (feito na rota de envio).
    // Volta a trava antiga com chat_captura_obrigatoria = on.
    // 👁 OBSERVACAO RESERVA A CONVERSA (15/12/2026, caso Jaque): com alguem observando, so
    // quem observa (ou um gestor) pode escrever. Antes a Maria Elisa escreveu numa conversa
    // que o Robson observava, e a conversa passou para ela.
    try {
      const { observacaoDe } = await import('./integra-captura');
      const obs = await observacaoDe(conversationId);
      const gestor = role === 'admin' || role === 'administrative' || role === 'coordinator';
      if (obs && String(obs.user_id) !== String(userId) && !gestor) {
        return { ok: false, code: 'EM_OBSERVACAO', message: `${obs.agent_nome || 'Outro atendente'} está observando esta conversa. Só ${obs.agent_nome || 'quem observa'} (ou um gestor) pode assumir.` };
      }
    } catch { /* sem a tabela: segue */ }
    if ((await getSetting('chat_captura_obrigatoria', 'off')) === 'on' && await iaComAConversa(conversationId)) {
      return { ok: false, code: 'IA_ATENDENDO', message: 'A IA está atendendo este cliente. Capture a conversa no Integra Chat para responder.' };
    }
    const r: any = await db.execute(sql`SELECT target_user_id, exclusivo, status, deadline_at FROM ia_handoff WHERE conversation_id = ${conversationId} LIMIT 1`);
    const h = r.rows?.[0];
    if (!h) return { ok: true };
    if (String(h.status) !== 'waiting') return { ok: true };
    if (!h.exclusivo) return { ok: true };
    const venceu = h.deadline_at ? (new Date(h.deadline_at).getTime() < Date.now()) : false;
    if (venceu) return { ok: true }; // passou o prazo do dono: liberado para os demais
    if (isAdmin) return { ok: true };
    if (h.target_user_id && String(h.target_user_id) === String(userId)) return { ok: true };
    return { ok: false, code: 'CARTEIRA_EXCLUSIVA', message: 'Esta conversa foi transferida para o dono da carteira do cliente e está aguardando o atendimento dele.' };
  } catch { return { ok: true }; } // em erro, nao trava o atendimento
}

// Pode LER esta conversa? Mesma regra da escrita, mas sem a trava da IA
// (acompanhar a conversa da IA e util; escrever nela e que nao pode).
export async function podeLer(conversationId: string, userId: string, role?: string): Promise<Veredito> {
  try {
    { const { podeNoCanal } = await import('./canal-exclusivo'); const v = await podeNoCanal(conversationId, userId, role); if (!v.ok) return { ok: false, code: 'NUMERO_EXCLUSIVO', message: v.message || 'Conversa de número exclusivo.' }; }
    const isAdmin = role === 'admin' || role === 'coordinator' || role === 'administrative';
    if (isAdmin) return { ok: true };
    const r: any = await db.execute(sql`SELECT target_user_id, exclusivo, status, deadline_at FROM ia_handoff WHERE conversation_id = ${conversationId} LIMIT 1`);
    const h = r.rows?.[0];
    if (!h || String(h.status) !== 'waiting' || !h.exclusivo) return { ok: true };
    const venceu = h.deadline_at ? (new Date(h.deadline_at).getTime() < Date.now()) : false;
    if (venceu) return { ok: true };
    if (h.target_user_id && String(h.target_user_id) === String(userId)) return { ok: true };
    return { ok: false, code: 'CARTEIRA_EXCLUSIVA', message: 'Conversa reservada para o dono da carteira.' };
  } catch { return { ok: true }; }
}

// Atendente respondeu -> encerra a espera (para o sweep nao repassar).
export async function marcarAtendida(conversationId: string, userId?: string): Promise<void> {
  try {
    await db.execute(sql`UPDATE ia_handoff SET status = 'answered', answered_at = now(), updated_at = now(),
      target_user_id = coalesce(${userId || null}, target_user_id)
      WHERE conversation_id = ${conversationId}
        AND status IN ('waiting', 'escalado', 'sem_atendente', 'sem_atendente_escalado', 'silencioso', 'proximo_dia_util')`);
  } catch {}
}

/**
 * 👤 HUMANO ENTROU NA CONVERSA — a IA sai e nao volta neste atendimento.
 *
 * Regra do Flavio (dez/2026): "assim que um humano entrar na conversa, a IA deve parar,
 * para nao haver duplicidade de atendimento".
 *
 * Antes a IA so respeitava o atendente por uma JANELA DE TEMPO
 * (`ia_respeita_atendente_min`, hoje 10 min): a pessoa escrevia, demorava 12 minutos para
 * responder de novo, e a IA se achava livre e falava por cima — dois atendimentos na mesma
 * conversa. Agora a entrada do humano deixa uma marca na conversa, nao um cronometro.
 *
 * A marca e a MESMA da transferencia (`ia_transferida:<id>`), de proposito: todo o resto do
 * sistema ja a respeita — `atendenteAtuando` trata como definitiva, o sweep de takeover nao
 * captura a conversa, e o lembrete de finalizacao passa a cobrar a pessoa, nao a IA.
 *
 * E ela nao prende para sempre: `liberarIA` apaga a marca quando a conversa e FINALIZADA
 * (pelo atendente, pela inatividade de `chat_close_atendente_min`, ou pelo botao de
 * encerramento) e quando o cliente volta e a conversa e reaberta como entrada nova. No
 * ciclo seguinte a IA atende normalmente.
 *
 * Desligavel sem deploy: `ia_sai_quando_humano_entra = off` volta ao comportamento de
 * janela de tempo.
 */
export async function humanoAssumiu(conversationId: string, userId?: string): Promise<void> {
  if (!conversationId) return;
  await marcarAtendida(conversationId, userId);
  // Humano assumiu: quem so observava passa a atender (ou outro assumiu) - fim da observacao.
  try { await db.execute(sql`DELETE FROM integra_chat_observacao WHERE conversation_id = ${conversationId}`); } catch { /* tabela pode nao existir ainda */ }
  try {
    if ((await getSetting('ia_sai_quando_humano_entra', 'on')) !== 'on') return;
    // Ja marcada (transferencia ou entrada anterior): nao reescreve, para o horario da
    // marca continuar sendo o do PRIMEIRO humano que entrou.
    const j: any = await db.execute(sql`SELECT 1 FROM system_settings WHERE key = ${'ia_transferida:' + conversationId} LIMIT 1`);
    if (j.rows?.length) return;
    await marcarTransferida(conversationId);
    console.log(`👤 [IA-FILA] humano entrou na conversa ${conversationId} — IA fora ate a finalizacao`);
  } catch (e: any) { console.error('[IA-FILA] humanoAssumiu', e?.message || e); }
}

// ---------------------------------------------------------------------------
// Sweep: dono notificado que nao respondeu no prazo perde a vez
// ---------------------------------------------------------------------------

export async function filaTick(): Promise<{ ran: boolean; repassadas: number; detalhes: any[] }> {
  const detalhes: any[] = [];
  let repassadas = 0;
  try {
    if ((await getSetting('ia_front_line', 'off')) !== 'on') return { ran: false, repassadas: 0, detalhes };
    await ensureFilaTable();

    // 🧹 FAXINA (dez/2026) — pedido de atendimento nao pode ficar em espera para sempre.
    // O status so virava 'answered' quando a resposta saia do ChatCenter. Quem respondia
    // pelo Umbler, ou ligava para o cliente no celular, deixava a linha aberta: em
    // dezembro havia 10 pedidos do Instagram em espera, o mais antigo de 15 de outubro,
    // todos provavelmente ja atendidos. Duas regras, nesta ordem:
    //   (a) conversa FINALIZADA, ou com um humano falando depois do aviso -> atendida;
    //   (b) o que sobrar passado `ia_handoff_expira_h` (padrao 48 h) -> expirado.
    const EM_ABERTO = sql`status IN ('waiting', 'escalado', 'sem_atendente', 'sem_atendente_escalado')`;
    try {
      const baixa: any = await db.execute(sql`UPDATE ia_handoff h
        SET status = 'answered', answered_at = now(), updated_at = now()
        WHERE ${EM_ABERTO} AND (
          EXISTS (SELECT 1 FROM chat_conversations c
                   WHERE c.id = h.conversation_id AND c.status = 'resolved')
          OR EXISTS (SELECT 1 FROM chat_messages m
                   WHERE m.conversation_id = h.conversation_id
                     AND m.sender_type <> 'customer'
                     AND coalesce(m.sender_id, '') <> 'system'
                     AND coalesce(m.sender_id, '') NOT LIKE 'agent:%'
                     AND m.created_at > h.notified_at))`);
      const n = Number(baixa?.rowCount ?? 0);
      if (n) { detalhes.push({ faxina: 'atendidas', n }); console.log(`[IA-FILA] faxina: ${n} pedido(s) ja atendidos, baixados`); }
    } catch (e: any) { console.error('[IA-FILA] faxina atendidas', e?.message || e); }
    try {
      const horas = Math.max(1, parseInt(await getSetting('ia_handoff_expira_h', '48'), 10) || 48);
      const velhas: any = await db.execute(sql`UPDATE ia_handoff SET status = 'expirado', updated_at = now()
        WHERE ${EM_ABERTO} AND notified_at < now() - make_interval(hours => ${horas})`);
      const n = Number(velhas?.rowCount ?? 0);
      if (n) { detalhes.push({ faxina: 'expiradas', n, horas }); console.log(`[IA-FILA] faxina: ${n} pedido(s) parados ha mais de ${horas}h, expirados`); }
    } catch (e: any) { console.error('[IA-FILA] faxina expiradas', e?.message || e); }

    // ⏫ ESCALACAO (nov/2026) — a primeira linha teve `ia_handoff_min` minutos e ninguem
    // atendeu. O caso sobe para a coordenacao (Cinthia e Flavio). A conversa NAO muda de
    // dono: continua aberta para a primeira linha, so que agora com a coordenacao sabendo.
    // `sem_atendente` entra aqui junto (dez/2026): time todo offline tambem precisa
    // chegar na coordenacao. Ele vira 'sem_atendente_escalado' em vez de 'escalado',
    // para o sweep de baixo continuar atribuindo a conversa quando alguem logar.
    // CADEIA DE ENTRADA: dono da carteira nao respondeu no prazo -> rodizio (e o rodizio,
    // se ninguem online, ja escala). Roda antes da escalacao abaixo.
    // 🔕 Cadeia de entrada sem pedido do cliente nao avisa ninguem (ver iniciarCadeiaEntrada).
    // As que ficaram abertas da regra antiga sao encerradas aqui, sem escalar.
    const _entradaAvisa = (await getSetting('chat_cadeia_entrada_avisar', 'off')) === 'on';
    if (!_entradaAvisa) {
      try {
        const q: any = await db.execute(sql`UPDATE ia_handoff SET status = 'silencioso', deadline_at = NULL, updated_at = now()
          WHERE origem = 'entrada' AND status IN ('waiting', 'proximo_dia_util', 'sem_atendente')`);
        const n = Number(q?.rowCount ?? 0);
        if (n) detalhes.push({ entrada_silenciada: n });
      } catch (e: any) { console.error('[CADEIA] silenciar', e?.message || e); }
    }
    if (_entradaAvisa) try {
      const dn: any = await db.execute(sql`SELECT conversation_id, customer_phone, owner_user_id FROM ia_handoff
        WHERE origem = 'entrada' AND etapa = 'dono' AND status = 'waiting' AND deadline_at IS NOT NULL AND deadline_at < now()
        ORDER BY deadline_at ASC LIMIT 20`);
      for (const h of (dn.rows || []) as any[]) {
        const alvo = await rodizioCadeia(String(h.conversation_id), String(h.customer_phone || ''), h.owner_user_id ? String(h.owner_user_id) : null,
          `Dono da carteira nao respondeu em ${Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15)} min.`);
        repassadas++;
        detalhes.push({ conv: h.conversation_id, cadeia: 'dono->rodizio', para: alvo });
      }
    } catch (e: any) { console.error('[CADEIA] tick dono', e?.message || e); }
    // Dono avisado fora do expediente: no dia util seguinte entra o prazo normal.
    try {
      if (await ehDiaUtil()) {
        await db.execute(sql`UPDATE ia_handoff SET status = 'waiting', notified_at = now(),
          deadline_at = now() + make_interval(mins => ${Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15)}), updated_at = now()
          WHERE origem = 'entrada' AND status = 'proximo_dia_util'`);
      }
    } catch (e: any) { console.error('[CADEIA] tick dia util', e?.message || e); }

    const r: any = await db.execute(sql`SELECT conversation_id, target_agent_id, target_user_id, customer_phone, status
      FROM ia_handoff WHERE status IN ('waiting', 'sem_atendente') AND deadline_at IS NOT NULL AND deadline_at < now()
        AND coalesce(etapa, '') <> 'dono'
        AND (${_entradaAvisa} OR coalesce(origem, '') <> 'entrada')
      ORDER BY deadline_at ASC LIMIT 20`);
    const chefes = (r.rows || []).length ? await escalacao() : [];
    const minutosPrazo = Math.max(1, parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15);
    for (const h of (r.rows || []) as any[]) {
      const cli = await nomeDoCliente(String(h.conversation_id));
      const contatoCli = await contatoParaAtendente(String(h.conversation_id), String(h.customer_phone || ''));
      const novoStatus = String(h.status) === 'sem_atendente' ? 'sem_atendente_escalado' : 'escalado';
      await db.execute(sql`UPDATE ia_handoff SET status = ${novoStatus}, notified_at = now(),
        deadline_at = NULL, updated_at = now() WHERE conversation_id = ${h.conversation_id}`);
      await msgSistema(String(h.conversation_id),
        `[IA] Sem resposta em ${minutosPrazo} min — avisei ${chefes.length ? chefes.map(c => c.name).join(' e ') : 'a coordenacao'}.`);
      for (const c of chefes) {
        await avisarEscalacao(c.phone, c.name, cli, minutosPrazo, contatoCli);
      }
      repassadas++;
      detalhes.push({ conv: h.conversation_id, escalado_para: chefes.map(c => c.name) });
      console.log(`[IA-FILA] escalado conv=${h.conversation_id} -> ${chefes.map(c => c.name).join(', ') || 'ninguem configurado'}`);
    }

    // Conversas que ficaram SEM atendente (ninguem online no handoff): assim que alguem fica
    // online, atribui na hora — dono da carteira; se nao houver dono, o atendente padrao (Leticia N);
    // senao, o primeiro online por rodizio.
    const semAt: any = await db.execute(sql`SELECT conversation_id, owner_user_id, customer_phone
      FROM ia_handoff WHERE status IN ('sem_atendente', 'sem_atendente_escalado')
      ORDER BY updated_at ASC LIMIT 20`);
    for (const h of (semAt.rows || []) as any[]) {
      // Tambem pela PRIMEIRA LINHA: uma conversa que ficou sem atendente nao pode cair
      // em quem estiver online por acaso. So o time de telemarketing assume.
      let alvo: { agent_id: string; name: string; phone: string | null } | null = null;
      let alvoUser: string | null = null;
      // Mesmo rodizio do handoff: quem esta da vez e online. Nao e "o primeiro da lista",
      // senao a primeira pessoa pegaria todas as conversas represadas da madrugada.
      const eq = await primeiraLinha();
      const daVez2 = await proximoDaVez(eq);
      if (daVez2 && daVez2.agent_id) {
        alvo = { agent_id: String(daVez2.agent_id), name: daVez2.name, phone: daVez2.phone };
        alvoUser = daVez2.user_id;
      }
      if (!alvo) { const lista = await agentesDisponiveis(); if (lista.length) { const n = lista[0]; alvo = { agent_id: String(n.agent_id), name: n.name, phone: n.phone }; alvoUser = n.user_id ? String(n.user_id) : null; } }
      if (!alvo) continue;
      await atribuir(String(h.conversation_id), alvo.agent_id);
      // Com PRAZO: a conversa que estava represada entra na mesma regra das outras — se
      // ninguem responder em `ia_handoff_min`, sobe para a coordenacao. Antes ficava com
      // deadline nulo e nunca escalava.
      await db.execute(sql`UPDATE ia_handoff SET target_user_id = ${alvoUser}, target_agent_id = ${alvo.agent_id},
        exclusivo = false, status = 'waiting', notified_at = now(),
        deadline_at = now() + make_interval(mins => ${minutosPrazo}), updated_at = now()
        WHERE conversation_id = ${h.conversation_id}`);
      await msgSistema(String(h.conversation_id), `[IA] Conversa atribuida a ${alvo.name} (vez do rodizio). Sem resposta em ${minutosPrazo} min, sobe para a coordenacao.`);
      {
        const cli2 = await nomeDoCliente(String(h.conversation_id));
        const ct2 = await contatoParaAtendente(String(h.conversation_id), String(h.customer_phone || ''));
        await avisarAtendente(alvo.phone, alvo.name, cli2, false, ct2);
      }
      if (daVez2) await setSetting(CHAVE_RODIZIO, daVez2.user_id);
      repassadas++;
      detalhes.push({ conv: h.conversation_id, para: alvo.name, origem: 'sem_atendente' });
      console.log(`[IA-FILA] sem_atendente atribuido conv=${h.conversation_id} -> ${alvo.name}`);
    }
  } catch (e: any) { console.error('[IA-FILA] tick', e?.message || e); }
  return { ran: true, repassadas, detalhes };
}

// ---------------------------------------------------------------------------
export function registerIaFila(app: any) {
  const guard = (req: any) => !process.env.OFICIAL_ADMIN_KEY || req.query.k === process.env.OFICIAL_ADMIN_KEY;

  // A tabela e criada sob demanda (handoffParaHumano/filaTick), NAO no boot:
  // o healthcheck do Railway e curto e o boot deste app ja faz muito trabalho de banco.

  // Diagnostico: conversas aguardando atendimento e quem esta online.
  app.get('/api/admin/ia-atendimento/fila', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const f: any = await db.execute(sql`SELECT h.conversation_id, h.customer_phone, h.owner_user_id, h.target_user_id,
      h.exclusivo, h.status, h.notified_at, h.deadline_at, c.customer_name
      FROM ia_handoff h LEFT JOIN chat_conversations c ON c.id = h.conversation_id
      WHERE h.status = 'waiting' ORDER BY h.notified_at DESC LIMIT 50`);
    res.json({ aguardando: f.rows || [], online: await agentesDisponiveis() });
  });

  // Diagnostico do RODIZIO: quem esta na primeira linha, em que ordem, quem esta online
  // e de quem e a proxima vez. Sem isto, "por que o aviso foi para fulano?" so se
  // responde lendo o banco.
  app.get('/api/admin/ia-atendimento/fila/equipe', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    try {
      const eq = await primeiraLinha();
      const ch = await escalacao();
      const ultimo = await getSetting(CHAVE_RODIZIO, '');
      const prox = await proximoDaVez(eq);
      const resumo = (m: MembroEquipe) => ({
        nome: m.name, user_id: m.user_id, online: m.online,
        no_rodizio: !!m.agent_id, tem_whatsapp: !!m.phone,
      });
      res.json({
        configuracao: await getSetting('ia_handoff_equipe', EQUIPE_PADRAO),
        primeira_linha: eq.map(resumo),
        no_rodizio: eq.filter(m => m.agent_id).length,
        fora_do_rodizio: eq.filter(m => !m.agent_id).map(m => m.name),
        ultimo_avisado: eq.find(m => m.user_id === ultimo)?.name || ultimo || '(ninguem ainda)',
        proximo_da_vez: prox ? prox.name : '(ninguem online — cai em sem_atendente)',
        escalacao: ch.map(resumo),
        prazo_min: parseInt(await getSetting('ia_handoff_min', '15'), 10) || 15,
        expira_h: parseInt(await getSetting('ia_handoff_expira_h', '48'), 10) || 48,
      });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Cria o cadastro de ATENDENTE (chat_agents) de alguem que ja e usuario do sistema.
  //
  // Por que existe (dez/2026): estar listado como atendente no Umbler NAO poe a pessoa no
  // rodizio — o rodizio corre sobre o cadastro do INTEGRA, e so quem tem chat_agent pode
  // receber uma conversa. Maria Clara e Maria Elisa eram usuarias ativas sem chat_agent, e
  // por isso ficavam de fora.
  //
  // A tela de "Sincronizar atendentes" resolveria, mas ela APAGA a tabela inteira antes de
  // recarregar: todo assigned_agent_id das conversas em andamento vira id orfao. Esta aqui
  // e aditiva — cria o que falta, nao toca em ninguem que ja existe.
  app.get('/api/admin/ia-atendimento/fila/criar-atendente', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'informe ?email=' });
    try {
      const u: any = await db.execute(sql`SELECT id, coalesce(first_name, '') || ' ' || coalesce(last_name, '') AS n,
          email, phone, role FROM users WHERE lower(email) = ${email} AND coalesce(is_active, true) = true LIMIT 1`);
      const user = u.rows?.[0];
      if (!user) return res.status(404).json({ error: 'usuario nao encontrado ou inativo no INTEGRA', email });
      const nomeUser = String(user.n || '').trim();
      const foneUser = String(user.phone || '').trim();
      const jaTem = await agentDoUsuario(String(user.id));
      if (jaTem) {
        // SINCRONIZA o que o cadastro do usuario tiver de melhor. `agentDoUsuario` le
        // coalesce(chat_agents.phone, users.phone): com a ficha preenchida, ela MANDA —
        // entao corrigir o telefone no cadastro do usuario nao chegava ate o aviso.
        // So sobrescreve com valor de verdade; nunca apaga o que ja esta la.
        const mudou: string[] = [];
        if (foneUser && foneUser !== String(jaTem.phone || '')) {
          await db.execute(sql`UPDATE chat_agents SET phone = ${foneUser}, updated_at = now() WHERE user_id = ${String(user.id)}`);
          mudou.push('telefone');
        }
        // Nome so troca quando o cadastro tem nome de gente (hoje muita ficha mostra o e-mail).
        if (nomeUser && nomeUser !== String(jaTem.name || '')) {
          await db.execute(sql`UPDATE chat_agents SET name = ${nomeUser}, updated_at = now() WHERE user_id = ${String(user.id)}`);
          mudou.push('nome');
        }
        const depois = await agentDoUsuario(String(user.id));
        return res.json({ ok: true, ja_existia: true, atualizado: mudou.length ? mudou : null, atendente: depois, papel: user.role });
      }
      const nome = nomeUser || String(user.email || email);
      await db.execute(sql`INSERT INTO chat_agents (user_id, name, email, phone, status, is_active)
        VALUES (${String(user.id)}, ${nome}, ${String(user.email || email)}, ${user.phone || null}, 'offline', true)
        ON CONFLICT (email) DO NOTHING`);
      const agora = await agentDoUsuario(String(user.id));
      console.log(`[IA-FILA] atendente criado: ${nome} <${email}> papel=${user.role}`);
      res.json({ ok: !!agora, criado: !!agora, atendente: agora, papel: user.role,
        aviso: user.phone ? null : 'usuario sem telefone: ele entra no rodizio mas NAO recebe o aviso por WhatsApp' });
    } catch (e: any) { res.status(500).json({ error: e?.message || String(e) }); }
  });

  // Executa 1 varredura de lembrete de finalizacao agora.
  app.get('/api/admin/ia-atendimento/fila/lembrete', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    res.json(await lembreteTick());
  });

  // Diagnostico do calendario: hoje e dia util? qual o proximo?
  app.get('/api/admin/ia-atendimento/dia-util', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    res.json({ hoje: await ehDiaUtil(), proximo: await proximoDiaUtilTexto(), feriadosExtras: await getSetting('ia_feriados', ''), diasUteis: await getSetting('ia_dias_uteis', '1,2,3,4,5') });
  });

  // Executa 1 varredura de repasse agora.
  app.get('/api/admin/ia-atendimento/fila/run', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    res.json(await filaTick());
  });

  try {
    setTimeout(() => {
      setInterval(() => { filaTick().catch(e => console.error('[IA-FILA]', e?.message || e)); }, 60 * 1000);
    }, 2 * 60 * 1000);
    // Lembrete de finalizacao: varredura mais espacada (5 min).
    setInterval(() => { lembreteTick().catch(e => console.error('[IA-FILA] lembrete', e?.message || e)); }, 5 * 60 * 1000);
  } catch {}

  console.log('[IA-FILA] registrado (repasse dirigido por carteira + timeout + endpoints fila/run)');
}
