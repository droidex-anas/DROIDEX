import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import type { HistorySearchReply, ServerEvent } from '@droidex/protocol';
import { assertValidBridgeCommand } from './bridgeCommandValidation.js';
import type { NativeSessionSources } from './nativeSessionImport.js';
import { SessionHistoryQueries } from './SessionHistoryQueries.js';

function createQueries(
  searchSessions: (
    query: string,
    isStale?: () => boolean,
    minTs?: number,
  ) => Promise<HistorySearchReply>,
) {
  const events: ServerEvent[] = [];
  const queries = new SessionHistoryQueries({
    searchSessions,
    resolveSummary: () => undefined,
    isBotSession: () => false,
    botSessionAliases: () => [],
    whenBootReconciled: () => Promise.resolve(),
    nativeSessionLookup: () => () => undefined,
    indexSessionFiles: () => Promise.resolve(),
    updateStoredSummary: () => Promise.resolve(undefined),
    emit: (event) => events.push(event),
  });
  return { queries, events };
}

test('sessions.search answers the requester with indexed results and their completeness', async () => {
  const results = [
    {
      appSessionId: 'app-1',
      matches: [{ snippet: '…hi bro whatsapp…', author: 'user' as const, ts: 1_700_000_000_000 }],
    },
  ];
  const queried: string[] = [];
  const { queries, events } = createQueries((query) => {
    queried.push(query);
    return Promise.resolve({ results, indexingIncomplete: true });
  });

  await queries.search({ type: 'sessions.search', requestId: 'req-7', query: 'whatsapp' });

  assert.deepEqual(queried, ['whatsapp']);
  assert.deepEqual(events, [
    { type: 'sessions.searchResults', requestId: 'req-7', results, indexingIncomplete: true },
  ]);
});

test('a superseded sessions.search scan does not emit its results', async () => {
  // Gate the scan so the newer query lands while the older one is in flight;
  // determinism comes from the gate, not from timing.
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { queries, events } = createQueries(async (_query, isStale) => {
    await gate;
    return {
      results: isStale?.()
        ? []
        : [{ appSessionId: 'app-1', matches: [{ snippet: 'hit', author: 'user', ts: 1 }] }],
      indexingIncomplete: false,
    };
  });

  const first = queries.search({ type: 'sessions.search', requestId: 'req-1', query: 'a' });
  const second = queries.search({ type: 'sessions.search', requestId: 'req-2', query: 'ab' });
  release();
  await Promise.all([first, second]);

  assert.deepEqual(
    events.map((event) => event.type === 'sessions.searchResults' && event.requestId),
    ['req-2'],
  );
});

test('sessions.search waits for boot reconciliation before querying and drops requests superseded during the wait', async () => {
  let releaseBoot = (): void => {};
  const bootGate = new Promise<void>((resolve) => {
    releaseBoot = resolve;
  });
  const queried: string[] = [];
  const events: ServerEvent[] = [];
  const queries = new SessionHistoryQueries({
    searchSessions: (query) => {
      queried.push(query);
      return Promise.resolve({
        results: [{ appSessionId: 'app-1', matches: [{ snippet: query, author: 'user', ts: 1 }] }],
        indexingIncomplete: false,
      });
    },
    resolveSummary: () => undefined,
    isBotSession: () => false,
    botSessionAliases: () => [],
    whenBootReconciled: () => bootGate,
    nativeSessionLookup: () => () => undefined,
    indexSessionFiles: () => Promise.resolve(),
    updateStoredSummary: () => Promise.resolve(undefined),
    emit: (event) => events.push(event),
  });

  const first = queries.search({ type: 'sessions.search', requestId: 'req-1', query: 'first' });
  const second = queries.search({ type: 'sessions.search', requestId: 'req-2', query: 'second' });
  assert.deepEqual(queried, []);

  releaseBoot();
  await Promise.all([first, second]);

  assert.deepEqual(queried, ['second']);
  assert.deepEqual(
    events.map((event) => event.type === 'sessions.searchResults' && event.requestId),
    ['req-2'],
  );
});

test('reserved, unclaimed external, and Bot-marked native sessions stay out of discovery and import', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droidex-history-queries-bot-'));
  const claudeProjectsDir = join(root, 'claude', 'projects');
  const codexSessionsDir = join(root, 'codex', 'sessions');
  const opencodeDbPath = join(root, 'opencode', 'opencode.db');
  const droidMainSessionsDir = join(root, 'droid', 'sessions');
  mkdirSync(claudeProjectsDir, { recursive: true });
  mkdirSync(codexSessionsDir, { recursive: true });
  mkdirSync(join(root, 'opencode'), { recursive: true });
  mkdirSync(droidMainSessionsDir, { recursive: true });
  const sources: NativeSessionSources = {
    claudeProjectsDir,
    codexSessionsDir,
    opencodeDbPath,
    droidMainSessionsDir,
    droidAltRoots: [],
  };
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  t.after(() => {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    rmSync(root, { recursive: true, force: true });
  });

  const writeJsonl = (filePath: string, rows: unknown[], mtimeMs: number): void => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    const time = new Date(mtimeMs);
    utimesSync(filePath, time, time);
  };

  const projectDir = join(claudeProjectsDir, '-Users-dev-repo');
  for (const [sessionId, mtimeMs] of [
    ['claude-ordinary', 1_775_500_000_000],
    ['claude-reserved', 1_775_600_000_000],
    ['claude-unclaimed-bot', 1_775_700_000_000],
  ] as const) {
    writeJsonl(
      join(projectDir, `${sessionId}.jsonl`),
      [
        {
          type: 'user',
          uuid: `u-${sessionId}`,
          sessionId,
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Hello' },
        },
      ],
      mtimeMs,
    );
  }
  writeJsonl(
    join(droidMainSessionsDir, '-Users-dev-repo', 'droid-bot-marked.jsonl'),
    [
      {
        type: 'session_start',
        id: 'droid-bot-marked',
        cwd: '/Users/dev/repo',
        title: 'Bot Droid',
        sessionPurpose: 'bot',
      },
      {
        type: 'message',
        id: 'm1',
        message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      },
      {
        type: 'message',
        id: 'm2',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
      },
    ],
    1_775_800_000_000,
  );

  const events: ServerEvent[] = [];
  let indexCalls = 0;
  const queries = new SessionHistoryQueries({
    searchSessions: () => Promise.resolve({ results: [], indexingIncomplete: false }),
    resolveSummary: () => undefined,
    isBotSession: (id) => id === 'claude-reserved' || id === 'bot-app-unclaimed',
    botSessionAliases: () => ['claude-reserved', 'bot-app-unclaimed', 'claude-unclaimed-bot'],
    whenBootReconciled: () => Promise.resolve(),
    // Neither claude-reserved nor claude-unclaimed-bot appears in durable nativeSessionLookup().
    nativeSessionLookup:
      (options) =>
      ({ nativeSessionId }) =>
        options?.includeUnclaimedExternal && nativeSessionId === 'claude-unclaimed-bot'
          ? 'bot-app-unclaimed'
          : undefined,
    indexSessionFiles: () => {
      indexCalls += 1;
      return Promise.resolve();
    },
    updateStoredSummary: () => Promise.resolve(undefined),
    nativeSessionSources: sources,
    emit: (event) => events.push(event),
  });

  await queries.listNative({ type: 'sessions.listNative', requestId: 'l', limit: 1 });
  const listed = events.find((event) => event.type === 'sessions.nativeList');
  assert.deepEqual(
    listed?.sessions.map((session) => session.nativeSessionId),
    ['claude-ordinary'],
  );

  for (const [requestId, nativeSessionId] of [
    ['i-reserved', 'claude-reserved'],
    ['i-unclaimed', 'claude-unclaimed-bot'],
  ] as const) {
    await queries.importNative({
      type: 'sessions.importNative',
      requestId,
      provider: 'claude',
      nativeSessionId,
    });
    const imported = events.find(
      (event) => event.type === 'sessions.nativeImported' && event.requestId === requestId,
    );
    assert.ok(imported && imported.type === 'sessions.nativeImported' && !imported.ok);
    assert.match(imported.message, /Bot manages this chat/);
  }
  assert.equal(indexCalls, 0);
});

test('sessions.search forwards minTs and validates it at the bridge boundary', async () => {
  const received: Array<{ query: string; minTs: number | undefined }> = [];
  const { queries } = createQueries((query, _isStale, minTs) => {
    received.push({ query, minTs });
    return Promise.resolve({ results: [], indexingIncomplete: false });
  });

  await queries.search({
    type: 'sessions.search',
    requestId: 'req-min-ts',
    query: 'release',
    minTs: 1_700_000_000_000,
  });
  assert.deepEqual(received, [{ query: 'release', minTs: 1_700_000_000_000 }]);

  await assertValidBridgeCommand({
    type: 'sessions.search',
    requestId: 'req-ok',
    query: 'release',
    minTs: 1_700_000_000_000,
  });
  await assert.rejects(
    assertValidBridgeCommand({
      type: 'sessions.search',
      requestId: 'req-bad',
      query: 'release',
      minTs: -1,
    }),
    /minTs/,
  );
  await assert.rejects(
    assertValidBridgeCommand({
      type: 'sessions.search',
      requestId: 'req-nan',
      query: 'release',
      minTs: Number.NaN,
    }),
    /minTs/,
  );
});
