// ============================================================================
// CENTRAL DE MARKETING — MARKETING DO DIA (modo simples, nov/2026)
// ----------------------------------------------------------------------------
// Diagnóstico de 30/11/2026: a Central tinha 9 agentes, 15 rotinas e 8 tipos de
// ação esperando aprovação. Em 30 dias ninguém aprovou nada, a régua de recompra
// parou em 20/09 e a receita medida em 90 dias foi R$ 0. Complexidade demais para
// a rotina real.
//
// O modo simples (system_settings 'mkt_simples' = 'on', padrão) reduz a Central a
// TRÊS frentes e UMA tela:
//   1. Recompra (WhatsApp): 08:00 monta o lote do dia (teto 'mkt_recompra_lote_max',
//      padrão 60). Sem "NAO REGUA" até 11:00, ele é liberado sozinho para a fila do
//      1841 (que ainda aplica as travas dela). 'mkt_dia_regua_auto' = 'off' exige OK.
//   2. Instagram: 3 peças/semana do agente de conteúdo. Uma por dia aparece como
//      "post de hoje"; aprovar = publicar (publicador on) ou receber pronta.
//   3. Google: só o semáforo (conta/ID de conversão) e o número de pedidos do Google.
// Uma mensagem no WhatsApp às 08:00 substitui o resumo da Caixa (07:30), o Auditor,
// o Radar, o Analista, o Otimizador e a Visão automática — que ficam parados enquanto
// o modo simples estiver ligado (o código continua lá; /marketing/avancado).
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

const TZ = 'America/Sao_Paulo';
const hojeBR = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const brl = (v: any) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const APP_URL = () => String(process.env.APP_URL || 'https://integracode-production.up.railway.app').replace(/\/+$/, '');

async function getSetting(key: string, def: string): Promise<string> {
  try {
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value;
    return v == null ? def : String(v).replace(/^"|"$/g, '');
  } catch { return def; }
}
async function setSetting(key: string, value: string, por = 'mkt-dia'): Promise<void> {
  await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, ${por})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`);
}
async function q1(query: any): Promise<any> { try { const r: any = await db.execute(query); return r.rows?.[0] || {}; } catch { return {}; } }
async function qn(query: any): Promise<any[]> { try { const r: any = await db.execute(query); return r.rows || []; } catch { return []; } }

/** Modo simples ligado? (padrão: sim) */
export async function simplesLigado(): Promise<boolean> {
  return (await getSetting('mkt_simples', 'on')) !== 'off';
}

// ---------------------------------------------------------------------------
// Padrões aplicados UMA vez quando o modo simples entra (flag no banco)
// ---------------------------------------------------------------------------
export async function aplicarPadroes(por = 'mkt-dia'): Promise<{ aplicado: boolean; passos: string[] }> {
  const passos: string[] = [];
  if (!(await simplesLigado())) return { aplicado: false, passos };
  if ((await getSetting('mkt_simples_padroes_v1', '')) === 'ok') return { aplicado: false, passos };
  const set = async (k: string, v: string) => { try { await setSetting(k, v, por); passos.push(k + '=' + v); } catch (e: any) { passos.push(k + ' falhou: ' + (e?.message || e)); } };
  await set('mkt_conteudo_por_semana', '3');
  await set('mkt_recompra_lote_max', '60');
  await set('mkt_radar_modo', 'off');
  await set('mkt_auditor_autoajuste', 'off');
  if ((await getSetting('mkt_dia_regua_auto', '')) === '') await set('mkt_dia_regua_auto', 'on');
  // Publicador: com o Instagram conectado e permissão de publicar, a peça aprovada vai ao ar.
  try {
    const { status } = await import('./mkt-ig-auth');
    const s = await status();
    if (s?.conectado && s?.podePublicar) await set('mkt_publicador_modo', 'on');
    else passos.push('publicador mantido (Instagram sem permissão de publicar)');
  } catch { passos.push('publicador mantido (status do Instagram indisponível)'); }
  await set('mkt_simples_padroes_v1', 'ok');
  console.log('[MKT-DIA] padrões do modo simples aplicados: ' + passos.join(' · '));
  return { aplicado: true, passos };
}

// ---------------------------------------------------------------------------
// 1. Os números (5)
// ---------------------------------------------------------------------------
async function postsInstagram7d(): Promise<{ n: number | null; ultimo: string | null }> {
  // Conta direto no Instagram (inclui o que foi postado no celular, fora do Integra).
  try {
    const { credenciais } = await import('./mkt-ig-auth');
    const c = await credenciais();
    if (c.ok && c.token) {
      const alvo = c.origem === 'instagram_login' ? 'me' : String(c.userId || 'me');
      const url = c.base + '/' + alvo + '/media?' + new URLSearchParams({ fields: 'timestamp', limit: '25', access_token: c.token }).toString();
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const j: any = await r.json();
        const datas: string[] = (j?.data || []).map((m: any) => String(m.timestamp || '')).filter(Boolean);
        const corte = Date.now() - 7 * 86400000;
        return { n: datas.filter(d => new Date(d).getTime() >= corte).length, ultimo: datas[0] || null };
      }
    }
  } catch {}
  const r = await q1(sql`SELECT COUNT(*)::int AS n, MAX(publicado_em) AS ultimo FROM social_posts WHERE plataforma = 'instagram' AND publicado_em >= now() - interval '7 days'`);
  return { n: r.n == null ? null : Number(r.n), ultimo: r.ultimo ? String(r.ultimo) : null };
}

export async function numeros(): Promise<any> {
  const [vend, hot, reg, rec] = await Promise.all([
    q1(sql`SELECT
        COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS pedidos7d,
        COALESCE(SUM(sale_value) FILTER (WHERE created_at >= now() - interval '7 days'),0)::float AS receita7d,
        COUNT(*) FILTER (WHERE created_at >= now() - interval '14 days' AND created_at < now() - interval '7 days')::int AS pedidosAnt,
        COALESCE(SUM(sale_value) FILTER (WHERE created_at >= now() - interval '14 days' AND created_at < now() - interval '7 days'),0)::float AS receitaAnt
      FROM sales_cards WHERE COALESCE(sale_value,0) > 0 AND created_at >= now() - interval '14 days'`),
    q1(sql`SELECT COUNT(*)::int AS n, COALESCE(SUM(sale_value),0)::float AS receita FROM sales_cards
            WHERE source IN ('hotsite','website') AND COALESCE(sale_value,0) > 0 AND created_at >= now() - interval '7 days'`),
    q1(sql`WITH t AS (SELECT cliente_id, MIN(liberado_em) AS em FROM mkt_fila_toques
                      WHERE status = 'enfileirado' AND liberado_em >= now() - interval '14 days' GROUP BY cliente_id),
                p AS (SELECT DISTINCT sc.id, sc.sale_value FROM t JOIN sales_cards sc ON sc.customer_id = t.cliente_id
                      AND COALESCE(sc.sale_value,0) > 0 AND sc.created_at BETWEEN t.em AND t.em + interval '14 days')
           SELECT (SELECT COUNT(*) FROM t)::int AS enviados, (SELECT COUNT(*) FROM p)::int AS pedidos,
                  (SELECT COALESCE(SUM(sale_value),0) FROM p)::float AS receita`),
    q1(sql`SELECT MAX(liberado_em) AS ultimo FROM mkt_lotes WHERE status = 'liberado'`),
  ]);
  const ig = await postsInstagram7d();
  let google: any = { pedidos30d: null };
  try {
    const { conversoesOffline } = await import('./mkt-google');
    const c = await conversoesOffline(30);
    google = { pedidos30d: Number(c.comGclid || 0) };
  } catch {}
  return {
    vendas: { pedidos7d: Number(vend.pedidos7d ?? vend.pedidos7D ?? 0), receita7d: Number(vend.receita7d ?? vend.receita7D ?? 0),
      pedidosAnt: Number(vend.pedidosant ?? vend.pedidosAnt ?? 0), receitaAnt: Number(vend.receitaant ?? vend.receitaAnt ?? 0) },
    loja: { pedidos7d: Number(hot.n || 0), receita7d: Number(hot.receita || 0) },
    regua: { enviados14d: Number(reg.enviados || 0), pedidos14d: Number(reg.pedidos || 0), receita14d: Number(reg.receita || 0), ultimoLote: rec.ultimo || null },
    instagram: { posts7d: ig.n, meta: 3, ultimoPost: ig.ultimo },
    google,
  };
}

// ---------------------------------------------------------------------------
// 2. Régua do dia
// ---------------------------------------------------------------------------
type ReguaDia = { data: string; loteId: string; total: number; custo: number; receita: number; status: string; decidido_por?: string | null };

async function reguaDoDiaSalva(): Promise<ReguaDia | null> {
  try {
    const j = JSON.parse(await getSetting('mkt_dia_regua', 'null'));
    if (!j || j.data !== hojeBR()) return null;
    const l = await q1(sql`SELECT status FROM mkt_lotes WHERE id = ${j.loteId} LIMIT 1`);
    return { ...j, status: l.status || j.status };
  } catch { return null; }
}

/** 08:00 — monta o lote do dia (não envia nada). */
export async function montarReguaDoDia(por = 'cron'): Promise<{ ok: boolean; regua?: ReguaDia | null; motivo?: string }> {
  const ja = await reguaDoDiaSalva();
  if (ja) return { ok: true, regua: ja, motivo: 'já montada hoje' };
  if ((await getSetting('oficial_dispatch_mode', 'off')) === 'off') return { ok: false, motivo: 'disparo oficial (1841) desligado' };
  if ((await getSetting('oficial_recompra', 'off')) === 'off') return { ok: false, motivo: 'caso de uso recompra desligado no 1841' };
  const { montarLote, descartarLote } = await import('./mkt-recompra');
  // Lotes 'previsto' antigos não ficam pendurados no modo simples.
  for (const x of await qn(sql`SELECT id FROM mkt_lotes WHERE status = 'previsto'`)) { try { await descartarLote(String(x.id)); } catch {} }
  const r = await montarLote({ criadoPor: 'marketing-do-dia:' + por });
  if (!r.total) { await descartarLote(r.loteId); return { ok: true, regua: null, motivo: 'nenhum cliente para lembrar hoje' }; }
  const regua: ReguaDia = { data: hojeBR(), loteId: r.loteId, total: r.total, custo: r.custoEstimado, receita: r.receitaEsperada, status: 'previsto' };
  await setSetting('mkt_dia_regua', JSON.stringify(regua));
  return { ok: true, regua };
}

export async function liberarReguaDoDia(por: string): Promise<{ ok: boolean; motivo?: string; resultado?: any }> {
  const r = await reguaDoDiaSalva();
  if (!r) return { ok: false, motivo: 'não há régua montada hoje' };
  if (r.status !== 'previsto') return { ok: false, motivo: 'régua de hoje já está ' + r.status };
  const { liberarLote } = await import('./mkt-recompra');
  const res = await liberarLote(r.loteId, por);
  await setSetting('mkt_dia_regua', JSON.stringify({ ...r, status: 'liberado', decidido_por: por }));
  return { ok: true, resultado: res.resultado };
}

export async function pararReguaDoDia(por: string): Promise<{ ok: boolean; motivo?: string }> {
  const r = await reguaDoDiaSalva();
  if (!r) return { ok: false, motivo: 'não há régua montada hoje' };
  if (r.status !== 'previsto') return { ok: false, motivo: 'régua de hoje já está ' + r.status };
  const { descartarLote } = await import('./mkt-recompra');
  await descartarLote(r.loteId);
  await setSetting('mkt_dia_regua', JSON.stringify({ ...r, status: 'descartado', decidido_por: por }));
  return { ok: true };
}

/** 11:00 — sem decisão, libera dentro do teto (se mkt_dia_regua_auto = on). */
export async function liberarSeSemDecisao(): Promise<any> {
  if ((await getSetting('mkt_dia_regua_auto', 'on')) !== 'on') return { ok: false, motivo: 'auto desligado' };
  const r = await reguaDoDiaSalva();
  if (!r || r.status !== 'previsto') return { ok: false, motivo: 'nada a liberar' };
  return liberarReguaDoDia('auto-11h');
}

// ---------------------------------------------------------------------------
// 3. Post do dia
// ---------------------------------------------------------------------------
export async function postDoDia(): Promise<any | null> {
  const p = await q1(sql`
    SELECT id, numero, canal, gancho, titulo, copy, estado, asset_ids, criado_em
      FROM mkt_pieces WHERE estado = 'aguardando_aprovacao' AND canal = 'instagram'
     ORDER BY criado_em DESC LIMIT 1`);
  if (!p.id) return null;
  let foto: string | null = null;
  try {
    const assets: any[] = Array.isArray(p.asset_ids) ? p.asset_ids : [];
    if (assets.length && Number(assets[0])) { const { urlFoto } = await import('./mkt-entrega'); foto = urlFoto(Number(assets[0])); }
  } catch {}
  const { asset_ids, ...resto } = p;
  return { ...resto, foto };
}

export async function decidirPost(id: string, decisao: 'aprovar' | 'trocar', quem: string): Promise<{ ok: boolean; publicado?: boolean; permalink?: string | null; motivo?: string }> {
  const { decidir } = await import('./mkt-esteira');
  if (decisao === 'trocar') {
    const r = await decidir([id], 'reprovar', { comentario: 'trocar (Marketing do Dia)', quem });
    return { ok: r.aplicados > 0, motivo: r.erro || r.itens?.[0]?.motivo };
  }
  const r = await decidir([id], 'aprovar', { quem, assumirBloqueio: true });
  if (!r.aplicados) return { ok: false, motivo: r.erro || r.itens?.[0]?.motivo || 'não aprovou' };
  try {
    const pub = await import('./mkt-publicador');
    if ((await pub.modo()) === 'on') {
      const res = await pub.publicarPeca(id, { quem });
      if (res.ok && !res.simulado) {
        await db.execute(sql`UPDATE mkt_pieces SET entregue_em = now() WHERE id = ${id}`);
        return { ok: true, publicado: true, permalink: res.permalink || null };
      }
      return { ok: true, publicado: false, motivo: res.erro ? 'não publicou sozinho (' + String(res.erro).slice(0, 120) + ') — chega pronta no WhatsApp às 09:05' : undefined };
    }
  } catch (e: any) { return { ok: true, publicado: false, motivo: String(e?.message || e).slice(0, 120) }; }
  return { ok: true, publicado: false, motivo: 'publicador desligado — a peça chega pronta no WhatsApp às 09:05' };
}

// ---------------------------------------------------------------------------
// 4. Saúde dos canais (semáforo)
// ---------------------------------------------------------------------------
type Luz = { canal: string; cor: 'verde' | 'amarelo' | 'vermelho' | 'cinza'; texto: string; acao?: string };

export async function saude(): Promise<Luz[]> {
  const luzes: Luz[] = [];
  // Instagram
  try {
    const { status } = await import('./mkt-ig-auth');
    const s = await status();
    const pub = await getSetting('mkt_publicador_modo', 'test');
    if (!s?.conectado) luzes.push({ canal: 'Instagram', cor: 'vermelho', texto: 'não conectado', acao: 'Conectar em /marketing/avancado' });
    else if (s.diasRestantes != null && s.diasRestantes < 7) luzes.push({ canal: 'Instagram', cor: 'amarelo', texto: 'token vence em ' + s.diasRestantes + ' dia(s)', acao: 'Renovar em /marketing/avancado' });
    else luzes.push({ canal: 'Instagram', cor: pub === 'on' ? 'verde' : 'amarelo', texto: '@' + (s.username || '?') + (pub === 'on' ? ' · publica sozinho' : ' · publicação automática em ' + pub) });
  } catch { luzes.push({ canal: 'Instagram', cor: 'cinza', texto: 'sem leitura' }); }
  // WhatsApp (régua)
  try {
    const disp = await getSetting('oficial_dispatch_mode', 'off');
    const rec = await getSetting('oficial_recompra', 'off');
    const { categoriasAprovadas, REGUAS } = await import('./mkt-recompra');
    const cats = await categoriasAprovadas();
    const mkt = REGUAS.map(r => r.templateLabel).filter(l => cats.mapa.get(l) === 'MARKETING');
    if (disp === 'off' || rec === 'off') luzes.push({ canal: 'WhatsApp', cor: 'vermelho', texto: 'disparo 1841 ' + (disp === 'off' ? 'desligado' : 'sem recompra'), acao: 'Ligar no painel do 1841' });
    else if (cats.faltando.length) luzes.push({ canal: 'WhatsApp', cor: 'vermelho', texto: 'template(s) sem cadastro: ' + cats.faltando.join(', ') });
    else if (mkt.length) luzes.push({ canal: 'WhatsApp', cor: 'amarelo', texto: mkt.length + ' template(s) da régua aprovados como MARKETING (8x mais caros)', acao: 'Recriar como UTILITY' });
    else luzes.push({ canal: 'WhatsApp', cor: 'verde', texto: 'régua pronta (' + disp + ')' });
  } catch { luzes.push({ canal: 'WhatsApp', cor: 'cinza', texto: 'sem leitura' }); }
  // Google
  try {
    const { configGoogle } = await import('./mkt-google');
    const g = await configGoogle();
    const contaOk = (await getSetting('mkt_google_ads_conta', '')) === 'ativa';
    if (!g.adsId) luzes.push({ canal: 'Google Ads', cor: 'vermelho', texto: 'sem ID de conversão (AW-…): pedidos do Google não voltam para o Ads', acao: 'Criar conversão "Pedido no site" e colar o ID' });
    else if (!contaOk) luzes.push({ canal: 'Google Ads', cor: 'amarelo', texto: 'conversão ligada · confirme se a conta está ativa (verificação do anunciante)' });
    else luzes.push({ canal: 'Google Ads', cor: 'verde', texto: 'conta ativa · conversões ligadas' });
  } catch { luzes.push({ canal: 'Google Ads', cor: 'cinza', texto: 'sem leitura' }); }
  // Meta Ads
  try {
    const m = await import('./mkt-meta-ads');
    const pr = m.pronto();
    luzes.push(pr.ok ? { canal: 'Meta Ads', cor: 'verde', texto: 'conta configurada' } : { canal: 'Meta Ads', cor: 'cinza', texto: 'não usado (sem conta de anúncio)' });
  } catch {}
  return luzes;
}

// ---------------------------------------------------------------------------
// Painel (GET /api/mkt/dia)
// ---------------------------------------------------------------------------
export async function painel(): Promise<any> {
  const [nums, regua, post, luzes] = await Promise.all([numeros(), reguaDoDiaSalva(), postDoDia(), saude()]);
  const semana = await qn(sql`
    SELECT id, numero, estado, gancho, titulo, COALESCE(publicado_em, agendado_para, criado_em) AS quando
      FROM mkt_pieces WHERE canal = 'instagram' AND (
        (estado = 'publicado' AND publicado_em >= now() - interval '7 days') OR estado IN ('aprovado','agendado','aguardando_aprovacao'))
     ORDER BY COALESCE(publicado_em, agendado_para, criado_em) DESC LIMIT 6`);
  const filas = await q1(sql`SELECT
      (SELECT COUNT(*) FROM mkt_acoes WHERE status = 'proposta')::int AS acoes,
      (SELECT COUNT(*) FROM mkt_pieces WHERE estado = 'aguardando_aprovacao')::int AS pecas`);
  return {
    geradoEm: new Date().toISOString(), simples: await simplesLigado(),
    numeros: nums, regua, reguaAuto: (await getSetting('mkt_dia_regua_auto', 'on')) === 'on',
    reguaTeto: Number(await getSetting('mkt_recompra_lote_max', '60')) || 60,
    post, semana, saude: luzes,
    filasAntigas: { acoes: Number(filas.acoes || 0), pecas: Number(filas.pecas || 0) },
  };
}

// ---------------------------------------------------------------------------
// Mensagem única das 08:00
// ---------------------------------------------------------------------------
export function textoDoDia(p: any): string {
  const n = p.numeros || {};
  const v = n.vendas || {};
  const var_ = v.receitaAnt ? Math.round(((v.receita7d - v.receitaAnt) / v.receitaAnt) * 100) : null;
  const d = new Date().toLocaleDateString('pt-BR', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit' });
  const L: string[] = [];
  L.push('📊 *Marketing do dia — ' + d + '*');
  L.push('• Vendas 7d: ' + brl(v.receita7d) + ' (' + (v.pedidos7d || 0) + ' pedidos)' + (var_ != null ? ' · ' + (var_ >= 0 ? '+' : '') + var_ + '% vs semana anterior' : ''));
  L.push('• Loja online 7d: ' + (n.loja?.pedidos7d || 0) + ' pedido(s) · ' + brl(n.loja?.receita7d));
  L.push('• Régua 14d: ' + (n.regua?.enviados14d || 0) + ' enviada(s) → ' + (n.regua?.pedidos14d || 0) + ' pedido(s)');
  L.push('• Instagram: ' + (n.instagram?.posts7d ?? '?') + '/3 posts na semana');
  if (n.google?.pedidos30d != null) L.push('• Google: ' + n.google.pedidos30d + ' pedido(s) de anúncio em 30d');
  L.push('');
  if (p.regua && p.regua.status === 'previsto') {
    L.push('💬 *Régua de hoje:* ' + p.regua.total + ' cliente(s) · custo ~' + brl(p.regua.custo));
    L.push(p.reguaAuto ? 'Sai sozinha às 11:00. Responda *OK REGUA* para enviar já ou *NAO REGUA* para cancelar.' : 'Responda *OK REGUA* para enviar ou *NAO REGUA* para cancelar.');
  } else if (p.regua) {
    L.push('💬 Régua de hoje: ' + p.regua.status + '.');
  } else {
    L.push('💬 Régua de hoje: nenhum cliente para lembrar.');
  }
  L.push('');
  if (p.post) {
    L.push('📸 *Post de hoje* (#' + p.post.numero + '):');
    L.push(String(p.post.copy || p.post.titulo || '').slice(0, 400));
    if (p.post.foto) L.push(p.post.foto);
    L.push('Responda *OK POST* para publicar ou *TROCA POST* para descartar.');
  } else {
    L.push('📸 Sem post esperando aprovação hoje.');
  }
  const ruins = (p.saude || []).filter((l: any) => l.cor === 'vermelho');
  if (ruins.length) { L.push(''); for (const l of ruins) L.push('🔴 ' + l.canal + ': ' + l.texto); }
  L.push('');
  L.push('Tela: ' + APP_URL() + '/marketing');
  return L.join('\n');
}

export async function enviarMensagemDoDia(): Promise<{ enviados: any[] }> {
  const p = await painel();
  const texto = textoDoDia(p);
  const { aprovadores } = await import('./mkt-acoes');
  const { enviarInterno } = await import('./envio-texto');
  const enviados: any[] = [];
  for (const tel of await aprovadores()) enviados.push({ para: tel, ...(await enviarInterno(tel, texto)) });
  if (!enviados.length) console.warn('[MKT-DIA] nenhum aprovador cadastrado (telefone_gestor_relatorios / mkt_aprovadores)');
  return { enviados };
}

/** Respostas do aprovador: OK REGUA / NAO REGUA / OK POST / TROCA POST. null = não é comigo. */
export async function responderWhatsApp(telefone: string, texto: string): Promise<string | null> {
  if (!(await simplesLigado())) return null;
  const t = String(texto || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[!.]/g, ' ').replace(/\s+/g, ' ').trim();
  const mRegua = t.match(/^(ok|sim|envia|enviar|nao|cancela|cancelar|para|parar)\s+regua$|^regua\s+(ok|sim|nao|cancela)$/);
  const mPost = t.match(/^(ok|sim|publica|publicar|troca|trocar|nao)\s+post$|^post\s+(ok|sim|troca|nao)$/);
  if (!mRegua && !mPost) return null;
  const { aprovadores, ehAprovador } = await import('./mkt-acoes');
  if (!ehAprovador(telefone, await aprovadores())) return null;
  const quem = 'whatsapp:' + String(telefone).replace(/\D/g, '');
  if (mRegua) {
    const sim = /^(ok|sim|envia|enviar)/.test(mRegua[1] || mRegua[2] || '');
    const r = sim ? await liberarReguaDoDia(quem) : await pararReguaDoDia(quem);
    if (!r.ok) return '⚠️ ' + r.motivo;
    return sim ? '✅ Régua de hoje enviada para a fila do 1841.' : '⛔ Régua de hoje cancelada.';
  }
  const p = await postDoDia();
  if (!p) return 'Não há post esperando aprovação.';
  const sim = /^(ok|sim|publica)/.test(mPost![1] || mPost![2] || '');
  const r = await decidirPost(String(p.id), sim ? 'aprovar' : 'trocar', quem);
  if (!r.ok) return '⚠️ ' + (r.motivo || 'não consegui');
  if (!sim) return '🗑️ Post #' + p.numero + ' descartado. O agente escreve outro.';
  return r.publicado ? '📣 Post #' + p.numero + ' publicado' + (r.permalink ? ': ' + r.permalink : '.') : '✅ Post #' + p.numero + ' aprovado. ' + (r.motivo || '');
}

// ---------------------------------------------------------------------------
// Limpar a casa: o que ficou parado no modelo antigo
// ---------------------------------------------------------------------------
export async function limparFilas(quem: string): Promise<{ acoes: number; pecas: number; lotes: number }> {
  const a: any = await db.execute(sql`UPDATE mkt_acoes SET status = 'expirada', comentario = COALESCE(comentario,'') || ' [limpeza Marketing do Dia por ' || ${quem} || ']'
    WHERE status = 'proposta' RETURNING id`);
  // Mantém a peça mais recente na fila (vira o "post de hoje"); as outras são reprovadas.
  const ps = await qn(sql`SELECT id FROM mkt_pieces WHERE estado = 'aguardando_aprovacao' ORDER BY criado_em DESC OFFSET 1`);
  let pecas = 0;
  if (ps.length) {
    const { decidir } = await import('./mkt-esteira');
    const r = await decidir(ps.map(x => String(x.id)), 'reprovar', { comentario: 'limpeza Marketing do Dia', quem });
    pecas = r.aplicados || 0;
  }
  const l: any = await db.execute(sql`UPDATE mkt_lotes SET status = 'descartado' WHERE status = 'previsto' AND id::text <> ${(await reguaDoDiaSalva())?.loteId || ''} RETURNING id`);
  return { acoes: (a.rows || []).length, pecas, lotes: (l.rows || []).length };
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------
export function registerMktDia(app: any, authenticateUser: any, requireRole: any) {
  const quemDe = (req: any) => String(req.user?.username || req.user?.email || 'admin');
  const ok = (res: any, p: Promise<any>) => p.then(r => res.json(r)).catch((e: any) => res.status(500).json({ error: e?.message || String(e) }));

  app.get('/api/mkt/dia', authenticateUser, (_req: any, res: any) => ok(res, painel()));
  app.post('/api/mkt/dia/regua/montar', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, montarReguaDoDia(quemDe(req))));
  app.post('/api/mkt/dia/regua/liberar', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, liberarReguaDoDia(quemDe(req))));
  app.post('/api/mkt/dia/regua/parar', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, pararReguaDoDia(quemDe(req))));
  app.post('/api/mkt/dia/post/:id', authenticateUser, requireRole(['admin']), (req: any, res: any) =>
    ok(res, decidirPost(String(req.params.id), req.body?.decisao === 'trocar' ? 'trocar' : 'aprovar', quemDe(req))));
  app.post('/api/mkt/dia/config', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, (async () => {
    const b = req.body || {}; const feitos: string[] = [];
    if (b.simples === 'on' || b.simples === 'off') { await setSetting('mkt_simples', b.simples, quemDe(req)); feitos.push('mkt_simples=' + b.simples); }
    if (b.reguaAuto === 'on' || b.reguaAuto === 'off') { await setSetting('mkt_dia_regua_auto', b.reguaAuto, quemDe(req)); feitos.push('mkt_dia_regua_auto=' + b.reguaAuto); }
    if (b.reguaTeto != null) { const n = Math.max(5, Math.min(300, Math.round(Number(b.reguaTeto) || 0))); if (n) { await setSetting('mkt_recompra_lote_max', String(n), quemDe(req)); feitos.push('mkt_recompra_lote_max=' + n); } }
    if (b.googleConta === 'ativa' || b.googleConta === 'pausada') { await setSetting('mkt_google_ads_conta', b.googleConta, quemDe(req)); feitos.push('mkt_google_ads_conta=' + b.googleConta); }
    return { ok: true, feitos };
  })()));
  app.post('/api/mkt/dia/limpar', authenticateUser, requireRole(['admin']), (req: any, res: any) => ok(res, limparFilas(quemDe(req))));
  app.post('/api/mkt/dia/mensagem', authenticateUser, requireRole(['admin']), (_req: any, res: any) => ok(res, enviarMensagemDoDia()));
  app.get('/api/mkt/dia/mensagem/previa', authenticateUser, (_req: any, res: any) => ok(res, painel().then(p => ({ texto: textoDoDia(p) }))));
}
