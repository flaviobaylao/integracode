// Pagina /pedir (loja.bebahonest.com.br/pedir) — destino dos anuncios de
// trafego enquanto o WhatsApp 1841 nao pode ser usado como destino "WhatsApp"
// da Meta (nome de exibicao em analise). A Meta nao aceita wa.me em anuncio de
// site (#2446860), entao o anuncio aponta para esta pagina e o botao leva ao 1841.
// /pedir/ir conta o clique (system_settings 'pedir_cliques_AAAA-MM-DD') e
// redireciona para o WhatsApp.
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

const NUMERO = "5562994981841";
const TEXTO = "Oi! Vi o anúncio e quero pedir o kit de sucos Honest";

function hojeSP(): string {
  return new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
}

async function contar(chave: string) {
  try {
    // updated_by é NOT NULL em system_settings: sem ele o INSERT falhava e nada era contado.
    await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${chave}, '1', 'pagina-pedir')
      ON CONFLICT (key) DO UPDATE SET value = (COALESCE(NULLIF(system_settings.value,''),'0')::int + 1)::text`);
  } catch (e: any) {
    console.error("[PEDIR] contador falhou:", e?.message || e);
  }
}

const HTML = `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Honest Sucos e Bebidas Naturais — peça pelo WhatsApp</title>
<meta name="description" content="Sucos de fruta de verdade, 100% suco, sem adição de conservantes e corantes. Kit 8 sabores com entrega gelada em Goiânia e Aparecida.">
<meta property="og:title" content="Honest Sucos e Bebidas Naturais">
<meta property="og:image" content="/campanhas/card-consumidor.jpg">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#f6f8f3;color:#1f2a22}
.wrap{max-width:520px;margin:0 auto;padding:20px 18px 40px}
.logo{display:block;margin:4px auto 14px;height:64px}
.hero{width:100%;border-radius:18px;display:block;box-shadow:0 8px 24px rgba(0,0,0,.12)}
h1{font-size:26px;line-height:1.2;margin:20px 0 8px;color:#215433;text-align:center}
.sub{text-align:center;color:#4a5a4e;font-size:16px;margin-bottom:18px}
.oferta{background:#fff;border:2px solid #f6c445;border-radius:16px;padding:16px;text-align:center;margin-bottom:18px}
.oferta b{display:block;font-size:22px;color:#163a23}
.oferta span{font-size:14px;color:#55635a}
ul{list-style:none;margin:0 0 20px}
li{padding:8px 0 8px 30px;position:relative;font-size:15px}
li:before{content:'✓';position:absolute;left:4px;top:7px;color:#fff;background:#215433;border-radius:50%;width:20px;height:20px;font-size:12px;display:flex;align-items:center;justify-content:center}
.btn{display:block;text-align:center;background:#25a244;color:#fff;text-decoration:none;font-weight:700;font-size:20px;padding:18px;border-radius:14px;box-shadow:0 6px 16px rgba(37,162,68,.35)}
.btn small{display:block;font-weight:500;font-size:13px;opacity:.9;margin-top:2px}
.fix{position:sticky;bottom:12px;margin-top:22px}
.leg{margin-top:28px;font-size:12px;color:#7a857d;text-align:center;line-height:1.5}
</style></head><body><div class="wrap">
<img class="logo" src="/shop/honest-logo.png" alt="Honest Sucos e Bebidas Naturais">
<img class="hero" src="/campanhas/card-consumidor.jpg" alt="Sucos Honest de 900 ml">
<h1>Suco de fruta de verdade, entregue gelado</h1>
<p class="sub">Peça pelo WhatsApp e receba em casa em Goiânia e Aparecida.</p>
<div class="oferta"><b>Kit 8 Sabores por R$ 89</b><span>na 1ª compra com o cupom BEMVINDO15 · + R$ 10 de entrega</span></div>
<ul>
<li>100% suco, sem adição de conservantes e corantes</li>
<li>8 sabores em garrafas de 900 ml, a partir de R$ 12</li>
<li>Entrega gelada na sacola térmica</li>
<li>Pedido mínimo de R$ 80 · taxa de entrega R$ 10</li>
</ul>
<div class="fix"><a class="btn" href="/pedir/ir">Pedir pelo WhatsApp<small>(62) 9498-1841 · resposta na hora</small></a></div>
<p class="leg">Honest Sucos e Bebidas Naturais · Av. T-63, 4466 - Anhanguera, Goiânia - GO<br>
Uma marca da PURO INDÚSTRIA E COMÉRCIO DE PRODUTOS NATURAIS LTDA — CNPJ 28.295.493/0001-53</p>
<script>setTimeout(function(){try{location.href='/pedir/ir?a=1'}catch(e){}},900)</script>
</div></body></html>`;


// ---------------------------------------------------------------------------
// /revenda — destino do anuncio de REVENDA (comercios de Goiania). Mesma logica
// da /pedir, mas com mensagem de lojista; o robo do 1841 reconhece o texto e
// segue o fluxo de revendedor (card_revenda + tabela_revenda, minimo R$ 200).
const TEXTO_REVENDA = "Olá! Tenho um comércio em Goiânia e quero revender os sucos Honest";

const HTML_REVENDA = `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Revenda Honest — suco 100% fruta para o seu comércio</title>
<meta name="description" content="Revenda os sucos Honest no seu comércio em Goiânia: 8 sabores, 350 ml e 900 ml, 100% suco, entrega semanal. Pedido mínimo R$ 200.">
<meta property="og:title" content="Revenda Honest — Goiânia">
<meta property="og:image" content="/campanhas/card-revenda.jpg">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#f6f8f3;color:#1f2a22}
.wrap{max-width:520px;margin:0 auto;padding:20px 18px 40px}
.logo{display:block;margin:4px auto 14px;height:64px}
.hero{width:100%;border-radius:18px;display:block;box-shadow:0 8px 24px rgba(0,0,0,.12)}
h1{font-size:26px;line-height:1.2;margin:20px 0 8px;color:#215433;text-align:center}
.sub{text-align:center;color:#4a5a4e;font-size:16px;margin-bottom:18px}
.oferta{background:#fff;border:2px solid #215433;border-radius:16px;padding:16px;text-align:center;margin-bottom:18px}
.oferta b{display:block;font-size:21px;color:#163a23}
.oferta span{font-size:14px;color:#55635a}
ul{list-style:none;margin:0 0 20px}
li{padding:8px 0 8px 30px;position:relative;font-size:15px}
li:before{content:'✓';position:absolute;left:4px;top:7px;color:#fff;background:#215433;border-radius:50%;width:20px;height:20px;font-size:12px;display:flex;align-items:center;justify-content:center}
.btn{display:block;text-align:center;background:#25a244;color:#fff;text-decoration:none;font-weight:700;font-size:20px;padding:18px;border-radius:14px;box-shadow:0 6px 16px rgba(37,162,68,.35)}
.btn small{display:block;font-weight:500;font-size:13px;opacity:.9;margin-top:2px}
.fix{position:sticky;bottom:12px;margin-top:22px}
.leg{margin-top:28px;font-size:12px;color:#7a857d;text-align:center;line-height:1.5}
</style></head><body><div class="wrap">
<img class="logo" src="/shop/honest-logo.png" alt="Honest Sucos e Bebidas Naturais">
<img class="hero" src="/campanhas/card-revenda.jpg" alt="Geladeira com os 8 sabores Honest">
<h1>Seu cliente pede. Sua geladeira vende.</h1>
<p class="sub">Revenda os sucos Honest no seu comércio em Goiânia e Aparecida.</p>
<div class="oferta"><b>Mais de 1.200 comércios já vendem Honest</b><span>Padarias, cafeterias, mercadinhos, lanchonetes e conveniências</span></div>
<ul>
<li>100% suco, sem adição de açúcares, conservantes e corantes</li>
<li>8 sabores em garrafas de 350 ml e 900 ml</li>
<li>Entrega semanal na rota do seu bairro</li>
<li>Comece com 3 ou 4 sabores · pedido mínimo R$ 200</li>
</ul>
<div class="fix"><a class="btn" href="/revenda/ir">Quero revender Honest<small>WhatsApp (62) 99498-1841 · tabela de revenda na hora</small></a></div>
<p class="leg">Honest Sucos e Bebidas Naturais · Av. T-63, 4466 - Anhanguera, Goiânia - GO<br>
Uma marca da PURO INDÚSTRIA E COMÉRCIO DE PRODUTOS NATURAIS LTDA — CNPJ 28.295.493/0001-53</p>
<script>setTimeout(function(){try{location.href='/revenda/ir?a=1'}catch(e){}},900)</script>
</div></body></html>`;

export function registerPaginaPedir(app: Express) {
  app.get(["/pedir", "/pedir/"], (_req, res) => {
    void contar("pedir_visitas_" + hojeSP());
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(HTML);
  });
  app.get("/pedir/ir", (req, res) => {
    void contar((req.query.a ? "pedir_auto_" : "pedir_cliques_") + hojeSP());
    res.redirect(302, `https://wa.me/${NUMERO}?text=${encodeURIComponent(TEXTO)}`);
  });
  app.get(["/revenda", "/revenda/"], (_req, res) => {
    void contar("revenda_visitas_" + hojeSP());
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(HTML_REVENDA);
  });
  app.get("/revenda/ir", (req, res) => {
    void contar((req.query.a ? "revenda_auto_" : "revenda_cliques_") + hojeSP());
    res.redirect(302, `https://wa.me/${NUMERO}?text=${encodeURIComponent(TEXTO_REVENDA)}`);
  });
}
