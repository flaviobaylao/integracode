// ============================================================================
// INTEGRA 2.0 — IA de Atendimento · Painel de regras (Fase 1: config + UI)
// Self-contained. Wiring em server/index.ts:
//   import { registerIaAtendimento } from "./ia-atendimento-panel";
//   registerIaAtendimento(app);
// Painel: /api/admin/ia-atendimento/painel   (protegido por OFICIAL_ADMIN_KEY se setada)
// As Fases 2/3 (jobs de timeout e finalização) leem estas mesmas chaves do system_settings.
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';

async function getSetting(key: string, def: string): Promise<string> {
  try { const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
    const v = r.rows?.[0]?.value; return v == null ? def : String(v).replace(/^"|"$/g, ''); } catch { return def; }
}
async function setSetting(key: string, value: string): Promise<void> {
  await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${value}, 'ia-painel')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
}

// Chaves e defaults
const KEYS: Record<string, string> = {
  agents_runtime_mode: 'off',              // WhatsApp: off | test | on
  agents_ig_mode: 'off',                   // Instagram: off | test | on
  ia_regra_responder_novas: 'on',          // #1 responder conversas iniciadas pelo cliente (quando NAO ha humano)
  ia_regra_timeout_on: 'off',              // #2 assumir apos X min sem resposta humana
  ia_timeout_min: '10',                    // minutos do #2
  ia_regra_finalizar_on: 'off',            // #3 finalizar conversas inativas
  ia_finalizar_min: '120',                 // minutos de inatividade do #3
  ia_despedida: 'Foi um prazer falar com voce! Qualquer coisa e so chamar aqui. 🧡',
  ia_canal_2630: 'on',                     // liga/desliga a acao da IA no numero 2630 (atendimento)
  ia_canal_1841: 'on',                     // liga/desliga a acao da IA no numero 1841 (HONESTAPI)
  ia_wpp_vendas: 'off',                    // "modo Instagram" no WhatsApp: registrar pedido + PIX
  ia_front_line: 'off',                    // IA atende sozinha; humano so entra quando a IA transferir
  ia_handoff_min: '15',                    // minutos que a primeira linha tem para responder antes de escalar
  // 👥 Quem atende o pedido de "falar com uma pessoa". E-mail, user_id, ou a palavra
  // `telemarketing` (dez/2026), que se expande em TODO o time de telemarketing ativo,
  // na ordem do nome. A primeira linha recebe o aviso, um de cada vez pelo rodizio;
  // passados ia_handoff_min minutos sem resposta, o caso sobe para a escalacao.
  ia_handoff_equipe: 'robsonpuc1@gmail.com,leticia@bebahonest.com.br,mariaclara.solersilva@gmail.com,mariaelisa.solersilva@gmail.com,luiza@bebahonest.com.br',
  ia_handoff_escalacao: 'flavio@bebahonest.com.br,cinthiamarque90@gmail.com,lanucy@bebahonest.com.br',
  chat_cadeia_entrada: 'on',               // 14/12/2026: toda entrada -> IA atende + dono da carteira -> rodizio -> coordenacao
  chat_captura_obrigatoria: 'off',         // 'on' volta a exigir o botao Capturar para responder conversa da IA
  chat_reabre_com_atendente: 'off',        // 'on' = conversa finalizada por inatividade volta direto ao ultimo atendente
  ia_handoff_expira_h: '48',               // horas ate um pedido parado ser dado como expirado
  ia_notifica_wa: 'on',                    // avisa o atendente por WhatsApp ao receber a conversa
  ia_trava_admin: 'off',                   // 'on' = nem admin escreve por cima da IA
  ia_carteira_padrao: '58f7ba0b-dcd1-4d0e-abc2-458cdddb2794', // Honest 1: dono do cliente novo
  ia_dias_uteis: '1,2,3,4,5',              // dias com atendimento humano (0=dom ... 6=sab)
  ia_feriados: '',                         // feriados extras YYYY-MM-DD separados por virgula
  ia_lembrete_on: 'on',                    // lembrar o atendente de finalizar a conversa dele
  ia_lembrete_min: '120',                  // minutos parados antes do lembrete
  ia_lembrete_repete_h: '24',              // nao repete o lembrete antes disso
  canal_saida_padrao: '',                  // numero de saida quando a conversa nao tem canal proprio
  agents_routing: 'keyword',               // keyword = roteia por palavra-chave; fixo = sempre o agente padrao
  ia_pausa_horas: '24',                    // horas que a IA fica fora da conversa apos transferir p/ humano
  chat_auto_close_min: '120',              // minutos de inatividade p/ encerrar conversa automaticamente
  chat_close_atendente_min: '60',          // prazo proprio da conversa em andamento com atendente
  ia_respeita_atendente: 'on',             // atendente atuando na conversa: a IA nao interfere
  ia_respeita_atendente_min: '60',         // minutos desde a ultima fala do humano p/ considerar "atuando"
  ia_sai_quando_humano_entra: 'on',        // humano escreveu: a IA sai da conversa ate a finalizacao
  // Migracao "atender so pelo 1841" — ver RESTAURACAO_MARCO_ZERO_HONEST.md.
  // Cada etapa tem a sua chave para que o rollback seja configuracao, nao deploy.
  chat_mostra_janela: 'on',                // etapa 1: indicador da janela de 24h na tela
  chat_bloqueia_fora_janela: 'off',        // etapa 3: trava o texto livre fora da janela
  envio_so_oficial: 'off',                 // etapa 3: corta a escada de canais (so 1841)
};
const MODES = ['agents_runtime_mode', 'agents_ig_mode'];
const TOGGLES = ['chat_cadeia_entrada', 'chat_captura_obrigatoria', 'chat_reabre_com_atendente', 'ia_regra_responder_novas', 'ia_regra_timeout_on', 'ia_regra_finalizar_on', 'ia_canal_2630', 'ia_canal_1841', 'ia_wpp_vendas', 'ia_front_line', 'ia_notifica_wa', 'ia_trava_admin', 'ia_lembrete_on', 'ia_respeita_atendente', 'ia_sai_quando_humano_entra',
  'chat_mostra_janela', 'chat_bloqueia_fora_janela', 'envio_so_oficial'];
const NUMS = ['ia_timeout_min', 'ia_finalizar_min', 'ia_pausa_horas', 'chat_auto_close_min', 'ia_handoff_min', 'ia_lembrete_min', 'ia_lembrete_repete_h', 'chat_close_atendente_min', 'ia_respeita_atendente_min', 'ia_handoff_expira_h'];

export function registerIaAtendimento(app: any) {
  const guard = (req: any) => !process.env.OFICIAL_ADMIN_KEY || req.query.k === process.env.OFICIAL_ADMIN_KEY;

  app.get('/api/admin/ia-atendimento/estado', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const out: any = {};
    for (const k of Object.keys(KEYS)) out[k] = await getSetting(k, KEYS[k]);
    res.json(out);
  });

  app.get('/api/admin/ia-atendimento/set', async (req: any, res: any) => {
    if (!guard(req)) return res.status(403).json({ error: 'forbidden' });
    const key = String(req.query.key || '');
    let value = String(req.query.value ?? '');
    if (!(key in KEYS)) return res.status(400).json({ error: 'key invalida' });
    if (MODES.includes(key) && !['off', 'test', 'on'].includes(value)) return res.status(400).json({ error: 'value invalido' });
    if (TOGGLES.includes(key) && !['on', 'off'].includes(value)) return res.status(400).json({ error: 'value invalido' });
    if (NUMS.includes(key)) { const n = parseInt(value, 10); if (!(n >= 1 && n <= 100000)) return res.status(400).json({ error: 'minutos invalidos' }); value = String(n); }
    if (key === 'agents_routing' && !['keyword', 'fixo'].includes(value)) return res.status(400).json({ error: 'value invalido (keyword|fixo)' });
    if (key === 'canal_saida_padrao') {
      value = value.replace(/\D/g, '');
      if (value && value.length < 12) return res.status(400).json({ error: 'telefone invalido (use 55DDNNNNNNNNN)' });
    }
    if (key === 'ia_despedida') value = value.slice(0, 500);
    // Listas de pessoas: limpa espacos e virgulas soltas. Vazio e recusado — sem equipe
    // o pedido de atendimento humano nao vai para ninguem.
    if (key === 'ia_handoff_equipe' || key === 'ia_handoff_escalacao') {
      value = value.split(',').map(x => x.trim()).filter(Boolean).join(',').slice(0, 500);
      if (!value) return res.status(400).json({ error: 'informe ao menos uma pessoa (e-mail ou user_id)' });
    }
    await setSetting(key, value);

    // ⚠️ REGRAS MUTUAMENTE EXCLUSIVAS.
    // 'ia_front_line' = a IA responde NA HORA e trava o atendente.
    // 'ia_regra_timeout_on' = a IA ESPERA o humano por X min antes de assumir.
    // Ligar as duas juntas trava o atendimento: a IA espera, e a conversa costuma ser
    // finalizada antes de ela assumir — foi o que derrubou a Central duas vezes.
    // Ligar uma desliga a outra automaticamente.
    let ajustou: string | null = null;
    if (value === 'on' && key === 'ia_front_line' && (await getSetting('ia_regra_timeout_on', 'off')) === 'on') {
      await setSetting('ia_regra_timeout_on', 'off');
      ajustou = 'ia_regra_timeout_on';
    }
    if (value === 'on' && key === 'ia_regra_timeout_on' && (await getSetting('ia_front_line', 'off')) === 'on') {
      await setSetting('ia_front_line', 'off');
      ajustou = 'ia_front_line';
    }
    if (ajustou) console.warn(`[IA-PAINEL] ${key}=on desligou automaticamente ${ajustou} (regras incompativeis)`);

    // Aviso (nao bloqueia): tempos muito curtos encerram conversa de cliente que
    // so foi buscar um documento.
    let aviso: string | null = null;
    if ((key === 'ia_finalizar_min' || key === 'chat_auto_close_min') && parseInt(value, 10) > 0 && parseInt(value, 10) < 10) {
      aviso = 'Tempo muito curto: conversas serao encerradas em ' + value + ' min de silencio.';
    }
    res.json({ ok: true, key, value, ajustou, aviso });
  });

  app.get('/api/admin/ia-atendimento/painel', (req: any, res: any) => {
    if (!guard(req)) return res.status(403).send('Acesso negado. Use ?k=SUA_SENHA');
    res.set('Content-Type', 'text/html; charset=utf-8').send(PAGE_HTML);
  });
}

const PAGE_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IA de Atendimento — Regras</title>
<style>
  :root{--bg:#0f1420;--card:#1a2233;--line:#2a3446;--txt:#e6ebf5;--mut:#8b98b0;
        --off:#6b7280;--test:#d9a441;--on:#2fae66;}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--txt);
    font:15px/1.5 system-ui,Segoe UI,Roboto,sans-serif;padding:24px}
  h1{font-size:20px;margin:0 0 4px} .sub{color:var(--mut);margin:0 0 18px;font-size:13px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:16px}
  .ttl{font-weight:700;margin-bottom:6px}
  .row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid var(--line)}
  .row:first-child{border-top:0}
  .desc{color:var(--mut);font-size:12px;max-width:60%}
  button{border:0;border-radius:8px;padding:8px 14px;font-weight:600;cursor:pointer;color:#0b0f17;margin-left:6px}
  .b-off{background:var(--off);color:#fff}.b-test{background:var(--test)}.b-on{background:var(--on);color:#fff}
  .dim{opacity:.35;filter:grayscale(.5)}
  input,textarea{background:#0e1626;border:1px solid var(--line);color:var(--txt);border-radius:8px;padding:8px 10px;font-size:14px}
  input[type=number]{width:80px}
  .badge{display:inline-block;padding:3px 10px;border-radius:20px;font-weight:700;font-size:12px}
  .m-off{background:var(--off);color:#fff}.m-test{background:var(--test);color:#0b0f17}.m-on{background:var(--on);color:#fff}
  .foot{color:var(--mut);font-size:12px;margin-top:8px}
</style></head><body>
<h1>IA de Atendimento · Regras</h1>
<p class="sub">Honest Sucos · liga/desliga a IA por canal e configura as regras de atuação · salva na hora</p>

<div class="card">
  <div class="ttl">Canais de ação da IA</div>
  <div class="row"><div>WhatsApp <span class="desc">(atendimento 2630 + respostas do 1841)</span></div>
    <div>Atual: <span id="b_agents_runtime_mode" class="badge m-off">—</span>
      <span style="margin-left:8px">
        <button class="b-off" onclick="setMode('agents_runtime_mode','off')">off</button>
        <button class="b-test" onclick="setMode('agents_runtime_mode','test')">test</button>
        <button class="b-on" onclick="setMode('agents_runtime_mode','on')">on</button>
      </span></div></div>
  <div class="row"><div>Instagram</div>
    <div>Atual: <span id="b_agents_ig_mode" class="badge m-off">—</span>
      <span style="margin-left:8px">
        <button class="b-off" onclick="setMode('agents_ig_mode','off')">off</button>
        <button class="b-test" onclick="setMode('agents_ig_mode','test')">test</button>
        <button class="b-on" onclick="setMode('agents_ig_mode','on')">on</button>
      </span></div></div>
  <div class="row"><div>Número 2630 <span class="desc">(atendimento — HONEST2)</span></div>
    <div id="t_ia_canal_2630"></div></div>
  <div class="row"><div>Número 1841 <span class="desc">(HONESTAPI oficial — respostas a disparos)</span></div>
    <div id="t_ia_canal_1841"></div></div>
</div>

<div class="card">
  <div class="ttl">Regras de atuação (WhatsApp)</div>

  <div class="row"><div>Responder conversas iniciadas pelo cliente
      <div class="desc">A IA responde quando o cliente inicia e não há um humano no atendimento.</div></div>
    <div id="t_ia_regra_responder_novas"></div></div>

  <div class="row"><div>Assumir após X min sem resposta humana
      <div class="desc">⚠️ INCOMPATÍVEL com "IA na frente" — ligar esta DESLIGA aquela. Aqui o humano atende primeiro e a IA só assume se ninguém responder em X minutos.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_timeout_min" min="1" onchange="setNum('ia_timeout_min', this.value)"> min
      <span id="t_ia_regra_timeout_on"></span></div></div>

  <div class="row"><div>Finalizar conversas inativas
      <div class="desc">Após X min sem novas mensagens, a IA envia a despedida e encerra a conversa.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_finalizar_min" min="1" onchange="setNum('ia_finalizar_min', this.value)"> min
      <span id="t_ia_regra_finalizar_on"></span></div></div>

  <div class="row"><div>Numero de saida padrao
      <div class="desc">Usado quando a conversa nao tem canal proprio (conversa aberta pelo atendente). Conversa iniciada pelo cliente sempre responde pelo numero em que ele escreveu. Formato 55DDNNNNNNNNN. Vazio = padrao do Umbler.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="text" id="n_canal_saida_padrao" placeholder="5562993227169" style="width:180px" onchange="setTxt('canal_saida_padrao', this.value)"></div></div>

  <div class="row"><div>IA na frente (humano so quando a IA transferir)
      <div class="desc">⚠️ INCOMPATÍVEL com "Assumir após X min" — ligar esta DESLIGA aquela. A conversa não entra na fila enquanto a IA atende; ela é distribuída quando a IA chamar transferir_humano.</div></div>
    <div id="t_ia_front_line"></div></div>

  <div class="row"><div>Prazo ate escalar para a coordenacao
      <div class="desc">A IA transfere e avisa UMA pessoa do telemarketing (rodizio). Se ninguem responder neste tempo, Cinthia e Flavio sao avisados juntos.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_handoff_min" min="1" onchange="setNum('ia_handoff_min', this.value)"> min</div></div>

  <div class="row"><div>Expirar pedido parado
      <div class="desc">Pedido de atendimento que ficou parado por mais que este tempo sai da fila como "expirado". Evita a fila encher de conversa velha ja resolvida fora da Central.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_handoff_expira_h" min="1" onchange="setNum('ia_handoff_expira_h', this.value)"> h</div></div>

  <div class="row"><div>Avisar o atendente por WhatsApp
      <div class="desc">Manda "cliente aguardando atendimento" no WhatsApp de quem recebeu a conversa.</div></div>
    <div id="t_ia_notifica_wa"></div></div>

  <div class="row"><div>Trava vale tambem para admin
      <div class="desc">Por padrao, admin e coordenador conseguem escrever mesmo com a IA atendendo. Ligue para travar todo mundo.</div></div>
    <div id="t_ia_trava_admin"></div></div>

  <div class="row"><div>Lembrar o atendente de finalizar
      <div class="desc">Conversa aberta PELO ATENDENTE nunca e finalizada sozinha. Se ficar parada por X minutos, a IA escreve na conversa e marca "Aguardando resposta".</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_lembrete_min" min="5" onchange="setNum('ia_lembrete_min', this.value)"> min
      <span id="t_ia_lembrete_on"></span></div></div>

  <div class="row"><div>Atendente atuando: a IA nao interfere
      <div class="desc">Enquanto uma pessoa estiver na conversa (abriu, recebeu por transferencia ou escreveu ha pouco), a IA fica calada. O tempo e a janela desde a ultima fala do atendente.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_respeita_atendente_min" min="5" onchange="setNum('ia_respeita_atendente_min', this.value)"> min
      <span id="t_ia_respeita_atendente"></span></div></div>

  <div class="row"><div>Humano entrou: a IA sai da conversa
      <div class="desc">Assim que uma pessoa escreve, a conversa passa a ser dela ate ser FINALIZADA — sem cronometro. Evita a IA voltar a responder no meio do atendimento e o cliente receber duas respostas. Desligado, vale so a janela de minutos acima.</div></div>
    <div id="t_ia_sai_quando_humano_entra"></div></div>

  <div class="row"><div>Fechar conversa do atendente depois de
      <div class="desc">Conversa em andamento com atendente so e finalizada pela IA depois desse tempo sem ninguem falar — ou quando o atendente finalizar na mao.</div></div>
    <div><input type="number" id="n_chat_close_atendente_min" min="5" onchange="setNum('chat_close_atendente_min', this.value)"> min</div></div>

  <div class="row" style="background:#0d141c;border-radius:10px;padding:12px;margin:14px 0 4px;border:1px solid #3a2a12">
    <div style="width:100%">
      <div style="font-weight:800;color:#f0a94a;margin-bottom:2px">Migração · atender só pelo 1841</div>
      <div class="desc" style="margin-bottom:10px">Ligue <b>em ordem</b> e uma de cada vez. Desligar qualquer uma
        volta ao comportamento anterior na hora, sem deploy — é o rollback <b>MARCO ZERO HONEST</b>.</div>

      <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid #22303e">
        <div style="flex:1"><b>1. Mostrar a janela de 24h na Central</b>
          <div class="desc">Só informa: tarja verde/âmbar no cabeçalho da conversa e aviso acima do campo de texto.
            Não bloqueia nada. Pode ficar ligada sempre.</div></div>
        <span id="t_chat_mostra_janela"></span></div>

      <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid #22303e">
        <div style="flex:1"><b>2. Bloquear texto livre fora da janela</b>
          <div class="desc">O campo de texto fica desabilitado quando a janela está fechada, e a saída passa a ser
            o botão "Retomar contato". <b>Só ligue depois</b> que os templates de retomada estiverem aprovados e o
            caso de uso <i>retomada</i> ligado em Disparos 1841 — senão o atendente fica sem saída.</div></div>
        <span id="t_chat_bloqueia_fora_janela"></span></div>

      <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid #22303e">
        <div style="flex:1"><b>3. Enviar só pelo 1841</b>
          <div class="desc">Corta a escada de canais: o 2630 e o 7169 deixam de ser tentados quando o oficial recusa.
            É o passo que aposenta os outros números no atendimento — deixe por último.</div></div>
        <span id="t_envio_so_oficial"></span></div>
    </div>
  </div>

  <div class="row"><div>Vender pelo WhatsApp (modo Instagram)
      <div class="desc">Libera no WhatsApp as ferramentas de registrar pedido no pipeline e gerar/enviar PIX — o mesmo que a IA ja faz no Direct do Instagram.</div></div>
    <div id="t_ia_wpp_vendas"></div></div>

  <div class="row"><div>Roteamento de agente
      <div class="desc">keyword = escolhe o agente por palavra-chave (cobranca/vendas/sdr). fixo = usa sempre o agente padrao.</div></div>
    <div>
      <button class="b-on" onclick="setRouting('keyword')">keyword</button>
      <button class="b-off" onclick="setRouting('fixo')">fixo</button>
      <span id="v_agents_routing" class="sub" style="margin-left:8px"></span></div></div>

  <div class="row"><div>Voltar a atender apos transferir para humano
      <div class="desc">Horas que a IA fica fora da conversa depois de chamar transferir_humano. Antes era para sempre.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_ia_pausa_horas" min="1" onchange="setNum('ia_pausa_horas', this.value)"> h</div></div>

  <div class="row"><div>Encerrar conversa inativa (job do sistema)
      <div class="desc">Minutos sem mensagem antes de encerrar e mandar a despedida. Era fixo em 10 min.</div></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="number" id="n_chat_auto_close_min" min="1" onchange="setNum('chat_auto_close_min', this.value)"> min</div></div>

  <div style="padding-top:12px;border-top:1px solid var(--line);margin-top:6px">
    <div style="margin-bottom:6px">Mensagem de despedida</div>
    <textarea id="txt_ia_despedida" rows="2" style="width:100%"></textarea>
    <button class="b-on" style="margin:8px 0 0" onclick="salvarDespedida()">Salvar despedida</button>
    <span id="despMsg" class="sub" style="margin-left:8px"></span>
  </div>
</div>
<div class="foot" id="foot"></div>

<script>
const K = new URLSearchParams(location.search).get('k') || '';
const q = s => '?k='+encodeURIComponent(K)+s;
function tglHtml(key,on){ return '<button class="'+(on?'b-on':'b-off dim')+'" onclick="setTgl(\\''+key+'\\',\\'on\\')">on</button>'+
  '<button class="'+(!on?'b-off':'b-off dim')+'" onclick="setTgl(\\''+key+'\\',\\'off\\')">off</button>'; }
async function load(){
  try{
    const d = await (await fetch('/api/admin/ia-atendimento/estado'+q(''))).json();
    for(const m of ['agents_runtime_mode','agents_ig_mode']){ const b=document.getElementById('b_'+m); b.textContent=d[m]; b.className='badge m-'+d[m]; }
    for(const t of ['ia_regra_responder_novas','ia_regra_timeout_on','ia_regra_finalizar_on','ia_canal_2630','ia_canal_1841','ia_wpp_vendas','ia_front_line','ia_notifica_wa','ia_trava_admin','ia_lembrete_on','ia_respeita_atendente','ia_sai_quando_humano_entra','chat_mostra_janela','chat_bloqueia_fora_janela','envio_so_oficial']) document.getElementById('t_'+t).innerHTML=tglHtml(t, d[t]==='on');
    document.getElementById('n_ia_timeout_min').value=d.ia_timeout_min;
    document.getElementById('n_ia_finalizar_min').value=d.ia_finalizar_min;
    document.getElementById('n_ia_pausa_horas').value=d.ia_pausa_horas;
    document.getElementById('n_chat_auto_close_min').value=d.chat_auto_close_min;
    document.getElementById('n_ia_handoff_min').value=d.ia_handoff_min;
    document.getElementById('n_ia_handoff_expira_h').value=d.ia_handoff_expira_h;
    document.getElementById('n_ia_lembrete_min').value=d.ia_lembrete_min;
    document.getElementById('n_ia_respeita_atendente_min').value=d.ia_respeita_atendente_min;
    document.getElementById('n_chat_close_atendente_min').value=d.chat_close_atendente_min;
    { const el=document.getElementById('n_canal_saida_padrao'); if(document.activeElement!==el) el.value=d.canal_saida_padrao||''; }
    document.getElementById('v_agents_routing').textContent='atual: '+d.agents_routing;
    const ta=document.getElementById('txt_ia_despedida'); if(document.activeElement!==ta) ta.value=d.ia_despedida;
    document.getElementById('foot').textContent='Atualizado '+new Date().toLocaleTimeString('pt-BR');
  }catch(e){ document.getElementById('foot').textContent='Erro: '+e; }
}
async function setMode(key,v){ if(v==='on' && !confirm('Ligar em ON faz a IA responder CLIENTES REAIS neste canal. Confirma?')) return; await fetch('/api/admin/ia-atendimento/set'+q('&key='+key+'&value='+v)); load(); }
async function setTgl(key,v){
  try{
    const r = await (await fetch('/api/admin/ia-atendimento/set'+q('&key='+key+'&value='+v))).json();
    if(r && r.ajustou){ alert('Atenção: "'+key+'" e "'+r.ajustou+'" não podem ficar ligados juntos.\\n\\n"'+r.ajustou+'" foi DESLIGADO automaticamente.'); }
    if(r && r.aviso){ alert('Atenção: '+r.aviso); }
  }catch(e){}
  load();
}
async function setTxt(key,v){ await fetch('/api/admin/ia-atendimento/set'+q('&key='+key+'&value='+encodeURIComponent(v))); load(); }
async function setRouting(v){ await fetch('/api/admin/ia-atendimento/set'+q('&key=agents_routing&value='+v)); load(); }
async function setNum(key,v){
  try{
    const r = await (await fetch('/api/admin/ia-atendimento/set'+q('&key='+key+'&value='+encodeURIComponent(v)))).json();
    if(r && r.aviso){ alert('Atenção: '+r.aviso); }
  }catch(e){}
  load();
}
async function salvarDespedida(){ const t=document.getElementById('txt_ia_despedida').value; const m=document.getElementById('despMsg'); m.textContent='Salvando...';
  try{ const r=await(await fetch('/api/admin/ia-atendimento/set'+q('&key=ia_despedida&value='+encodeURIComponent(t)))).json(); m.textContent=r.ok?'✓ salvo':('erro: '+(r.error||'')); }catch(e){ m.textContent='erro: '+e; } }
load(); setInterval(load, 15000);
</script>
</body></html>`;
