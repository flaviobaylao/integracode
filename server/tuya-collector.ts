// ============================================================================
// COLETOR DE TEMPERATURAS TUYA (27/out/2026)
// Roda a cada 60 s pelo scheduler.ts: lista os controladores vinculados ao projeto
// Tuya (cache de 10 min), lê TODOS os DPs de cada um (shadow/properties) e grava
// em tuya_temperature_readings — uma linha por DP (temperaturas com `celsius`;
// estados, enums, bitmaps, strings com value_raw/value_text). Pedido Flavio
// 27/out: "gravar todos os dados possíveis" — novos sensores e atribuições virão.
// Guarda o `time` do DP (carimbo do aparelho) em read_at e dedupe por
// UNIQUE(device_id, code, read_at): se o aparelho não reportou nada novo entre
// dois pollings, nada é inserido. SEM purga — retém para sempre.
// tuya_device_dps = catálogo dos DPs vistos por aparelho (tipo, nome, último valor).
//
// Tabelas SEM schema drizzle → SQL parametrizado (drizzle sql``), criadas no boot
// por ensureTuyaTables() (CREATE IF NOT EXISTS, idempotente).
// Estado da última rodada em memória + system_settings 'tuya_collector_last'
// (mesmo padrão do 'boleto_check_open_last').
// ============================================================================
import { db } from './db';
import { sql } from 'drizzle-orm';
import {
  isTuyaConfigured, tuyaListDevices, tuyaBatchStatus, TuyaError, tuyaValueParts, takeTuyaCallCount,
  TUYA_TRIAL_MONTHLY_QUOTA, TUYA_CODE_QUOTA_EXCEEDED, type TuyaDevice,
} from './tuya-service';

// ---------------------------------------------------------------------------
// ECONOMIA DE COTA (16/dez/2026): Trial do IoT Core = 26.000 chamadas/mês, serviço
// SUSPENSO ao estourar. Antes: 1 chamada por aparelho por minuto (~6.000/dia).
// Agora: 1 chamada em LOTE para todos os aparelhos a cada TUYA_POLL_MINUTES
// (padrão 15 → ~100/dia com token e listagem), listagem a cada 6 h, sem leitura
// no boot. Com pasteurização em andamento o intervalo cai para 2 min.
// Para voltar a 2 min no mês seguinte: env TUYA_POLL_MINUTES=2 no Railway
// (ou system_settings 'tuya_poll_minutes'). O cron continua de 1 em 1 min; é
// aqui que se decide se é hora de ler.
// ---------------------------------------------------------------------------
const DEVICE_CACHE_MS = 6 * 60 * 60 * 1000;   // relista os aparelhos a cada 6 h (1 chamada)
const DEFAULT_POLL_MINUTES = Number(process.env.TUYA_POLL_MINUTES) > 0 ? Number(process.env.TUYA_POLL_MINUTES) : 15;
const PASTEUR_POLL_MINUTES = 2;

export interface TuyaCollectorState {
  configured: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastDurationMs: number | null;
  devices: number;
  online: number;
  inserted: number;        // linhas novas na última rodada
  errors: string[];        // erros da última rodada
  trialExpired: boolean;   // code 28841002 → renovar IoT Core na plataforma Tuya
  totalRuns: number;
  pollMinutes: number;     // intervalo efetivo entre leituras
  nextRunAt: string | null;
  quotaExceeded: boolean;  // Tuya recusou por cota mensal estourada
  apiCallsMonth: number;   // chamadas feitas no mês corrente (persistido em system_settings)
  apiCallsQuota: number;   // 26.000 (Trial)
  skippedTicks: number;    // ticks do cron em que não era hora de ler
}

const state: TuyaCollectorState = {
  configured: isTuyaConfigured(), running: false, lastRunAt: null, lastOkAt: null, lastDurationMs: null,
  devices: 0, online: 0, inserted: 0, errors: [], trialExpired: false, totalRuns: 0,
  pollMinutes: DEFAULT_POLL_MINUTES, nextRunAt: null, quotaExceeded: false, apiCallsMonth: 0, apiCallsQuota: TUYA_TRIAL_MONTHLY_QUOTA, skippedTicks: 0,
};
let lastPollAt = 0;
let callsMonthKey = '';

const monthKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7);
async function persistApiCalls(): Promise<void> {
  const n = takeTuyaCallCount();
  const key = `tuya_api_calls_${monthKey()}`;
  if (callsMonthKey !== key) {   // virou o mês (ou 1ª rodada): carrega o acumulado do banco
    callsMonthKey = key;
    const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`).catch(() => ({ rows: [] }));
    state.apiCallsMonth = Number(r.rows?.[0]?.value) || 0;
  }
  if (n > 0) {
    state.apiCallsMonth += n;
    await db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES (${key}, ${String(n)}, 'scheduler')
      ON CONFLICT (key) DO UPDATE SET value = ((COALESCE(NULLIF(system_settings.value, ''), '0'))::bigint + ${n}::bigint)::text, updated_by = 'scheduler'`).catch(() => {});
  }
}
async function pollMinutes(): Promise<number> {
  let m = DEFAULT_POLL_MINUTES;
  const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'tuya_poll_minutes' LIMIT 1`).catch(() => ({ rows: [] }));
  const v = Number(r.rows?.[0]?.value);
  if (v > 0) m = v;
  // pasteurização em andamento → leitura mais fina só enquanto durar
  const p: any = await db.execute(sql`SELECT 1 FROM production_orders WHERE pasteurization_started_at IS NOT NULL AND pasteurization_finished_at IS NULL LIMIT 1`).catch(() => ({ rows: [] }));
  if ((p.rows || []).length) m = Math.min(m, PASTEUR_POLL_MINUTES);
  return m;
}
export const getTuyaCollectorState = (): TuyaCollectorState => ({ ...state, configured: isTuyaConfigured() });

let deviceCache: { at: number; list: TuyaDevice[] } | null = null;
let tablesReady = false;

// ---------------------------------------------------------------------------
// Tabelas
// ---------------------------------------------------------------------------
export async function ensureTuyaTables(): Promise<void> {
  if (tablesReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tuya_devices (
      device_id     varchar PRIMARY KEY,
      name          varchar,
      product_name  varchar,
      category      varchar,
      online        boolean DEFAULT false,
      first_seen_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at  timestamptz,
      last_poll_at  timestamptz,
      last_error    text,
      raw           jsonb
    )`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tuya_temperature_readings (
      id           bigserial PRIMARY KEY,
      device_id    varchar NOT NULL,
      device_name  varchar,
      code         varchar NOT NULL,
      value_raw    integer,
      celsius      numeric(6,1),
      read_at      timestamptz NOT NULL,
      collected_at timestamptz NOT NULL DEFAULT now()
    )`);
  // Tipo do aparelho (27/out, Fase 3): 'temperatura' (controladores Coel, categoria wk) ou 'agua'
  // (analisador de qualidade de água, categoria dgnbj). Separa as telas Temperaturas × Qualidade da Água.
  await db.execute(sql`ALTER TABLE tuya_devices ADD COLUMN IF NOT EXISTS kind varchar(20)`);
  // Colunas p/ guardar qualquer tipo de DP (27/out): id do DP, tipo Tuya e valor em texto (enum/string/bitmap/json).
  await db.execute(sql`ALTER TABLE tuya_temperature_readings ADD COLUMN IF NOT EXISTS dp_id integer`);
  await db.execute(sql`ALTER TABLE tuya_temperature_readings ADD COLUMN IF NOT EXISTS value_type varchar(20)`);
  await db.execute(sql`ALTER TABLE tuya_temperature_readings ADD COLUMN IF NOT EXISTS value_text text`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_tuya_readings_dev_code_time ON tuya_temperature_readings (device_id, code, read_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS ix_tuya_readings_dev_code_time_desc ON tuya_temperature_readings (device_id, code, read_at DESC)`);
  // Catálogo dos DPs de cada aparelho (o que ele expõe, tipo, nome dado pela Coel, último valor visto).
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tuya_device_dps (
      device_id     varchar NOT NULL,
      code          varchar NOT NULL,
      dp_id         integer,
      value_type    varchar(20),
      custom_name   varchar,
      is_temperature boolean NOT NULL DEFAULT false,
      first_seen_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at  timestamptz,
      last_value_raw integer,
      last_value_text text,
      last_celsius  numeric(6,1),
      last_read_at  timestamptz,
      PRIMARY KEY (device_id, code)
    )`);
  tablesReady = true;
}

// ---------------------------------------------------------------------------
// Dispositivos (lista da Tuya + cache no banco)
// ---------------------------------------------------------------------------
/** Tipo do aparelho pela categoria Tuya: dgnbj = detector de qualidade de água; demais = temperatura. */
export function deviceKind(d: { category: string | null; product_name: string | null; name: string }): 'temperatura' | 'agua' {
  const cat = String(d.category || '').toLowerCase();
  const txt = `${d.product_name || ''} ${d.name || ''}`.toLowerCase();
  if (cat === 'dgnbj') return 'agua';
  if (cat !== 'wk' && /\b(tester|ph|orp|tds|water|agua|água)\b/.test(txt)) return 'agua';
  return 'temperatura';
}
export async function refreshTuyaDevices(force = false): Promise<TuyaDevice[]> {
  if (!force && deviceCache && Date.now() - deviceCache.at < DEVICE_CACHE_MS) return deviceCache.list;
  const list = await tuyaListDevices();
  await ensureTuyaTables();
  for (const d of list) {
    await db.execute(sql`
      INSERT INTO tuya_devices (device_id, name, product_name, category, online, last_seen_at, raw, kind)
      VALUES (${d.id}, ${d.name}, ${d.product_name}, ${d.category}, ${d.online}, now(), ${JSON.stringify(d)}::jsonb, ${deviceKind(d)})
      ON CONFLICT (device_id) DO UPDATE SET
        name = EXCLUDED.name, product_name = EXCLUDED.product_name, category = EXCLUDED.category,
        online = EXCLUDED.online, last_seen_at = now(), raw = EXCLUDED.raw, kind = EXCLUDED.kind`);
  }
  // Aparelho que sumiu da lista (desvinculado no app) fica como offline, mas o histórico permanece.
  if (list.length) {
    // drizzle expande array JS como lista (a, b, c) — usar NOT IN, não ::varchar[]
    const ids = sql.join(list.map((d) => sql`${d.id}`), sql`, `);
    await db.execute(sql`UPDATE tuya_devices SET online = false WHERE device_id NOT IN (${ids})`);
  }
  deviceCache = { at: Date.now(), list };
  return list;
}

// ---------------------------------------------------------------------------
// Leitura EM LOTE de todos os aparelhos online → linhas novas
// read_at = horário do polling (o lote não traz o `time` por DP). Como só se lê a
// cada N min, cada rodada grava 1 linha por DP por aparelho.
// ---------------------------------------------------------------------------
async function collectBatch(devs: TuyaDevice[], errors: string[]): Promise<number> {
  if (!devs.length) return 0;
  const status = await tuyaBatchStatus(devs.map((d) => d.id));
  const readAt = new Date(); readAt.setMilliseconds(0);
  const readIso = readAt.toISOString();
  let inserted = 0;
  for (const d of devs) {
    const dps = status[d.id];
    if (!dps) { errors.push(`${d.name} (${d.id}): sem status no lote`); continue; }
    try {
      for (const p of dps) {
        if (!p.code) continue;
        const { raw, text, celsius } = tuyaValueParts(p.code, p.value);
        const r: any = await db.execute(sql`
          INSERT INTO tuya_temperature_readings (device_id, device_name, code, value_raw, value_text, celsius, read_at, collected_at)
          VALUES (${d.id}, ${d.name}, ${p.code}, ${raw}, ${text}, ${celsius}, ${readIso}::timestamptz, now())
          ON CONFLICT (device_id, code, read_at) DO NOTHING
          RETURNING id`);
        if ((r.rows || []).length) inserted++;
        await db.execute(sql`
          INSERT INTO tuya_device_dps (device_id, code, is_temperature, last_seen_at, last_value_raw, last_value_text, last_celsius, last_read_at)
          VALUES (${d.id}, ${p.code}, ${celsius != null}, now(), ${raw}, ${text}, ${celsius}, ${readIso}::timestamptz)
          ON CONFLICT (device_id, code) DO UPDATE SET
            is_temperature = tuya_device_dps.is_temperature OR EXCLUDED.is_temperature,
            last_seen_at = now(), last_value_raw = EXCLUDED.last_value_raw, last_value_text = EXCLUDED.last_value_text,
            last_celsius = EXCLUDED.last_celsius, last_read_at = EXCLUDED.last_read_at`);
      }
      await db.execute(sql`UPDATE tuya_devices SET last_poll_at = now(), last_error = NULL WHERE device_id = ${d.id}`);
    } catch (e: any) {
      errors.push(`${d.name} (${d.id}): ${e?.message || e}`);
      db.execute(sql`UPDATE tuya_devices SET last_poll_at = now(), last_error = ${String(e?.message || e).slice(0, 500)} WHERE device_id = ${d.id}`).catch(() => {});
    }
  }
  return inserted;
}

// ---------------------------------------------------------------------------
// Rodada completa (chamada pelo cron de 1 min e pelo POST /api/tuya/collect-now)
// ---------------------------------------------------------------------------
export async function runTuyaCollector(opts: { forceDeviceRefresh?: boolean; force?: boolean } = {}): Promise<TuyaCollectorState> {
  if (!isTuyaConfigured()) {
    state.errors = ['TUYA_ACCESS_SECRET nao configurado — coletor parado'];
    return getTuyaCollectorState();
  }
  if (state.running) return getTuyaCollectorState();   // rodada anterior ainda na nuvem
  // É hora de ler? (cron bate a cada minuto; aqui vale o intervalo configurado)
  const minutes = await pollMinutes().catch(() => DEFAULT_POLL_MINUTES);
  state.pollMinutes = minutes;
  if (!opts.force && lastPollAt && Date.now() - lastPollAt < minutes * 60_000 - 5_000) {
    state.skippedTicks++;
    state.nextRunAt = new Date(lastPollAt + minutes * 60_000).toISOString();
    return getTuyaCollectorState();
  }
  // Cota do mês estourada: não insiste (cada tentativa também conta). Tenta de novo a cada 6 h.
  if (!opts.force && state.quotaExceeded && lastPollAt && Date.now() - lastPollAt < 6 * 3600_000) {
    state.skippedTicks++;
    return getTuyaCollectorState();
  }
  lastPollAt = Date.now();
  state.nextRunAt = new Date(lastPollAt + minutes * 60_000).toISOString();
  state.running = true;
  const t0 = Date.now();
  const errors: string[] = [];
  let inserted = 0;
  let devices: TuyaDevice[] = [];
  try {
    await ensureTuyaTables();
    devices = await refreshTuyaDevices(opts.forceDeviceRefresh === true);
    state.trialExpired = false;
    const online = devices.filter((d) => d.online);
    // Só os online entram no lote (offline devolve valor velho e gasta cota à toa).
    inserted += await collectBatch(online, errors);
    state.devices = devices.length;
    state.online = online.length;
    state.quotaExceeded = false;
    if (!errors.length) state.lastOkAt = new Date().toISOString();
  } catch (e: any) {
    errors.push(`lote/listagem/tabelas: ${e?.message || e}`);
    if (e instanceof TuyaError && e.isTrialExpired) state.trialExpired = true;
    if (e instanceof TuyaError && (TUYA_CODE_QUOTA_EXCEEDED.has(e.code) || /quota|limit|exceed/i.test(e.message))) state.quotaExceeded = true;
    deviceCache = null;   // força relistar na próxima
  } finally {
    await persistApiCalls().catch(() => {});
    state.running = false;
    state.lastRunAt = new Date().toISOString();
    state.lastDurationMs = Date.now() - t0;
    state.inserted = inserted;
    state.errors = errors;
    state.totalRuns++;
    if (inserted || errors.length) {
      console.log(`🌡️ [TUYA] rodada: ${devices.length} aparelho(s), ${inserted} leitura(s) nova(s), ${errors.length} erro(s) em ${state.lastDurationMs} ms · chamadas no mês ${state.apiCallsMonth}/${TUYA_TRIAL_MONTHLY_QUOTA} · próxima em ${state.pollMinutes} min${state.trialExpired ? ' — ⚠️ TRIAL IoT CORE VENCIDO (renovar na plataforma Tuya)' : ''}${state.quotaExceeded ? ' — ⚠️ COTA MENSAL DA TUYA ESTOURADA' : ''}`);
      for (const er of errors) console.error('   [TUYA] ', er);
    }
    const reg = JSON.stringify({ at: state.lastRunAt, devices: devices.length, inserted, errors: errors.slice(0, 5), trialExpired: state.trialExpired, quotaExceeded: state.quotaExceeded, apiCallsMonth: state.apiCallsMonth, pollMinutes: state.pollMinutes });
    db.execute(sql`INSERT INTO system_settings (key, value, updated_by) VALUES ('tuya_collector_last', ${reg}, 'scheduler')
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`).catch(() => {});
  }
  return getTuyaCollectorState();
}
