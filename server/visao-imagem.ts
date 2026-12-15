// VISAO DE IMAGEM (pedido do Flavio, 15/12/2026): a IA de atendimento passa a "ver" as
// imagens que o cliente manda. O Integra pede a um modelo com visao uma leitura objetiva da
// imagem (o que aparece, textos escritos nela, valores de comprovante, itens de lista de
// pedido) e entrega essa leitura a IA, do mesmo jeito que o audio chega transcrito.
// Usa Claude (ANTHROPIC_API_KEY); sem essa chave, tenta OpenAI (gpt-4o-mini).

const MAX_BYTES = 4.5 * 1024 * 1024; // limite da API de imagem

const INSTRUCAO = [
  'Você ajuda a equipe de vendas da Honest Sucos Naturais (sucos em garrafa, Goiânia) a entender a imagem que um cliente mandou no WhatsApp.',
  'Descreva em português, de forma objetiva e curta (no máximo 6 linhas):',
  '- o que a imagem mostra;',
  '- TODO texto legível escrito nela, copiado fielmente (avisos, datas, horários, bilhetes);',
  '- se for comprovante de pagamento/PIX: valor, data, quem pagou e quem recebeu;',
  '- se for lista ou pedido: os itens e quantidades;',
  '- se for produto (garrafa Honest, geladeira, embalagem): sabor/tamanho e qualquer problema visível (vazamento, tampa, data de validade).',
  'Não invente nada que não esteja na imagem. Se algo estiver ilegível, diga que está ilegível.',
].join('\n');

async function carregar(src: string, mime?: string): Promise<{ b64: string; mime: string } | null> {
  if (!src) return null;
  let buf: Buffer; let mt = mime || 'image/jpeg';
  if (src.startsWith('data:')) {
    const m = src.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) return null;
    mt = m[1]; buf = Buffer.from(m[2], 'base64');
  } else if (/^https?:\/\//.test(src)) {
    const r = await fetch(src, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    mt = (r.headers.get('content-type') || mt).split(';')[0];
    buf = Buffer.from(await r.arrayBuffer());
  } else return null;
  if (!buf.length || buf.length > MAX_BYTES) return null;
  if (!/^image\/(jpeg|png|gif|webp)$/.test(mt)) {
    // WhatsApp manda jpeg; webp de figurinha tambem passa. Outros tipos: tenta como jpeg.
    if (buf[0] === 0xff && buf[1] === 0xd8) mt = 'image/jpeg';
    else if (buf[0] === 0x89 && buf[1] === 0x50) mt = 'image/png';
    else return null;
  }
  return { b64: buf.toString('base64'), mime: mt };
}

/** Leitura da imagem em texto (ou null se nao deu). */
export async function descreverImagem(src: string, mime?: string, legenda?: string): Promise<string | null> {
  try {
    const img = await carregar(src, mime);
    if (!img) return null;
    const pedido = legenda && legenda.trim() ? `Legenda que o cliente escreveu junto: "${legenda.trim()}"` : 'Sem legenda.';
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY as string, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: process.env.VISAO_MODELO || 'claude-haiku-4-5-20251001',
          max_tokens: 500,
          temperature: 0,
          system: INSTRUCAO,
          messages: [{ role: 'user', content: [
            { type: 'image', source: { type: 'base64', media_type: img.mime, data: img.b64 } },
            { type: 'text', text: pedido + '\nDescreva a imagem conforme as instruções.' },
          ] }],
        }),
        signal: AbortSignal.timeout(25000),
      });
      const j: any = await r.json().catch(() => ({}));
      const t = Array.isArray(j?.content) ? j.content.map((b: any) => b?.text || '').join('').trim() : '';
      if (t) return t.slice(0, 1500);
      console.error('[VISAO] anthropic sem texto:', r.status, JSON.stringify(j?.error || {}).slice(0, 200));
    }
    if (process.env.OPENAI_API_KEY) {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini', max_tokens: 500, temperature: 0,
          messages: [
            { role: 'system', content: INSTRUCAO },
            { role: 'user', content: [
              { type: 'text', text: pedido + '\nDescreva a imagem conforme as instruções.' },
              { type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.b64}` } },
            ] },
          ],
        }),
        signal: AbortSignal.timeout(25000),
      });
      const j: any = await r.json().catch(() => ({}));
      const t = String(j?.choices?.[0]?.message?.content || '').trim();
      if (t) return t.slice(0, 1500);
    }
    return null;
  } catch (e: any) {
    console.error('[VISAO] erro:', e?.message || e);
    return null;
  }
}
