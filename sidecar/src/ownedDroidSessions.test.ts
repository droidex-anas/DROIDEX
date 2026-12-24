import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type * as Protocol from '@droidex/protocol';

import { ChildSessions } from './ChildSessions.js';
import { HistoryIndex, SESSION_INDEX_FILENAME, SESSION_SEARCH_INDEX_FILENAME } from './history.js';
import { HistoryIndexDatabase } from './historyIndexDatabase.js';
import { scanSessionFileTree } from './historyDiscovery.js';
import { SessionManager } from './SessionManager.js';
import { startSessionFileWatcher } from './sessionFileWatcher.js';
import { sqliteFts5UnavailableSkipReason } from './historySearchSchema.js';
import { persistTestChild, persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const needsFts5 = { skip: sqliteFts5UnavailableSkipReason() };

function withIsolatedEnv(
  t: TestContext,
  prefix: string,
): { home: string; altHome: string; droidSessionsDir: string; altSessionsDir: string } {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const altHome = mkdtempSync(join(tmpdir(), `${prefix}alt-`));
  const prevHome = process.env.HOME;
  const prevAlt = process.env.DROIDEX_ALT_HOME;
  const prevAlt2 = process.env.DROIDEX_ALT2_HOME;
  process.env.HOME = home;
  process.env.DROIDEX_ALT_HOME = altHome;
  delete process.env.DROIDEX_ALT2_HOME;
  const droidSessionsDir = join(home, '.factory', 'sessions', '-Users-test-repo');
  const altSessionsDir = join(altHome, '.factory', 'sessions', '-Users-test-repo');
  mkdirSync(droidSessionsDir, { recursive: true });
  mkdirSync(altSessionsDir, { recursive: true });
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAlt === undefined) delete process.env.DROIDEX_ALT_HOME;
    else process.env.DROIDEX_ALT_HOME = prevAlt;
    if (prevAlt2 === undefined) delete process.env.DROIDEX_ALT2_HOME;
    else process.env.DROIDEX_ALT2_HOME = prevAlt2;
    rmSync(home, { recursive: true, force: true });
    rmSync(altHome, { recursive: true, force: true });
  });
  return { home, altHome, droidSessionsDir, altSessionsDir };
}

function writeDroidTranscript(
  dir: string,
  id: string,
  opts: {
    cwd: string;
    title?: string;
    userText?: string;
    assistantText?: string;
    extraStart?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    ts?: number;
  },
): string {
  mkdirSync(dir, { recursive: true });
  const ts = opts.ts ?? Date.now();
  const path = join(dir, `${id}.jsonl`);
  const lines = [
    {
      type: 'session_start',
      id,
      cwd: opts.cwd,
      sessionTitle: opts.title ?? `Chat ${id}`,
      settings: { interactionMode: 'auto' },
      ...(opts.extraStart ?? {}),
    },
    {
      id: `${id}-u1`,
      type: 'message',
      timestamp: new Date(ts).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: opts.userText ?? `Hello ${id}` }] },
    },
    {
      id: `${id}-a1`,
      type: 'message',
      timestamp: new Date(ts + 500).toISOString(),
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: opts.assistantText ?? `Reply ${id}` }],
      },
    },
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  if (opts.settings) {
    writeFileSync(join(dir, `${id}.settings.json`), JSON.stringify(opts.settings));
  }
  return path;
}

function canonicalDbPath(home: string): string {
  return join(home, '.factory', 'droidex', SESSION_INDEX_FILENAME);
}

function searchDbPath(home: string): string {
  return join(home, '.factory', 'droidex', SESSION_SEARCH_INDEX_FILENAME);
}

test(
  'excludes outside CLI, droid exec, external review, second profile, and unowned Alt chats while keeping owned, Alt-owned, subagent, and compaction chats',
  needsFts5,
  async (t) => {
    const { home, droidSessionsDir, altSessionsDir } = withIsolatedEnv(t, 'droidex-owned-only-');
    const cwd = join(home, 'workspace');
    const now = Date.now();

    // Outside sessions that MUST stay out of sidebar, cache, and search index.
    writeDroidTranscript(droidSessionsDir, 'outside-cli-chat', {
      cwd,
      userText: 'unique_cli_marker',
      ts: now - 1_000,
    });
    writeDroidTranscript(droidSessionsDir, 'outside-droid-exec', {
      cwd,
      title: 'droid exec run',
      userText: 'unique_exec_marker',
      ts: now - 2_000,
    });
    writeDroidTranscript(droidSessionsDir, 'outside-review-app', {
      cwd,
      title: 'External PR review',
      userText: 'unique_review_marker',
      extraStart: { tags: ['external-review'] },
      ts: now - 3_000,
    });
    writeDroidTranscript(droidSessionsDir, 'second-droidex-profile', {
      cwd,
      title: 'Another DROIDEX profile chat',
      userText: 'unique_second_profile_marker',
      extraStart: { tags: ['droidex'] },
      settings: { tags: ['droidex'], modelId: 'claude-sonnet-4-5' },
      ts: now - 4_000,
    });
    writeDroidTranscript(altSessionsDir, 'unowned-alt-cli', {
      cwd,
      userText: 'unique_unowned_alt_marker',
      ts: now - 5_000,
    });

    // Owned sessions that MUST stay in cache/search (and top-level sidebar except subagent/compaction alias).
    writeDroidTranscript(droidSessionsDir, 'owned-main', {
      cwd,
      userText: 'unique_owned_main_marker',
      ts: now - 6_000,
    });
    writeDroidTranscript(altSessionsDir, 'owned-alt', {
      cwd,
      userText: 'unique_owned_alt_marker',
      ts: now - 7_000,
    });
    writeDroidTranscript(droidSessionsDir, 'owned-compacted-old', {
      cwd,
      userText: 'unique_compacted_alias_marker',
      ts: now - 8_000,
    });
    writeDroidTranscript(droidSessionsDir, 'owned-compacted-new', {
      cwd,
      userText: 'unique_compacted_current_marker',
      ts: now - 7_500,
    });
    writeDroidTranscript(droidSessionsDir, 'owned-subagent', {
      cwd,
      userText: 'unique_subagent_marker',
      extraStart: { callingSessionId: 'owned-main', callingToolUseId: 'tool-sub-1' },
      ts: now - 6_500,
    });

    const history = new HistoryIndex();
    persistTestSummaries([
      sessionSummary({
        appSessionId: 'owned-main',
        providerSessionId: 'owned-main',
        title: 'Owned Main',
        cwd,
        workspaceKind: 'folder',
        createdAt: now - 6_000,
        updatedAt: now - 6_000,
      }),
      sessionSummary({
        appSessionId: 'owned-alt',
        providerSessionId: 'owned-alt',
        droidProfile: 'alt',
        title: 'Owned Alt',
        cwd,
        workspaceKind: 'folder',
        createdAt: now - 7_000,
        updatedAt: now - 7_000,
      }),
      sessionSummary({
        appSessionId: 'owned-compacted-app',
        providerSessionId: 'owned-compacted-new',
        compactedFromProviderSessionIds: ['owned-compacted-old'],
        title: 'Compacted Chat',
        cwd,
        workspaceKind: 'folder',
        createdAt: now - 8_000,
        updatedAt: now - 7_500,
      }),
    ]);
    persistTestChild({
      parentAppSessionId: 'owned-main',
      childSessionId: 'child-1',
      providerSessionId: 'owned-subagent',
      previousProviderSessionIds: [],
      role: 'worker',
      label: 'Subagent task',
      modelId: 'claude-sonnet-4-5',
      status: 'completed',
      transcriptAvailable: true,
      startedAt: now - 6_500,
      updatedAt: now - 6_500,
    });
    history.close();

    // Direct tree scan filters by ID before touching outside files.
    const scan = scanSessionFileTree({
      ownedProviderSessionIds: new Set([
        'owned-main',
        'owned-alt',
        'owned-compacted-new',
        'owned-compacted-old',
        'owned-subagent',
      ]),
    });
    assert.deepEqual([...scan.files.keys()].sort(), [
      'owned-alt',
      'owned-compacted-new',
      'owned-compacted-old',
      'owned-main',
      'owned-subagent',
    ]);

    // Full worker reconcile & search index build.
    const indexDb = new HistoryIndexDatabase(canonicalDbPath(home));
    t.after(async () => await indexDb.close());
    const rec = indexDb.reconcileSessionFiles();
    assert.deepEqual(rec.upserts.map((e) => e.providerSessionId).sort(), [
      'owned-alt',
      'owned-compacted-new',
      'owned-compacted-old',
      'owned-main',
      'owned-subagent',
    ]);

    // Verify sidebar sessions via SessionManager.
    const events: Protocol.ServerEvent[] = [];
    const manager = new SessionManager((event) => events.push(event));
    try {
      await manager.handle({ type: 'sessions.list', workspaceCwds: [cwd] });
    } finally {
      await manager.shutdown();
    }
    const listEvent = events.find(
      (e): e is Extract<Protocol.ServerEvent, { type: 'sessions.list' }> =>
        e.type === 'sessions.list',
    );
    assert.ok(listEvent, 'sessions.list event emitted');
    const listedIds = listEvent.sessions.map((s) => s.appSessionId).sort();
    assert.deepEqual(listedIds, ['owned-alt', 'owned-compacted-app', 'owned-main']);
    assert.equal(
      listEvent.outsideDroidSessionsPruned,
      undefined,
      'fresh install shows no prune notice',
    );

    // Verify search index contains zero outside markers.
    for (const outsideMarker of [
      'unique_cli_marker',
      'unique_exec_marker',
      'unique_review_marker',
      'unique_second_profile_marker',
      'unique_unowned_alt_marker',
    ]) {
      assert.deepEqual(
        await indexDb.search(outsideMarker),
        [],
        `${outsideMarker} must not be indexed`,
      );
    }
  },
);

test('watcher drops unowned Droid file writes and reconciles owned chat continued in CLI', (t) => {
  const { home, droidSessionsDir } = withIsolatedEnv(t, 'droidex-watcher-filter-');
  const cwd = join(home, 'workspace');
  const ownedId = 'owned-continued-cli';
  const unownedId = 'outside-cli-live';
  writeDroidTranscript(droidSessionsDir, ownedId, {
    cwd,
    userText: 'initial prompt',
    ts: Date.now() - 10_000,
  });
  writeDroidTranscript(droidSessionsDir, unownedId, {
    cwd,
    userText: 'outside live message',
  });

  let listener: ((filename: string | null) => void) | undefined;
  let nowMs = 0;
  const timers = new Map<number, { dueAt: number; callback: () => void }>();
  let nextTimerId = 0;
  const advance = (ms: number) => {
    const targetMs = nowMs + ms;
    for (;;) {
      const due = [...timers].filter(([, entry]) => entry.dueAt <= targetMs);
      if (due.length === 0) break;
      due.sort(([, a], [, b]) => a.dueAt - b.dueAt);
      const [id, entry] = due[0];
      timers.delete(id);
      nowMs = entry.dueAt;
      entry.callback();
    }
    nowMs = targetMs;
  };

  const reported: Array<Array<{ providerSessionId: string; path: string }> | null> = [];
  const watcher = startSessionFileWatcher(
    {
      root: join(home, '.factory', 'sessions'),
      isLiveSession: () => false,
      isWatchedSession: (id) => id === ownedId,
      onExternalChange: (changes) => {
        reported.push(changes);
      },
      now: () => nowMs,
      schedule: (callback, delayMs) => {
        nextTimerId += 1;
        timers.set(nextTimerId, { dueAt: nowMs + delayMs, callback });
        return nextTimerId as unknown as NodeJS.Timeout;
      },
      cancel: (timer) => {
        timers.delete(timer as unknown as number);
      },
    },
    (_root, onChange) => {
      listener = onChange;
      return { onError: () => undefined, close: () => undefined };
    },
  );
  assert.ok(watcher, 'watcher started');
  assert.ok(listener, 'watchDirectory registered listener');
  t.after(() => watcher.close());

  // Outside Droid CLI writes a session file -> no timer armed; sibling macOS dir ping
  // still produces zero reconciles and zero list publishes.
  listener(`-Users-test-repo/${unownedId}.jsonl`);
  assert.equal(timers.size, 0, 'unowned file event arms no timer');
  listener('-Users-test-repo');
  advance(5_000);
  assert.deepEqual(reported, [], 'unowned Droid file write and dir ping trigger no reconcile');

  // Owned chat is continued in Droid CLI -> watcher reports it as a targeted change.
  listener(`-Users-test-repo/${ownedId}.jsonl`);
  advance(5_000);
  assert.equal(reported.length, 1, 'owned Droid file write is reported');
  const firstBatch = reported[0] as
    | Array<{ providerSessionId: string; path: string }>
    | null
    | undefined;
  assert.ok(Array.isArray(firstBatch), 'targeted change batch reported');
  assert.deepEqual(
    firstBatch.map((c) => c.providerSessionId),
    [ownedId],
  );
});

test('new subagent first file triggers onPendingChildFileNeeded and becomes watcher-owned immediately', async (t) => {
  const { home, droidSessionsDir } = withIsolatedEnv(t, 'droidex-unseen-subagent-');
  const cwd = join(home, 'workspace');
  const now = Date.now();
  const parentId = 'owned-parent';
  const childId = 'brand-new-subagent-first-file';

  const history = new HistoryIndex();
  t.after(() => history.close());
  const indexDb = new HistoryIndexDatabase(canonicalDbPath(home));
  t.after(async () => await indexDb.close());

  const neededFiles: string[] = [];
  const emitted: Protocol.ServerEvent[] = [];
  const parentLease = {
    summary: sessionSummary({
      appSessionId: parentId,
      providerSessionId: parentId,
      title: 'Parent Chat',
      cwd,
      workspaceKind: 'folder',
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
    }),
    mcpConfigs: [],
    turn: { closeMode: null },
  };
  const children = new ChildSessions({
    runtime: {
      createSession: () => {
        throw new Error('unused');
      },
    } as never,
    agentProcesses: {
      noteActivity: () => undefined,
      beginWork: () => undefined,
      endWork: () => undefined,
    } as never,
    registry: { getLive: (id) => (id === parentId ? (parentLease as never) : undefined) },
    history: {
      childSessions: () => [],
      childSession: () => undefined,
      upsertChildSession: () => true,
      sessionLaunchSettings: (providerSessionId: string) =>
        history.sessionLaunchSettings(providerSessionId),
      deleteChildSession: () => undefined,
    } as never,
    timeline: {
      append: () => undefined,
      appendStatus: () => undefined,
      appendPrompt: () => undefined,
      flushStreamingFor: () => undefined,
      settleStreaming: async () => undefined,
      loadChildHistory: async () => undefined,
    } as never,
    eventFlow: {} as never,
    interactions: {} as never,
    context: { forgetChild: () => undefined, stopPolling: () => undefined } as never,
    compaction: { cancel: () => undefined, forgetChild: () => undefined } as never,
    onAgentWaveSettled: () => true,
    resolveDefaultSettings: () => ({}),
    isShutdownStarted: () => false,
    emit: (ev) => emitted.push(ev),
    onPendingChildFileNeeded: (providerSessionId) => {
      neededFiles.push(providerSessionId);
      const path = join(droidSessionsDir, `${providerSessionId}.jsonl`);
      const rec = indexDb.reconcileSessionFilePaths([{ providerSessionId, path }]);
      if (!history.applySessionFileReconciliation(rec)) {
        history.replaceSessionFileSnapshot(indexDb.sessionFileSnapshot());
      }
      children.retryPendingLaunchSettings([providerSessionId]);
    },
    nextChildSessionId: () => 'child-first-1',
    maxOpenSessions: 8,
    maxLiveRuntimes: 4,
    maxQueuedRuntimes: 4,
    childRuntimeIdleMs: 60_000,
    now: () => now,
  });

  children.attachParent(parentId);

  // 1. Subagent file lands on disk BEFORE ChildSessions has seen its ID.
  assert.equal(children.ownsProviderSession(childId), false);
  const childPath = writeDroidTranscript(droidSessionsDir, childId, {
    cwd,
    title: 'Fresh Subagent',
    userText: 'subagent first prompt',
    assistantText: 'subagent first answer',
    extraStart: { callingSessionId: parentId, callingToolUseId: 'tool-first-1' },
    settings: { modelId: 'claude-sonnet-4-5', reasoningEffort: 'high' },
    ts: now,
  });

  // 2. Parent Task tool announces childId; even though the watcher dropped the initial file,
  //    ChildSessions records pending ownership and triggers onPendingChildFileNeeded.
  children.admitChildObservation({
    parentAppSessionId: parentId,
    role: 'worker',
    providerSessionId: childId,
    label: 'Fresh Subagent',
    status: 'running',
    spawnLink: { kind: 'tool-use', id: 'tool-first-1' },
    requiresExactLaunchSettings: true,
  });

  assert.deepEqual(neededFiles, [childId], 'onPendingChildFileNeeded fired for unseen child file');
  assert.equal(children.ownsProviderSession(childId), true, 'child ID is now owned for watcher');
  const childCard = emitted.find(
    (e): e is Extract<Protocol.ServerEvent, { type: 'session.child' }> =>
      e.type === 'session.child' && e.child.childSessionId === 'child-first-1',
  );
  assert.ok(childCard, 'subagent card published after indexing unseen first file');
  assert.equal(childCard.child.modelId, 'claude-sonnet-4-5');
  assert.equal(existsSync(childPath), true);
});

test('upgrade preserves pinned and renamed outside Droid chats, prunes the rest, emits one-time notice, and leaves disk files untouched', async (t) => {
  const { home, droidSessionsDir } = withIsolatedEnv(t, 'droidex-upgrade-path-');
  const cwd = join(home, 'workspace');
  const now = Date.now();

  const pinnedPath = writeDroidTranscript(droidSessionsDir, 'outside-pinned', {
    cwd,
    title: 'Pinned CLI Chat',
    userText: 'pinned_outside_marker',
    ts: now - 4_000,
  });
  const renamedPath = writeDroidTranscript(droidSessionsDir, 'outside-renamed', {
    cwd,
    title: 'Original CLI Title',
    userText: 'renamed_outside_marker',
    ts: now - 3_000,
  });
  const droppedPath1 = writeDroidTranscript(droidSessionsDir, 'outside-drop-1', {
    cwd,
    title: 'Unorganized CLI 1',
    userText: 'dropped_outside_marker_1',
    ts: now - 2_000,
  });
  const droppedPath2 = writeDroidTranscript(droidSessionsDir, 'outside-drop-2', {
    cwd,
    title: 'Unorganized CLI 2',
    userText: 'dropped_outside_marker_2',
    ts: now - 1_000,
  });
  const ownedPath = writeDroidTranscript(droidSessionsDir, 'already-owned', {
    cwd,
    title: 'Already Owned',
    userText: 'already_owned_marker',
    ts: now - 5_000,
  });

  // Snapshot file contents & mtimes before upgrade to verify ZERO disk mutations.
  const diskBefore = [pinnedPath, renamedPath, droppedPath1, droppedPath2, ownedPath].map((p) => ({
    path: p,
    content: readFileSync(p, 'utf8'),
    mtimeMs: statSync(p).mtimeMs,
  }));

  // Seed pre-upgrade state: canonical DB owns only 'already-owned'; chat-organization.json
  // pins 'outside-pinned' and renames 'outside-renamed'; derived search DB has cached rows
  // for all 5 sessions (simulating an upgrade from before Phase 1).
  const history = new HistoryIndex();
  persistTestSummaries([
    sessionSummary({
      appSessionId: 'already-owned',
      providerSessionId: 'already-owned',
      title: 'Already Owned',
      cwd,
      workspaceKind: 'folder',
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
    }),
  ]);
  history.close();

  const droidexDir = join(home, '.factory', 'droidex');
  writeFileSync(
    join(droidexDir, 'chat-organization.json'),
    JSON.stringify({
      imported: true,
      chats: {
        'outside-pinned': { pinnedAt: now - 10_000 },
        'outside-renamed': { displayTitle: 'My Custom Name' },
      },
      workspaces: [cwd],
    }),
  );

  // Seed derived cache with all 5 rows (pre-Phase 1 state).
  const preUpgradeDb = new HistoryIndexDatabase(canonicalDbPath(home));
  preUpgradeDb.reconcileSessionFilePaths([
    { providerSessionId: 'already-owned', path: ownedPath },
    { providerSessionId: 'outside-pinned', path: pinnedPath },
    { providerSessionId: 'outside-renamed', path: renamedPath },
    { providerSessionId: 'outside-drop-1', path: droppedPath1 },
    { providerSessionId: 'outside-drop-2', path: droppedPath2 },
  ]);
  await preUpgradeDb.close();

  // First boot after upgrade.
  const firstEvents: Protocol.ServerEvent[] = [];
  const firstManager = new SessionManager((e) => firstEvents.push(e));
  try {
    await firstManager.handle({ type: 'sessions.list', workspaceCwds: [cwd] });
  } finally {
    await firstManager.shutdown();
  }

  const firstList = firstEvents.find(
    (e): e is Extract<Protocol.ServerEvent, { type: 'sessions.list' }> =>
      e.type === 'sessions.list',
  );
  assert.ok(firstList, 'first boot emits sessions.list');
  assert.deepEqual(
    firstList.sessions.map((s) => s.appSessionId).sort(),
    ['already-owned', 'outside-pinned', 'outside-renamed'],
    'pinned and renamed outside chats stay; unorganized outside chats leave sidebar',
  );
  assert.equal(
    firstList.outsideDroidSessionsPruned,
    2,
    'one-time notice reports the 2 pruned outside Droid chats',
  );

  // Verify derived cache dropped the 2 unorganized chats.
  const verifySearchDb = new DatabaseSync(searchDbPath(home), { readOnly: true });
  const cachedIds = (
    verifySearchDb
      .prepare('SELECT provider_session_id FROM session_file_cache ORDER BY provider_session_id')
      .all() as Array<{ provider_session_id: string }>
  ).map((r) => r.provider_session_id);
  verifySearchDb.close();
  assert.deepEqual(cachedIds, ['already-owned', 'outside-pinned', 'outside-renamed']);

  // Second boot: notice is NOT shown again, and pinned/renamed chats stay owned.
  const secondEvents: Protocol.ServerEvent[] = [];
  const secondManager = new SessionManager((e) => secondEvents.push(e));
  try {
    await secondManager.handle({ type: 'sessions.list', workspaceCwds: [cwd] });
  } finally {
    await secondManager.shutdown();
  }
  const secondList = secondEvents.find(
    (e): e is Extract<Protocol.ServerEvent, { type: 'sessions.list' }> =>
      e.type === 'sessions.list',
  );
  assert.ok(secondList, 'second boot emits sessions.list');
  assert.deepEqual(secondList.sessions.map((s) => s.appSessionId).sort(), [
    'already-owned',
    'outside-pinned',
    'outside-renamed',
  ]);
  assert.equal(secondList.outsideDroidSessionsPruned, undefined, 'prune notice is shown only once');

  // Verify EVERY harness session file on disk is completely untouched.
  for (const before of diskBefore) {
    assert.equal(existsSync(before.path), true, `${before.path} still exists on disk`);
    assert.equal(
      readFileSync(before.path, 'utf8'),
      before.content,
      `${before.path} content untouched`,
    );
    assert.equal(statSync(before.path).mtimeMs, before.mtimeMs, `${before.path} mtime untouched`);
  }
});

test(
  'owned chat continued in CLI updates updatedAt on reconcile and indexes new CLI messages',
  needsFts5,
  async (t) => {
    const { home, droidSessionsDir } = withIsolatedEnv(t, 'droidex-cli-continue-');
    const cwd = join(home, 'workspace');
    const now = Date.now();
    const id = 'owned-cli-continued';
    const filePath = writeDroidTranscript(droidSessionsDir, id, {
      cwd,
      userText: 'started_in_droidex',
      ts: now - 60_000,
    });
    utimesSync(filePath, new Date(now - 60_000), new Date(now - 60_000));

    const history = new HistoryIndex();
    persistTestSummaries([
      sessionSummary({
        appSessionId: id,
        providerSessionId: id,
        title: 'Continued Chat',
        cwd,
        workspaceKind: 'folder',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }),
    ]);
    history.close();

    const pendingSlices: Array<{ cb: () => void | Promise<void>; cancelled: boolean }> = [];
    const indexDb = new HistoryIndexDatabase(canonicalDbPath(home), {
      schedule: (cb) => {
        const entry = { cb, cancelled: false };
        pendingSlices.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: (timer) => {
        (timer as unknown as { cancelled: boolean }).cancelled = true;
      },
    });
    const drainSlices = async () => {
      for (;;) {
        const next = pendingSlices.findIndex((s) => !s.cancelled);
        if (next === -1) break;
        const [entry] = pendingSlices.splice(next, 1);
        await entry?.cb();
      }
    };
    t.after(async () => await indexDb.close());
    indexDb.reconcileSessionFiles();
    await drainSlices();

    // User continues the same owned chat in Droid CLI.
    const later = now + 5_000;
    appendFileSync(
      filePath,
      `${JSON.stringify({
        id: `${id}-cli-u2`,
        type: 'message',
        timestamp: new Date(later).toISOString(),
        message: { role: 'user', content: [{ type: 'text', text: 'added_in_droid_cli_turn' }] },
      })}\n`,
    );
    utimesSync(filePath, new Date(later), new Date(later));

    const rec = indexDb.reconcileSessionFilePaths([{ providerSessionId: id, path: filePath }]);
    assert.equal(rec.changed, 1);
    assert.ok((rec.upserts[0]?.summary?.updatedAt ?? 0) >= later - 1_000);

    await drainSlices();
    const hits = await indexDb.search('added_in_droid_cli_turn');
    assert.equal(hits[0]?.appSessionId, id);
  },
);
