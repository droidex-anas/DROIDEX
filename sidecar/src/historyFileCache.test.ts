import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HistoryIndex as HistoryIndexType } from './history.js';
import type * as Protocol from '@droidex/protocol';
import {
  SessionFileCache,
  type SessionFileChange,
  type SessionFileStat,
  type SessionFileSummary,
} from './sessionFileCache.js';
import { SessionManager } from './SessionManager.js';
import {
  providerSessionJsonl,
  type ProviderMessageRole,
} from './testing/providerSessionFixtures.js';
import {
  persistTestChild,
  persistTestEvent,
  persistTestSummaries,
} from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { appendSessionNotice, readSessionNotices } from './sessionNotices.js';
import { HistoryIndexDatabase } from './historyIndexDatabase.js';

const originalHome = process.env.HOME;
const home = mkdtempSync(join(tmpdir(), 'droid-history-cache-home-'));
process.env.HOME = home;

const {
  HistoryIndex,
  createHistorySessionFileCache,
  SESSION_INDEX_FILENAME,
  SESSION_SEARCH_INDEX_FILENAME,
} = await import('./history.js');

test.after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

/** Points HOME at an empty directory for one test. */
function freshHome(t: TestContext, prefix: string): string {
  const fresh = mkdtempSync(join(tmpdir(), prefix));
  const previous = process.env.HOME;
  process.env.HOME = fresh;
  t.after(() => {
    process.env.HOME = previous;
    rmSync(fresh, { recursive: true, force: true });
  });
  return fresh;
}

function writeSession(
  root: string,
  id: string,
  cwd: string,
  extra: Record<string, unknown> = {},
  messageRoles: ProviderMessageRole[] = ['user', 'assistant'],
): string {
  const dir = join(root, '.factory', 'sessions');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(
    path,
    providerSessionJsonl(
      {
        type: 'session_start',
        cwd,
        sessionTitle: `Chat ${id}`,
        settings: { interactionMode: 'auto' },
        ...extra,
      },
      messageRoles,
    ),
  );
  return path;
}

function writeEmptySession(root: string, id: string, cwd: string): string {
  return writeSession(root, id, cwd, { sessionTitle: 'New Session' }, []);
}

function patchFor(appSessionId: string, cwd: string): Protocol.SessionSummary {
  const now = Date.now();
  return sessionSummary({
    appSessionId,
    title: `Chat ${appSessionId}`,
    goal: `Chat ${appSessionId}`,
    cwd,
    workspaceKind: cwd ? 'folder' : 'none',
    streaming: false,
    queuedSends: 0,
    createdAt: now,
    updatedAt: now,
  });
}

function summaryFor(appSessionId: string, cwd: string): SessionFileSummary {
  return { summary: patchFor(appSessionId, cwd) };
}

function fileStat(path: string, mtimeMs = 1): SessionFileStat {
  return { path, birthtimeMs: 1, mtimeMs, sizeBytes: 10 + mtimeMs, settingsMtimeMs: null };
}

function searchIndexPath(): string {
  return join(process.env.HOME ?? '', '.factory', 'droidex', SESSION_SEARCH_INDEX_FILENAME);
}

/** Records ownership in canonical app_sessions without overriding file-derived fields. */
function ownDroidSessions(providerSessionIds: string[]): void {
  const dbPath = join(process.env.HOME ?? '', '.factory', 'droidex', SESSION_INDEX_FILENAME);
  const db = new DatabaseSync(dbPath);
  try {
    HistoryIndex.initializeOrValidateHistorySchema(db);
    const stmt = db.prepare(
      `INSERT INTO app_sessions (
        app_session_id, provider_session_id, compacted_from_provider_session_ids,
        session_purpose, interaction_mode, title, updated_at
      ) VALUES (?, ?, '[]', 'chat', 'auto', '', 0)`,
    );
    for (const id of providerSessionIds) stmt.run(id, id);
  } finally {
    db.close();
  }
}

/** Runs the worker's reconcile of every file into `index`. */
function reconcile(index: HistoryIndexType): number {
  const db = new DatabaseSync(searchIndexPath());
  const canonical = new DatabaseSync(
    join(process.env.HOME ?? '', '.factory', 'droidex', SESSION_INDEX_FILENAME),
    { readOnly: true },
  );
  try {
    const cache = createHistorySessionFileCache(db, canonical);
    const result = cache.reconcileChanges();
    if (!index.applySessionFileReconciliation(result)) {
      index.replaceSessionFileSnapshot(cache.snapshot(result.changed));
    }
    return result.changed;
  } finally {
    canonical.close();
    db.close();
  }
}

function setCachedSummaryJson(providerSessionId: string, json: string): void {
  const db = new DatabaseSync(searchIndexPath());
  try {
    db.prepare('UPDATE session_file_cache SET summary_json = ? WHERE provider_session_id = ?').run(
      json,
      providerSessionId,
    );
  } finally {
    db.close();
  }
}

test('reconcile hides Task children, preserves forks, and a second boot reconciles nothing', () => {
  writeSession(home, 'cache-plain', '');
  const workspace = join(home, 'workspace-a');
  writeSession(home, 'cache-workspace', workspace);
  writeSession(home, 'cache-child', workspace, {
    callingSessionId: 'cache-workspace',
    callingToolUseId: 'tool-1',
  });
  writeSession(home, 'worker-old', workspace, {
    callingSessionId: 'cache-workspace',
    callingToolUseId: 'tool-r',
  });
  writeSession(home, 'worker-new', workspace, {
    callingSessionId: 'cache-workspace',
    callingToolUseId: 'tool-r',
  });
  writeSession(home, 'forked-session', workspace, { parent: 'cache-workspace' });
  writeSession(home, 'fork-task-child', workspace, {
    parent: 'forked-session',
    callingSessionId: 'forked-session',
    callingToolUseId: 'tool-9',
  });

  writeSession(home, 'outside-cli-unowned', workspace);

  const index = new HistoryIndex();
  try {
    ownDroidSessions(['cache-plain', 'cache-workspace', 'forked-session']);
    for (const [childId, parentId] of [
      ['cache-child', 'cache-workspace'],
      ['worker-old', 'cache-workspace'],
      ['worker-new', 'cache-workspace'],
      ['fork-task-child', 'forked-session'],
    ] as const) {
      persistTestChild({
        parentAppSessionId: parentId,
        childSessionId: childId,
        providerSessionId: childId,
        previousProviderSessionIds: [],
        role: 'worker',
        label: childId,
        modelId: 'test-model',
        status: 'completed',
        transcriptAvailable: true,
        startedAt: 1,
        updatedAt: 1,
      });
    }
    assert.equal(reconcile(index), 7);
    // The Task child is cached as a known non-top-level file, not re-read later.
    assert.equal(index.sessionFileCacheSize, 7);

    const cached = index.listHistoricalSessions();
    assert.deepEqual(cached.map((row) => row.summary.appSessionId).sort(), [
      'cache-plain',
      'cache-workspace',
      'forked-session',
    ]);
    for (const id of ['cache-plain', 'cache-workspace', 'forked-session']) {
      const cachedRow = cached.find((row) => row.summary.appSessionId === id);
      assert.ok(cachedRow, `cached list contains ${id}`);
      assert.equal(cachedRow.summary.title, `Chat ${id}`);
      assert.equal(cachedRow.summary.cwd, id === 'cache-plain' ? '' : workspace);
      const file = statSync(join(home, '.factory', 'sessions', `${id}.jsonl`));
      assert.equal(cachedRow.summary.createdAt, file.birthtimeMs);
      assert.equal(cachedRow.summary.updatedAt, file.mtimeMs);
    }
  } finally {
    index.close();
  }

  const rebooted = new HistoryIndex();
  try {
    assert.equal(rebooted.sessionFileCacheSize, 0, 'the main-thread mirror starts without disk IO');
    assert.equal(reconcile(rebooted), 0);
    assert.equal(rebooted.sessionFileCacheSize, 7, 'the worker snapshot hydrates the mirror');
  } finally {
    rebooted.close();
  }
});

test('historical compaction markers hydrate the summary generation', (t) => {
  const cwd = join(home, 'workspace-external-compactions');
  writeSession(home, 'external-compactions', cwd);
  const index = new HistoryIndex();
  t.after(() => index.close());
  persistTestSummaries([patchFor('external-compactions', cwd)]);
  for (let i = 0; i < 4; i++) {
    persistTestEvent({
      id: `external-compaction-${String(i)}`,
      appSessionId: 'external-compactions',
      sourceSessionId: 'primary',
      role: 'primary',
      kind: 'compaction',
      ts: i,
    });
    persistTestEvent({
      id: `compaction-external-compactions-summary-${String(i)}`,
      appSessionId: 'external-compactions',
      sourceSessionId: 'external-compactions',
      role: 'primary',
      kind: 'compaction',
      ts: i,
    });
  }
  persistTestEvent({
    id: 'compaction-worker-summary',
    appSessionId: 'external-compactions',
    sourceSessionId: 'worker-1',
    role: 'worker',
    kind: 'compaction',
    ts: 5,
  });
  reconcile(index);

  const rows = index.listHistoricalSessions({ workspaceCwds: [cwd] });

  const row = rows.find((item) => item.summary.appSessionId === 'external-compactions');
  assert.equal(row?.summary.autoCompactions, 4);
});

test('a corrupt or superseded cache row is dropped and rebuilt on the next boot', (t) => {
  const freshRoot = freshHome(t, 'droid-history-cache-corrupt-');
  const workspace = join(freshRoot, 'workspace');
  writeSession(freshRoot, 'corrupt-row', workspace);
  writeEmptySession(freshRoot, 'previously-cached-empty', workspace);

  const first = new HistoryIndex();
  ownDroidSessions(['corrupt-row', 'previously-cached-empty']);
  assert.equal(reconcile(first), 2);
  assert.equal(first.sessionFileCacheSize, 2);
  first.close();

  setCachedSummaryJson('corrupt-row', '{not json');
  const second = new HistoryIndex();
  try {
    // The main-thread mirror never opens the derived database.
    assert.equal(second.sessionFileCacheSize, 0);
    assert.equal(reconcile(second), 1);
    const revisionDb = new DatabaseSync(searchIndexPath(), { readOnly: true });
    const metadata = revisionDb
      .prepare('SELECT revision FROM session_file_cache_metadata WHERE id = 1')
      .get() as { revision: number };
    revisionDb.close();
    assert.equal(
      metadata.revision,
      3,
      'the worker drops the corrupt row and commits its rebuilt replacement',
    );
    const rows = second.listHistoricalSessions();
    assert.ok(rows.some((row) => row.summary.appSessionId === 'corrupt-row'));
  } finally {
    second.close();
  }

  // A null summary, and a row in the shape cached before empty sessions were
  // classified, are both rejected and re-evaluated from the file.
  setCachedSummaryJson('corrupt-row', JSON.stringify({ cacheVersion: 2, summary: null }));
  setCachedSummaryJson(
    'previously-cached-empty',
    JSON.stringify(patchFor('previously-cached-empty', workspace)),
  );
  const rebuilt = new HistoryIndex();
  try {
    assert.equal(rebuilt.sessionFileCacheSize, 0);
    assert.equal(reconcile(rebuilt), 2);
    assert.deepEqual(
      rebuilt.listHistoricalSessions().map((row) => row.summary.appSessionId),
      ['corrupt-row'],
    );
  } finally {
    rebuilt.close();
  }

  // Rejected admissions are stored as SQL NULL, so the metadata version also
  // invalidates them when admission changes without a file change.
  const stale = new DatabaseSync(searchIndexPath());
  stale.exec(`
    UPDATE session_file_cache SET summary_json = NULL;
    UPDATE session_file_cache_metadata SET summary_cache_version = 0;
  `);
  stale.close();
  const readmitted = new HistoryIndex();
  t.after(() => readmitted.close());
  assert.equal(reconcile(readmitted), 2);
  assert.deepEqual(
    readmitted.listHistoricalSessions().map((row) => row.summary.appSessionId),
    ['corrupt-row'],
  );
});

test('an admitted owned chat survives a missing transcript and returns with its DROIDEX title', async (t) => {
  const root = freshHome(t, 'droid-history-owned-');
  const cwd = join(root, 'workspace');
  const providerSessionId = 'owned-provider';
  const appSessionId = 'owned-app';
  const path = writeSession(root, providerSessionId, cwd);
  const owned = { ...patchFor(appSessionId, cwd), providerSessionId, title: 'DROIDEX title' };
  const notice: Protocol.TranscriptEvent = {
    id: 'owned-notice',
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary',
    kind: 'status',
    text: 'Saved by DROIDEX',
    ts: 1,
  };
  const index = new HistoryIndex();
  let search = new HistoryIndexDatabase(join(root, '.factory', 'droidex', SESSION_INDEX_FILENAME));
  t.after(async () => await search.close());
  const reconcileOwned = (history: HistoryIndexType, changes?: SessionFileChange[]) => {
    const result = changes
      ? search.reconcileSessionFilePaths(changes)
      : search.reconcileSessionFiles();
    if (!history.applySessionFileReconciliation(result)) {
      history.replaceSessionFileSnapshot(search.sessionFileSnapshot());
    }
  };
  try {
    persistTestSummaries([owned, patchFor('abandoned', cwd)]);
    writeEmptySession(root, 'abandoned', cwd);
    appendSessionNotice(providerSessionId, notice);
    reconcileOwned(index);
    assert.deepEqual(
      index.listHistoricalSessions().map(({ summary }) => summary.appSessionId),
      [appSessionId],
    );
    unlinkSync(path);
    reconcileOwned(index, [{ providerSessionId, path }]);
    search.setIdle(true);
    assert.equal(search.isIndexingIncomplete(), false);
    assert.deepEqual(readSessionNotices(appSessionId, providerSessionId, 'primary'), [notice]);
    const rows = index.listHistoricalSessions({ workspaceCwds: [cwd] });
    assert.deepEqual(
      rows.map(({ summary }) => [summary.appSessionId, summary.title]),
      [[appSessionId, 'DROIDEX title']],
    );
  } finally {
    index.close();
    await search.close();
  }

  const restarted = new HistoryIndex();
  search = new HistoryIndexDatabase(join(root, '.factory', 'droidex', SESSION_INDEX_FILENAME));
  try {
    reconcileOwned(restarted);
    search.setIdle(true);
    assert.equal(search.isIndexingIncomplete(), false);
    assert.equal(restarted.listHistoricalSessions()[0]?.summary.appSessionId, appSessionId);
    writeEmptySession(root, providerSessionId, cwd);
    reconcileOwned(restarted, [{ providerSessionId, path }]);
    assert.equal(restarted.listHistoricalSessions()[0]?.summary.appSessionId, appSessionId);
    unlinkSync(path);
    reconcileOwned(restarted);
    assert.equal(search.isIndexingIncomplete(), false);
    writeEmptySession(root, providerSessionId, cwd);
    reconcileOwned(restarted);
    assert.equal(restarted.listHistoricalSessions()[0]?.summary.appSessionId, appSessionId);
    writeSession(root, providerSessionId, cwd);
    reconcileOwned(restarted);
    assert.equal(search.isIndexingIncomplete(), true);
    assert.deepEqual(
      restarted
        .listHistoricalSessions()
        .map(({ summary }) => [summary.appSessionId, summary.title]),
      [[appSessionId, 'DROIDEX title']],
    );
    assert.deepEqual(readSessionNotices(appSessionId, providerSessionId, 'primary'), [notice]);
  } finally {
    restarted.close();
  }
});

test('a file that breaks mid-reconcile is skipped without aborting the diff', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const onDisk = new Map<string, SessionFileStat>([
    ['good-session', fileStat('/sessions/good.jsonl')],
    ['bad-session', fileStat('/sessions/bad.jsonl')],
  ]);
  const cache = new SessionFileCache(
    db,
    () => ({ files: onDisk, unreadablePaths: new Set(), isComplete: true }),
    (providerSessionId, file) => {
      // The bad file vanished between the scan and the read.
      if (providerSessionId === 'bad-session') throw new Error('ENOENT');
      return summaryFor(providerSessionId, file.path);
    },
    () => null,
  );
  assert.equal(
    cache.reconcileChanges().changed,
    1,
    'the good file is cached despite the broken one',
  );
  assert.deepEqual(
    cache.summaries().map((summary) => summary.appSessionId),
    ['good-session'],
  );
});

test('an incomplete tree scan does not delete rows from unreadable subtrees', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const onDisk = new Map<string, SessionFileStat>([
    ['visible-session', fileStat('/sessions/visible.jsonl')],
    ['temporarily-hidden-session', fileStat('/sessions/hidden/session.jsonl')],
  ]);
  let isComplete = true;
  const cache = new SessionFileCache(
    db,
    () => ({ files: onDisk, unreadablePaths: new Set(), isComplete }),
    (providerSessionId, file) => summaryFor(providerSessionId, file.path),
    () => null,
  );
  assert.equal(cache.reconcileChanges().changed, 2);

  onDisk.delete('temporarily-hidden-session');
  isComplete = false;
  assert.equal(
    cache.reconcileChanges().changed,
    0,
    'a partial scan only applies files it could observe',
  );
  assert.deepEqual(
    new Set(cache.summaries().map((summary) => summary.appSessionId)),
    new Set(['visible-session', 'temporarily-hidden-session']),
    'an unreadable subtree does not look like an authoritative deletion',
  );

  isComplete = true;
  assert.equal(
    cache.reconcileChanges().changed,
    1,
    'a later complete scan removes the absent file',
  );
  assert.deepEqual(
    cache.summaries().map((summary) => summary.appSessionId),
    ['visible-session'],
  );
});

test('the first sessions.list serves discovered rows, and a warm cache publishes one authoritative list', async (t) => {
  const freshRoot = freshHome(t, 'droid-history-cache-warm-');
  const path = writeSession(freshRoot, 'warm-session', join(freshRoot, 'workspace'));
  const seed = new HistoryIndex();
  ownDroidSessions(['warm-session']);
  seed.close();
  const sessionLists = async () => {
    const events: Protocol.ServerEvent[] = [];
    const manager = new SessionManager((event) => events.push(event));
    try {
      await manager.handle({ type: 'sessions.list' });
    } finally {
      await manager.shutdown();
    }
    return events.flatMap((event) => (event.type === 'sessions.list' ? [event.sessions] : []));
  };
  const firstBoot = await sessionLists();
  assert.ok(firstBoot.at(-1)?.some((session) => session.appSessionId === 'warm-session'));

  // The file changes while the app is closed.
  writeSession(freshRoot, 'warm-session', join(freshRoot, 'workspace'), {
    sessionTitle: 'Edited elsewhere',
  });
  const later = new Date(Date.now() + 10_000);
  utimesSync(path, later, later);

  const lists = await sessionLists();
  assert.equal(lists.length, 1);
  assert.equal(
    lists[0]?.find((session) => session.appSessionId === 'warm-session')?.title,
    'Edited elsewhere',
  );
});

test('a SQLite write or delete failure leaves the in-memory cache unchanged', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const path = '/sessions/cache-failure.jsonl';
  const onDisk = new Map<string, SessionFileStat>([['cache-failure', fileStat(path)]]);
  const cache = new SessionFileCache(
    db,
    () => ({ files: onDisk, unreadablePaths: new Set(), isComplete: true }),
    (providerSessionId) => summaryFor(providerSessionId, path),
    (candidate) => (candidate === path ? (onDisk.get('cache-failure') ?? null) : null),
  );
  const failWrites = (operation: 'INSERT' | 'DELETE') =>
    db.exec(`
      CREATE TRIGGER fail_session_file_${operation.toLowerCase()}
      BEFORE ${operation} ON session_file_cache
      BEGIN
        SELECT RAISE(ABORT, 'sqlite busy');
      END
    `);

  failWrites('INSERT');
  assert.throws(() => cache.reconcileChanges(), /sqlite busy/);
  assert.equal(cache.size, 0, 'the in-memory cache holds nothing the database never stored');
  assert.deepEqual(cache.summaries(), []);
  db.exec('DROP TRIGGER fail_session_file_insert');

  assert.equal(cache.reconcileChanges().changed, 1);
  onDisk.clear();
  failWrites('DELETE');
  assert.throws(() => cache.reconcileChanges(), /sqlite busy/);
  assert.equal(cache.size, 1, 'a failed full-reconcile delete keeps the cached row');
  assert.throws(
    () => cache.reconcilePathChanges([{ providerSessionId: 'cache-failure', path }]),
    /sqlite busy/,
  );
  assert.equal(cache.size, 1, 'a failed targeted delete keeps the cached row');
  assert.equal(cache.summaries()[0]?.appSessionId, 'cache-failure');
});

test('an owned Droid chat stopped before its first answer stays listed, while unowned or empty files stay hidden', async (t) => {
  const root = freshHome(t, 'droid-history-stopped-');
  const cwd = join(root, 'workspace');
  writeSession(root, 'owned-stopped', cwd, {}, ['user']);
  writeEmptySession(root, 'owned-empty', cwd);
  const unownedPath = writeSession(root, 'unowned-stopped', cwd, {}, ['user']);

  const index = new HistoryIndex();
  persistTestSummaries([patchFor('owned-stopped', cwd), patchFor('owned-empty', cwd)]);
  const search = new HistoryIndexDatabase(
    join(root, '.factory', 'droidex', SESSION_INDEX_FILENAME),
  );
  t.after(async () => {
    index.close();
    await search.close();
  });
  const reconcileInto = (changes?: SessionFileChange[]) => {
    const result = changes
      ? search.reconcileSessionFilePaths(changes)
      : search.reconcileSessionFiles();
    if (!index.applySessionFileReconciliation(result)) {
      index.replaceSessionFileSnapshot(search.sessionFileSnapshot());
    }
  };

  reconcileInto();
  reconcileInto([{ providerSessionId: 'unowned-stopped', path: unownedPath }]);
  assert.deepEqual(
    index.listHistoricalSessions().map(({ summary }) => summary.appSessionId),
    ['owned-stopped'],
  );
});
