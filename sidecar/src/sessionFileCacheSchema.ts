import type { DatabaseSync } from 'node:sqlite';

import { PERMISSION_SEMANTICS_REVISION } from './permissionSemantics.js';
import {
  migrateCachedSessionSummary,
  parseCachedSessionSummary,
  serializeCachedSessionSummary,
  SESSION_FILE_SUMMARY_CACHE_VERSION,
} from './sessionFileSummaryCache.js';
import { stringValue } from './values.js';

const CACHE_COLUMNS = [
  'provider_session_id',
  'path',
  'birthtime_ms',
  'mtime_ms',
  'size_bytes',
  'settings_mtime_ms',
  'summary_json',
  'launch_settings_json',
  'native_binding_json',
];

const METADATA_COLUMNS = [
  'id',
  'revision',
  'permission_semantics_revision',
  'summary_cache_version',
];

export function initializeSessionFileCacheSchema(db: DatabaseSync): void {
  const hasCanonicalStructure =
    hasExactColumns(db, 'session_file_cache', CACHE_COLUMNS) &&
    hasExactColumns(db, 'session_file_cache_metadata', METADATA_COLUMNS);
  const metadata = hasCanonicalStructure
    ? (db
        .prepare(
          'SELECT permission_semantics_revision, summary_cache_version FROM session_file_cache_metadata WHERE id = 1',
        )
        .get() as
        | { permission_semantics_revision?: unknown; summary_cache_version?: unknown }
        | undefined)
    : undefined;
  const hasCanonicalPermissions =
    metadata?.permission_semantics_revision === PERMISSION_SEMANTICS_REVISION;
  const hasCanonicalSummaryVersion =
    metadata?.summary_cache_version === SESSION_FILE_SUMMARY_CACHE_VERSION;

  if (hasCanonicalStructure && hasCanonicalPermissions && !hasCanonicalSummaryVersion) {
    migrateSessionFileCacheVersion(db);
  } else if (!hasCanonicalStructure || !hasCanonicalPermissions) {
    db.exec(`
      DROP TABLE IF EXISTS session_file_cache;
      DROP TABLE IF EXISTS session_file_cache_metadata;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_file_cache (
      provider_session_id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      birthtime_ms REAL NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      settings_mtime_ms REAL,
      summary_json TEXT,
      launch_settings_json TEXT,
      native_binding_json TEXT
    );
    CREATE TABLE IF NOT EXISTS session_file_cache_metadata (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL,
      permission_semantics_revision INTEGER NOT NULL,
      summary_cache_version INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO session_file_cache_metadata (id, revision, permission_semantics_revision, summary_cache_version)
      VALUES (1, 0, ${String(PERMISSION_SEMANTICS_REVISION)}, ${String(SESSION_FILE_SUMMARY_CACHE_VERSION)});
  `);
}

// Preserve valid admitted summaries across summary_cache_version bumps while
// invalidating their file freshness keys so files still on disk refresh on boot
// and missing-transcript owned chats stay retained.
function migrateSessionFileCacheVersion(db: DatabaseSync): void {
  const rows = db
    .prepare('SELECT provider_session_id, summary_json FROM session_file_cache')
    .all() as { provider_session_id: unknown; summary_json: unknown }[];
  const update = db.prepare(
    'UPDATE session_file_cache SET summary_json = ?, mtime_ms = -1, size_bytes = -1 WHERE provider_session_id = ?',
  );
  const remove = db.prepare('DELETE FROM session_file_cache WHERE provider_session_id = ?');
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const id = stringValue(row.provider_session_id);
      if (!id) continue;
      const summary =
        parseCachedSessionSummary(row.summary_json) ??
        migrateCachedSessionSummary(row.summary_json);
      if (summary) {
        update.run(serializeCachedSessionSummary(summary), id);
      } else {
        remove.run(id);
      }
    }
    db.prepare(
      `UPDATE session_file_cache_metadata
       SET summary_cache_version = ?, revision = revision + 1
       WHERE id = 1`,
    ).run(SESSION_FILE_SUMMARY_CACHE_VERSION);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure and rethrow original error.
    }
    throw error;
  }
}

function hasExactColumns(db: DatabaseSync, table: string, expected: readonly string[]): boolean {
  const columns = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => stringValue((row as { name: unknown }).name));
  return (
    columns.length === expected.length &&
    expected.every((column, index) => columns[index] === column)
  );
}
