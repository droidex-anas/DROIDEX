import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import type { ServerEvent } from '@droidex/protocol';
import type { NativeSessionSources } from './nativeSessionImport.js';
import { HarnessSavedChats } from './harnessSavedChats.js';
import { SessionHistoryQueries } from './SessionHistoryQueries.js';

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
    savedChats: new HarnessSavedChats(() => ({})),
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

test('chats read from files are listed at once, and a harness that fails costs only its own', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'served-list-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const events: ServerEvent[] = [];
  const chat = { id: 'grok-1', cwd: root, title: 'Fix the build', updatedAt: 5 };
  let listed: () => void = () => undefined;
  const firstList = new Promise<void>((resolve) => {
    listed = resolve;
  });
  const queries = new SessionHistoryQueries({
    searchSessions: () => Promise.resolve({ results: [], indexingIncomplete: false }),
    resolveSummary: () => undefined,
    isBotSession: () => false,
    botSessionAliases: () => [],
    whenBootReconciled: () => Promise.resolve(),
    nativeSessionLookup: () => () => undefined,
    indexSessionFiles: () => Promise.resolve(),
    savedChats: new HarnessSavedChats((provider) => ({
      savedChats: async () => {
        await firstList;
        if (provider === 'copilot') throw new Error('Signed out');
        return [chat];
      },
    })),
    updateStoredSummary: () => Promise.resolve(undefined),
    nativeSessionSources: {
      claudeProjectsDir: root,
      codexSessionsDir: root,
      opencodeDbPath: join(root, 'none.db'),
      droidMainSessionsDir: root,
      droidAltRoots: [],
    },
    emit: (event) => {
      events.push(event);
      listed();
    },
  });
  const ask = async (provider?: 'copilot' | 'grok') => {
    events.length = 0;
    await queries.listNative({
      type: 'sessions.listNative',
      requestId: 'l',
      query: 'build',
      ...(provider ? { provider } : {}),
    });
    return events.map((event) => {
      if (event.type === 'error') return event.message;
      assert.ok(event.type === 'sessions.nativeList');
      return [
        event.sessions.map((session) => session.provider),
        event.stillReading ?? event.unread,
      ];
    });
  };
  assert.deepEqual(await ask(), [
    [[], ['copilot', 'grok', 'antigravity']],
    [['grok', 'antigravity'], ['copilot']],
  ]);
  assert.deepEqual(await ask('grok'), [[['grok'], undefined]]);
  assert.deepEqual(await ask('copilot'), ['Signed out']);
});
