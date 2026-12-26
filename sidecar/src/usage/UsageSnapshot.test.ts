import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  decodeProfilePayload,
  encodeProfilePayload,
  parsePublicProfileSnapshot,
} from '../../../packages/remote/src/profile.js';
import { remoteUsageSnapshot } from '../../../packages/remote/src/usage.js';
import { UsageDatabase } from './UsageDatabase.js';
import type { UsageEvent } from './types.js';

test('one bounded usage breakdown supplies the transport and privacy-safe public subset', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-usage-snapshot-'));
  const now = Date.parse('2026-01-01T12:00:00Z');
  const database = new UsageDatabase({
    databasePath: join(directory, 'usage.sqlite'),
    timeZone: 'UTC',
    now: () => now,
  });
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const events: UsageEvent[] = Array.from({ length: 6 }, (_, index) => ({
    dedupeKey: `private-request-${String(index)}`,
    harnessId: 'opencode',
    harnessDisplayName: 'OpenCode',
    sourceId: 'private-source',
    sessionId: `private-session-${String(index)}`,
    project: '/private/workspace',
    sessionStartedAtMs: now,
    tsMs: now,
    model: `model-${String(index)}`,
    serviceTier: null,
    inputTokens: 100,
    outputTokens: 50,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
    providerCostMicrousd: 10,
    estimatedCostMicrousd: null,
    pricingVersion: null,
  }));
  database.ingestUsageSource({
    expectedCursor: null,
    nextCursor: {
      sourcePath: '/private/log.sqlite',
      sourceId: 'private-source',
      adapterName: 'opencode-sqlite',
      adapterVersion: 1,
      state: '{}',
    },
    reset: false,
    events,
  });
  database.recordDroidexSessions(Array.from({ length: 10 }, (_, index) => `app-${String(index)}`));
  const raw = {
    ...database.snapshot(),
    sync: { status: 'ready', sources: { jsonl: 'ready', openCode: 'ready', droid: 'ready' } },
    sourcePath: '/private/log.sqlite',
  };
  const snapshot = remoteUsageSnapshot(raw);
  assert.equal(Object.hasOwn(snapshot, 'analytics'), false);
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
  assert.equal(snapshot.models.length, 6, 'local model breakdown is not a top-five ranking');
  assert.equal(snapshot.mostUsedHarness, 'opencode');
  assert.equal(snapshot.sessions, 10);
  assert.equal(snapshot.harnesses.length, 1);
  assert.deepEqual(snapshot.harnesses[0], {
    id: 'opencode',
    name: 'OpenCode',
    sessions: 6,
    turns: 6,
    events: 6,
    tokens: 900,
    tokensComplete: true,
    costMicrousd: 60,
    costComplete: true,
  });
  assert.deepEqual(snapshot.days, [
    {
      date: '2026-01-01',
      events: 6,
      tokens: 900,
      tokensComplete: true,
      costMicrousd: 60,
      costComplete: true,
    },
  ]);
  for (const invalid of [
    { ...raw, mostUsedHarness: 'missing' },
    { ...raw, days: [{ ...raw.days[0], costComplete: undefined }] },
    { ...raw, harnesses: [{ ...raw.harnesses[0], turns: undefined }] },
    { ...raw, models: Array.from({ length: 257 }, () => raw.models[0]) },
    { ...raw, ranges: { ...raw.ranges, '7d': undefined } },
    { ...raw, ranges: { ...raw.ranges, '7d': { ...raw.ranges['7d'], activeDays: -1 } } },
    {
      ...raw,
      ranges: {
        ...raw.ranges,
        all: { ...raw.ranges.all, models: [{ ...raw.models[0], sessions: -1 }] },
      },
    },
  ])
    assert.throws(() => remoteUsageSnapshot(invalid), /Invalid usage snapshot/);

  const published = parsePublicProfileSnapshot({
    version: 3,
    displayName: 'Engineer',
    username: 'engineer',
    generatedAt: now,
    generatedDay: '2026-01-01',
    trackingDay: '2026-01-01',
    lifetimeTokens: snapshot.lifetimeTokens,
    tokensReported: true,
    tokensComplete: snapshot.totals.tokensComplete,
    peakDayTokens: snapshot.peakDayTokens,
    sessions: snapshot.sessions,
    currentStreak: snapshot.currentStreak,
    longestStreak: snapshot.longestStreak,
    days: snapshot.days,
    harnesses: snapshot.harnesses.slice(0, 5),
    models: snapshot.models.slice(0, 5),
  });
  assert.ok(published);
  assert.deepEqual(published.days, [{ date: '2026-01-01', tokens: 900, tokensComplete: true }]);
  assert.deepEqual(published.harnesses, [{ name: 'OpenCode', sessions: 6 }]);
  assert.deepEqual(decodeProfilePayload(encodeProfilePayload(published)), published);
});

test('canonical model rankings merge custom and dotted IDs while keeping event attribution', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-usage-models-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'usage.sqlite');
  const tsMs = Date.parse('2026-12-18T12:00:00Z');
  const options = { databasePath, timeZone: 'UTC', now: () => tsMs };
  const events = [
    fixtureEvent('custom:droidproxy:gpt-5.5', 'droid', tsMs, 100),
    fixtureEvent('gpt-5.5', 'droid', tsMs, 200),
    fixtureEvent('claude-fable-5.1', 'claude-code', tsMs, 10),
    fixtureEvent('claude-fable-5-1', 'claude-code', tsMs, 20),
  ];
  const initial = new UsageDatabase(options);
  try {
    ingestFixture(initial, events);
    assert.deepEqual(
      initial.snapshot().models.map(({ id }) => id),
      ['gpt-5.5', 'custom:droidproxy:gpt-5.5', 'claude-fable-5-1'],
    );
  } finally {
    initial.close();
  }

  const database = new UsageDatabase({
    ...options,
    modelAliases: new Map([['custom:droidproxy:gpt-5.5', 'gpt-5.5']]),
  });
  try {
    const { models, ranges } = database.snapshot();
    assert.deepEqual(
      models.map(({ id, name, sessions, tokens }) => ({ id, name, sessions, tokens })),
      [
        { id: 'gpt-5.5', name: 'gpt-5.5', sessions: 1, tokens: 300 },
        { id: 'claude-fable-5-1', name: 'claude-fable-5-1', sessions: 1, tokens: 30 },
      ],
    );
    assert.deepEqual(
      ranges['7d'].models.map(({ id, tokens }) => [id, tokens]),
      [
        ['gpt-5.5', 300],
        ['claude-fable-5-1', 30],
      ],
    );
  } finally {
    database.close();
  }
  const raw = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.deepEqual(
      raw
        .prepare(
          'SELECT s.value AS model FROM usage_event e LEFT JOIN usage_string s ON s.id = e.model ORDER BY e.id',
        )
        .all()
        .map(({ model }) => model),
      events.map(({ model }) => model),
    );
  } finally {
    raw.close();
  }
});

test('range rankings and totals use inclusive calendar days in the ledger time zone', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-usage-ranges-'));
  const now = Date.parse('2026-12-19T07:30:00Z');
  const database = new UsageDatabase({
    databasePath: join(directory, 'usage.sqlite'),
    timeZone: 'America/Los_Angeles',
    now: () => now,
  });
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  ingestFixture(database, [
    fixtureEvent('current', 'codex', now, 30),
    fixtureEvent('current', 'codex', Date.parse('2026-12-12T08:00:00Z'), 20),
    fixtureEvent('switch', 'droid', Date.parse('2026-12-12T08:00:00Z'), 8),
    {
      ...fixtureEvent('switch', 'droid', Date.parse('2026-12-12T07:59:59Z'), 100),
      outputTokens: null,
      providerCostMicrousd: null,
    },
    fixtureEvent('switch', 'droid', Date.parse('2026-11-19T08:00:00Z'), 300),
    fixtureEvent('older', 'codex', Date.parse('2026-11-19T07:59:59Z'), 2_000),
    fixtureEvent('older', 'codex', Date.parse('2026-11-08T12:00:00Z'), 10),
  ]);
  const { ranges } = database.snapshot();
  for (const [range, tokens, events, activeDays, costMicrousd, complete, harnesses, models] of [
    ['7d', 58, 3, 2, 6, true, ['codex', 'droid'], ['current', 'switch']],
    ['30d', 458, 5, 4, 8, false, ['droid', 'codex'], ['switch', 'current']],
    ['all', 2_468, 7, 6, 12, false, ['codex', 'droid'], ['older', 'switch', 'current']],
  ] as const) {
    const summary = ranges[range];
    assert.deepEqual(summary, {
      tokens,
      tokensComplete: complete,
      costMicrousd,
      costComplete: complete,
      activeDays,
      events,
      harnesses: summary.harnesses,
      models: summary.models,
    });
    assert.deepEqual(
      summary.harnesses.map(({ id }) => id),
      harnesses,
    );
    assert.deepEqual(
      summary.models.map(({ id }) => id),
      models,
    );
    assert.ok([...summary.harnesses, ...summary.models].every(({ sessions }) => sessions === null));
  }
});

function fixtureEvent(model: string, harnessId: string, tsMs: number, tokens: number): UsageEvent {
  return {
    dedupeKey: `${model}-${String(tsMs)}`,
    harnessId,
    harnessDisplayName: harnessId,
    sourceId: 'fixture',
    sessionId: 'fixture-session',
    project: null,
    sessionStartedAtMs: null,
    tsMs,
    model,
    serviceTier: null,
    inputTokens: tokens,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
    providerCostMicrousd: 2,
    estimatedCostMicrousd: null,
    pricingVersion: null,
  };
}

function ingestFixture(database: UsageDatabase, events: UsageEvent[]): void {
  database.ingestUsageSource({
    expectedCursor: null,
    nextCursor: {
      sourcePath: '/fixture/log',
      sourceId: 'fixture',
      adapterName: 'fixture',
      adapterVersion: 1,
      state: '{}',
    },
    reset: false,
    events,
  });
}
