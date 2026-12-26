import type { DatabaseSync, StatementSync } from 'node:sqlite';

export const CURSOR_GUARD_BYTES = 64;
export const SUM_COLUMNS = [
  'input_tokens',
  'output_tokens',
  'cache_write_tokens',
  'cache_read_tokens',
  'reasoning_tokens',
  'provider_cost_microusd',
  'estimated_cost_microusd',
  'cost_microusd',
] as const;

type SchemaVersion = 4 | 5 | 6;
const SCHEMA_VERSION = 6;
const IDENTITY_COLUMNS = [
  'id',
  'dedupe_key',
  'harness_id',
  'source_id',
  'session_id',
  'project',
  'session_started_at',
  'ts',
  'provider',
  'model',
  'service_tier',
];
const immutableColumns = (columns: readonly string[]) =>
  columns.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(' OR ');
const V5_UPDATE_TRIGGER = `CREATE TRIGGER usage_event_no_update BEFORE UPDATE ON usage_event
  WHEN OLD.harness_id <> 'claude-code' OR
    ${immutableColumns(IDENTITY_COLUMNS)} BEGIN
  SELECT RAISE(ABORT, 'usage_event is append-only'); END`;
const UPDATE_TRIGGER = `CREATE TRIGGER usage_event_no_update BEFORE UPDATE ON usage_event
  WHEN ${immutableColumns(IDENTITY_COLUMNS)} OR
    (OLD.harness_id <> 'claude-code' AND (${immutableColumns([
      ...SUM_COLUMNS.slice(0, 6),
      'cache_write_1h_tokens',
      'claude_terminal',
    ])})) BEGIN
  SELECT RAISE(ABORT, 'usage_event is append-only'); END`;
export const DELETE_TRIGGER = `CREATE TRIGGER usage_event_no_delete BEFORE DELETE ON usage_event BEGIN
  SELECT RAISE(ABORT, 'usage_event is append-only'); END`;
const DROIDEX_SESSION_UPDATE_TRIGGER = `CREATE TRIGGER droidex_session_no_update BEFORE UPDATE ON droidex_session BEGIN
  SELECT RAISE(ABORT, 'droidex_session is append-only'); END`;
const DROIDEX_SESSION_DELETE_TRIGGER = `CREATE TRIGGER droidex_session_no_delete BEFORE DELETE ON droidex_session BEGIN
  SELECT RAISE(ABORT, 'droidex_session is append-only'); END`;
const CLAUDE_TERMINAL_COLUMN =
  'claude_terminal INTEGER NOT NULL DEFAULT 0 CHECK (claude_terminal IN (0, 1))';
const SESSION_MODEL_INDEX =
  'CREATE INDEX usage_session_model_model ON usage_session_model(model) WHERE model IS NOT NULL';
const SESSION_ENDED_INDEX =
  'CREATE INDEX usage_session_ended ON usage_session(harness_id) WHERE ended_at IS NOT NULL';

export function initializeUsageSchema(db: DatabaseSync, databasePath: string): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA mmap_size = 67108864;
  `);
  const version = pragmaNumber(db, 'PRAGMA user_version', 'user_version');
  const tableCount = pragmaNumber(
    db,
    "SELECT COUNT(*) AS value FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    'value',
  );
  if (version === 0 && tableCount === 0) {
    createSchema(db);
    return;
  }
  if (version === 4) {
    assertSchema(db, databasePath, 4);
    migrateV4ToV5(db);
  }
  if (pragmaNumber(db, 'PRAGMA user_version', 'user_version') === 5) {
    assertSchema(db, databasePath, 5);
    migrateV5ToV6(db);
  }
  assertSchema(db, databasePath, SCHEMA_VERSION);
}

export function dailyUpsertSql(): string {
  const columns = SUM_COLUMNS.flatMap((name) => [name, `${name}_known_events`]);
  const updates = SUM_COLUMNS.flatMap((name) => [
    `${name} = CASE WHEN usage_daily.${name} IS NULL THEN excluded.${name} WHEN excluded.${name} IS NULL THEN usage_daily.${name} ELSE usage_daily.${name} + excluded.${name} END`,
    `${name}_known_events = usage_daily.${name}_known_events + excluded.${name}_known_events`,
  ]);
  return `INSERT INTO usage_daily (day, harness_id, model_key, model, event_count, ${columns.join(',')})
    VALUES (${Array.from({ length: 5 + columns.length }, () => '?').join(',')})
    ON CONFLICT(day, harness_id, model_key) DO UPDATE SET
      event_count = usage_daily.event_count + 1, ${updates.join(',')}`;
}

function createSchema(db: DatabaseSync): void {
  db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  const tables = usageTableSql(SCHEMA_VERSION);
  const createTables = Object.values(tables)
    .map((sql) => `${sql};`)
    .join('\n');
  db.exec(`
    BEGIN IMMEDIATE;
    ${createTables}
    ${SESSION_MODEL_INDEX};
    ${SESSION_ENDED_INDEX};
    ${UPDATE_TRIGGER};
    ${DELETE_TRIGGER};
    ${DROIDEX_SESSION_UPDATE_TRIGGER};
    ${DROIDEX_SESSION_DELETE_TRIGGER};
    ${usageTotalsViewSql()};
    PRAGMA user_version = ${String(SCHEMA_VERSION)};
    COMMIT;
  `);
}

function hasValidSchemaObjects(db: DatabaseSync, version: SchemaVersion): boolean {
  const tables = usageTableSql(version);
  return (
    !Object.entries(tables).some(([name, sql]) => !hasSqlObject(db, 'table', name, sql)) &&
    hasSqlObject(db, 'index', 'usage_session_model_model', SESSION_MODEL_INDEX) &&
    (version < 5 || hasSqlObject(db, 'index', 'usage_session_ended', SESSION_ENDED_INDEX)) &&
    hasSqlObject(
      db,
      'trigger',
      'usage_event_no_update',
      version < 6 ? V5_UPDATE_TRIGGER : UPDATE_TRIGGER,
    ) &&
    hasSqlObject(db, 'trigger', 'usage_event_no_delete', DELETE_TRIGGER) &&
    hasSqlObject(db, 'trigger', 'droidex_session_no_update', DROIDEX_SESSION_UPDATE_TRIGGER) &&
    hasSqlObject(db, 'trigger', 'droidex_session_no_delete', DROIDEX_SESSION_DELETE_TRIGGER) &&
    hasSqlObject(db, 'view', 'usage_totals', usageTotalsViewSql())
  );
}

function assertSchema(db: DatabaseSync, databasePath: string, version: SchemaVersion): void {
  const found = pragmaNumber(db, 'PRAGMA user_version', 'user_version');
  if (found !== version || !hasValidSchemaObjects(db, version)) {
    throw schemaError(databasePath, found);
  }
}

function migrateV5ToV6(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE usage_event ADD COLUMN ${CLAUDE_TERMINAL_COLUMN};
      ALTER TABLE rollup_state ADD COLUMN pricing_fingerprint TEXT;
      DROP TRIGGER usage_event_no_update;
      ${UPDATE_TRIGGER};
      PRAGMA user_version = 6;
      COMMIT;
    `);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrateV4ToV5(db: DatabaseSync): void {
  const v5Tables = usageTableSql(5);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DROP TRIGGER usage_event_no_update;
      DROP TRIGGER usage_event_no_delete;
      ${v5Tables.usage_string};
      INSERT OR IGNORE INTO usage_string (value)
        SELECT source_id FROM usage_event WHERE source_id IS NOT NULL
        UNION SELECT session_id FROM usage_event WHERE session_id IS NOT NULL
        UNION SELECT project FROM usage_event WHERE project IS NOT NULL
        UNION SELECT provider FROM usage_event WHERE provider IS NOT NULL
        UNION SELECT model FROM usage_event WHERE model IS NOT NULL
        UNION SELECT service_tier FROM usage_event WHERE service_tier IS NOT NULL
        UNION SELECT pricing_version FROM usage_event WHERE pricing_version IS NOT NULL;
      ALTER TABLE usage_event RENAME TO usage_event_v4;
      ${v5Tables.usage_event};
      INSERT INTO usage_event (
        id, dedupe_key, harness_id, source_id, session_id, project, session_started_at, ts,
        provider, model, service_tier,
        ${SUM_COLUMNS.join(', ')},
        pricing_version, cache_write_1h_tokens
      )
      SELECT
        e.id, e.dedupe_key, e.harness_id,
        s_src.id, s_ses.id, s_prj.id, e.session_started_at, e.ts,
        s_prv.id, s_mod.id, s_tier.id,
        ${SUM_COLUMNS.map((column) => `e.${column}`).join(', ')},
        s_pv.id, e.cache_write_1h_tokens
      FROM usage_event_v4 e
      JOIN usage_string s_src ON s_src.value = e.source_id
      LEFT JOIN usage_string s_ses ON s_ses.value = e.session_id
      LEFT JOIN usage_string s_prj ON s_prj.value = e.project
      LEFT JOIN usage_string s_prv ON s_prv.value = e.provider
      LEFT JOIN usage_string s_mod ON s_mod.value = e.model
      LEFT JOIN usage_string s_tier ON s_tier.value = e.service_tier
      LEFT JOIN usage_string s_pv ON s_pv.value = e.pricing_version;
      DROP TABLE usage_event_v4;
      ${V5_UPDATE_TRIGGER};
      ${DELETE_TRIGGER};
      ${SESSION_ENDED_INDEX};
      PRAGMA user_version = 5;
      COMMIT;
    `);
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original SQLite failure.
    }
    throw error;
  }
  try {
    db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    db.exec('VACUUM');
  } catch {
    // Best-effort space reclamation; keep the committed v5 ledger usable if VACUUM fails.
  }
}

function usageTableSql(version: SchemaVersion): Record<string, string> {
  const nullableIntegers = SUM_COLUMNS.map(
    (name) =>
      `${name} INTEGER CHECK (${name} IS NULL OR (typeof(${name}) = 'integer' AND ${name} >= 0))`,
  ).join(',');
  const dailyIntegers = SUM_COLUMNS.map(
    (name) =>
      `${name} INTEGER CHECK (${name} IS NULL OR ${name} >= 0), ${name}_known_events INTEGER NOT NULL CHECK (${name}_known_events >= 0)`,
  ).join(',');
  const usageEventSql =
    version === 4
      ? `CREATE TABLE usage_event (
      id INTEGER PRIMARY KEY, dedupe_key TEXT NOT NULL, harness_id TEXT NOT NULL REFERENCES harness(id),
      source_id TEXT NOT NULL, session_id TEXT, project TEXT, session_started_at INTEGER,
      ts INTEGER NOT NULL CHECK (ts >= 0),
      provider TEXT, model TEXT, service_tier TEXT, ${nullableIntegers}, pricing_version TEXT,
      cache_write_1h_tokens INTEGER CHECK (cache_write_1h_tokens IS NULL OR cache_write_1h_tokens >= 0),
      UNIQUE (harness_id, dedupe_key),
      FOREIGN KEY (harness_id, session_id) REFERENCES usage_session(harness_id, id)
    )`
      : `CREATE TABLE usage_event (
      id INTEGER PRIMARY KEY, dedupe_key TEXT NOT NULL, harness_id TEXT NOT NULL REFERENCES harness(id),
      source_id INTEGER NOT NULL REFERENCES usage_string(id),
      session_id INTEGER REFERENCES usage_string(id),
      project INTEGER REFERENCES usage_string(id),
      session_started_at INTEGER,
      ts INTEGER NOT NULL CHECK (ts >= 0),
      provider INTEGER REFERENCES usage_string(id),
      model INTEGER REFERENCES usage_string(id),
      service_tier INTEGER REFERENCES usage_string(id),
      ${nullableIntegers},
      pricing_version INTEGER REFERENCES usage_string(id),
      cache_write_1h_tokens INTEGER CHECK (cache_write_1h_tokens IS NULL OR cache_write_1h_tokens >= 0),${version >= 6 ? ` ${CLAUDE_TERMINAL_COLUMN},` : ''}
      UNIQUE (harness_id, dedupe_key)
    )`;
  const tables: Record<string, string> = {
    droidex_session: 'CREATE TABLE droidex_session (id TEXT PRIMARY KEY)',
    harness: 'CREATE TABLE harness (id TEXT PRIMARY KEY, display_name TEXT NOT NULL)',
    usage_session: `CREATE TABLE usage_session (
      harness_id TEXT NOT NULL REFERENCES harness(id), id TEXT NOT NULL,
      project TEXT, started_at INTEGER, ended_at INTEGER,
      turn_count INTEGER CHECK (turn_count IS NULL OR turn_count >= 0),
      PRIMARY KEY (harness_id, id)
    )`,
    usage_session_model: `CREATE TABLE usage_session_model (
      harness_id TEXT NOT NULL, session_id TEXT NOT NULL, model_key TEXT NOT NULL, model TEXT,
      PRIMARY KEY (harness_id, session_id, model_key),
      FOREIGN KEY (harness_id, session_id) REFERENCES usage_session(harness_id, id),
      CHECK ((model IS NULL AND model_key = '') OR model_key = model)
    )`,
    ...(version >= 5
      ? {
          usage_string:
            'CREATE TABLE usage_string (id INTEGER PRIMARY KEY, value TEXT NOT NULL UNIQUE)',
        }
      : {}),
    usage_event: usageEventSql,
    model_price: modelPriceTableSql(),
    ingest_cursor: `CREATE TABLE ingest_cursor (
      source_path TEXT PRIMARY KEY, source_id TEXT NOT NULL, file_identity TEXT NOT NULL,
      byte_offset INTEGER NOT NULL CHECK (byte_offset >= 0), file_size INTEGER NOT NULL CHECK (file_size >= byte_offset),
      mtime_ms INTEGER NOT NULL CHECK (mtime_ms >= 0), guard BLOB NOT NULL CHECK (length(guard) = ${String(CURSOR_GUARD_BYTES)}),
      parser_name TEXT NOT NULL, parser_version INTEGER NOT NULL CHECK (parser_version > 0),
      parser_state TEXT NOT NULL, discarding_oversized INTEGER NOT NULL CHECK (discarding_oversized IN (0, 1)),
      revision INTEGER NOT NULL CHECK (revision > 0)
    )`,
    usage_source_cursor: `CREATE TABLE usage_source_cursor (
      source_path TEXT NOT NULL, source_id TEXT NOT NULL, adapter_name TEXT NOT NULL,
      adapter_version INTEGER NOT NULL CHECK (adapter_version > 0), state TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0), PRIMARY KEY (adapter_name, source_path)
    )`,
    usage_daily: `CREATE TABLE usage_daily (
      day TEXT NOT NULL, harness_id TEXT NOT NULL REFERENCES harness(id), model_key TEXT NOT NULL,
      model TEXT, event_count INTEGER NOT NULL CHECK (event_count > 0), ${dailyIntegers},
      PRIMARY KEY (day, harness_id, model_key),
      CHECK ((model IS NULL AND model_key = '') OR model_key = model)
    )`,
    rollup_state: `CREATE TABLE rollup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), timezone TEXT NOT NULL,
      event_count INTEGER NOT NULL CHECK (event_count >= 0), first_event_at INTEGER,
      updated_at INTEGER NOT NULL,${version >= 6 ? ' pricing_fingerprint TEXT,' : ''}
      CHECK (first_event_at IS NULL OR first_event_at >= 0)
    )`,
  };
  return tables;
}

function modelPriceTableSql(): string {
  return `CREATE TABLE model_price (
    model TEXT NOT NULL, effective_from INTEGER NOT NULL CHECK (effective_from >= 0),
    pricing_version TEXT NOT NULL,
    input_microusd_per_mtok INTEGER CHECK (input_microusd_per_mtok IS NULL OR input_microusd_per_mtok >= 0),
    output_microusd_per_mtok INTEGER CHECK (output_microusd_per_mtok IS NULL OR output_microusd_per_mtok >= 0),
    cache_write_microusd_per_mtok INTEGER CHECK (cache_write_microusd_per_mtok IS NULL OR cache_write_microusd_per_mtok >= 0),
    cache_read_microusd_per_mtok INTEGER CHECK (cache_read_microusd_per_mtok IS NULL OR cache_read_microusd_per_mtok >= 0),
    max_standard_input_tokens INTEGER CHECK (max_standard_input_tokens IS NULL OR max_standard_input_tokens > 0),
    PRIMARY KEY (model, effective_from)
  )`;
}

function hasSqlObject(db: DatabaseSync, type: string, name: string, expected: string): boolean {
  const sql = db
    .prepare('SELECT sql FROM sqlite_schema WHERE type = ? AND name = ?')
    .get(type, name)?.sql;
  return typeof sql === 'string' && normalizeSql(sql) === normalizeSql(expected);
}

function usageTotalsViewSql(): string {
  const totals = SUM_COLUMNS.map(
    (name) => `SUM(${name}) AS ${name}, COALESCE(SUM(${name}_known_events), 0) AS ${name}_known`,
  ).join(',');
  return `CREATE VIEW usage_totals AS SELECT COALESCE(SUM(event_count), 0) AS events, ${totals} FROM usage_daily`;
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().toLowerCase();
}

function pragmaNumber(db: DatabaseSync, sql: string, key: string): number {
  const value = db.prepare(sql).get()?.[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error('Usage database metadata is corrupt.');
  }
  return value;
}

function schemaError(databasePath: string, version: number): Error {
  return new Error(
    `Usage database ${databasePath} has an unsupported or incomplete schema (version ${String(version)}). Back it up, remove it, and restart DROIDEX to rebuild usage from local harness logs.`,
  );
}

const MAX_STRING_CACHE_ENTRIES = 10_000;

export class UsageStringTable {
  private readonly cache = new Map<string, number>();
  private readonly selectId: StatementSync;
  private readonly insertValue: StatementSync;

  constructor(db: DatabaseSync) {
    this.selectId = db.prepare('SELECT id FROM usage_string WHERE value = ?');
    this.insertValue = db.prepare('INSERT OR IGNORE INTO usage_string (value) VALUES (?)');
  }

  intern(value: string): number {
    const cached = this.cache.get(value);
    if (cached !== undefined) return cached;
    let row = this.selectId.get(value);
    if (!row) {
      this.insertValue.run(value);
      row = this.selectId.get(value);
    }
    const id = row?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) {
      throw new Error('Usage string dictionary is corrupt.');
    }
    if (this.cache.size >= MAX_STRING_CACHE_ENTRIES) this.cache.clear();
    this.cache.set(value, id);
    return id;
  }

  internNullable(value: string | null): number | null {
    return value === null ? null : this.intern(value);
  }

  clear(): void {
    this.cache.clear();
  }
}
