import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import type { OpaqueUsageCursorAdvance, OpaqueUsageIngestBatch } from './UsageSourceContract.js';
import { UsageDatabase, type UsageCursorAdvance, type UsageIngestBatch } from './UsageDatabase.js';
import { createCodexUsageParserState, type UsageEvent } from './types.js';

const NOW = Date.parse('2026-01-03T20:00:00.000Z');

function fixture(t: TestContext, timeZone: string | null = 'UTC') {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-usage-'));
  const databasePath = join(directory, 'usage.sqlite');
  const sourcePath = join(directory, 'codex.jsonl');
  const database = new UsageDatabase({
    databasePath,
    ...(timeZone ? { timeZone } : {}),
    now: () => NOW,
  });
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { database, databasePath, sourcePath };
}

function guard(value: number): Uint8Array {
  return new Uint8Array(64).fill(value);
}

function nextCursor(
  sourcePath: string,
  overrides: Partial<UsageCursorAdvance> = {},
): UsageCursorAdvance {
  return {
    sourcePath,
    sourceId: `codex:${sourcePath}`,
    fileIdentity: 'device:1:file:1',
    byteOffset: 10,
    fileSize: 10,
    mtimeMs: NOW,
    guard: guard(1),
    parserName: 'codex',
    parserVersion: 1,
    parserState: JSON.stringify(createCodexUsageParserState()),
    discardingOversized: false,
    ...overrides,
  };
}

function usageEvent(sourceId: string, overrides: Partial<UsageEvent> = {}): UsageEvent {
  return {
    dedupeKey: 'request:1',
    harnessId: 'codex',
    harnessDisplayName: 'Codex',
    sourceId,
    sessionId: 'session:1',
    project: '/private/project',
    sessionStartedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    tsMs: Date.parse('2026-01-02T07:00:00.000Z'),
    model: 'gpt-6',
    serviceTier: null,
    inputTokens: 100,
    outputTokens: 50,
    cacheWriteTokens: 0,
    cacheReadTokens: 40,
    reasoningTokens: 10,
    providerCostMicrousd: null,
    estimatedCostMicrousd: null,
    pricingVersion: null,
    ...overrides,
  };
}

function opaqueCursor(
  sourcePath: string,
  overrides: Partial<OpaqueUsageCursorAdvance> = {},
): OpaqueUsageCursorAdvance {
  return {
    sourcePath,
    sourceId: `opencode:${sourcePath}`,
    adapterName: 'opencode-sqlite',
    adapterVersion: 1,
    state: JSON.stringify({ fileIdentity: '1:1', tables: {} }),
    ...overrides,
  };
}

function ingest(
  database: UsageDatabase,
  expectedCursor: UsageIngestBatch['expectedCursor'],
  next: UsageCursorAdvance,
  events: UsageEvent[],
  reset = false,
) {
  return database.ingest({ expectedCursor, nextCursor: next, events, reset });
}

test('duplicate replay is idempotent and a stale batch advances neither events nor cursor', (t) => {
  const { database, sourcePath } = fixture(t);
  const firstCursor = nextCursor(sourcePath);
  const event = usageEvent(firstCursor.sourceId);
  const first = ingest(database, null, firstCursor, [event]);
  assert.equal(first.insertedEvents, 1);
  assert.equal(first.cursor.revision, 1);

  const secondCursor = nextCursor(sourcePath, {
    byteOffset: 20,
    fileSize: 20,
    guard: guard(2),
    discardingOversized: true,
  });
  const second = ingest(database, first.cursor, secondCursor, [{ ...event, inputTokens: 999 }]);
  assert.equal(second.insertedEvents, 0);
  assert.equal(second.cursor.revision, 2);
  assert.equal(database.cursor(sourcePath)?.discardingOversized, true);
  assert.equal(database.snapshot().lifetimeTokens, 150);

  const staleCursor = nextCursor(sourcePath, {
    byteOffset: 30,
    fileSize: 30,
    guard: guard(3),
  });
  assert.throws(
    () =>
      ingest(database, first.cursor, staleCursor, [
        usageEvent(firstCursor.sourceId, { dedupeKey: 'request:stale' }),
      ]),
    /cursor is stale/,
  );
  assert.equal(database.cursor(sourcePath)?.byteOffset, 20);
  assert.equal(database.snapshot().totals.events, 1);
});

test('opaque source cursor uses CAS and commits normalized events atomically', (t) => {
  const { database, sourcePath } = fixture(t);
  const firstCursor = opaqueCursor(sourcePath);
  const event = usageEvent(firstCursor.sourceId, {
    dedupeKey: 'opencode:message:1',
    harnessId: 'opencode',
    harnessDisplayName: 'OpenCode',
  });
  const first = database.ingestUsageSource({
    expectedCursor: null,
    nextCursor: firstCursor,
    reset: false,
    events: [event],
  });
  assert.equal(first.insertedEvents, 1);
  assert.equal(first.cursor.revision, 1);

  const advanced = opaqueCursor(sourcePath, {
    state: JSON.stringify({ fileIdentity: '1:1', tables: { message: 1 } }),
  });
  const second = database.ingestUsageSource({
    expectedCursor: first.cursor,
    nextCursor: advanced,
    reset: false,
    events: [event],
  });
  assert.equal(second.insertedEvents, 0);
  assert.equal(second.cursor.revision, 2);

  const staleBatch: OpaqueUsageIngestBatch = {
    expectedCursor: first.cursor,
    nextCursor: opaqueCursor(sourcePath, {
      state: JSON.stringify({ fileIdentity: '1:1', tables: { message: 2 } }),
    }),
    reset: false,
    events: [{ ...event, dedupeKey: 'opencode:message:2' }],
  };
  assert.throws(() => database.ingestUsageSource(staleBatch), /cursor is stale/);
  assert.deepEqual(database.usageSourceCursor(sourcePath, advanced.adapterName), second.cursor);
  assert.equal(database.snapshot().totals.events, 1);
});

test('rollups preserve unknown counts and rebuild days for an explicit timezone', (t) => {
  const { database, sourcePath } = fixture(t, 'America/Los_Angeles');
  const cursor = nextCursor(sourcePath, { byteOffset: 30, fileSize: 30 });
  const events = [
    usageEvent(cursor.sourceId, {
      dedupeKey: 'day:1',
      sessionId: 'session:1',
      providerCostMicrousd: 123,
    }),
    usageEvent(cursor.sourceId, {
      dedupeKey: 'day:2',
      sessionId: 'session:2',
      tsMs: Date.parse('2026-01-02T09:00:00.000Z'),
      model: null,
      inputTokens: null,
      outputTokens: null,
      cacheWriteTokens: null,
      cacheReadTokens: null,
      reasoningTokens: null,
      providerCostMicrousd: null,
      estimatedCostMicrousd: 456,
    }),
    usageEvent(cursor.sourceId, {
      dedupeKey: 'day:3',
      sessionId: 'session:3',
      tsMs: Date.parse('2026-01-03T09:00:00.000Z'),
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: null,
      cacheReadTokens: null,
      reasoningTokens: null,
    }),
  ];
  ingest(database, null, cursor, events);

  const local = database.snapshot();
  assert.equal(local.lifetimeTokens, 150, 'cache and reasoning subsets are not double counted');
  assert.equal(local.sessions, 0, 'harness usage does not create DROIDEX app sessions');
  assert.equal(local.currentStreak, 3);
  assert.equal(local.longestStreak, 3);
  assert.equal(local.peakDayTokens, 150);
  assert.deepEqual(local.days, [
    {
      date: '2026-01-01',
      tokens: 150,
      events: 1,
      tokensComplete: true,
      costMicrousd: 123,
      costComplete: true,
    },
    {
      date: '2026-01-02',
      tokens: 0,
      events: 1,
      tokensComplete: false,
      costMicrousd: null,
      costComplete: false,
    },
    {
      date: '2026-01-03',
      tokens: 0,
      events: 1,
      tokensComplete: true,
      costMicrousd: null,
      costComplete: false,
    },
  ]);
  assert.equal(local.totals.cacheWriteTokens, 0);
  assert.equal(local.totals.cacheReadTokens, 40);
  assert.equal(local.totals.reasoningTokens, 10);
  assert.equal(local.totals.providerCostMicrousd, 123);
  assert.equal(local.totals.estimatedCostMicrousd, null);
  assert.equal(local.totals.tokensComplete, false);
  assert.deepEqual(local.coverage.inputTokens, { known: 2, events: 3 });
  assert.deepEqual(local.coverage.cacheReadTokens, { known: 1, events: 3 });

  database.rebuildDaily('UTC');
  const utc = database.snapshot();
  assert.equal(utc.timeZone, 'UTC');
  assert.deepEqual(utc.days, [
    {
      date: '2026-01-02',
      tokens: 150,
      events: 2,
      tokensComplete: false,
      costMicrousd: 123,
      costComplete: false,
    },
    {
      date: '2026-01-03',
      tokens: 0,
      events: 1,
      tokensComplete: true,
      costMicrousd: null,
      costComplete: false,
    },
  ]);
  assert.equal(utc.totals.events, 3);
});

test('DROIDEX app sessions are idempotent, append-only, and separate from usage sessions', (t) => {
  const { database, databasePath, sourcePath } = fixture(t);
  assert.deepEqual(database.recordDroidexSessions(['app-2', 'app-1', 'app-1']), {
    insertedSessions: 2,
  });
  assert.deepEqual(database.recordDroidexSessions(['app-1']), { insertedSessions: 0 });
  assert.throws(() => database.recordDroidexSessions(['app-3', '']), /session ID is invalid/);
  assert.equal(database.snapshot().totals.events, 0);
  assert.deepEqual(database.snapshot().days, []);

  const cursor = nextCursor(sourcePath);
  ingest(database, null, cursor, [usageEvent(cursor.sourceId)]);
  const snapshot = database.snapshot();
  assert.equal(snapshot.sessions, 2);
  assert.equal(snapshot.harnesses.find((row) => row.id === 'codex')?.sessions, 1);
  assert.equal(snapshot.mostUsedHarness, 'codex');
  assert.equal(snapshot.harnesses[0]?.sessions, 1);
  database.rebuildDaily();
  assert.equal(database.snapshot().sessions, 2);

  const raw = new DatabaseSync(databasePath);
  assert.deepEqual(
    raw
      .prepare("SELECT name FROM pragma_table_info('droidex_session') ORDER BY cid")
      .all()
      .map((row) => row['name']),
    ['id'],
  );
  assert.throws(() => raw.prepare("UPDATE droidex_session SET id = 'other'").run(), /append-only/);
  assert.throws(() => raw.prepare('DELETE FROM droidex_session').run(), /append-only/);
  raw.close();
});

test('pricing uses the exact model and effective row before updating daily rollups', (t) => {
  const { database, databasePath, sourcePath } = fixture(t);
  const cursor = nextCursor(sourcePath);
  const base = {
    model: 'claude-sonnet-5-5',
    serviceTier: 'standard',
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 1_000_000,
    reasoningTokens: 0,
  } as const;
  ingest(database, null, cursor, [
    usageEvent(cursor.sourceId, {
      ...base,
      dedupeKey: 'price:before-change',
      tsMs: Date.parse('2026-10-06T12:00:00.000Z'),
    }),
    usageEvent(cursor.sourceId, {
      ...base,
      dedupeKey: 'price:after-change',
      tsMs: Date.parse('2026-10-08T12:00:00.000Z'),
    }),
    usageEvent(cursor.sourceId, {
      ...base,
      dedupeKey: 'price:before-launch',
      tsMs: Date.parse('2026-09-27T12:00:00.000Z'),
    }),
    usageEvent(cursor.sourceId, {
      ...base,
      dedupeKey: 'price:unofficial-alias',
      model: 'claude-sonnet-5-5[1m]',
      tsMs: Date.parse('2026-10-08T12:00:00.000Z'),
    }),
  ]);

  const raw = new DatabaseSync(databasePath);
  const rows = raw
    .prepare(
      `SELECT e.dedupe_key, e.estimated_cost_microusd, pv.value AS pricing_version
       FROM usage_event e
       LEFT JOIN usage_string pv ON pv.id = e.pricing_version
       ORDER BY e.id`,
    )
    .all()
    .map((row) => ({ ...row }));
  raw.close();
  assert.deepEqual(rows, [
    {
      dedupe_key: 'price:before-change',
      estimated_cost_microusd: 200_000,
      pricing_version: 'anthropic-2026-09-28-standard',
    },
    {
      dedupe_key: 'price:after-change',
      estimated_cost_microusd: 100_000,
      pricing_version: 'anthropic-2026-10-07-standard',
    },
    {
      dedupe_key: 'price:before-launch',
      estimated_cost_microusd: null,
      pricing_version: null,
    },
    {
      dedupe_key: 'price:unofficial-alias',
      estimated_cost_microusd: null,
      pricing_version: null,
    },
  ]);
  assert.equal(database.snapshot().totals.estimatedCostMicrousd, 300_000);
});

test('rebuild preserves stored estimates after catalog rates change', (t) => {
  const { database: seeding, databasePath, sourcePath } = fixture(t);
  const price = new DatabaseSync(databasePath);
  price
    .prepare(
      `INSERT INTO model_price (
        model, effective_from, pricing_version, input_microusd_per_mtok,
        output_microusd_per_mtok, cache_write_microusd_per_mtok,
        cache_read_microusd_per_mtok, max_standard_input_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('fixture-priced-model', 0, 'fixture-v1', 1_000_000, 0, 0, 0, null);
  price.close();
  // The ledger reads its price catalog when it opens.
  seeding.close();
  const database = new UsageDatabase({ databasePath, timeZone: 'UTC', now: () => NOW });
  t.after(() => {
    database.close();
  });
  const cursor = nextCursor(sourcePath, { byteOffset: 20, fileSize: 20 });
  ingest(database, null, cursor, [
    usageEvent(cursor.sourceId, {
      dedupeKey: 'catalog-correction',
      model: 'fixture-priced-model',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
    }),
    usageEvent(cursor.sourceId, {
      dedupeKey: 'provider-authoritative',
      model: 'fixture-priced-model',
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      providerCostMicrousd: 123,
    }),
  ]);
  assert.equal(database.snapshot().totals.estimatedCostMicrousd, 1_000_000);

  const correction = new DatabaseSync(databasePath);
  correction
    .prepare(
      `UPDATE model_price SET pricing_version = ?, input_microusd_per_mtok = ?
       WHERE model = ? AND effective_from = 0`,
    )
    .run('fixture-v2', 2_000_000, 'fixture-priced-model');
  const rawBefore = {
    ...correction
      .prepare(
        `SELECT e.estimated_cost_microusd, pv.value AS pricing_version
         FROM usage_event e
         LEFT JOIN usage_string pv ON pv.id = e.pricing_version
         WHERE e.dedupe_key = 'catalog-correction'`,
      )
      .get(),
  };
  correction.close();
  assert.deepEqual(rawBefore, {
    estimated_cost_microusd: 1_000_000,
    pricing_version: 'fixture-v1',
  });

  database.rebuildDaily();
  const rebuilt = database.snapshot();
  assert.equal(rebuilt.totals.estimatedCostMicrousd, 1_000_000);
  assert.equal(rebuilt.totals.providerCostMicrousd, 123);

  const verify = new DatabaseSync(databasePath);
  assert.deepEqual(
    {
      ...verify
        .prepare(
          `SELECT e.estimated_cost_microusd, pv.value AS pricing_version
           FROM usage_event e
           LEFT JOIN usage_string pv ON pv.id = e.pricing_version
           WHERE e.dedupe_key = 'catalog-correction'`,
        )
        .get(),
    },
    rawBefore,
  );
  verify.close();
});

test('system-timezone ledgers rebuild when the machine timezone changes', (t) => {
  const previousTimeZone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => {
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  });

  const { database, sourcePath } = fixture(t, null);
  const cursor = nextCursor(sourcePath);
  ingest(database, null, cursor, [usageEvent(cursor.sourceId)]);
  assert.deepEqual(database.snapshot().days, [
    {
      date: '2026-01-01',
      tokens: 150,
      events: 1,
      tokensComplete: true,
      costMicrousd: null,
      costComplete: false,
    },
  ]);

  process.env.TZ = 'UTC';
  const utc = database.snapshot();
  assert.equal(utc.timeZone, 'UTC');
  assert.deepEqual(utc.days, [
    {
      date: '2026-01-02',
      tokens: 150,
      events: 1,
      tokensComplete: true,
      costMicrousd: null,
      costComplete: false,
    },
  ]);
});

test('schema rejects mutation and version drift, and snapshots omit local identities', (t) => {
  const { database, databasePath, sourcePath } = fixture(t);
  const cursor = nextCursor(sourcePath);
  const event = usageEvent(cursor.sourceId, {
    dedupeKey: 'private-dedupe-key',
    sessionId: 'private-session-id',
    project: '/secret/workspace',
  });
  ingest(database, null, cursor, [event]);
  for (const path of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  const serialized = JSON.stringify(database.snapshot());
  for (const secret of [
    sourcePath,
    cursor.sourceId,
    event.dedupeKey,
    event.sessionId,
    event.project,
  ]) {
    assert.equal(serialized.includes(secret ?? ''), false);
  }

  const raw = new DatabaseSync(databasePath);
  assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.equal(raw.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
  assert.throws(() => raw.prepare("UPDATE usage_event SET model = 'other'").run(), /append-only/);
  assert.throws(() => raw.prepare('DELETE FROM usage_event').run(), /append-only/);
  raw.exec('DROP VIEW usage_totals');
  raw.close();

  database.close();
  assert.throws(
    () => new UsageDatabase({ databasePath, timeZone: 'UTC' }),
    /incomplete schema.*version 6.*remove it.*rebuild usage/i,
  );

  const futurePath = `${databasePath}.future`;
  const future = new DatabaseSync(futurePath);
  future.exec('PRAGMA user_version = 7');
  future.close();
  assert.throws(
    () => new UsageDatabase({ databasePath: futurePath, timeZone: 'UTC' }),
    /unsupported.*schema.*version 7.*remove it.*rebuild usage/i,
  );
});

test('migrates valid v4 usage database in place to the current schema with normalized strings and session index', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-usage-v4-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = join(dir, 'usage.sqlite');

  // Seed a current database first to reuse exact unchanged tables/views/triggers, then downgrade usage_event + version to v4.
  const seed = new UsageDatabase({ databasePath, timeZone: 'UTC' });
  seed.close();

  const raw = new DatabaseSync(databasePath);
  raw.exec(`
    PRAGMA foreign_keys = OFF;
    DROP INDEX usage_session_ended;
    DROP TRIGGER usage_event_no_update;
    DROP TRIGGER usage_event_no_delete;
    DROP TABLE usage_event;
    DROP TABLE usage_string;
    ALTER TABLE rollup_state DROP COLUMN pricing_fingerprint;
    CREATE TABLE usage_event (
      id INTEGER PRIMARY KEY, dedupe_key TEXT NOT NULL, harness_id TEXT NOT NULL REFERENCES harness(id),
      source_id TEXT NOT NULL, session_id TEXT, project TEXT, session_started_at INTEGER,
      ts INTEGER NOT NULL CHECK (ts >= 0),
      provider TEXT, model TEXT, service_tier TEXT, input_tokens INTEGER CHECK (input_tokens IS NULL OR (typeof(input_tokens) = 'integer' AND input_tokens >= 0)),output_tokens INTEGER CHECK (output_tokens IS NULL OR (typeof(output_tokens) = 'integer' AND output_tokens >= 0)),cache_write_tokens INTEGER CHECK (cache_write_tokens IS NULL OR (typeof(cache_write_tokens) = 'integer' AND cache_write_tokens >= 0)),cache_read_tokens INTEGER CHECK (cache_read_tokens IS NULL OR (typeof(cache_read_tokens) = 'integer' AND cache_read_tokens >= 0)),reasoning_tokens INTEGER CHECK (reasoning_tokens IS NULL OR (typeof(reasoning_tokens) = 'integer' AND reasoning_tokens >= 0)),provider_cost_microusd INTEGER CHECK (provider_cost_microusd IS NULL OR (typeof(provider_cost_microusd) = 'integer' AND provider_cost_microusd >= 0)),estimated_cost_microusd INTEGER CHECK (estimated_cost_microusd IS NULL OR (typeof(estimated_cost_microusd) = 'integer' AND estimated_cost_microusd >= 0)),cost_microusd INTEGER CHECK (cost_microusd IS NULL OR (typeof(cost_microusd) = 'integer' AND cost_microusd >= 0)), pricing_version TEXT,
      cache_write_1h_tokens INTEGER CHECK (cache_write_1h_tokens IS NULL OR cache_write_1h_tokens >= 0),
      UNIQUE (harness_id, dedupe_key),
      FOREIGN KEY (harness_id, session_id) REFERENCES usage_session(harness_id, id)
    );
    CREATE TRIGGER usage_event_no_update BEFORE UPDATE ON usage_event
      WHEN OLD.harness_id <> 'claude-code' OR
        NEW.id IS NOT OLD.id OR NEW.dedupe_key IS NOT OLD.dedupe_key OR NEW.harness_id IS NOT OLD.harness_id OR NEW.source_id IS NOT OLD.source_id OR NEW.session_id IS NOT OLD.session_id OR NEW.project IS NOT OLD.project OR NEW.session_started_at IS NOT OLD.session_started_at OR NEW.ts IS NOT OLD.ts OR NEW.provider IS NOT OLD.provider OR NEW.model IS NOT OLD.model OR NEW.service_tier IS NOT OLD.service_tier BEGIN
      SELECT RAISE(ABORT, 'usage_event is append-only'); END;
    CREATE TRIGGER usage_event_no_delete BEFORE DELETE ON usage_event BEGIN
      SELECT RAISE(ABORT, 'usage_event is append-only'); END;
    INSERT INTO harness (id, display_name) VALUES ('claude-code', 'Claude Code');
    INSERT INTO usage_session (harness_id, id, project, started_at, ended_at, turn_count)
      VALUES ('claude-code', 'sess-1', '/work/repo', 1700000000000, 1700000005000, 2);
    INSERT INTO usage_event (
      id, dedupe_key, harness_id, source_id, session_id, project, session_started_at, ts,
      provider, model, service_tier,
      input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, reasoning_tokens,
      provider_cost_microusd, estimated_cost_microusd, cost_microusd,
      pricing_version, cache_write_1h_tokens
    ) VALUES
      (1, 'k1', 'claude-code', 'src-a', 'sess-1', '/work/repo', 1700000000000, 1700000001000,
       'anthropic', 'claude-sonnet-4-5', 'standard', 100, 50, 0, 0, 0, 500, 500, 500, 'v1', NULL),
      (2, 'k2', 'claude-code', 'src-a', NULL, NULL, NULL, 1700000002000,
       'anthropic', 'claude-sonnet-4-5', NULL, 200, 100, 0, 0, 0, NULL, NULL, NULL, NULL, NULL);
    UPDATE rollup_state SET event_count = 0 WHERE id = 1;
    PRAGMA user_version = 4;
  `);
  raw.close();

  const migrated = new UsageDatabase({ databasePath, timeZone: 'UTC' });
  t.after(() => migrated.close());

  const snap = migrated.snapshot();
  assert.equal(snap.totals.events, 2);
  assert.equal(snap.totals.inputTokens, 300);
  assert.equal(snap.totals.outputTokens, 150);
  assert.equal(snap.harnesses[0]?.sessions, 1);

  const inspect = new DatabaseSync(databasePath);
  assert.equal(inspect.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.ok(
    inspect
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'usage_session_ended'",
      )
      .get(),
  );
  const migratedRows = inspect
    .prepare(
      `SELECT e.dedupe_key, s_src.value AS source_id, s_ses.value AS session_id,
              s_mod.value AS model, s_pv.value AS pricing_version
       FROM usage_event e
       JOIN usage_string s_src ON s_src.id = e.source_id
       LEFT JOIN usage_string s_ses ON s_ses.id = e.session_id
       LEFT JOIN usage_string s_mod ON s_mod.id = e.model
       LEFT JOIN usage_string s_pv ON s_pv.id = e.pricing_version
       ORDER BY e.id`,
    )
    .all()
    .map((r) => ({ ...r }));
  inspect.close();

  assert.deepEqual(migratedRows, [
    {
      dedupe_key: 'k1',
      source_id: 'src-a',
      session_id: 'sess-1',
      model: 'claude-sonnet-4-5',
      pricing_version: 'v1',
    },
    {
      dedupe_key: 'k2',
      source_id: 'src-a',
      session_id: null,
      model: 'claude-sonnet-4-5',
      pricing_version: null,
    },
  ]);

  // Also ensure a tampered v4 database is rejected rather than migrated.
  const tamperedPath = join(dir, 'tampered-v4.sqlite');
  const tampered = new DatabaseSync(tamperedPath);
  tampered.exec('PRAGMA user_version = 4');
  tampered.close();
  assert.throws(
    () => new UsageDatabase({ databasePath: tamperedPath, timeZone: 'UTC' }),
    /unsupported or incomplete schema.*version 4/i,
  );
});

test('reopening corrects Droid sums saved at the long-prompt rate and nothing else', (t) => {
  const { database, databasePath, sourcePath } = fixture(t);
  const cursor = nextCursor(sourcePath);
  const long = usageEvent(cursor.sourceId, {
    model: 'gpt-6.2-sol',
    tsMs: Date.parse('2026-12-19'),
    inputTokens: 300_000,
  });
  ingest(database, null, cursor, [
    long,
    { ...long, dedupeKey: 'request:2', harnessId: 'droid', harnessDisplayName: 'Droid' },
    {
      ...long,
      dedupeKey: 'request:3',
      harnessId: 'droid',
      harnessDisplayName: 'Droid',
      model: 'custom:removed',
    },
  ]);
  database.close();

  const raw = new DatabaseSync(databasePath);
  t.after(() => raw.close());
  const saved = () =>
    raw
      .prepare('SELECT estimated_cost_microusd AS cost FROM usage_event ORDER BY id')
      .all()
      .map((row) => Number(row.cost));
  const [codex, droid] = saved();
  assert.ok(codex && droid && codex > droid);
  // As 1.8.3 left it: every row at the long rate, one through an alias since removed.
  raw.exec(`
    UPDATE usage_event SET (estimated_cost_microusd, cost_microusd, pricing_version) =
      (SELECT estimated_cost_microusd, cost_microusd, pricing_version FROM usage_event WHERE id = 1);
    UPDATE rollup_state SET pricing_fingerprint = 'older';
  `);
  assert.deepEqual(saved(), [codex, codex, codex]);

  const reopened = new UsageDatabase({ databasePath, timeZone: 'UTC', now: () => NOW });
  assert.deepEqual(saved(), [codex, droid, codex]);
  assert.equal(reopened.snapshot().totals.estimatedCostMicrousd, codex + droid + codex);
  reopened.close();
});

test('v5 migrates in place and reprices only missing estimates when the fingerprint changes', (t) => {
  const { database, databasePath, sourcePath } = fixture(t);
  const cursor = nextCursor(sourcePath);
  const event = usageEvent(cursor.sourceId, {
    harnessId: 'droid',
    harnessDisplayName: 'Droid',
    model: 'custom:first',
    tsMs: Date.parse('2026-12-19'),
    providerCostMicrousd: 123,
  });
  ingest(database, null, cursor, [
    event,
    { ...event, dedupeKey: 'request:2', model: 'custom:second', providerCostMicrousd: null },
  ]);
  database.close();

  const raw = new DatabaseSync(databasePath);
  t.after(() => raw.close());
  raw.exec(`
    DROP TRIGGER usage_event_no_update;
    ALTER TABLE usage_event DROP COLUMN claude_terminal;
    ALTER TABLE rollup_state DROP COLUMN pricing_fingerprint;
    CREATE TRIGGER usage_event_no_update BEFORE UPDATE ON usage_event
      WHEN OLD.harness_id <> 'claude-code' OR
        NEW.id IS NOT OLD.id OR NEW.dedupe_key IS NOT OLD.dedupe_key OR
        NEW.harness_id IS NOT OLD.harness_id OR NEW.source_id IS NOT OLD.source_id OR
        NEW.session_id IS NOT OLD.session_id OR NEW.project IS NOT OLD.project OR
        NEW.session_started_at IS NOT OLD.session_started_at OR NEW.ts IS NOT OLD.ts OR
        NEW.provider IS NOT OLD.provider OR NEW.model IS NOT OLD.model OR
        NEW.service_tier IS NOT OLD.service_tier BEGIN
      SELECT RAISE(ABORT, 'usage_event is append-only'); END;
    PRAGMA user_version = 5;
  `);
  const aliases = new Map([['custom:first', 'claude-fable-5.1']]);
  const open = () => new UsageDatabase({ databasePath, timeZone: 'UTC', modelAliases: aliases });
  const prices = () =>
    raw
      .prepare(
        `
    SELECT s_mod.value, e.estimated_cost_microusd, e.cost_microusd, s_pv.value AS pricing_version
    FROM usage_event e
    LEFT JOIN usage_string s_mod ON s_mod.id = e.model
    LEFT JOIN usage_string s_pv ON s_pv.id = e.pricing_version
    ORDER BY e.id
  `,
      )
      .all()
      .map(Object.values);

  const migrated = open();
  assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.throws(() => raw.exec('UPDATE usage_event SET input_tokens = 999'), /append-only/);
  assert.throws(
    () => raw.exec('UPDATE usage_event SET provider_cost_microusd = 999'),
    /append-only/,
  );
  assert.deepEqual(prices(), [
    ['custom:first', 3110, 123, 'anthropic-2026-09-01-standard'],
    ['custom:second', null, null, null],
  ]);
  assert.equal(migrated.snapshot().totals.estimatedCostMicrousd, 3110);
  migrated.close();

  raw.exec(
    "UPDATE usage_event SET estimated_cost_microusd = NULL, pricing_version = NULL WHERE model = (SELECT id FROM usage_string WHERE value = 'custom:first')",
  );
  const reopened = open();
  assert.deepEqual(prices()[0], ['custom:first', null, 123, null]);
  reopened.close();

  aliases.set('custom:second', 'gpt-6.2-sol');
  const repriced = open();
  assert.deepEqual(prices(), [
    ['custom:first', 3110, 123, 'anthropic-2026-09-01-standard'],
    ['custom:second', 624, 624, 'openai-2026-11-17-standard-short'],
  ]);
  assert.equal(repriced.snapshot().totals.estimatedCostMicrousd, 3734);
  repriced.close();

  aliases.set('custom:first', 'claude-fable-5-2');
  const changedAlias = open();
  assert.deepEqual(prices()[0], ['custom:first', 3110, 123, 'anthropic-2026-09-01-standard']);
  changedAlias.close();
});
