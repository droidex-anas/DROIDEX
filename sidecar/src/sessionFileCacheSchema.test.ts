import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { HistoryIndex, SESSION_INDEX_FILENAME, SESSION_SEARCH_INDEX_FILENAME } from './history.js';
import { HistoryIndexDatabase } from './historyIndexDatabase.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { providerSessionJsonl } from './testing/providerSessionFixtures.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

function writeDroidSession(root: string, id: string, cwd: string, sessionTitle: string): string {
  const dir = join(root, '.factory', 'sessions');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(
    path,
    providerSessionJsonl(
      {
        type: 'session_start',
        cwd,
        sessionTitle,
        settings: { interactionMode: 'auto' },
      },
      ['user', 'assistant'],
    ),
  );
  return path;
}

test('a summary_cache_version upgrade preserves retained summaries of owned chats whose transcripts are missing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droid-history-cache-upgrade-'));
  const previousHome = process.env.HOME;
  process.env.HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  });

  const cwd = join(root, 'workspace');
  const missingId = 'missing-owned-provider';
  const presentId = 'present-owned-provider';
  const missingPath = writeDroidSession(root, missingId, cwd, 'Missing initial');
  writeDroidSession(root, presentId, cwd, 'Present initial');

  const dbPath = join(root, '.factory', 'droidex', SESSION_INDEX_FILENAME);
  const firstIndex = new HistoryIndex();
  const firstSearch = new HistoryIndexDatabase(dbPath);
  try {
    const now = Date.now();
    persistTestSummaries([
      sessionSummary({
        appSessionId: 'missing-owned-app',
        providerSessionId: missingId,
        title: 'Missing Owned',
        goal: 'Missing Owned',
        cwd,
        workspaceKind: 'folder',
        createdAt: now,
        updatedAt: now,
      }),
      sessionSummary({
        appSessionId: 'present-owned-app',
        providerSessionId: presentId,
        title: 'Present Owned',
        goal: 'Present Owned',
        cwd,
        workspaceKind: 'folder',
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    const result = firstSearch.reconcileSessionFiles();
    firstIndex.replaceSessionFileSnapshot(firstSearch.sessionFileSnapshot());
    assert.equal(result.changed, 2);
    unlinkSync(missingPath);
    firstSearch.reconcileSessionFilePaths([{ providerSessionId: missingId, path: missingPath }]);
  } finally {
    firstIndex.close();
    await firstSearch.close();
  }

  // Simulate an older summary_cache_version (v - 1) in both metadata and stored rows,
  // while updating the still-present transcript on disk so we confirm it re-summarizes.
  const searchDb = new DatabaseSync(
    join(root, '.factory', 'droidex', SESSION_SEARCH_INDEX_FILENAME),
  );
  try {
    const meta = searchDb
      .prepare('SELECT summary_cache_version FROM session_file_cache_metadata WHERE id = 1')
      .get() as { summary_cache_version: number };
    const olderVersion = meta.summary_cache_version - 1;
    searchDb
      .prepare('UPDATE session_file_cache_metadata SET summary_cache_version = ? WHERE id = 1')
      .run(olderVersion);
    const rows = searchDb
      .prepare('SELECT provider_session_id, summary_json FROM session_file_cache')
      .all() as { provider_session_id: string; summary_json: string }[];
    const rewrite = searchDb.prepare(
      'UPDATE session_file_cache SET summary_json = ? WHERE provider_session_id = ?',
    );
    for (const row of rows) {
      const parsed = JSON.parse(row.summary_json) as { cacheVersion: number; summary: unknown };
      parsed.cacheVersion = olderVersion;
      rewrite.run(JSON.stringify(parsed), row.provider_session_id);
    }
  } finally {
    searchDb.close();
  }
  writeDroidSession(root, presentId, cwd, 'Refreshed after upgrade');

  const upgradedSearch = new HistoryIndexDatabase(dbPath);
  const upgradedIndex = new HistoryIndex();
  t.after(async () => {
    upgradedIndex.close();
    await upgradedSearch.close();
  });
  upgradedSearch.reconcileSessionFiles();
  upgradedIndex.replaceSessionFileSnapshot(upgradedSearch.sessionFileSnapshot());

  const byAppId = new Map(
    upgradedIndex
      .listHistoricalSessions()
      .map((entry) => [entry.summary.appSessionId, entry.summary]),
  );
  assert.equal(byAppId.get('missing-owned-app')?.title, 'Missing Owned');
  assert.equal(byAppId.get('present-owned-app')?.title, 'Present Owned');

  const upgradedCacheRow = new DatabaseSync(
    join(root, '.factory', 'droidex', SESSION_SEARCH_INDEX_FILENAME),
    { readOnly: true },
  );
  try {
    const presentRow = upgradedCacheRow
      .prepare(
        'SELECT mtime_ms, summary_json FROM session_file_cache WHERE provider_session_id = ?',
      )
      .get(presentId) as { mtime_ms: number; summary_json: string };
    assert.ok(presentRow.mtime_ms > 0);
    assert.match(presentRow.summary_json, /Refreshed after upgrade/);
  } finally {
    upgradedCacheRow.close();
  }
});
