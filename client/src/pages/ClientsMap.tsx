import { useState, useMemo, useEffect, useCallback, useRef, memo } from "react";
import { useQuery, useQueryClient } from "@/lib/queryClient";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin, Users, Pencil, AlertCircle, X, RefreshCw, Copy, Check, Search, ChevronDown, ChevronRight } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import CustomerEditModal from "@/components/CustomerEditModal";
import { QuarentenaTag } from "@/components/QuarentenaTag";
import ClientActionsModal from "@/components/ClientActionsModal";
// ⚠️ Usado lá embaixo no histórico do lead. Sem este import a tela inteira cai em branco
// (ReferenceError no render), não só o modal — o build passa porque o JSX não é checado aqui.
import ActionHistoryModal from "@/components/ActionHistoryModal";
import { Alert, AlertDescription } from "@/components/ui/alert";
import BackToDashboardButton from "@/components/BackToDashboardButton";
import GeocodeAllButton from "@/components/GeocodeAllButton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import type { Customer } from "@shared/schema";
import OmieInstanceBadge from "@/components/OmieInstanceBadge";
import { sortSellerNamesByType } from "@/lib/sellerOrder";
import { MultiSelect, SEM_VENDEDOR } from "@/lib/tableTools";
import { useDelegacaoMarks, TagDelegacao } from "@/components/SobDelegacaoBadge";

// Opção do filtro para cadastro sem bairro preenchido (dá para achar e corrigir).
const SEM_BAIRRO = "Sem Bairro/Setor";

// Cores dos pins baseadas no dia da semana
const WEEKDAY_COLORS = {
  'SEG': '#22c55e', // Verde
  'Seg': '#22c55e',
  'Segunda': '#22c55e',
  'segunda': '#22c55e',
  'TER': '#3b82f6', // Azul
  'Ter': '#3b82f6',
  'Terça': '#3b82f6',
  'terça': '#3b82f6',
  'QUA': '#eab308', // Amarelo
  'Qua': '#eab308',
  'Quarta': '#eab308',
  'quarta': '#eab308',
  'QUI': '#ef4444', // Vermelho
  'Qui': '#ef4444',
  'Quinta': '#ef4444',
  'quinta': '#ef4444',
  'SEX': '#a855f7', // Roxo
  'Sex': '#a855f7',
  'Sexta': '#a855f7',
  'sexta': '#a855f7',
};

const WEEKDAY_NAMES = {
  'SEG': 'Segunda',
  'Seg': 'Segunda',
  'Segunda': 'Segunda',
  'segunda': 'Segunda',
  'TER': 'Terça',
  'Ter': 'Terça',
  'Terça': 'Terça',
  'terça': 'Terça',
  'QUA': 'Quarta',
  'Qua': 'Quarta',
  'Quarta': 'Quarta',
  'quarta': 'Quarta',
  'QUI': 'Quinta',
  'Qui': 'Quinta',
  'Quinta': 'Quinta',
  'quinta': 'Quinta',
  'SEX': 'Sexta',
  'Sex': 'Sexta',
  'Sexta': 'Sexta',
  'sexta': 'Sexta',
};

// Função para obter a cor do pin baseada no primeiro dia da semana do cliente
function getPinColor(weekdays: string): string {
  try {
    // Parse weekdays: pode ser "Seg", "Ter, Qua" ou vazio
    const days = weekdays.split(',').map(d => d.trim()).filter(Boolean);
    if (days.length > 0) {
      const firstDay = days[0];
      return WEEKDAY_COLORS[firstDay as keyof typeof WEEKDAY_COLORS] || '#6b7280'; // Cinza padrão
    }
  } catch (e) {
    console.error('Error parsing weekdays:', e);
  }
  return '#6b7280'; // Cinza padrão
}

// Função para obter o nome formatado do dia
function getWeekdayName(weekdays: string): string {
  try {
    // Parse weekdays: pode ser "Seg", "Ter, Qua" ou vazio
    const days = weekdays.split(',').map(d => d.trim()).filter(Boolean);
    if (days.length > 0) {
      const firstDay = days[0];
      return WEEKDAY_NAMES[firstDay as keyof typeof WEEKDAY_NAMES] || firstDay;
    }
  } catch (e) {
    console.error('Error parsing weekdays:', e);
  }
  return 'N/A';
}

// Situações do mapa (múltipla escolha). Cada uma vem de uma consulta própria do
// /api/customers/map-data e pode aparecer no mapa junto com as outras.
const SITUACOES: Array<{ label: string; param: string; sit: string; color: string }> = [
  // Ativos NÃO tem cor própria: seus pins são coloridos pelo DIA DA SEMANA (legenda abaixo).
  { label: 'Ativos',     param: 'ativos',     sit: 'ativo',     color: '' },
  { label: 'Inativados', param: 'inativados', sit: 'inativado', color: '#9ca3af' },
  { label: 'Perdidos',   param: 'perdidos',   sit: 'perdido',   color: '#4b5563' },
  { label: 'Leads',      param: 'leads',      sit: 'lead',      color: '#7b4b2a' },
];
const SITUACAO_OPTIONS = SITUACOES.map((x) => x.label);
const DIAS_OPTIONS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];
const PERIODICIDADE_OPTIONS = ['Semanal', 'Quinzenal', 'Mensal'];
// 🗺️ O Leaflet mede o container UMA vez; se a altura muda depois (recolher filtros/legenda,
// redimensionar a janela), ele continua desenhando no tamanho antigo e sobra faixa cinza.
// invalidateSize() a cada mudanca de altura resolve.
function AjustarTamanhoMapa({ altura }: { altura: string }) {
  const map = useMap();
  useEffect(() => {
    const t = setTimeout(() => map.invalidateSize(), 0);
    return () => clearTimeout(t);
  }, [map, altura]);
  return null;
}

// Atendimento: vem de customers.virtual_service. LEAD não tem essa marca — conta como Presencial.
const ATENDIMENTO_OPTIONS = ['Presencial', 'Virtual'];
const atendimentoDoPonto = (c: any) => (c?.virtualService === true ? 'Virtual' : 'Presencial');

// 👤 PF x PJ: o servidor manda pronto em `pessoa` ('PJ' | 'PF' | null), pela régua do documento
// (14 dígitos = PJ, 11 = PF; sem documento, o tipo do cadastro). Quem não dá para afirmar entra
// como "Sem identificação" em vez de sumir calado de um dos dois recortes.
const SEM_PESSOA = 'Sem identificação';
const PESSOA_OPTIONS = ['PJ', 'PF', SEM_PESSOA];
const pessoaDoPonto = (c: any) => (c?.pessoa === 'PJ' || c?.pessoa === 'PF' ? c.pessoa : SEM_PESSOA);

// 📅 SEMANA DO MÊS de atendimento (campo `semana_atendimento` do cadastro). 'toda' = todas as
// semanas, que é o padrão de quem nunca escolheu — por isso aparece como "Todas as semanas".
const SEMANA_LABELS: Record<string, string> = {
  toda: 'Todas as semanas',
  impar: 'Semanas ímpares',
  par: 'Semanas pares',
  '1': '1ª semana',
  '2': '2ª semana',
  '3': '3ª semana',
  '4': '4ª semana',
  ultima: 'Última semana',
};
const SEMANA_OPTIONS = ['Todas as semanas', 'Semanas ímpares', 'Semanas pares', '1ª semana', '2ª semana', '3ª semana', '4ª semana', 'Última semana'];
const semanaDoPonto = (c: any) => SEMANA_LABELS[String(c?.semanaAtendimento || 'toda')] || 'Todas as semanas';

// 📅 FILTRO POR PERÍODO (de/até). Não cabe num MultiSelect: as datas são contínuas, não uma
// lista de opções. Mesmo visual dos outros filtros — botão que resume o que está valendo e um
// popover com os dois campos —, para a barra continuar lendo como uma coisa só.
type Periodo = { de: string; ate: string };
const PERIODO_VAZIO: Periodo = { de: '', ate: '' };
const periodoAtivo = (p: Periodo) => !!(p.de || p.ate);
function resumoPeriodo(p: Periodo): string {
  if (p.de && p.ate) return `${dataBR(p.de)} a ${dataBR(p.ate)}`;
  if (p.de) return `a partir de ${dataBR(p.de)}`;
  if (p.ate) return `até ${dataBR(p.ate)}`;
  return 'Todos';
}
// Compara só a parte AAAA-MM-DD: a data vem do banco como '2026-09-21 00:00:00' e comparar
// como texto nesse recorte é exato, sem o fuso do navegador puxar um dia para trás.
function dentroDoPeriodo(valor: any, p: Periodo): boolean {
  if (!periodoAtivo(p)) return true;
  const d = dataISO(valor);
  if (!d) return false; // sem data não entra num filtro de data — senão o período não filtra nada
  if (p.de && d < p.de) return false;
  if (p.ate && d > p.ate) return false;
  return true;
}
function FiltroPeriodo(props: { label: string; valor: Periodo; onChange: (p: Periodo) => void; testId: string }) {
  const { label, valor, onChange, testId } = props;
  const [aberto, setAberto] = useState(false);
  return (
    <div className="relative inline-block text-left align-middle" data-testid={testId}>
      <button
        type="button"
        className="px-3 py-2 border rounded-md text-sm bg-white dark:bg-gray-800 dark:border-gray-700 min-w-[170px] text-left"
        onClick={() => setAberto(!aberto)}
      >
        {label}: {resumoPeriodo(valor)}
      </button>
      {periodoAtivo(valor) && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onChange(PERIODO_VAZIO); }}
          className="ml-1 text-gray-400 hover:text-red-500 align-middle text-base leading-none"
          title="Limpar filtro"
          aria-label="Limpar filtro"
        >
          ×
        </button>
      )}
      {aberto && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setAberto(false)} />
          <div className="absolute z-50 mt-1 w-56 rounded-md border bg-white dark:bg-gray-800 dark:border-gray-700 shadow-lg p-2 space-y-2">
            <label className="block text-xs text-gray-600 dark:text-gray-300">
              De
              <input
                type="date"
                value={valor.de}
                onChange={(e) => onChange({ ...valor, de: e.target.value })}
                className="mt-0.5 w-full border rounded px-1 py-1 text-sm bg-white dark:bg-gray-800"
              />
            </label>
            <label className="block text-xs text-gray-600 dark:text-gray-300">
              Até
              <input
                type="date"
                value={valor.ate}
                onChange={(e) => onChange({ ...valor, ate: e.target.value })}
                className="mt-0.5 w-full border rounded px-1 py-1 text-sm bg-white dark:bg-gray-800"
              />
            </label>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              Deixe um dos dois em branco para filtrar só por um lado. Cliente sem essa data não entra no resultado.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

// Cor do pin por situação: inativado = cinza, perdido = cinza escuro, lead = marrom; ativo = cor do dia.
const SITUACAO_COLORS: Record<string, string> = { inativado: '#9ca3af', perdido: '#4b5563', lead: '#7b4b2a' };
function pinColorFor(c: any): string {
  const s = c?.situacao;
  if (s && SITUACAO_COLORS[s]) return SITUACAO_COLORS[s];
  return getPinColor(c?.weekdays || '');
}

// 📅 Dia de rota do LEAD = dia da semana do PRÓXIMO CONTATO (next_contact_date). Trocar o dia
// grava a PRÓXIMA data com aquele dia da semana (hoje conta, se hoje já for o dia escolhido).
const INDICE_DO_DIA: Record<string, number> = { Domingo: 0, Segunda: 1, 'Terça': 2, Quarta: 3, Quinta: 4, Sexta: 5, 'Sábado': 6 };
function proximaDataDoDia(diaLabel: string): string {
  const alvo = INDICE_DO_DIA[diaLabel];
  // Data de calendário em São Paulo — o servidor ancora 'YYYY-MM-DD' ao meio-dia UTC.
  const agoraSP = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const d = new Date(agoraSP.getFullYear(), agoraSP.getMonth(), agoraSP.getDate());
  d.setDate(d.getDate() + ((alvo - d.getDay() + 7) % 7));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 🔌 "Failed to fetch" = a requisição não chegou ao servidor (queda de rede ou o app reiniciando
// depois de um deploy). Nesses casos NADA foi gravado, então repetir uma vez é seguro — e resolve
// o susto de ver um erro no card por causa de um restart de 20 segundos.
function ehQuedaDeRede(e: any): boolean {
  return /failed to fetch|networkerror|load failed/i.test(String(e?.message || e || ''));
}
async function comRetryDeRede<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (!ehQuedaDeRede(e)) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    return await fn();
  }
}
const AVISO_QUEDA = 'A conexão com o servidor caiu no meio da alteração (o app pode estar reiniciando). Nada foi alterado — tente de novo em alguns segundos.';

// 🔁 DIA DE ROTA ⇄ DATA DA PRÓXIMA VISITA andam juntos: o rótulo do card ('Quinta') e o
// código gravado no cadastro ('Qui'), e o caminho inverso — de uma data para o dia dela.
const CODIGO_DO_DIA: Record<string, string> = { Domingo: 'Dom', Segunda: 'Seg', 'Terça': 'Ter', Quarta: 'Qua', Quinta: 'Qui', Sexta: 'Sex', 'Sábado': 'Sab' };
const LABEL_POR_INDICE = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
// 'AAAA-MM-DD' -> 'Quinta'. Lido como data de calendário (UTC), sem o fuso do navegador puxar um dia.
function diaDaDataISO(iso: string): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return LABEL_POR_INDICE[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] || '';
}

// "2026-09-14 12:00:00" (ou ISO) -> "14/09/2026", sem depender de fuso.
function dataBR(v: any): string {
  const m = String(v || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

// "2026-09-14 12:00:00" -> "2026-09-14" (o <input type="date"> exige esse formato).
function dataISO(v: any): string {
  const m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

// ℹ️ O que essa data faz no sistema (o "i" ao lado do rótulo mostra este texto).
const AJUDA_DATA_LEAD =
  'Esta data funciona como a DATA DE INÍCIO DE FORNECIMENTO do lead: é nela, e só nela, que o ' +
  'lead entra na Rota do Dia do vendedor — não aparece antes nem depois (lead atrasado sai da rota). ' +
  'Para entrar, o lead precisa ter coordenada, estar com status agendado e estar alocado em "Rota do dia": ' +
  'lead em "Prospecção" só aparece na rota de prospecção.';

// ⚡ Um divIcon POR COR, criado uma vez e reaproveitado. Antes cada render criava 1000+ ícones
// novos e o Leaflet trocava o DOM de todos os pins — era o que travava a tela ao digitar na busca.
const ICONES_POR_COR = new Map<string, any>();
function iconeDaCor(color: string, virtual?: boolean) {
  const chave = `${color}|${virtual ? 'v' : ''}`;
  let ic = ICONES_POR_COR.get(chave);
  if (!ic) { ic = createCustomIcon(color, !!virtual); ICONES_POR_COR.set(chave, ic); }
  return ic;
}

// Criar ícone customizado do Leaflet.
// virtual = ATENDIMENTO VIRTUAL: ganha uma aura vermelha em volta do pin (a cor do pin continua
// sendo a do dia/situação — a aura é um anel por fora, não substitui nada).
function createCustomIcon(color: string, virtual = false) {
  const aura = virtual ? '0 0 0 4px rgba(239,68,68,0.9), 0 0 10px 4px rgba(239,68,68,0.45), ' : '';
  return L.divIcon({
    className: 'custom-marker',
    html: `
      <div style="
        background-color: ${color};
        width: 32px;
        height: 32px;
        border-radius: 50% 50% 50% 0;
        transform: rotate(-45deg);
        border: 3px solid white;
        box-shadow: ${aura}0 2px 8px rgba(0,0,0,0.3);
      ">
        <div style="
          width: 10px;
          height: 10px;
          background-color: white;
          border-radius: 50%;
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
        "></div>
      </div>
    `,
    iconSize: [32, 32],
    iconAnchor: [16, 32],
    popupAnchor: [0, -32],
  });
}


// ⚡ Um ponto do mapa. memo() para que mudanças de estado da tela (copiar um nome, abrir um
// filtro, o botão Atualizar) não reconstruam os 1000+ marcadores — só o que realmente mudou.
type PropsPonto = {
  customer: any;
  podeEditar: boolean;
  /** Dia de rota, periodicidade, telefone e tipo do CLIENTE: liberados para todos os usuários (02/12/2026). */
  podeEditarVisita: boolean;
  copiado: boolean;
  salvandoDia: boolean;
  salvandoVendedor: boolean;
  vendedores: { id: string; nome: string }[];
  aoCopiar: (id: string, nome: string) => void;
  aoEditar: (c: any) => void;
  aoMudarDia: (leadId: string, diaLabel: string) => void;
  aoMudarData: (leadId: string, dataISO: string) => void;
  aoMudarVendedor: (c: any, vendedorId: string) => void;
  /** Salva um patch no cadastro do CLIENTE (dia de rota, telefone, periodicidade, tipo). */
  aoSalvarCliente: (c: any, patch: Record<string, any>) => void;
  /** Remarca a próxima visita do cliente (move na agenda e regenera a Rota do Dia). */
  aoMudarProximaVisita: (c: any, dataISO: string) => void;
  /** Troca o dia de rota do CLIENTE e leva a próxima visita junto. */
  aoMudarDiaDeRota: (c: any, diaLabel: string) => void;
  /** Abre a caixa "Ações do Cliente" ao clicar no nome (clientes com cadastro). */
  aoAbrirAcoes: (c: any) => void;
  /** Abre o Histórico de Ações do LEAD ao clicar no nome de um lead. */
  aoAbrirHistoricoLead: (c: any) => void;
};
const PontoDoMapa = memo(function PontoDoMapa({ customer, podeEditar, podeEditarVisita, copiado, salvandoDia, salvandoVendedor, vendedores, aoCopiar, aoEditar, aoMudarDia, aoMudarData, aoMudarVendedor, aoSalvarCliente, aoMudarProximaVisita, aoMudarDiaDeRota, aoAbrirAcoes, aoAbrirHistoricoLead }: PropsPonto) {
  const delegMarks = useDelegacaoMarks();
  // Telefone é campo de texto: só grava ao sair do campo (ou Enter), não a cada tecla.
  const [tel, setTel] = useState<string>(customer.phone || '');
  useEffect(() => { setTel(customer.phone || ''); }, [customer.phone]);
  const lat = Number(customer.latitude);
  const lng = Number(customer.longitude);
  const color = pinColorFor(customer);
  const dayName = getWeekdayName(customer.weekdays);
  const ehLead = customer.situacao === 'lead';
  // 📦 Local de entrega: pin que herda o cliente dono, mas NÃO é cadastro — nada nele se edita.
  const ehPonto = (customer as any).ehPontoEntrega === true;
  // Nome e vendedor sao os dois dados que identificam o ponto — nunca podem sair vazios
  // da caixa de descricao (lead sem vendedor aparece como "Sem vendedor", nao some).
  const nomePonto = customer.fantasyName || customer.name || (ehLead ? 'Lead sem nome' : 'Cliente sem nome');
  const vendedorPonto = customer.sellerName || 'Sem vendedor';
  return (
    <Marker position={[lat, lng]} icon={iconeDaCor(color, customer.virtualService === true)}>
      <Popup>
        <div className="space-y-3 min-w-[220px]">
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-base">
              {!ehLead && <TagDelegacao customerId={customer?.id ? String(customer.id) : null} marks={delegMarks} />}
              {!ehLead && !ehPonto && customer?.id ? (
                <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => aoAbrirAcoes(customer)} data-testid={`btn-acoes-${customer.id}`}>{nomePonto}</button>
              ) : ehLead && !ehPonto && customer?.id ? (
                <button type="button" className="text-left hover:underline decoration-dotted" onClick={() => aoAbrirHistoricoLead(customer)} data-testid={`btn-hist-lead-${customer.id}`}>{nomePonto}</button>
              ) : nomePonto}
              {!ehLead && customer?.id && <QuarentenaTag customerId={String(customer.id)} />}
            </h3>
            <button
              type="button"
              onClick={() => aoCopiar(String(customer.id), nomePonto)}
              title="Copiar nome do cliente"
              aria-label="Copiar nome do cliente"
              className="shrink-0 p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700"
              data-testid={`button-copy-name-${customer.id}`}
            >
              {copiado ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4 text-gray-500" />}
            </button>
            {ehLead ? (
              <Badge style={{ backgroundColor: '#7b4b2a' }} className="text-white">Lead</Badge>
            ) : (
              <OmieInstanceBadge instanceId={customer.omieInstanceId} />
            )}
          </div>
          <div className="space-y-1 text-sm">
            <p className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {customer.address}
            </p>
            {/* Rede de clientes: explica por que este pin apareceu numa busca pelo nome da rede. */}
            {(customer as any).redeNome && (
              <p className="font-medium">🏢 Rede: {(customer as any).redeNome}</p>
            )}
            {/* Local de entrega: diz de quem ele é e avisa que o cadastro se edita no cliente dono. */}
            {ehPonto && (
              <>
                <p className="font-medium text-amber-700 dark:text-amber-400">
                  📦 Local de entrega de {(customer as any).pontoDe || 'cliente'}
                </p>
                {(customer as any).pontoContato && (
                  <p>🧑 Contato no local: {(customer as any).pontoContato}</p>
                )}
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Endereço de entrega, não é um cadastro: dia de rota, vendedor e periodicidade são os do cliente dono e se alteram no pin dele.
                </p>
              </>
            )}
            {ehPonto ? (
              // Só o dia: vendedor, periodicidade e última entrega já saem nos blocos de leitura
              // logo abaixo — repetir aqui duplicava as três linhas no card do local.
              <p className="font-medium">📅 Dia de rota: <span style={{ color }}>{dayName}</span></p>
            ) : ehLead && podeEditar ? (
              <>
                <p className="font-medium flex items-center gap-2 flex-wrap">
                  📅 Dia de rota:
                  <select
                    value={DIAS_OPTIONS.includes(dayName) ? dayName : ''}
                    disabled={salvandoDia}
                    onChange={(e) => e.target.value && aoMudarDia(String(customer.id), e.target.value)}
                    className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                    data-testid={`select-lead-day-${customer.id}`}
                  >
                    <option value="">{salvandoDia ? 'salvando...' : 'Sem dia'}</option>
                    {DIAS_OPTIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  {/* A data é editável direto: o seletor de dia é só o atalho para a próxima ocorrência. */}
                  <input
                    type="date"
                    value={dataISO(customer.nextContactDate)}
                    disabled={salvandoDia}
                    onChange={(e) => e.target.value && aoMudarData(String(customer.id), e.target.value)}
                    className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                    data-testid={`input-lead-date-${customer.id}`}
                  />
                  <span
                    title={AJUDA_DATA_LEAD}
                    aria-label={AJUDA_DATA_LEAD}
                    className="inline-flex items-center justify-center w-4 h-4 rounded-full border text-[10px] leading-none cursor-help text-gray-600 dark:text-gray-300"
                    data-testid={`help-lead-date-${customer.id}`}
                  >i</span>
                </p>
                {String(customer.routeType || 'dia') === 'prospeccao' && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    ⚠️ Lead alocado em <strong>Prospecção</strong>: não entra na Rota do Dia nesta data.
                  </p>
                )}
              </>
            ) : !ehLead && (podeEditar || podeEditarVisita) ? (
              <p className="font-medium flex items-center gap-2">
                📅 Dia de rota:
                <select
                  value={DIAS_OPTIONS.includes(dayName) ? dayName : ''}
                  disabled={salvandoVendedor}
                  onChange={(e) => e.target.value && aoMudarDiaDeRota(customer, e.target.value)}
                  className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                  data-testid={`select-customer-day-${customer.id}`}
                >
                  <option value="">Sem dia</option>
                  {DIAS_OPTIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </p>
            ) : (
              <p className="font-medium">
                📅 {ehLead ? 'Próximo contato' : 'Dia de Visita'}: <span style={{ color }}>{dayName}</span>
              </p>
            )}
            {!ehLead && !ehPonto && (podeEditar ? (
              <p className="font-medium flex items-center gap-2">
                📆 Próxima visita:
                <input
                  type="date"
                  value={dataISO(customer.nextVisitDate)}
                  disabled={salvandoVendedor}
                  onChange={(e) => e.target.value && aoMudarProximaVisita(customer, e.target.value)}
                  className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                  data-testid={`input-next-visit-${customer.id}`}
                />
                <span
                  title="Dia de rota e data da próxima visita andam juntos: mudar a data troca o dia de rota para o dia da semana dela, e mudar o dia joga a visita para a próxima data com aquele dia. Nos dois casos a visita muda de lugar na agenda do vendedor e a Rota do Dia das duas datas (a que perdeu e a que ganhou a visita) é regenerada."
                  className="inline-flex items-center justify-center w-4 h-4 rounded-full border text-[10px] leading-none cursor-help text-gray-600 dark:text-gray-300"
                >i</span>
              </p>
            ) : (
              <p className="font-medium">
                📆 Próxima visita: {dataBR(customer.nextVisitDate) || 'sem visita agendada'}
              </p>
            ))}
            {!ehLead && !ehPonto && (podeEditar || podeEditarVisita) ? (
              <p className="flex items-center gap-2">
                📞
                <input
                  type="text"
                  value={tel}
                  disabled={salvandoVendedor}
                  onChange={(e) => setTel(e.target.value)}
                  onBlur={() => { if (tel.trim() !== String(customer.phone || '').trim()) aoSalvarCliente(customer, { phone: tel.trim() }); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  placeholder="Telefone"
                  className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800 w-[140px]"
                  data-testid={`input-customer-phone-${customer.id}`}
                />
              </p>
            ) : (
              !!customer.phone && <p>📞 {customer.phone}</p>
            )}
            {podeEditar && !ehPonto && vendedores.length > 0 ? (
              <p className="font-medium flex items-center gap-2">
                👤 Vendedor:
                <select
                  value={String(customer.sellerId || '')}
                  disabled={salvandoVendedor}
                  onChange={(e) => aoMudarVendedor(customer, e.target.value)}
                  className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800 max-w-[150px]"
                  data-testid={`select-seller-${customer.id}`}
                >
                  <option value="">{salvandoVendedor ? 'salvando...' : 'Sem vendedor'}</option>
                  {vendedores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
                </select>
              </p>
            ) : (
              <p className="font-medium">👤 Vendedor: {vendedorPonto}</p>
            )}
            {!ehLead && !ehPonto && (podeEditar || podeEditarVisita) ? (
              <>
                <p className="font-medium flex items-center gap-2">
                  🔁 Periodicidade:
                  <select
                    value={String(customer.visitPeriodicity || '').toLowerCase()}
                    disabled={salvandoVendedor}
                    onChange={(e) => e.target.value && aoSalvarCliente(customer, { visitPeriodicity: e.target.value })}
                    className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                    data-testid={`select-customer-periodicity-${customer.id}`}
                  >
                    <option value="">Sem periodicidade</option>
                    {PERIODICIDADE_OPTIONS.map((pp) => <option key={pp} value={pp.toLowerCase()}>{pp}</option>)}
                  </select>
                </p>
                <p className="font-medium">
                  🚚 Última entrega: {dataBR(customer.lastDeliveryDate) || 'sem entrega registrada'}
                </p>
                <p className="font-medium flex items-center gap-2">
                  🖥️ Tipo:
                  <select
                    value={customer.virtualService === true ? 'Virtual' : 'Presencial'}
                    disabled={salvandoVendedor}
                    onChange={(e) => aoSalvarCliente(customer, { virtualService: e.target.value === 'Virtual' })}
                    className="border rounded px-1 py-0.5 text-sm bg-white dark:bg-gray-800"
                    data-testid={`select-customer-type-${customer.id}`}
                  >
                    {ATENDIMENTO_OPTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
                  </select>
                </p>
              </>
            ) : (
              <>
                {customer.visitPeriodicity && (
                  <p className="font-medium">
                    🔁 Periodicidade: {String(customer.visitPeriodicity).charAt(0).toUpperCase() + String(customer.visitPeriodicity).slice(1)}
                  </p>
                )}
                {!ehLead && (
                  <p className="font-medium">
                    🚚 Última entrega: {dataBR(customer.lastDeliveryDate) || 'sem entrega registrada'}
                  </p>
                )}
              </>
            )}
          </div>
          {/* Lead nao e cliente: o modal de edicao de cliente nao serve para ele. */}
          {podeEditar && !ehLead && !ehPonto && (
            <Button
              size="sm"
              className="w-full"
              onClick={() => aoEditar(customer)}
              data-testid={`button-edit-customer-${customer.id}`}
            >
              <Pencil className="h-3 w-3 mr-2" />
              Editar Cliente
            </Button>
          )}
        </div>
      </Popup>
    </Marker>
  );
});

export default function ClientsMap() {
  const { user } = useAuth();
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  // Filtros de múltipla escolha (vazio = todos, padrão do MultiSelect do sistema).
  const [dias, setDias] = useState<string[]>([]);
  const [sellers, setSellers] = useState<string[]>([]);
  const [situacoes, setSituacoes] = useState<string[]>(["Ativos"]);
  const [periodicidades, setPeriodicidades] = useState<string[]>([]);
  const [bairros, setBairros] = useState<string[]>([]);
  const [atendimentos, setAtendimentos] = useState<string[]>([]);
  const [semanas, setSemanas] = useState<string[]>([]);
  const [pessoas, setPessoas] = useState<string[]>([]);
  // 📅 Períodos (de/até): entrega do último pedido e próxima visita agendada.
  const [periodoEntrega, setPeriodoEntrega] = useState<Periodo>(PERIODO_VAZIO);
  const [periodoVisita, setPeriodoVisita] = useState<Periodo>(PERIODO_VAZIO);
  // ⚡ A busca só entra no filtro depois de 300ms parado. Sem isso cada TECLA re-renderizava os
  // 1000+ pins do mapa e a aba congelava por dezenas de segundos.
  const [buscaAplicada, setBuscaAplicada] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setBuscaAplicada(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const isVendedor = user?.role === 'vendedor';
  const isTelemarketing = user?.role === 'telemarketing';
  const canAccess = user && ['admin', 'coordinator', 'administrative', 'vendedor', 'telemarketing'].includes(user.role);
  // 🔒 ALTERAR pelo mapa é só do ADMIN (12/set/2026, decisão do Flavio): coordenação,
  // administrativo, vendedor e telemarketing apenas VISUALIZAM. Vale para tudo no card:
  // editar cliente, dia de rota, data do lead, telefone, vendedor, periodicidade e tipo.
  const canEditCustomer = user?.role === 'admin';
  // 🔓 EXCEÇÃO (02/12/2026, Flavio): no card do cliente, DIA DE ROTA, PERIODICIDADE, TELEFONE
  // e TIPO (virtual/presencial) podem ser alterados por TODOS os usuários que acessam o mapa.
  // Seguem só do admin: VENDEDOR e DATA DA PRÓXIMA VISITA (e o botão Editar Cliente, cujo
  // formulário também troca o vendedor). Lead continua só do admin.
  const canEditVisita = !!user;

  // Uma consulta por situação: só busca a situação marcada (vazio = todas).
  const situacaoOn = (label: string) => situacoes.length === 0 || situacoes.includes(label);
  const qAtivos = useQuery<Customer[]>({
    queryKey: ['/api/customers/map-data', 'ativos'],
    queryFn: () => apiRequest('GET', '/api/customers/map-data?situacao=ativos'),
    enabled: !!canAccess && situacaoOn('Ativos'),
    refetchInterval: 300000,
  });
  const qInativados = useQuery<Customer[]>({
    queryKey: ['/api/customers/map-data', 'inativados'],
    queryFn: () => apiRequest('GET', '/api/customers/map-data?situacao=inativados'),
    enabled: !!canAccess && situacaoOn('Inativados'),
    refetchInterval: 300000,
  });
  const qPerdidos = useQuery<Customer[]>({
    queryKey: ['/api/customers/map-data', 'perdidos'],
    queryFn: () => apiRequest('GET', '/api/customers/map-data?situacao=perdidos'),
    enabled: !!canAccess && situacaoOn('Perdidos'),
    refetchInterval: 300000,
  });
  const qLeads = useQuery<Customer[]>({
    queryKey: ['/api/customers/map-data', 'leads'],
    queryFn: () => apiRequest('GET', '/api/customers/map-data?situacao=leads'),
    enabled: !!canAccess && situacaoOn('Leads'),
    refetchInterval: 300000,
  });
  const queryPorSituacao: Record<string, any> = {
    Ativos: qAtivos, Inativados: qInativados, Perdidos: qPerdidos, Leads: qLeads,
  };
  const isLoading = SITUACAO_OPTIONS.some((l) => situacaoOn(l) && queryPorSituacao[l].isLoading);
  // 🔄 ATUALIZAR: refaz as consultas das situacoes visiveis. As opcoes dos filtros saem desses
  // mesmos dados, entao recarregar os pontos ja recarrega os filtros.
  // Refetch direto (nao invalidate) para o botao so voltar ao normal quando o dado ja chegou.
  const [atualizando, setAtualizando] = useState(false);
  // 📖 LEGENDA RECOLHÍVEL: ela faz parte do bloco congelado, então cada linha dela é mapa a
  // menos na tela. Recolher devolve ~200px de mapa. A escolha fica no localStorage — quem
  // recolheu não quer recolher de novo a cada visita (em aba anônima o acesso falha: try/catch).
  const [legendaAberta, setLegendaAberta] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem('mapa:legenda');
      if (v === 'fechada') return false;
      if (v === 'aberta') return true;
      // Sem preferencia salva: no celular comeca RECOLHIDA — o mapa tem prioridade na tela.
      return typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
    } catch { return true; }
  });
  const alternarLegenda = useCallback(() => {
    setLegendaAberta((v) => {
      const nova = !v;
      try { localStorage.setItem('mapa:legenda', nova ? 'aberta' : 'fechada'); } catch { /* sem localStorage, só nao lembra */ }
      return nova;
    });
  }, []);
  // 🔎 FILTROS RECOLHÍVEIS: mesma ideia da legenda. Quem já escolheu o recorte quer o MAPA,
  // não a barra de filtros — recolher devolve a barra inteira de volta para o mapa.
  const [filtrosAbertos, setFiltrosAbertos] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem('mapa:filtros');
      if (v === 'fechada') return false;
      if (v === 'aberta') return true;
      // Sem preferencia salva: no celular comeca RECOLHIDO — o mapa tem prioridade na tela.
      return typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
    } catch { return true; }
  });
  const alternarFiltros = useCallback(() => {
    setFiltrosAbertos((v) => {
      const nova = !v;
      try { localStorage.setItem('mapa:filtros', nova ? 'aberta' : 'fechada'); } catch { /* sem localStorage, só nao lembra */ }
      return nova;
    });
  }, []);
  // 🗺️ O MAPA TEM PRIORIDADE: em vez de uma altura fixa (que sobrava da tela e obrigava a rolar
  // POR BAIXO do bloco congelado — era isso que dava a sensação de filtro em cima do mapa), o
  // mapa recebe exatamente o que sobra da janela depois do cabeçalho do app e do bloco de
  // filtros. Medimos o bloco de verdade com ResizeObserver, porque a altura dele muda ao
  // recolher a legenda/filtros, ao quebrar linha dos filtros e ao redimensionar a janela.
  const blocoRef = useRef<HTMLDivElement | null>(null);
  const [alturaBloco, setAlturaBloco] = useState(0);
  useEffect(() => {
    const el = blocoRef.current;
    if (!el) return;
    const medir = () => setAlturaBloco(el.getBoundingClientRect().height);
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    window.addEventListener('resize', medir);
    return () => { ro.disconnect(); window.removeEventListener('resize', medir); };
  }, []);
  // 56px = cabeçalho do app; 32px = respiros do Layout e do Card do mapa. Piso de 360px para
  // o mapa nunca virar uma faixa inútil em tela pequena.
  const alturaMapa = `max(360px, calc(100vh - ${Math.round(alturaBloco) + 88}px))`;
  // 📋 Copiar o nome do cliente direto do card do pin (para colar no WhatsApp, no Omie etc.).
  // navigator.clipboard exige HTTPS/permissao; o textarea + execCommand cobre o resto.
  const [copiadoId, setCopiadoId] = useState<string | null>(null);
  const copiarNome = useCallback(async (id: string, nome: string) => {
    try {
      await navigator.clipboard.writeText(nome);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = nome;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* noop */ }
      ta.remove();
    }
    setCopiadoId(id);
    setTimeout(() => setCopiadoId((atual) => (atual === id ? null : atual)), 1500);
  }, []);
  const atualizarTudo = async () => {
    setAtualizando(true);
    try {
      await Promise.all([
        ...SITUACAO_OPTIONS.filter((l) => situacaoOn(l)).map((l) => queryPorSituacao[l].refetch()),
      ]);
    } finally {
      setAtualizando(false);
    }
  };
  // Junta as situações selecionadas num conjunto só de pontos.
  // ⚠️ UM CADASTRO PODE VIR EM DUAS SITUAÇÕES: "perdido" é um cliente ATIVO em churn, então os
  // 128 perdidos são os MESMOS ids que estão em ativos. Sem deduplicar, marcar Ativos+Perdidos
  // punha o mesmo cliente duas vezes na lista (key repetida no React) e o Leaflet deixava
  // marcadores ÓRFÃOS no mapa — pin colorido continuando na tela com outro filtro marcado.
  // Regra: a situação MAIS ESPECÍFICA ganha (lead > perdido > inativado > ativo).
  const customers: Customer[] = useMemo(() => {
    const PRIORIDADE: Record<string, number> = { lead: 4, perdido: 3, inativado: 2, ativo: 1 };
    const porId = new Map<string, any>();
    for (const l of SITUACAO_OPTIONS) {
      if (!situacaoOn(l) || !Array.isArray(queryPorSituacao[l].data)) continue;
      for (const c of queryPorSituacao[l].data as any[]) {
        const chave = String(c.id);
        const atual = porId.get(chave);
        if (!atual || (PRIORIDADE[c.situacao] || 0) > (PRIORIDADE[atual.situacao] || 0)) porId.set(chave, c);
      }
    }
    return Array.from(porId.values()) as Customer[];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qAtivos.data, qInativados.data, qPerdidos.data, qLeads.data, situacoes]);

  const { data: usersForType } = useQuery<any[]>({
    queryKey: ['/api/users'],
    queryFn: () => apiRequest('GET', '/api/users'),
    enabled: !!canAccess,
  });

  // 🔎 SUGESTÕES DA BUSCA (mesmo padrão da Evolução do faturamento, em Gestão de Carteiras):
  // as REDES primeiro, prefixadas "Rede: ", depois os nomes dos pontos. Sai do conjunto INTEIRO,
  // não do filtrado — senão a lista encolheria a cada tecla e a sugestão sumiria enquanto digita.
  const sugestoesBusca = useMemo(() => {
    const arr: any[] = Array.isArray(customers) ? customers : [];
    const ordena = (a: string, b: string) => a.localeCompare(b, 'pt-BR');
    const redes = Array.from(new Set(arr.map((c) => c?.redeNome).filter(Boolean) as string[])).sort(ordena);
    const nomes = Array.from(new Set(arr.map((c) => c?.fantasyName || c?.name).filter(Boolean) as string[])).sort(ordena);
    // Teto no número de nomes: o <datalist> é nativo, mas milhares de <option> pesam na abertura.
    return [...redes.map((r) => `Rede: ${r}`), ...nomes.slice(0, 1500)];
  }, [customers]);

  // ⚡ TODO o pipeline de filtro/faceta num useMemo só: sem isso ele rodava (e reconstruía os
  // 1000+ marcadores) a cada mudança de estado da tela — inclusive ao copiar um nome.
  const {
    activeCustomersWithCoords, opcoesVendedor, opcoesBairro, opcoesDia, opcoesPeriodicidade, opcoesAtendimento, opcoesSemana, opcoesPessoa, customersByDay,
  } = useMemo(() => {
    // Clientes com coordenadas válidas (o backend já devolve o conjunto certo por situação).
    let baseDoMapa = customers.filter(
      (customer) =>
        customer.latitude &&
        customer.longitude &&
        Number(customer.latitude) !== 0 &&
        Number(customer.longitude) !== 0
    );

    // Vendedores veem apenas seus próprios clientes
    if (isVendedor && user) {
      baseDoMapa = baseDoMapa.filter((c) => c.sellerId === user.id);
    }

    // Busca por nome, telefone ou REDE DE CLIENTES: digitar o nome da rede traz todos os
    // integrantes dela de uma vez (filiais do mesmo dono, sócios em comum, CNPJs de mesma raiz).
    if (buscaAplicada.trim()) {
      const bruto = buscaAplicada.trim();
      // Escolher "Rede: X" na lista de sugestões filtra SÓ por rede — sem isso o texto com o
      // prefixo não casaria com nome nenhum e a tela ficaria vazia.
      const mRede = bruto.match(/^rede:\s*(.+)$/i);
      if (mRede) {
        const nomeRede = mRede[1].toLowerCase();
        baseDoMapa = baseDoMapa.filter((c) => String((c as any).redeNome || '').toLowerCase().includes(nomeRede));
      } else {
      const alvo = bruto.toLowerCase();
      const soDigitos = bruto.replace(/\D/g, '');
      baseDoMapa = baseDoMapa.filter(
        (c) =>
          (c.fantasyName || c.name || '').toLowerCase().includes(alvo) ||
          String((c as any).redeNome || '').toLowerCase().includes(alvo) ||
          String((c as any).pontoDe || '').toLowerCase().includes(alvo) ||
          (soDigitos.length > 0 && (c.phone || '').includes(soDigitos))
      );
      }
    }

    const passaVendedor = (c: any) => sellers.length === 0 || sellers.includes(c?.sellerName || SEM_VENDEDOR);
    const passaBairro = (c: any) => bairros.length === 0 || bairros.includes(c?.bairroPadrao || SEM_BAIRRO);
    const passaDia = (c: any) => dias.length === 0 || dias.includes(getWeekdayName(c.weekdays));
    const alvoPeriodicidade = periodicidades.map((x) => x.toLowerCase());
    const passaPeriodicidade = (c: any) =>
      periodicidades.length === 0 || alvoPeriodicidade.includes(String(c?.visitPeriodicity || '').toLowerCase());
    const passaAtendimento = (c: any) => atendimentos.length === 0 || atendimentos.includes(atendimentoDoPonto(c));
    const passaSemana = (c: any) => semanas.length === 0 || semanas.includes(semanaDoPonto(c));
    const passaPessoa = (c: any) => pessoas.length === 0 || pessoas.includes(pessoaDoPonto(c));
    const passaEntrega = (c: any) => dentroDoPeriodo((c as any)?.lastDeliveryDate, periodoEntrega);
    const passaVisita = (c: any) => dentroDoPeriodo((c as any)?.nextVisitDate, periodoVisita);

    // 🔎 FILTROS DINÂMICOS (facetados): as opções de cada filtro saem dos pontos que estão NA TELA,
    // já com os OUTROS filtros aplicados — nunca de uma lista fixa de cadastro. Assim vendedor que
    // não tem nenhum cliente na situação marcada simplesmente não aparece na lista.
    // O próprio filtro fica de fora do seu cálculo, senão marcar um valor apagaria os demais.
    const paraOpcoes = (exceto: 'vendedor' | 'bairro' | 'dia' | 'periodicidade' | 'atendimento' | 'semana' | 'pessoa') =>
      baseDoMapa.filter(
        (c) =>
          (exceto === 'vendedor' || passaVendedor(c)) &&
          (exceto === 'bairro' || passaBairro(c)) &&
          (exceto === 'dia' || passaDia(c)) &&
          (exceto === 'periodicidade' || passaPeriodicidade(c)) &&
          (exceto === 'atendimento' || passaAtendimento(c)) &&
          (exceto === 'semana' || passaSemana(c)) &&
          (exceto === 'pessoa' || passaPessoa(c)) &&
          passaEntrega(c) && passaVisita(c)
      );

    // Tipo do vendedor (CLT, PJ, Telemarketing, Canal) só para ORDENAR a lista.
    const sellerTypeByName: Record<string, string> = {};
    for (const u of (Array.isArray(usersForType) ? usersForType : [])) {
      const n = `${u.firstName || ''} ${u.lastName || ''}`.trim();
      if (n && !(n in sellerTypeByName)) sellerTypeByName[n] = u.sellerType || (u.role === 'telemarketing' ? 'telemarketing' : '');
    }

    const pontosParaVendedor = paraOpcoes('vendedor');
    const opcoesVendedor = [
      ...sortSellerNamesByType(
        Array.from(new Set(pontosParaVendedor.map((c) => (c as any).sellerName).filter(Boolean))) as string[],
        sellerTypeByName,
      ),
      ...(pontosParaVendedor.some((c) => !(c as any).sellerName) ? [SEM_VENDEDOR] : []),
    ];

    const pontosParaBairro = paraOpcoes('bairro');
    const opcoesBairro = [
      ...(Array.from(new Set(pontosParaBairro.map((c) => (c as any).bairroPadrao).filter(Boolean))) as string[])
        .sort((a, b) => a.localeCompare(b, 'pt-BR')),
      ...(pontosParaBairro.some((c) => !(c as any).bairroPadrao) ? [SEM_BAIRRO] : []),
    ];

    const pontosParaDia = paraOpcoes('dia');
    const opcoesDia = DIAS_OPTIONS.filter((d) => pontosParaDia.some((c) => getWeekdayName(c.weekdays) === d));

    const pontosParaPeriodicidade = paraOpcoes('periodicidade');
    const opcoesPeriodicidade = PERIODICIDADE_OPTIONS.filter((pp) =>
      pontosParaPeriodicidade.some((c) => String((c as any).visitPeriodicity || '').toLowerCase() === pp.toLowerCase())
    );

    const pontosParaAtendimento = paraOpcoes('atendimento');
    const opcoesAtendimento = ATENDIMENTO_OPTIONS.filter((a) =>
      pontosParaAtendimento.some((c) => atendimentoDoPonto(c) === a)
    );

    const pontosParaSemana = paraOpcoes('semana');
    const opcoesSemana = SEMANA_OPTIONS.filter((s) => pontosParaSemana.some((c) => semanaDoPonto(c) === s));

    const pontosParaPessoa = paraOpcoes('pessoa');
    const opcoesPessoa = PESSOA_OPTIONS.filter((x) => pontosParaPessoa.some((c) => pessoaDoPonto(c) === x));

    // Legenda: distribuição por dia dos ATIVOS que sobraram dos OUTROS filtros (antes do filtro de dia).
    const semFiltroDeDia = baseDoMapa.filter((c) => passaVendedor(c) && passaBairro(c) && passaPeriodicidade(c) && passaAtendimento(c) && passaSemana(c) && passaPessoa(c) && passaEntrega(c) && passaVisita(c));
    const ativosParaLegenda = semFiltroDeDia.filter((c) => ((c as any).situacao || 'ativo') === 'ativo');
    const customersByDay = {
      Segunda: ativosParaLegenda.filter((c) => getWeekdayName(c.weekdays) === 'Segunda'),
      Terça: ativosParaLegenda.filter((c) => getWeekdayName(c.weekdays) === 'Terça'),
      Quarta: ativosParaLegenda.filter((c) => getWeekdayName(c.weekdays) === 'Quarta'),
      Quinta: ativosParaLegenda.filter((c) => getWeekdayName(c.weekdays) === 'Quinta'),
      Sexta: ativosParaLegenda.filter((c) => getWeekdayName(c.weekdays) === 'Sexta'),
    };

    return {
      activeCustomersWithCoords: semFiltroDeDia.filter(passaDia),
      opcoesVendedor, opcoesBairro, opcoesDia, opcoesPeriodicidade, opcoesAtendimento, opcoesSemana, opcoesPessoa, customersByDay,
    };
  }, [customers, isVendedor, user, buscaAplicada, sellers, bairros, dias, periodicidades, atendimentos, semanas, pessoas, periodoEntrega, periodoVisita, usersForType]);

  // Centro do mapa (São Paulo como padrão, ou centro dos clientes)
  const defaultCenter: [number, number] = [-23.55052, -46.633308];
  const mapCenter: [number, number] =
    activeCustomersWithCoords.length > 0
      ? [
          Number(activeCustomersWithCoords[0].latitude),
          Number(activeCustomersWithCoords[0].longitude),
        ]
      : defaultCenter;

  // 📅 Trocar o dia de rota do LEAD: grava a próxima data com aquele dia da semana em
  // next_contact_date (o PATCH /api/leads/:id já ancora 'YYYY-MM-DD' ao meio-dia UTC).
  const queryClient = useQueryClient();
  const [salvandoDiaId, setSalvandoDiaId] = useState<string | null>(null);
  const mudarDiaDoLead = useCallback(async (leadId: string, diaLabel: string) => {
    setSalvandoDiaId(leadId);
    try {
      await apiRequest('PATCH', `/api/leads/${leadId}`, { nextContactDate: proximaDataDoDia(diaLabel) });
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data', 'leads'] });
    } catch (e: any) {
      console.error('[MAPA] falha ao mudar o dia do lead:', e);
      alert('Não foi possível alterar o dia do lead: ' + (e?.message || e));
    } finally {
      setSalvandoDiaId(null);
    }
  }, [queryClient]);

  // 👤 Lista de vendedores para o pick-list do card (usuários ativos com papel de vendedor).
  const vendedoresParaEscolha = useMemo(() => {
    const arr = (Array.isArray(usersForType) ? usersForType : [])
      .filter((u: any) => u?.isActive !== false && (u?.role === 'vendedor' || u?.role === 'telemarketing'))
      .map((u: any) => ({ id: String(u.id), nome: `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Sem nome' }));
    const vistos = new Set<string>();
    return arr.filter((v) => (vistos.has(v.id) ? false : (vistos.add(v.id), true)))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [usersForType]);

  // 👤 Trocar o vendedor pelo card: lead grava em assigned_to, cliente em seller_id.
  const [salvandoVendedorId, setSalvandoVendedorId] = useState<string | null>(null);
  const mudarVendedor = useCallback(async (ponto: any, vendedorId: string) => {
    const id = String(ponto.id);
    const ehLead = ponto.situacao === 'lead';
    setSalvandoVendedorId(id);
    try {
      if (ehLead) {
        await apiRequest('PATCH', `/api/leads/${id}`, { assignedTo: vendedorId || null });
      } else {
        await apiRequest('PATCH', `/api/customers/${id}`, { sellerId: vendedorId || null });
      }
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data'] });
    } catch (e: any) {
      console.error('[MAPA] falha ao mudar o vendedor:', e);
      alert('Não foi possível alterar o vendedor: ' + (e?.message || e));
    } finally {
      setSalvandoVendedorId(null);
    }
  }, [queryClient]);

  // 📅 Data exata do lead (o seletor de dia é atalho; aqui dá para escolher qualquer data).
  const mudarDataDoLead = useCallback(async (leadId: string, iso: string) => {
    setSalvandoDiaId(leadId);
    try {
      await apiRequest('PATCH', `/api/leads/${leadId}`, { nextContactDate: iso });
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data', 'leads'] });
    } catch (e: any) {
      console.error('[MAPA] falha ao mudar a data do lead:', e);
      alert('Não foi possível alterar a data do lead: ' + (e?.message || e));
    } finally {
      setSalvandoDiaId(null);
    }
  }, [queryClient]);

  // ✏️ Edição rápida do CADASTRO do cliente pelo card (dia de rota, telefone, periodicidade, tipo).
  // Usa o mesmo PATCH /api/customers/:id da tela de cadastro — inclusive os efeitos dele
  // (⚠️ trocar o TELEFONE dispara a confirmação de telefone por WhatsApp, como no cadastro).
  const salvarCliente = useCallback(async (ponto: any, patch: Record<string, any>) => {
    const id = String(ponto.id);
    setSalvandoVendedorId(id);
    try {
      await apiRequest('PATCH', `/api/customers/${id}`, patch);
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data'] });
    } catch (e: any) {
      console.error('[MAPA] falha ao salvar o cadastro do cliente:', e);
      alert('Não foi possível salvar: ' + (e?.message || e));
    } finally {
      setSalvandoVendedorId(null);
    }
  }, [queryClient]);

  // 📆 Remarcar a próxima visita: endpoint dedicado, que move a visita na agenda E regenera a
  // Rota do Dia das datas afetadas. Não é um PATCH de cadastro — por isso rota própria.
  const mudarProximaVisita = useCallback(async (ponto: any, iso: string) => {
    const id = String(ponto.id);
    setSalvandoVendedorId(id);
    try {
      // 🔁 A data manda no dia de rota: o cadastro acompanha o dia da semana da data escolhida.
      // ⚠️ ORDEM IMPORTA: gravar weekdays REGENERA a agenda do cliente (cria a próxima visita a
      // partir de dia + periodicidade). Por isso o dia vai PRIMEIRO e a data depois — invertido,
      // a data escolhida era sobrescrita pela que a regeneração calculava.
      const codigo = CODIGO_DO_DIA[diaDaDataISO(iso)];
      if (codigo) await comRetryDeRede(() => apiRequest('PATCH', `/api/customers/${id}`, { weekdays: [codigo] }));
      const r = await comRetryDeRede(() => apiRequest('PATCH', `/api/customers/${id}/proxima-visita`, { data: iso }));
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data'] });
      const rotas = (r as any)?.rotas || {};
      const avisos = Object.values(rotas).filter((x: any) => x && x.erro);
      if (avisos.length) console.warn('[MAPA] rota do dia:', rotas);
    } catch (e: any) {
      console.error('[MAPA] falha ao remarcar a visita:', e);
      alert(ehQuedaDeRede(e) ? AVISO_QUEDA : 'Não foi possível remarcar a visita: ' + (e?.message || e));
    } finally {
      setSalvandoVendedorId(null);
    }
  }, [queryClient]);

  // 🔁 O caminho inverso: trocar o DIA DE ROTA grava o dia no cadastro E joga a próxima visita
  // para a próxima data com aquele dia da semana (hoje conta, se hoje já for o dia escolhido).
  const mudarDiaDeRota = useCallback(async (ponto: any, diaLabel: string) => {
    const id = String(ponto.id);
    const codigo = CODIGO_DO_DIA[diaLabel];
    if (!codigo) return;
    setSalvandoVendedorId(id);
    try {
      // O dia vai primeiro (isso regenera a agenda) e só então a visita é puxada para a data certa.
      await comRetryDeRede(() => apiRequest('PATCH', `/api/customers/${id}`, { weekdays: [codigo] }));
      // A visita só é remarcada se o cliente já tiver vendedor — sem vendedor não há agenda.
      // Remarcar a data exata é rota de admin; para os demais, gravar o dia já regenera a agenda.
      if (ponto.sellerId && canEditCustomer) {
        try {
          await comRetryDeRede(() => apiRequest('PATCH', `/api/customers/${id}/proxima-visita`, { data: proximaDataDoDia(diaLabel) }));
        } catch (e: any) {
          console.warn('[MAPA] dia gravado, mas a visita não foi remarcada:', e?.message || e);
        }
      }
      await queryClient.refetchQueries({ queryKey: ['/api/customers/map-data'] });
    } catch (e: any) {
      console.error('[MAPA] falha ao mudar o dia de rota:', e);
      alert(ehQuedaDeRede(e) ? AVISO_QUEDA : 'Não foi possível alterar o dia de rota: ' + (e?.message || e));
    } finally {
      setSalvandoVendedorId(null);
    }
  }, [queryClient, canEditCustomer]);

  const handleEditCustomer = useCallback((customer: Customer) => {
    setSelectedCustomer(customer);
    setIsEditModalOpen(true);
  }, []);

  // Caixa "Ações do Cliente" aberta ao clicar no nome no popup do mapa.
  const [acaoCliente, setAcaoCliente] = useState<{ id: string; name: string } | null>(null);
  const abrirAcoesCliente = useCallback((c: any) => {
    setAcaoCliente({ id: String(c.id), name: c.fantasyName || c.name || "Cliente" });
  }, []);
  // Histórico de Ações do lead ao clicar no nome de um lead no mapa.
  const [histLead, setHistLead] = useState<{ id: string; name: string } | null>(null);
  const abrirHistoricoLead = useCallback((c: any) => {
    setHistLead({ id: String(c.id), name: c.fantasyName || c.name || "Lead" });
  }, []);

  // ⚡ Os marcadores só são reconstruídos quando o conjunto de pontos (ou a permissão/cópia) muda.
  const marcadores = useMemo(() => activeCustomersWithCoords.map((customer) => (
    <PontoDoMapa
      key={`${(customer as any).situacao || 'ativo'}-${customer.id}`}
      customer={customer}
      podeEditar={!!canEditCustomer}
      podeEditarVisita={!!canEditVisita}
      copiado={copiadoId === String(customer.id)}
      salvandoDia={salvandoDiaId === String(customer.id)}
      salvandoVendedor={salvandoVendedorId === String(customer.id)}
      vendedores={vendedoresParaEscolha}
      aoCopiar={copiarNome}
      aoEditar={handleEditCustomer}
      aoMudarDia={mudarDiaDoLead}
      aoMudarData={mudarDataDoLead}
      aoMudarVendedor={mudarVendedor}
      aoSalvarCliente={salvarCliente}
      aoMudarProximaVisita={mudarProximaVisita}
      aoMudarDiaDeRota={mudarDiaDeRota}
      aoAbrirAcoes={abrirAcoesCliente}
      aoAbrirHistoricoLead={abrirHistoricoLead}
    />
  )), [activeCustomersWithCoords, canEditCustomer, canEditVisita, copiadoId, salvandoDiaId, salvandoVendedorId, vendedoresParaEscolha, copiarNome, handleEditCustomer, mudarDiaDoLead, mudarDataDoLead, mudarVendedor, salvarCliente, mudarProximaVisita, mudarDiaDeRota, abrirAcoesCliente, abrirHistoricoLead]);

  const handleCloseEditModal = () => {
    setIsEditModalOpen(false);
    setSelectedCustomer(null);
  };

  // Verificar acesso
  if (!canAccess) {
    return (
      <div className="space-y-6" data-testid="clients-map-page">
        <Card>
          <CardContent className="p-6">
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Você não tem permissão para acessar o Mapa de Clientes. Esta página é restrita a usuários administrativos.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="clients-map-page">
      {/* 🧊 CABECALHO CONGELADO: uma linha so (titulo + contador + acoes) e a barra de filtros.
          z acima de 1000 porque os panes do Leaflet usam ate 1000 e passariam por cima.
          top-14 (56px) = altura do cabecalho do app: com top-0 o bloco colava POR CIMA dele.
          A altura deste bloco e medida (blocoRef) e descontada do mapa — ver alturaMapa. */}
      <div ref={blocoRef} className="sticky top-14 z-[1100] bg-background pt-2 pb-2 space-y-2 shadow-[0_2px_6px_rgba(0,0,0,0.06)]">
      {/* Cabecalho em UMA linha: titulo, contador e acoes juntos (antes eram 3 blocos empilhados,
          ~120px que saiam do mapa sem acrescentar informacao nenhuma). */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <h2 className="text-lg font-bold flex items-center gap-2">
            <MapPin className="h-5 w-5 text-blue-600" />
            Mapa de Clientes
          </h2>
          <span className="flex items-center gap-1.5 text-sm text-muted-foreground" data-testid="text-map-count">
            <Users className="h-4 w-4" />
            {activeCustomersWithCoords.length} pontos mapeados
            {situacoes.length > 0 ? ` (${situacoes.join(', ')})` : ' (todas as situações)'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {/* Mostrar/esconder a barra de filtros inteira — o mapa cresce na hora. */}
          <Button
            variant="outline"
            size="sm"
            onClick={alternarFiltros}
            aria-expanded={filtrosAbertos}
            title={filtrosAbertos ? 'Recolher os filtros e dar a tela ao mapa' : 'Mostrar os filtros'}
            data-testid="toggle-filtros-map"
          >
            {filtrosAbertos ? <ChevronDown className="h-4 w-4 mr-1" /> : <ChevronRight className="h-4 w-4 mr-1" />}
            Filtros
          </Button>
          {/* Recarrega do zero as situacoes visiveis E a lista de vendedores dos cadastros. */}
          <Button
            variant="outline"
            size="sm"
            onClick={atualizarTudo}
            disabled={atualizando}
            data-testid="button-refresh-map"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${atualizando ? 'animate-spin' : ''}`} />
            {atualizando ? 'Atualizando...' : 'Atualizar'}
          </Button>
          <GeocodeAllButton />
          <BackToDashboardButton />
        </div>
      </div>
      {filtrosAbertos && (
      <Card>
        <CardContent className="space-y-3 py-3">
          {/* Filtros */}
          <div className="flex gap-4 flex-wrap items-end">
            <div className="flex-1 min-w-[200px]">
              <label className="text-sm font-medium mb-2 block">Buscar Cliente</label>
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
                <Input
                  list="alvos-do-mapa"
                  placeholder="Ver um cliente ou uma rede — digite o nome"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  data-testid="input-search-customers"
                  className={searchTerm ? 'pl-8 pr-8' : 'pl-8'}
                />
                <datalist id="alvos-do-mapa">
                  {sugestoesBusca.map((v) => <option key={v} value={v} />)}
                </datalist>
                {!!searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm("")}
                    title="Limpar busca"
                    aria-label="Limpar busca"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 text-base leading-none"
                    data-testid="input-search-customers-clear"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="Situação"
                options={SITUACAO_OPTIONS}
                selected={situacoes}
                onChange={setSituacoes}
                testId="select-situacao-map"
              />
            </div>
            {!isVendedor && (
              <div className="pt-[21px]">
                <MultiSelect
                  label="Vendedor"
                  options={opcoesVendedor}
                  selected={sellers}
                  onChange={setSellers}
                  testId="select-seller-map"
                />
              </div>
            )}
            <div className="pt-[21px]">
              <MultiSelect
                label="Bairro/Setor"
                options={opcoesBairro}
                selected={bairros}
                onChange={setBairros}
                searchable
                testId="select-bairro-map"
              />
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="Dia da Semana"
                options={opcoesDia}
                selected={dias}
                onChange={setDias}
                testId="select-day-map"
              />
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="Atendimento"
                options={opcoesAtendimento}
                selected={atendimentos}
                onChange={setAtendimentos}
                testId="select-atendimento-map"
              />
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="Periodicidade"
                options={opcoesPeriodicidade}
                selected={periodicidades}
                onChange={setPeriodicidades}
                testId="select-periodicity-map"
              />
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="Semana do Mês"
                options={opcoesSemana}
                selected={semanas}
                onChange={setSemanas}
                testId="select-semana-map"
              />
            </div>
            <div className="pt-[21px]">
              <MultiSelect
                label="PF/PJ"
                options={opcoesPessoa}
                selected={pessoas}
                onChange={setPessoas}
                testId="select-pessoa-map"
              />
            </div>
            <div className="pt-[21px]">
              <FiltroPeriodo
                label="Última entrega"
                valor={periodoEntrega}
                onChange={setPeriodoEntrega}
                testId="filtro-periodo-entrega-map"
              />
            </div>
            <div className="pt-[21px]">
              <FiltroPeriodo
                label="Próxima visita"
                valor={periodoVisita}
                onChange={setPeriodoVisita}
                testId="filtro-periodo-visita-map"
              />
            </div>
            {(searchTerm || dias.length > 0 || sellers.length > 0 || periodicidades.length > 0 || bairros.length > 0 || atendimentos.length > 0 || semanas.length > 0 || pessoas.length > 0 || periodoAtivo(periodoEntrega) || periodoAtivo(periodoVisita) ||
              situacoes.length !== 1 || situacoes[0] !== "Ativos") && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchTerm("");
                  setDias([]);
                  setSellers([]);
                  setPeriodicidades([]);
                  setBairros([]);
                  setAtendimentos([]);
                  setSemanas([]);
                  setPessoas([]);
                  setPeriodoEntrega(PERIODO_VAZIO);
                  setPeriodoVisita(PERIODO_VAZIO);
                  setSituacoes(["Ativos"]);
                }}
                data-testid="button-clear-filters"
              >
                <X className="h-4 w-4 mr-1" />
                Limpar Filtros
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      )}

      {/* Legenda — compacta, e faz parte do bloco congelado */}
      {filtrosAbertos && (
      <Card>
        <CardHeader className="py-2 px-4">
          <CardTitle className="text-sm">
            <button
              type="button"
              onClick={alternarLegenda}
              className="flex items-center gap-1 hover:underline decoration-dotted"
              aria-expanded={legendaAberta}
              title={legendaAberta ? 'Recolher a legenda e ganhar espaço de mapa' : 'Mostrar a legenda'}
              data-testid="toggle-legenda-map"
            >
              {legendaAberta ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              Legenda
            </button>
          </CardTitle>
        </CardHeader>
        {legendaAberta && (
        <CardContent className="space-y-2 py-2 px-4">
          {/* Situações visíveis (uma cor por situação; ativos são coloridos pelo dia) */}
          <div className="flex flex-wrap gap-2 items-center">
            {SITUACOES.filter((x) => situacaoOn(x.label)).map((x) => {
              const qtd = activeCustomersWithCoords.filter((c) => ((c as any).situacao || 'ativo') === x.sit).length;
              // Sem cor própria (Ativos) = badge neutro, porque a cor do ponto é a do dia da semana.
              if (!x.color) {
                return (
                  <Badge key={x.param} variant="outline" className="flex items-center gap-1.5 px-2 py-0.5 text-xs">
                    {x.label} ({qtd})
                  </Badge>
                );
              }
              return (
                <Badge
                  key={x.param}
                  className="flex items-center gap-1.5 px-2 py-0.5 text-xs"
                  style={{ backgroundColor: x.color, color: 'white' }}
                >
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  {x.label} ({qtd})
                </Badge>
              );
            })}
          </div>
          {/* Dias de visita: vale para os clientes ATIVOS, que são pintados pelo dia */}
          {situacaoOn('Ativos') && (
            <div>
              <p className="text-xs text-muted-foreground mb-1">
                Clientes ativos são pintados pelo dia de visita:
              </p>
              <div className="flex flex-wrap gap-2">
                <Badge className="flex items-center gap-1.5 px-2 py-0.5 text-xs" style={{ backgroundColor: '#22c55e', color: 'white' }}>
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  Segunda ({customersByDay.Segunda.length})
                </Badge>
                <Badge className="flex items-center gap-1.5 px-2 py-0.5 text-xs" style={{ backgroundColor: '#3b82f6', color: 'white' }}>
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  Terça ({customersByDay.Terça.length})
                </Badge>
                <Badge className="flex items-center gap-1.5 px-2 py-0.5 text-xs" style={{ backgroundColor: '#eab308', color: 'white' }}>
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  Quarta ({customersByDay.Quarta.length})
                </Badge>
                <Badge className="flex items-center gap-1.5 px-2 py-0.5 text-xs" style={{ backgroundColor: '#ef4444', color: 'white' }}>
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  Quinta ({customersByDay.Quinta.length})
                </Badge>
                <Badge className="flex items-center gap-1.5 px-2 py-0.5 text-xs" style={{ backgroundColor: '#a855f7', color: 'white' }}>
                  <div className="w-2 h-2 rounded-full bg-white"></div>
                  Sexta ({customersByDay.Sexta.length})
                </Badge>
              </div>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Pin com <span className="text-red-600 dark:text-red-400 font-medium">aura vermelha</span> = cliente de atendimento virtual.
          </p>
          {situacaoOn('Leads') && (
            <p className="text-xs text-muted-foreground">
              Em Leads, o dia é o do próximo contato programado.
            </p>
          )}
          {situacaoOn('Perdidos') && (
            <p className="text-xs text-muted-foreground">
              Perdidos: cadastro ativo, mas há 3+ meses sem comprar (comprava com regularidade).
            </p>
          )}
        </CardContent>
        )}
      </Card>
      )}
      </div>

      {/* Mapa — ocupa TODO o espaco que sobra da janela (alturaMapa), entao a pagina nao rola e
          o bloco congelado nunca fica por cima dele. */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center" style={{ height: alturaMapa }}>
              <p className="text-muted-foreground">Carregando mapa...</p>
            </div>
          ) : activeCustomersWithCoords.length > 0 ? (
            // O MapContainer congela as props de estilo na montagem (react-leaflet nao reaplica
            // `style` depois). Por isso a altura viva fica NESTA div e o mapa so preenche 100%.
            <div style={{ height: alturaMapa, width: '100%' }}>
            <MapContainer
              center={mapCenter}
              zoom={12}
              style={{ height: '100%', width: '100%' }}
              data-testid="map-container"
            >
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <AjustarTamanhoMapa altura={alturaMapa} />
              {marcadores}
            </MapContainer>
            </div>
          ) : (
            <div className="flex items-center justify-center" style={{ height: alturaMapa }}>
              <div className="text-center space-y-2">
                <MapPin className="h-12 w-12 mx-auto text-gray-300" />
                <p className="text-muted-foreground">
                  Nenhum ponto com coordenadas para os filtros selecionados
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal de Edição de Cliente */}
      <CustomerEditModal
        isOpen={isEditModalOpen}
        onClose={handleCloseEditModal}
        customer={selectedCustomer}
      />

      <ClientActionsModal
        open={!!acaoCliente}
        onClose={() => setAcaoCliente(null)}
        customerId={acaoCliente?.id || null}
        customerName={acaoCliente?.name || null}
      />

      <ActionHistoryModal
        open={!!histLead}
        onClose={() => setHistLead(null)}
        entityType="lead"
        customerId={histLead?.id || null}
        customerName={histLead?.name || null}
      />
    </div>
  );
}
