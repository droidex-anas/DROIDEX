import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { SearchableSessionFileEntry } from './sessionFileCache.js';
import { HistorySearchReader } from './historySearchReader.js';
import {
  encodeSearchAuthor,
  encodeSearchText,
  initializeHistorySearchSchema,
} from './historySearchSchema.js';
import {
  readSessionSearchSlice,
  sessionSearchFingerprint,
  type SessionSearchSlice,
} from './sessionSearch.js';
import type { SessionSearchResult } from '@droidex/protocol';
import { numberValue, stringValue } from './values.js';

interface SearchIndexState {
  providerId: number;
  path: string;
  birthtimeMs: number;
  mtimeMs: number;
  sizeBytes: number;
  indexedBytes: number;
  updatedAt: number;
  tailFingerprint: string;
}

interface SearchStateRow extends Record<string, unknown> {
  provider_id: unknown;
  provider_session_id: unknown;
  path: unknown;
  birthtime_ms: unknown;
  mtime_ms: unknown;
  size_bytes: unknown;
  indexed_bytes: unknown;
  updated_at: unknown;
  tail_fingerprint: unknown;
}

interface HistorySearchReconciliationPlan {
  pendingEntries: SearchableSessionFileEntry[];
  removedFiles: number;
}

interface HistorySearchIndexSliceResult {
  indexedBytes: number;
  indexedRecords: number;
  complete: boolean;
}

export class HistorySearchIndex {
  private readonly getProviderId: StatementSync;
  private readonly deleteContent: StatementSync;
  private readonly deleteRows: StatementSync;
  private readonly deleteState: StatementSync;
  private readonly insertRow: StatementSync;
  private readonly insertContent: StatementSync;
  private readonly upsertState: StatementSync;
  private readonly stateStatement: StatementSync;
  private readonly allStateStatement: StatementSync;
  private readonly currentFileStatement: StatementSync | null;
  private readonly reader: HistorySearchReader;
  private readonly stateByProvider = new Map<string, SearchIndexState>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly canonicalDb: DatabaseSync = db,
  ) {
    initializeHistorySearchSchema(db);
    this.getProviderId = db.prepare(
      'SELECT provider_id FROM history_search_state WHERE provider_session_id = ?',
    );
    this.deleteContent = db.prepare(`
      DELETE FROM history_search_fts
      WHERE rowid IN (
        SELECT rowid FROM history_search_rows WHERE provider_id = ?
      )
    `);
    // contentless_delete=1 returns a 64-bit internal value in node:sqlite on
    // DELETE that overflows JS safe integers unless BigInt reads are enabled.
    this.deleteContent.setReadBigInts(true);
    this.deleteRows = db.prepare('DELETE FROM history_search_rows WHERE provider_id = ?');
    this.deleteState = db.prepare('DELETE FROM history_search_state WHERE provider_id = ?');
    this.insertRow = db.prepare(`
      INSERT OR IGNORE INTO history_search_rows (
        provider_id, source_offset, event_index, author, ts, text
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.insertContent = db.prepare('INSERT INTO history_search_fts (rowid, text) VALUES (?, ?)');
    this.upsertState = db.prepare(`
      INSERT INTO history_search_state (
        provider_session_id, path, birthtime_ms, mtime_ms, size_bytes,
        indexed_bytes, updated_at, tail_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_session_id) DO UPDATE SET
        path = excluded.path,
        birthtime_ms = excluded.birthtime_ms,
        mtime_ms = excluded.mtime_ms,
        size_bytes = excluded.size_bytes,
        indexed_bytes = excluded.indexed_bytes,
        updated_at = excluded.updated_at,
        tail_fingerprint = excluded.tail_fingerprint
      RETURNING provider_id
    `);
    this.stateStatement = db.prepare(`
      SELECT provider_id, provider_session_id, path, birthtime_ms, mtime_ms,
             size_bytes, indexed_bytes, updated_at, tail_fingerprint
      FROM history_search_state
      WHERE provider_session_id = ?
    `);
    this.allStateStatement = db.prepare(`
      SELECT provider_id, provider_session_id, path, birthtime_ms, mtime_ms,
             size_bytes, indexed_bytes, updated_at, tail_fingerprint
      FROM history_search_state
    `);
    this.reader = new HistorySearchReader(db, canonicalDb);
    this.currentFileStatement = hasTable(db, 'session_file_cache')
      ? db.prepare(`
          SELECT path, birthtime_ms, mtime_ms, size_bytes
          FROM session_file_cache
          WHERE provider_session_id = ? AND summary_json IS NOT NULL
        `)
      : null;
    this.loadState();
  }

  reconcileEntries(entries: SearchableSessionFileEntry[]): HistorySearchReconciliationPlan {
    this.loadState();
    const providerIds = new Set(entries.map((entry) => entry.providerSessionId));
    const removed = [...this.stateByProvider.keys()].filter((id) => !providerIds.has(id));
    const removedFiles = this.removeProviders(removed);
    return {
      pendingEntries: entries.filter((entry) => {
        const state = this.stateByProvider.get(entry.providerSessionId);
        return !state || !matchesCompleteState(state, entry);
      }),
      removedFiles,
    };
  }

  applyEntryChanges(
    entries: SearchableSessionFileEntry[],
    removedProviderSessionIds: string[],
  ): HistorySearchReconciliationPlan {
    const removedFiles = this.removeProviders(removedProviderSessionIds);
    return {
      pendingEntries: entries.filter((entry) => this.needsIndexing(entry)),
      removedFiles,
    };
  }

  needsIndexing(entry: SearchableSessionFileEntry): boolean {
    const state = this.refreshProviderState(entry.providerSessionId);
    return !state || !matchesCompleteState(state, entry);
  }

  unindexedBytes(entry: SearchableSessionFileEntry): number {
    return entry.sizeBytes - (this.stateByProvider.get(entry.providerSessionId)?.indexedBytes ?? 0);
  }

  async indexSlice(
    entry: SearchableSessionFileEntry,
    isStale?: () => boolean,
  ): Promise<HistorySearchIndexSliceResult> {
    if (staleRequest(isStale)) return emptySlice(false);
    let state = this.refreshProviderState(entry.providerSessionId);
    if (state && mustRebuild(state, entry)) {
      if (!this.removeProviderForCurrentEntry(entry)) return emptySlice(false);
      state = undefined;
    }
    if (state && entry.sizeBytes > state.sizeBytes) {
      const fingerprint = await sessionSearchFingerprint(entry.path, state.indexedBytes);
      if (fingerprint !== state.tailFingerprint) {
        if (!this.removeProviderForCurrentEntry(entry)) return emptySlice(false);
        state = undefined;
      }
    }
    if (state && matchesCompleteState(state, entry)) return emptySlice(true);

    const startByteOffset = state?.indexedBytes ?? 0;
    const slice = await readSessionSearchSlice(
      {
        providerSessionId: entry.providerSessionId,
        appSessionId: entry.summary.appSessionId,
        path: entry.path,
        sizeBytes: entry.sizeBytes,
      },
      startByteOffset,
    );
    if (staleRequest(isStale)) return emptySlice(false);
    return this.commitIndexSlice(entry, startByteOffset, slice);
  }

  private commitIndexSlice(
    entry: SearchableSessionFileEntry,
    startByteOffset: number,
    slice: SessionSearchSlice,
  ): HistorySearchIndexSliceResult {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.isCurrentFileEntry(entry)) {
        this.db.exec('COMMIT');
        return emptySlice(false);
      }
      let committed = this.readState(entry.providerSessionId);
      if (committed && mustRebuild(committed, entry)) {
        this.deleteProvider(entry.providerSessionId);
        committed = undefined;
      }
      if (committed && committed.indexedBytes !== startByteOffset) {
        this.db.exec('COMMIT');
        this.stateByProvider.set(entry.providerSessionId, committed);
        return {
          indexedBytes: Math.max(0, committed.indexedBytes - startByteOffset),
          indexedRecords: 0,
          complete: matchesCompleteState(committed, entry),
        };
      }
      if (!committed && startByteOffset !== 0) {
        this.db.exec('COMMIT');
        this.stateByProvider.delete(entry.providerSessionId);
        return emptySlice(false);
      }
      const stateRow = this.upsertState.get(
        entry.providerSessionId,
        entry.path,
        entry.birthtimeMs,
        entry.mtimeMs,
        entry.sizeBytes,
        slice.nextByteOffset,
        entry.summary.updatedAt,
        slice.tailFingerprint,
      ) as { provider_id?: unknown } | undefined;
      const providerId = numberValue(stateRow?.provider_id);
      if (providerId === undefined) {
        throw new Error(`Failed to resolve search provider_id for ${entry.providerSessionId}.`);
      }
      let indexedRecords = 0;
      for (const record of slice.records) {
        const inserted = this.insertRow.run(
          providerId,
          record.sourceByteOffset,
          record.eventIndex,
          encodeSearchAuthor(record.author),
          record.ts,
          encodeSearchText(record.text),
        );
        if (Number(inserted.changes) === 0) continue;
        this.insertContent.run(inserted.lastInsertRowid, record.text);
        indexedRecords += 1;
      }
      this.db.exec('COMMIT');
      this.stateByProvider.set(entry.providerSessionId, {
        providerId,
        path: entry.path,
        birthtimeMs: entry.birthtimeMs,
        mtimeMs: entry.mtimeMs,
        sizeBytes: entry.sizeBytes,
        indexedBytes: slice.nextByteOffset,
        updatedAt: entry.summary.updatedAt,
        tailFingerprint: slice.tailFingerprint,
      });
      return {
        indexedBytes: slice.nextByteOffset - startByteOffset,
        indexedRecords,
        complete: slice.reachedEnd,
      };
    } catch (error) {
      rollback(this.db);
      throw error;
    }
  }

  search(
    query: string,
    isStale?: () => boolean,
    minTs?: number,
    hidden?: readonly string[],
  ): SessionSearchResult[] {
    return this.reader.search(query, isStale, minTs, hidden);
  }

  appSessionId(providerSessionId: string): string | undefined {
    return this.reader.appSessionId(providerSessionId);
  }

  private refreshProviderState(providerSessionId: string): SearchIndexState | undefined {
    const state = this.readState(providerSessionId);
    if (state) this.stateByProvider.set(providerSessionId, state);
    else this.stateByProvider.delete(providerSessionId);
    return state;
  }

  private readState(providerSessionId: string): SearchIndexState | undefined {
    const row = this.stateStatement.get(providerSessionId) as SearchStateRow | undefined;
    return row ? searchStateFromRow(row) : undefined;
  }

  private removeProviderForCurrentEntry(entry: SearchableSessionFileEntry): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.isCurrentFileEntry(entry)) {
        this.db.exec('COMMIT');
        return false;
      }
      this.deleteProvider(entry.providerSessionId);
      this.db.exec('COMMIT');
      this.stateByProvider.delete(entry.providerSessionId);
      return true;
    } catch (error) {
      rollback(this.db);
      throw error;
    }
  }

  private isCurrentFileEntry(entry: SearchableSessionFileEntry): boolean {
    if (!this.currentFileStatement) return true;
    const row = this.currentFileStatement.get(entry.providerSessionId) as
      | {
          path: unknown;
          birthtime_ms: unknown;
          mtime_ms: unknown;
          size_bytes: unknown;
        }
      | undefined;
    return (
      stringValue(row?.path) === entry.path &&
      numberValue(row?.birthtime_ms) === entry.birthtimeMs &&
      numberValue(row?.mtime_ms) === entry.mtimeMs &&
      numberValue(row?.size_bytes) === entry.sizeBytes
    );
  }

  private deleteProvider(providerSessionId: string): void {
    const cachedId = this.stateByProvider.get(providerSessionId)?.providerId;
    const providerId =
      cachedId ??
      numberValue(
        (this.getProviderId.get(providerSessionId) as { provider_id?: unknown } | undefined)
          ?.provider_id,
      );
    if (providerId === undefined) return;
    this.deleteContent.run(providerId);
    this.deleteRows.run(providerId);
    this.deleteState.run(providerId);
  }

  private removeProviders(providerSessionIds: string[]): number {
    if (providerSessionIds.length === 0) return 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const providerSessionId of providerSessionIds) {
        this.deleteProvider(providerSessionId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      rollback(this.db);
      throw error;
    }
    for (const providerSessionId of providerSessionIds) {
      this.stateByProvider.delete(providerSessionId);
    }
    return providerSessionIds.length;
  }

  private loadState(): void {
    this.stateByProvider.clear();
    const rows = this.allStateStatement.all() as SearchStateRow[];
    const invalid: string[] = [];
    for (const row of rows) {
      const providerSessionId = stringValue(row.provider_session_id);
      const state = searchStateFromRow(row);
      if (!providerSessionId || !state) {
        if (providerSessionId) invalid.push(providerSessionId);
        continue;
      }
      this.stateByProvider.set(providerSessionId, state);
    }
    if (invalid.length > 0) this.removeProviders(invalid);
  }
}

function searchStateFromRow(row: SearchStateRow): SearchIndexState | undefined {
  const providerId = numberValue(row.provider_id);
  const path = stringValue(row.path);
  const birthtimeMs = numberValue(row.birthtime_ms);
  const mtimeMs = numberValue(row.mtime_ms);
  const sizeBytes = numberValue(row.size_bytes);
  const indexedBytes = numberValue(row.indexed_bytes);
  const updatedAt = numberValue(row.updated_at);
  const tailFingerprint = stringValue(row.tail_fingerprint);
  if (
    providerId === undefined ||
    !Number.isSafeInteger(providerId) ||
    providerId <= 0 ||
    !path ||
    !nonNegativeNumber(birthtimeMs) ||
    !nonNegativeNumber(mtimeMs) ||
    !nonNegativeSafeInteger(sizeBytes) ||
    !nonNegativeSafeInteger(indexedBytes) ||
    indexedBytes > sizeBytes ||
    !nonNegativeNumber(updatedAt) ||
    tailFingerprint === undefined
  ) {
    return undefined;
  }
  return {
    providerId,
    path,
    birthtimeMs,
    mtimeMs,
    sizeBytes,
    indexedBytes,
    updatedAt,
    tailFingerprint,
  };
}

function nonNegativeNumber(value: number | undefined): value is number {
  return value !== undefined && value >= 0;
}

function nonNegativeSafeInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function matchesCompleteState(state: SearchIndexState, entry: SearchableSessionFileEntry): boolean {
  return (
    state.path === entry.path &&
    state.birthtimeMs === entry.birthtimeMs &&
    state.mtimeMs === entry.mtimeMs &&
    state.sizeBytes === entry.sizeBytes &&
    state.indexedBytes >= entry.sizeBytes &&
    state.updatedAt === entry.summary.updatedAt
  );
}

function mustRebuild(state: SearchIndexState, entry: SearchableSessionFileEntry): boolean {
  return (
    state.path !== entry.path ||
    state.birthtimeMs !== entry.birthtimeMs ||
    entry.sizeBytes < state.indexedBytes ||
    (entry.sizeBytes === state.sizeBytes &&
      (entry.mtimeMs !== state.mtimeMs || entry.summary.updatedAt !== state.updatedAt))
  );
}

function staleRequest(isStale: (() => boolean) | undefined): boolean {
  return isStale?.() ?? false;
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

function rollback(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    // Preserve the original SQLite error.
  }
}

function emptySlice(complete: boolean): HistorySearchIndexSliceResult {
  return { indexedBytes: 0, indexedRecords: 0, complete };
}
