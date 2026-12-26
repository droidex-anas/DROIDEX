import type { DatabaseSync } from 'node:sqlite';

import { SUM_COLUMNS } from './UsageSchema.js';
import type {
  RemoteUsageSnapshot,
  UsageBreakdown,
  UsageDay,
  UsageRangeSummary,
} from '../../../packages/remote/src/usage.js';

const DAY_MS = 24 * 60 * 60 * 1_000;
const COVERAGE_NAMES = {
  input_tokens: 'inputTokens',
  output_tokens: 'outputTokens',
  cache_write_tokens: 'cacheWriteTokens',
  cache_read_tokens: 'cacheReadTokens',
  reasoning_tokens: 'reasoningTokens',
  provider_cost_microusd: 'providerCostMicrousd',
  estimated_cost_microusd: 'estimatedCostMicrousd',
  cost_microusd: 'costMicrousd',
} as const;

export type UsageSnapshot = Omit<RemoteUsageSnapshot, 'sync'>;

export function createUsageSnapshot(
  db: DatabaseSync,
  now: number,
  timeZone: string,
): UsageSnapshot {
  const totalsRow = db.prepare('SELECT * FROM usage_totals').get();
  if (!totalsRow) throw new Error('Usage totals are unavailable.');
  const events = rowNumber(totalsRow, 'events');
  const inputTokens = nullableNumber(totalsRow, 'input_tokens');
  const outputTokens = nullableNumber(totalsRow, 'output_tokens');
  const totals = {
    events,
    inputTokens,
    outputTokens,
    cacheWriteTokens: nullableNumber(totalsRow, 'cache_write_tokens'),
    cacheReadTokens: nullableNumber(totalsRow, 'cache_read_tokens'),
    reasoningTokens: nullableNumber(totalsRow, 'reasoning_tokens'),
    providerCostMicrousd: nullableNumber(totalsRow, 'provider_cost_microusd'),
    estimatedCostMicrousd: nullableNumber(totalsRow, 'estimated_cost_microusd'),
    tokensComplete:
      rowNumber(totalsRow, 'input_tokens_known') === events &&
      rowNumber(totalsRow, 'output_tokens_known') === events,
  };
  const { harnesses, models, days } = usageBreakdowns(db);
  const today = dayKey(now, timeZone);
  const streaks = calculateStreaks(
    days.map((day) => day.date),
    today,
  );
  const trackingSince =
    nullableNumber(db.prepare('SELECT first_event_at AS value FROM rollup_state').get(), 'value') ??
    now;
  return {
    mostUsedHarness: harnesses[0]?.id ?? null,
    lifetimeTokens: (inputTokens ?? 0) + (outputTokens ?? 0),
    peakDayTokens: days.reduce((peak, day) => Math.max(peak, day.tokens), 0),
    sessions: scalar(db, 'SELECT COUNT(*) AS value FROM droidex_session'),
    currentStreak: streaks.current,
    longestStreak: streaks.longest,
    trackingSince,
    days: days.slice(-366),
    harnesses,
    models,
    ranges: {
      '7d': usageRange(db, daysBefore(today, 6)),
      '30d': usageRange(db, daysBefore(today, 29)),
      all: usageRange(db, ''),
    },
    totals,
    coverage: Object.fromEntries(
      SUM_COLUMNS.map((column) => [
        COVERAGE_NAMES[column],
        { known: rowNumber(totalsRow, `${column}_known`), events },
      ]),
    ),
    timeZone,
  };
}

export function canonicalTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`Usage timezone ${timeZone} is not a valid IANA timezone.`);
  }
}

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

let cachedFormatter: { timeZone: string; formatter: Intl.DateTimeFormat } | undefined;

export function dayKey(timestamp: number, timeZone: string): string {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 8_640_000_000_000_000) {
    throw new Error('Usage timestamp is invalid.');
  }
  if (cachedFormatter?.timeZone !== timeZone) {
    cachedFormatter = {
      timeZone,
      formatter: new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    };
  }
  let year = '';
  let month = '';
  let day = '';
  for (const part of cachedFormatter.formatter.formatToParts(timestamp)) {
    if (part.type === 'year') year = part.value;
    if (part.type === 'month') month = part.value;
    if (part.type === 'day') day = part.value;
  }
  if (!year || !month || !day) throw new Error('Usage day could not be resolved.');
  return `${year}-${month}-${day}`;
}

const TOTALS_SQL = `COALESCE(SUM(event_count), 0) AS events,
  COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS tokens,
  COALESCE(SUM(input_tokens_known_events) = SUM(event_count) AND
    SUM(output_tokens_known_events) = SUM(event_count), 1) AS tokens_complete,
  SUM(cost_microusd) AS cost,
  COALESCE(SUM(cost_microusd_known_events) = SUM(event_count), 1) AS cost_complete,
  CASE WHEN SUM(CASE WHEN harness_id = 'droid' THEN event_count ELSE 0 END) > 0
    THEN NULL ELSE SUM(event_count) END AS turns`;

function usageBreakdowns(db: DatabaseSync): Pick<UsageSnapshot, 'harnesses' | 'models' | 'days'> {
  const harnesses = db
    .prepare(
      `WITH usage AS (
    SELECT harness_id, ${TOTALS_SQL} FROM usage_daily GROUP BY harness_id
  ), sessions AS (
    SELECT harness_id, COUNT(*) AS sessions FROM usage_session
    WHERE ended_at IS NOT NULL GROUP BY harness_id
  ) SELECT usage.harness_id AS id, harness.display_name AS name, usage.*,
    COALESCE(sessions.sessions, 0) AS sessions
    FROM usage JOIN harness ON harness.id = usage.harness_id
    LEFT JOIN sessions USING (harness_id)
    ORDER BY sessions DESC, tokens DESC, id LIMIT 32`,
    )
    .all()
    .map(breakdown);
  const models = db
    .prepare(
      `WITH usage AS (
    SELECT model, ${TOTALS_SQL} FROM usage_daily WHERE model IS NOT NULL GROUP BY model
  ), sessions AS (
    SELECT model, COUNT(*) AS sessions FROM usage_session_model WHERE model IS NOT NULL GROUP BY model
  ) SELECT usage.model AS id, usage.model AS name, usage.*, COALESCE(sessions.sessions, 0) AS sessions
    FROM usage LEFT JOIN sessions USING (model)
    ORDER BY sessions DESC, tokens DESC, id LIMIT 256`,
    )
    .all()
    .map(breakdown);
  const days = db
    .prepare(`SELECT day, ${TOTALS_SQL} FROM usage_daily GROUP BY day ORDER BY day`)
    .all()
    .map(
      (row): UsageDay => ({
        date: rowString(row, 'day'),
        ...usageCounts(row),
      }),
    );
  return { harnesses, models, days };
}

function breakdown(row: Record<string, unknown>): UsageBreakdown {
  return { ...rangeBreakdown(row), sessions: rowNumber(row, 'sessions') };
}

function rangeBreakdown(row: Record<string, unknown>): UsageBreakdown<null> {
  return {
    id: rowString(row, 'id'),
    name: rowString(row, 'name'),
    sessions: null,
    turns: nullableNumber(row, 'turns'),
    ...usageCounts(row),
  };
}

function usageCounts(row: Record<string, unknown>): Omit<UsageDay, 'date'> {
  return {
    events: rowNumber(row, 'events'),
    tokens: rowNumber(row, 'tokens'),
    tokensComplete: row.tokens_complete === 1,
    costMicrousd: nullableNumber(row, 'cost'),
    costComplete: row.cost_complete === 1,
  };
}

function usageRange(db: DatabaseSync, firstDay: string): UsageRangeSummary {
  const totals = db
    .prepare(
      `SELECT COUNT(DISTINCT day) AS active_days, ${TOTALS_SQL}
      FROM usage_daily WHERE day >= ?`,
    )
    .get(firstDay);
  if (!totals) throw new Error('Usage range totals are unavailable.');
  const harnesses = db
    .prepare(
      `SELECT harness_id AS id, harness.display_name AS name, ${TOTALS_SQL}
      FROM usage_daily JOIN harness ON harness.id = usage_daily.harness_id
      WHERE day >= ? GROUP BY harness_id ORDER BY tokens DESC, id LIMIT 32`,
    )
    .all(firstDay)
    .map(rangeBreakdown);
  const models = db
    .prepare(
      `SELECT model AS id, model AS name, ${TOTALS_SQL}
      FROM usage_daily WHERE day >= ? AND model IS NOT NULL
      GROUP BY model ORDER BY tokens DESC, id LIMIT 256`,
    )
    .all(firstDay)
    .map(rangeBreakdown);
  return {
    ...usageCounts(totals),
    activeDays: rowNumber(totals, 'active_days'),
    harnesses,
    models,
  };
}

function calculateStreaks(days: string[], today: string): { current: number; longest: number } {
  let run = 0;
  let longest = 0;
  let previous = '';
  for (const day of days) {
    run = previous && daysBefore(day, 1) === previous ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  const last = days.at(-1);
  const current = last === today || (last !== undefined && last === daysBefore(today, 1)) ? run : 0;
  return { current, longest };
}

function daysBefore(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
}

function scalar(db: DatabaseSync, sql: string): number {
  return rowNumber(db.prepare(sql).get(), 'value');
}

function rowNumber(row: Record<string, unknown> | undefined, key: string): number {
  const value = row?.[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`Usage aggregate ${key} is corrupt.`);
  }
  return value;
}

function nullableNumber(row: Record<string, unknown> | undefined, key: string): number | null {
  const value = row?.[key];
  if (value === null) return null;
  return rowNumber(row, key);
}

function rowString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new Error(`Usage aggregate ${key} is corrupt.`);
  return value;
}
