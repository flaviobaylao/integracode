// ============================================================================
// KITS PARA CONSUMIDOR (30/nov/2026) — só garrafas de 900 ml
// ----------------------------------------------------------------------------
// Decisão do Flavio: os kits da campanha de pessoa física são apenas de 900 ml.
// O kit é um ATALHO: adiciona as garrafas ao carrinho com o preço da tabela do
// visitante; o cliente ainda pode trocar sabor/quantidade no carrinho. O preço
// mostrado é a soma das garrafas (sem preço especial de kit).
// Pedido mínimo R$ 80 · cupom BEMVINDO15 (R$ 15 na 1ª compra acima de R$ 100).
// ============================================================================
import type { Product } from '../types';
import { brl } from '../utils/garrafas';

type ItemKit = { chave: string; qtd: number };
type Kit = { id: string; nome: string; resumo: string; itens: ItemKit[]; destaque?: string };

// chave = trecho do nome do produto (normalizado) que identifica o SABOR
const KITS: Kit[] = [
  {
    id: 'semana', nome: 'Kit Semana', resumo: '7 garrafas de 900 ml · um sabor por dia',
    itens: [
      { chave: 'maracuja', qtd: 1 }, { chave: 'uva', qtd: 1 }, { chave: 'acerola', qtd: 1 },
      { chave: 'limonada', qtd: 1 }, { chave: 'morango com limao', qtd: 1 },
      { chave: 'morango com maracuja', qtd: 1 }, { chave: 'frutas vermelhas', qtd: 1 },
    ],
  },
  {
    id: 'sabores', nome: 'Kit 8 Sabores', resumo: '8 garrafas de 900 ml · todos os sabores',
    destaque: 'Use BEMVINDO15 na 1ª compra',
    itens: [
      { chave: 'maracuja', qtd: 1 }, { chave: 'uva', qtd: 1 }, { chave: 'acerola', qtd: 1 },
      { chave: 'limonada', qtd: 1 }, { chave: 'pink lemonade', qtd: 1 }, { chave: 'morango com limao', qtd: 1 },
      { chave: 'morango com maracuja', qtd: 1 }, { chave: 'frutas vermelhas', qtd: 1 },
    ],
  },
  {
    id: 'familia', nome: 'Kit Família', resumo: '12 garrafas de 900 ml · os 6 clássicos em dobro',
    itens: [
      { chave: 'maracuja', qtd: 2 }, { chave: 'uva', qtd: 2 }, { chave: 'acerola', qtd: 2 },
      { chave: 'limonada', qtd: 2 }, { chave: 'morango com limao', qtd: 2 }, { chave: 'morango com maracuja', qtd: 2 },
    ],
  },
];

const norm = (s: string) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');

/** Garrafa 900 ml do sabor. "maracuja" não pode pegar "morango com maracuja", nem "limonada" a "pink lemonade". */
function acharProduto(products: Product[], chave: string): Product | null {
  const de900 = products.filter((p) => /900\s*ml/i.test(p.name));
  const alvo = norm(chave);
  const candidatos = de900.filter((p) => {
    const n = norm(p.name);
    if (!n.includes(alvo)) return false;
    if (alvo === 'maracuja' && n.includes('morango com maracuja')) return false;
    if (alvo === 'limonada' && n.includes('pink')) return false;
    return true;
  });
  return candidatos[0] || null;
}

export default function KitsSection({ products, precoDe, onAddKit }: {
  products: Product[];
  precoDe: (p: Product) => number;
  onAddKit: (linhas: Array<{ product: Product; qtd: number }>) => void;
}) {
  const kits = KITS.map((k) => {
    const linhas = k.itens.map((i) => ({ product: acharProduto(products, i.chave), qtd: i.qtd }));
    const completo = linhas.every((l) => l.product);
    const total = completo ? linhas.reduce((s, l) => s + precoDe(l.product as Product) * l.qtd, 0) : 0;
    const garrafas = linhas.reduce((s, l) => s + l.qtd, 0);
    return { ...k, linhas, completo, total, garrafas };
  }).filter((k) => k.completo && k.total > 0);

  if (!kits.length) return null;

  return (
    <section id="kits" className="mb-10" data-testid="kits-section">
      <h3 className="font-display text-2xl md:text-3xl font-extrabold text-honest-ink">Kits 900 ml</h3>
      <p className="text-gray-600 mt-1 mb-4">Chegam gelados na sacola térmica Honest. Dá para trocar os sabores no carrinho.</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {kits.map((k) => (
          <div key={k.id} className="bg-white rounded-[24px] p-5 ring-1 ring-black/5 flex flex-col" data-testid={`kit-${k.id}`}>
            <p className="font-display text-xl font-bold text-honest-ink">{k.nome}</p>
            <p className="text-sm text-gray-600 mt-1">{k.resumo}</p>
            <p className="font-display text-2xl font-extrabold text-honest-ink mt-3 tabular-nums">{brl(k.total)}</p>
            <p className="text-xs text-gray-500">{k.garrafas} garrafas · {brl(k.total / k.garrafas)} cada</p>
            {k.destaque && k.total >= 100 && (
              <p className="text-xs font-semibold text-honest-green mt-2">{k.destaque}: sai por {brl(k.total - 15)}</p>
            )}
            <button
              onClick={() => onAddKit(k.linhas.map((l) => ({ product: l.product as Product, qtd: l.qtd })))}
              className="btn-primary mt-4 w-full py-3 rounded-full font-bold"
              data-testid={`btn-kit-${k.id}`}
            >
              Adicionar kit
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
