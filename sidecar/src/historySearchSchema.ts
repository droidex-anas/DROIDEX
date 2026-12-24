import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { numberValue, stringValue } from './values.js';

const SEARCH_INDEX_VERSION = 5;
const MIN_COMPRESS_BYTES = 128;
const MAX_TRIGRAMS_PER_QUERY = 32;

export class HistorySearchUnavailableError extends Error {
  readonly code = 'history.search_unavailable' as const;

  constructor(
    message = 'This host SQLite build does not include FTS5, so derived history search cannot start. ' +
      'Canonical session history is stored and durable. Rebuild Node with SQLite FTS5 enabled to restore search.',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'HistorySearchUnavailableError';
  }
}

function isMissingFts5Module(error: unknown): boolean {
  return error instanceof Error && /no such module:\s*fts5/i.test(error.message);
}

export function isHistorySearchUnavailableError(
  error: unknown,
): error is HistorySearchUnavailableError {
  return (
    error instanceof HistorySearchUnavailableError ||
    (error instanceof Error && error.name === 'HistorySearchUnavailableError')
  );
}

const SQLITE_FTS5_UNAVAILABLE_REASON = 'SQLite FTS5 is unavailable on this host';

function sqliteSupportsFts5(): boolean {
  const db = new DatabaseSync(':memory:');
  try {
    probeFts5(db);
    return true;
  } catch (error) {
    if (error instanceof HistorySearchUnavailableError) return false;
    throw error;
  } finally {
    db.close();
  }
}

export function sqliteFts5UnavailableSkipReason(): false | string {
  return sqliteSupportsFts5() ? false : SQLITE_FTS5_UNAVAILABLE_REASON;
}

export function encodeSearchAuthor(author: 'user' | 'assistant'): number {
  return author === 'user' ? 0 : 1;
}

export function decodeSearchAuthor(value: unknown): 'user' | 'assistant' | null {
  if (value === 0) return 'user';
  if (value === 1) return 'assistant';
  return null;
}

export function encodeSearchText(text: string): string | Uint8Array {
  if (text.length < MIN_COMPRESS_BYTES) return text;
  const raw = Buffer.from(text, 'utf8');
  if (raw.byteLength < MIN_COMPRESS_BYTES) return text;
  const compressed = deflateRawSync(raw, { level: 6 });
  return compressed.byteLength < raw.byteLength ? compressed : text;
}

export function decodeSearchText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) {
    try {
      return inflateRawSync(value).toString('utf8');
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// `detail='none'` drops FTS5 positional lists (saving ~85% of index size), so
// multi-token phrase queries are unsupported. Intersecting the query's unique
// 3-codepoint trigrams narrows candidates through the trigram index, and the
// reader verifies the exact substring on each returned row.
export function buildTrigramMatchQuery(queryLower: string): string | null {
  const chars = Array.from(queryLower);
  if (chars.length < 3) return null;
  const trigrams = new Set<string>();
  for (let i = 0; i <= chars.length - 3; i += 1) {
    trigrams.add(chars.slice(i, i + 3).join(''));
    if (trigrams.size >= MAX_TRIGRAMS_PER_QUERY) break;
  }
  return [...trigrams].map((tri) => `"${tri.replaceAll('"', '""')}"`).join(' AND ');
}

export function initializeHistorySearchSchema(db: DatabaseSync): void {
  // Probe before dropping existing search tables so a missing FTS5 module cannot
  // destroy a derived index that another SQLite build could still read.
  probeFts5(db);
  const hasMetadata = hasExactColumns(db, 'history_search_metadata', ['key', 'value']);
  const version = hasMetadata
    ? (db.prepare("SELECT value FROM history_search_metadata WHERE key = 'version'").get() as
        | { value?: unknown }
        | undefined)
    : undefined;
  const ftsSchema = db
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'history_search_fts'")
    .get() as { sql?: unknown } | undefined;
  const ftsSql = stringValue(ftsSchema?.sql)?.toLowerCase().replace(/\s+/g, ' ');
  const isCanonical =
    numberValue(version?.value) === SEARCH_INDEX_VERSION &&
    hasExactColumns(db, 'history_search_state', [
      'provider_id',
      'provider_session_id',
      'path',
      'birthtime_ms',
      'mtime_ms',
      'size_bytes',
      'indexed_bytes',
      'updated_at',
      'tail_fingerprint',
    ]) &&
    hasExactColumns(db, 'history_search_rows', [
      'rowid',
      'provider_id',
      'source_offset',
      'event_index',
      'author',
      'ts',
      'text',
    ]) &&
    hasExactColumns(db, 'history_search_fts', ['text']) &&
    ftsSql?.includes('using fts5') === true &&
    ftsSql.includes("tokenize='trigram'") &&
    ftsSql.includes("content=''") &&
    ftsSql.includes('contentless_delete=1') &&
    ftsSql.includes("detail='none'");
  let hadOldTables = false;
  if (!isCanonical) {
    hadOldTables =
      db
        .prepare(
          "SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name IN ('history_search_fts', 'history_search_rows', 'history_search_state') LIMIT 1",
        )
        .get() !== undefined;
    db.exec(`
      DROP TABLE IF EXISTS history_search_fts;
      DROP TABLE IF EXISTS history_search_rows;
      DROP TABLE IF EXISTS history_search_state;
      DROP TABLE IF EXISTS history_search_metadata;
    `);
  }
  ensureIncrementalAutoVacuum(db, hadOldTables);
  db.exec(`
    CREATE TABLE IF NOT EXISTS history_search_metadata (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history_search_state (
      provider_id INTEGER PRIMARY KEY,
      provider_session_id TEXT NOT NULL UNIQUE,
      path TEXT NOT NULL,
      birthtime_ms REAL NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      indexed_bytes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      tail_fingerprint TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history_search_rows (
      rowid INTEGER PRIMARY KEY,
      provider_id INTEGER NOT NULL,
      source_offset INTEGER NOT NULL,
      event_index INTEGER NOT NULL,
      author INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      text NOT NULL,
      UNIQUE (provider_id, source_offset, event_index)
    );
    CREATE INDEX IF NOT EXISTS history_search_rows_provider
      ON history_search_rows (provider_id, rowid);
    CREATE VIRTUAL TABLE IF NOT EXISTS history_search_fts USING fts5(
      text,
      tokenize='trigram',
      content='',
      contentless_delete=1,
      detail='none'
    );
    INSERT INTO history_search_metadata (key, value)
    VALUES ('version', ${String(SEARCH_INDEX_VERSION)})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value;
  `);
}

function ensureIncrementalAutoVacuum(db: DatabaseSync, forceVacuum: boolean): void {
  const autoVacuum = numberValue(
    (db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum?: unknown } | undefined)?.auto_vacuum,
  );
  const needsModeSwitch = autoVacuum !== 2;
  if (!needsModeSwitch && !forceVacuum) return;
  try {
    if (needsModeSwitch) db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    const pageCount =
      numberValue(
        (db.prepare('PRAGMA page_count').get() as { page_count?: unknown } | undefined)?.page_count,
      ) ?? 0;
    // Switching auto_vacuum on a populated database takes effect only after VACUUM.
    if (forceVacuum || (needsModeSwitch && pageCount > 0)) {
      db.exec('VACUUM');
    }
  } catch {
    // Best-effort space reclamation; keep search usable if VACUUM fails (e.g. low disk).
  }
}

export function searchHistoryMatchesSql(options?: { withMinTs?: boolean }): string {
  const minTsClause = options?.withMinTs ? '\n    AND r.ts >= ?' : '';
  return `
    SELECT
      r.rowid AS row_id,
      s.provider_session_id,
      r.author,
      r.ts,
      s.updated_at AS session_updated_at
    FROM history_search_fts
    JOIN history_search_rows AS r ON r.rowid = history_search_fts.rowid
    JOIN history_search_state AS s ON s.provider_id = r.provider_id
    WHERE history_search_fts MATCH ?${minTsClause}
    ORDER BY s.updated_at DESC, r.provider_id ASC, r.ts DESC
  `;
}

export function searchHistoryRowTextSql(): string {
  return 'SELECT text FROM history_search_rows WHERE rowid = ?';
}

function probeFts5(db: DatabaseSync): void {
  try {
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS droidex_fts5_probe USING fts5(x)');
    db.exec('DROP TABLE IF EXISTS droidex_fts5_probe');
  } catch (error) {
    if (isMissingFts5Module(error)) throw new HistorySearchUnavailableError();
    throw error;
  }
}

function hasExactColumns(db: DatabaseSync, table: string, expected: string[]): boolean {
  const columns = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => stringValue((row as { name: unknown }).name));
  return (
    columns.length === expected.length &&
    expected.every((column, index) => columns[index] === column)
  );
}
