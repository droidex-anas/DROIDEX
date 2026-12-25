import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import { assertValidBridgeCommand } from './bridgeCommandValidation.js';
import { providerSessionsDir } from './droidexPaths.js';
import {
  buildImportedProviderTranscript,
  listNativeSessions,
  type NativeSessionSources,
} from './nativeSessionImport.js';
import { PROJECT_THREAD_BRIEF_PREFIX } from './projects/projectThreadBrief.js';
import { SessionHistoryQueries } from './SessionHistoryQueries.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

function createFixtureRoot(): { root: string; sources: NativeSessionSources; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'droidex-native-import-queries-'));
  const claudeProjectsDir = join(root, 'claude', 'projects');
  const codexSessionsDir = join(root, 'codex', 'sessions');
  const opencodeDbPath = join(root, 'opencode', 'opencode.db');
  const droidMainSessionsDir = join(root, 'droid', 'sessions');
  const droidAltSessionsDir = join(root, 'droid-alt', 'sessions');
  mkdirSync(claudeProjectsDir, { recursive: true });
  mkdirSync(codexSessionsDir, { recursive: true });
  mkdirSync(join(root, 'opencode'), { recursive: true });
  mkdirSync(droidMainSessionsDir, { recursive: true });
  mkdirSync(droidAltSessionsDir, { recursive: true });
  return {
    root,
    sources: {
      claudeProjectsDir,
      codexSessionsDir,
      opencodeDbPath,
      droidMainSessionsDir,
      droidAltRoots: [{ profile: 'alt', root: droidAltSessionsDir }],
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function writeJsonl(filePath: string, rows: unknown[], mtimeMs?: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  if (mtimeMs !== undefined) {
    const t = new Date(mtimeMs);
    utimesSync(filePath, t, t);
  }
}

test('SessionHistoryQueries deduplicates, serializes concurrent imports, and replies to concurrent listNative calls', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    writeJsonl(
      join(projectDir, 'claude-q-1.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-1',
          sessionId: 'claude-q-1',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Import me once' },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          sessionId: 'claude-q-1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
        },
      ],
      1_775_500_000_000,
    );

    const events: ServerEvent[] = [];
    const tracked = new Map<string, SessionSummary>();
    let indexCalls = 0;
    let releaseBoot = (): void => {};
    let bootGate: Promise<void> | null = new Promise<void>((resolve) => {
      releaseBoot = resolve;
    });

    const queries = new SessionHistoryQueries({
      searchSessions: () => Promise.resolve({ results: [], indexingIncomplete: false }),
      resolveSummary: (id) => tracked.get(id),
      isBotSession: () => false,
      botSessionAliases: () => [],
      whenBootReconciled: async () => {
        if (bootGate) await bootGate;
      },
      nativeSessionLookup:
        () =>
        ({ provider, nativeSessionId }) => {
          for (const s of tracked.values()) {
            if (
              s.provider === provider &&
              (s.appSessionId === nativeSessionId ||
                s.providerSessionId === nativeSessionId ||
                s.resumeId === nativeSessionId)
            ) {
              return s.appSessionId;
            }
          }
          return undefined;
        },
      indexSessionFiles: async (change) => {
        indexCalls += 1;
        if (change) {
          tracked.set(
            change.providerSessionId,
            sessionSummary({
              appSessionId: change.providerSessionId,
              providerSessionId: change.providerSessionId,
              provider: 'claude',
              cwd: '/Users/dev/repo',
              title: 'Import me once',
            }),
          );
        }
      },
      updateStoredSummary: async (id) => tracked.get(id),
      nativeSessionSources: sources,
      emit: (event) => events.push(event),
    });

    // Concurrent listNative requests (e.g. multiple connected clients) each receive their own reply.
    const firstList = queries.listNative({
      type: 'sessions.listNative',
      requestId: 'list-1',
      provider: 'claude',
    });
    const secondList = queries.listNative({
      type: 'sessions.listNative',
      requestId: 'list-2',
      provider: 'claude',
    });
    releaseBoot();
    bootGate = null;
    await Promise.all([firstList, secondList]);

    const listEvents = events.filter((e) => e.type === 'sessions.nativeList');
    assert.deepEqual(listEvents.map((e) => e.requestId).sort(), ['list-1', 'list-2']);
    assert.equal(listEvents[0]?.sessions[0]?.existingAppSessionId, undefined);
    assert.equal(listEvents[1]?.sessions[0]?.existingAppSessionId, undefined);

    // Concurrent imports of the same native session serialize; second sees alreadyImported.
    await Promise.all([
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'imp-1',
        provider: 'claude',
        nativeSessionId: 'claude-q-1',
      }),
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'imp-2',
        provider: 'claude',
        nativeSessionId: 'claude-q-1',
      }),
    ]);

    assert.equal(indexCalls, 1);
    const importEvents = events.filter((e) => e.type === 'sessions.nativeImported');
    assert.equal(importEvents.length, 2);
    assert.equal(importEvents[0]?.ok, true);
    assert.equal(importEvents[0]?.ok && importEvents[0].alreadyImported, undefined);
    assert.equal(importEvents[1]?.ok, true);
    assert.equal(importEvents[1]?.ok && importEvents[1].alreadyImported, true);

    // Subsequent listNative marks the session as already in DROIDEX.
    await queries.listNative({
      type: 'sessions.listNative',
      requestId: 'list-3',
      provider: 'claude',
    });
    const latestList = events.filter((e) => e.type === 'sessions.nativeList').at(-1);
    assert.equal(latestList?.sessions[0]?.existingAppSessionId, 'claude-q-1');
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});

test('bridge validation rejects unsafe native session IDs and mismatched droidProfile', async () => {
  await assert.rejects(
    assertValidBridgeCommand({
      type: 'sessions.importNative',
      requestId: 'r1',
      provider: 'claude',
      nativeSessionId: '../etc/passwd',
    }),
    /valid native session ID/,
  );
  await assert.rejects(
    assertValidBridgeCommand({
      type: 'sessions.importNative',
      requestId: 'r2',
      provider: 'claude',
      nativeSessionId: 'abc',
      droidProfile: 'alt',
    }),
    /droidProfile only applies/,
  );
  await assert.doesNotReject(
    assertValidBridgeCommand({
      type: 'sessions.importNative',
      requestId: 'r3',
      provider: 'droid',
      nativeSessionId: 'droid-123',
      droidProfile: 'alt',
    }),
  );
});

test('OpenCode listing surfaces SQLite failures when opencode is explicitly selected', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    mkdirSync(dirname(sources.opencodeDbPath), { recursive: true });
    writeFileSync(sources.opencodeDbPath, 'not a sqlite database', 'utf8');
    await assert.rejects(listNativeSessions({ provider: 'opencode' }, sources));
    // Scanning all harnesses still returns other providers without crashing.
    const all = await listNativeSessions({}, sources);
    assert.deepEqual(all, []);
  } finally {
    cleanup();
  }
});

test('long Claude transcripts keep the newest 4,000 messages instead of dropping the tail', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    const records: unknown[] = [];
    for (let i = 0; i < 4_010; i += 1) {
      records.push({
        type: i % 2 === 0 ? 'user' : 'assistant',
        uuid: `m-${String(i)}`,
        sessionId: 'claude-long',
        cwd: '/Users/dev/repo',
        message:
          i % 2 === 0
            ? { role: 'user', content: `User turn ${String(i)}` }
            : {
                role: 'assistant',
                content: [{ type: 'text', text: `Assistant turn ${String(i)}` }],
              },
      });
    }
    writeJsonl(join(projectDir, 'claude-long.jsonl'), records, 1_775_600_000_000);
    const transcript = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: 'claude-long' },
      sources,
    );
    // 1 session_start line + newest 4,000 message lines.
    assert.equal(transcript.lines.length, 4_001);
    assert.equal(transcript.title, 'User turn 0');
    assert.match(transcript.lines[1] ?? '', /User turn 10/);
    assert.match(transcript.lines[transcript.lines.length - 1] ?? '', /Assistant turn 4009/);
  } finally {
    cleanup();
  }
});

test('Claude sessions with an oversized (>64 KiB) first prompt still list and stream-import cleanly', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    const hugePadding = `${'é'.repeat(2_000)}${'x'.repeat(75_000)}`;

    // 1. Oversized string content user prompt (> 64 KiB) with escaped quotes and CRLF line endings.
    const hugeStringSession = join(projectDir, 'claude-huge-string.jsonl');
    const stringRows = [
      {
        type: 'user',
        uuid: 'u-1',
        sessionId: 'claude-huge-string',
        cwd: '/Users/dev/repo',
        message: { role: 'user', content: `Inspect "huge" payload\n${hugePadding}` },
      },
      {
        type: 'assistant',
        uuid: 'a-1',
        sessionId: 'claude-huge-string',
        cwd: '/Users/dev/repo',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'Reviewed the huge payload.' }],
        },
      },
    ];
    mkdirSync(dirname(hugeStringSession), { recursive: true });
    writeFileSync(
      hugeStringSession,
      `${stringRows.map((row) => JSON.stringify(row)).join('\r\n')}\r\n`,
      'utf8',
    );
    const hugeStringMtime = new Date(1_775_600_005_000);
    utimesSync(hugeStringSession, hugeStringMtime, hugeStringMtime);

    // 2. Oversized array text block prompt (> 64 KiB).
    writeJsonl(
      join(projectDir, 'claude-huge-array.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-arr-1',
          sessionId: 'claude-huge-array',
          cwd: '/Users/dev/repo',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `Array prompt title\n${hugePadding}` }],
          },
        },
        {
          type: 'assistant',
          uuid: 'a-arr-1',
          sessionId: 'claude-huge-array',
          cwd: '/Users/dev/repo',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Ack.' }],
          },
        },
      ],
      1_775_600_002_000,
    );

    // 3. Oversized project-thread brief must still be filtered out.
    writeJsonl(
      join(projectDir, 'claude-huge-project.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-proj-1',
          sessionId: 'claude-huge-project',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: `${PROJECT_THREAD_BRIEF_PREFIX}${hugePadding}` },
        },
        {
          type: 'assistant',
          uuid: 'a-proj-1',
          sessionId: 'claude-huge-project',
          cwd: '/Users/dev/repo',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] },
        },
      ],
      1_775_600_003_000,
    );

    const listed = await listNativeSessions({ provider: 'claude' }, sources);
    assert.deepEqual(
      listed.map((c) => [c.nativeSessionId, c.title, c.cwd]),
      [
        ['claude-huge-string', 'Inspect "huge" payload', '/Users/dev/repo'],
        ['claude-huge-array', 'Array prompt title', '/Users/dev/repo'],
      ],
    );
    assert.equal(listed[0]?.modelId, 'claude-sonnet-4-6');

    const imported = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: 'claude-huge-string' },
      sources,
    );
    assert.equal(imported.title, 'Inspect "huge" payload');
    assert.equal(imported.lines.length, 3);
    assert.ok(imported.lines[1]?.includes('é'.repeat(2_000)));
  } finally {
    cleanup();
  }
});

test('OpenCode listing skips malformed JSON rows without hiding healthy sessions and pages long imports', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const db = new DatabaseSync(sources.opencodeDbPath);
    try {
      db.exec(`
        CREATE TABLE session (
          id TEXT PRIMARY KEY,
          parent_id TEXT,
          title TEXT,
          directory TEXT,
          time_created INTEGER,
          time_updated INTEGER
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL,
          data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL,
          data TEXT NOT NULL
        );
      `);
      // Corrupt session with malformed JSON in both message and part rows.
      db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      ).run('oc-corrupt', 'Corrupt chat', '/Users/dev/repo', 1_775_600_000_000, 1_775_600_001_000);
      db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      ).run('m-bad', 'oc-corrupt', 1_775_600_000_100, '{not valid json');
      db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      ).run('p-bad', 'm-bad', 'oc-corrupt', 1_775_600_000_100, '{still bad');

      // Healthy long session (> 4,000 messages) with a generic title.
      db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      ).run(
        'oc-long',
        'New session - 2026-04-17',
        '/Users/dev/repo',
        1_775_600_100_000,
        1_775_600_200_000,
      );
      const insertMsg = db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      );
      const insertPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );
      db.exec('BEGIN');
      for (let i = 0; i < 4_020; i += 1) {
        const msgId = `oc-m-${String(i).padStart(4, '0')}`;
        const ts = 1_775_600_100_000 + i;
        const role = i % 2 === 0 ? 'user' : 'assistant';
        insertMsg.run(
          msgId,
          'oc-long',
          ts,
          JSON.stringify(
            role === 'user'
              ? { role: 'user' }
              : { role: 'assistant', providerID: 'anthropic', modelID: 'claude-sonnet-4-6' },
          ),
        );
        insertPart.run(
          `oc-p-${String(i).padStart(4, '0')}`,
          msgId,
          'oc-long',
          ts,
          JSON.stringify({ type: 'text', text: `OpenCode turn ${String(i)}` }),
        );
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }

    const listed = await listNativeSessions({ provider: 'opencode' }, sources);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.nativeSessionId, 'oc-long');
    assert.equal(listed[0]?.title, 'OpenCode turn 0');
    assert.equal(listed[0]?.modelId, 'anthropic/claude-sonnet-4-6');

    const transcript = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: 'oc-long' },
      sources,
    );
    // Generic title is still derived from turn 0 while the transcript keeps the newest 4,000 turns.
    assert.equal(transcript.title, 'OpenCode turn 0');
    assert.equal(transcript.lines.length, 4_001);
    assert.match(transcript.lines[1] ?? '', /OpenCode turn 20/);
    assert.match(transcript.lines[transcript.lines.length - 1] ?? '', /OpenCode turn 4019/);
  } finally {
    cleanup();
  }
});

test('SessionHistoryQueries serializes colliding cross-provider and cross-profile imports and cleans up failed Codex writes', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    // 1. Claude + OpenCode sharing nativeSessionId "shared-ext".
    writeJsonl(
      join(sources.claudeProjectsDir, '-Users-dev-repo', 'shared-ext.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-1',
          sessionId: 'shared-ext',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Claude prompt' },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          sessionId: 'shared-ext',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Claude reply' }] },
        },
      ],
      1_775_650_000_000,
    );
    const db = new DatabaseSync(sources.opencodeDbPath);
    try {
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
      `);
      db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?)').run(
        'shared-ext',
        'OpenCode colliding',
        '/Users/dev/repo',
        1,
        1_775_650_000_000,
      );
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        'm1',
        'shared-ext',
        1,
        JSON.stringify({ role: 'user' }),
      );
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run(
        'p1',
        'm1',
        'shared-ext',
        1,
        JSON.stringify({ type: 'text', text: 'OpenCode prompt' }),
      );
    } finally {
      db.close();
    }

    // 2. Droid Main + Alt sharing nativeSessionId "shared-droid".
    const droidRows = [
      { type: 'session_start', id: 'shared-droid', cwd: '/Users/dev/repo', title: 'Droid chat' },
      {
        type: 'message',
        id: 'm1',
        message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      },
      {
        type: 'message',
        id: 'm2',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Yo' }] },
      },
    ];
    writeJsonl(
      join(sources.droidMainSessionsDir, '-Users-dev-repo', 'shared-droid.jsonl'),
      droidRows,
      1_775_650_000_000,
    );
    writeJsonl(
      join(sources.droidAltRoots[0]!.root, '-Users-dev-repo', 'shared-droid.jsonl'),
      droidRows,
      1_775_650_005_000,
    );

    // 3. Codex session for orphan cleanup test.
    const codexThreadId = '019d0000-0000-7000-8000-000000000099';
    writeJsonl(
      join(sources.codexSessionsDir, '2026', '04', `rollout-${codexThreadId}.jsonl`),
      [
        { type: 'session_meta', payload: { id: codexThreadId, cwd: '/Users/dev/repo' } },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Codex orphan check' }],
          },
        },
      ],
      1_775_650_000_000,
    );

    const events: ServerEvent[] = [];
    const tracked = new Map<string, SessionSummary>();
    const durable = new Set<string>();
    const indexedPaths: string[] = [];
    let claimCalls = 0;
    let skipNextIndex = false;
    let failNextClaim = false;

    const queries = new SessionHistoryQueries({
      searchSessions: () => Promise.resolve({ results: [], indexingIncomplete: false }),
      resolveSummary: (id) => tracked.get(id),
      isBotSession: () => false,
      botSessionAliases: () => [],
      whenBootReconciled: () => Promise.resolve(),
      nativeSessionLookup:
        (options) =>
        ({ provider, nativeSessionId, droidProfile }) => {
          for (const s of tracked.values()) {
            const isDurable = durable.has(s.appSessionId);
            if (!isDurable && !(options?.includeUnclaimedExternal && s.provider !== 'droid')) {
              continue;
            }
            if (
              s.provider === provider &&
              (provider !== 'droid' || s.droidProfile === droidProfile) &&
              (s.appSessionId === nativeSessionId ||
                s.providerSessionId === nativeSessionId ||
                s.resumeId === nativeSessionId)
            ) {
              return s.appSessionId;
            }
          }
          return undefined;
        },
      indexSessionFiles: async (change) => {
        if (!change) return;
        indexedPaths.push(change.path);
        // Yield across a microtask boundary so concurrent imports would interleave if unlocked.
        await Promise.resolve();
        if (!existsSync(change.path)) {
          tracked.delete(change.providerSessionId);
          return;
        }
        if (skipNextIndex) {
          skipNextIndex = false;
          return;
        }
        if (!tracked.has(change.providerSessionId)) {
          const isDroid = change.providerSessionId === 'shared-droid';
          const isAlt = change.path.includes('droid-alt');
          tracked.set(
            change.providerSessionId,
            sessionSummary({
              appSessionId: change.providerSessionId,
              providerSessionId: change.providerSessionId,
              provider: isDroid
                ? 'droid'
                : change.providerSessionId === 'shared-ext'
                  ? 'claude'
                  : 'codex',
              ...(isDroid && isAlt ? { droidProfile: 'alt' } : {}),
              ...(change.providerSessionId !== 'shared-ext' && !isDroid
                ? { resumeId: codexThreadId }
                : {}),
              cwd: '/Users/dev/repo',
              title: 'Indexed',
            }),
          );
        }
      },
      updateStoredSummary: async (id) => {
        claimCalls += 1;
        if (failNextClaim) {
          failNextClaim = false;
          throw new Error('simulated durability failure');
        }
        const summary = tracked.get(id);
        if (summary) durable.add(id);
        return summary;
      },
      nativeSessionSources: sources,
      emit: (event) => events.push(event),
    });

    // Cross-provider collision: Claude wins, OpenCode fails without claiming Claude's file.
    await Promise.all([
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'ext-claude',
        provider: 'claude',
        nativeSessionId: 'shared-ext',
      }),
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'ext-opencode',
        provider: 'opencode',
        nativeSessionId: 'shared-ext',
      }),
    ]);
    const extClaude = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'ext-claude',
    );
    const extOpenCode = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'ext-opencode',
    );
    assert.equal(extClaude?.type === 'sessions.nativeImported' && extClaude.ok, true);
    assert.equal(extOpenCode?.type === 'sessions.nativeImported' && extOpenCode.ok, false);
    assert.equal(claimCalls, 1);

    // Cross-profile Droid collision: Main wins, Alt rejects without indexing or claiming.
    const indexedBeforeDroid = indexedPaths.length;
    await Promise.all([
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'droid-main',
        provider: 'droid',
        nativeSessionId: 'shared-droid',
      }),
      queries.importNative({
        type: 'sessions.importNative',
        requestId: 'droid-alt',
        provider: 'droid',
        nativeSessionId: 'shared-droid',
        droidProfile: 'alt',
      }),
    ]);
    const droidMain = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'droid-main',
    );
    const droidAlt = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'droid-alt',
    );
    assert.equal(droidMain?.type === 'sessions.nativeImported' && droidMain.ok, true);
    assert.equal(droidAlt?.type === 'sessions.nativeImported' && droidAlt.ok, false);
    assert.equal(indexedPaths.length - indexedBeforeDroid, 1);
    assert.equal(claimCalls, 2);

    // Pre-claim Codex indexing failure unlinks its newly written file.
    const providerDir = providerSessionsDir();
    const filesBeforeCodex = new Set(readdirSync(providerDir));
    skipNextIndex = true;
    await queries.importNative({
      type: 'sessions.importNative',
      requestId: 'codex-index-fail',
      provider: 'codex',
      nativeSessionId: codexThreadId,
    });
    const codexIndexFail = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'codex-index-fail',
    );
    assert.equal(codexIndexFail?.type === 'sessions.nativeImported' && codexIndexFail.ok, false);
    assert.equal(claimCalls, 2);
    assert.deepEqual(
      readdirSync(providerDir).filter((f) => !filesBeforeCodex.has(f)),
      [],
    );

    // Durability failure during updateStoredSummary keeps the written transcript so
    // an already-accepted app_sessions row never becomes transcript-less, and retry
    // finishes claiming that same session without writing a duplicate file.
    failNextClaim = true;
    await queries.importNative({
      type: 'sessions.importNative',
      requestId: 'codex-claim-fail',
      provider: 'codex',
      nativeSessionId: codexThreadId,
    });
    const codexClaimFail = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'codex-claim-fail',
    );
    assert.equal(codexClaimFail?.type === 'sessions.nativeImported' && codexClaimFail.ok, false);
    const remainingAfterClaimFail = readdirSync(providerDir).filter(
      (f) => !filesBeforeCodex.has(f),
    );
    assert.equal(remainingAfterClaimFail.length, 1);
    const keptAppSessionId = remainingAfterClaimFail[0]!.slice(0, -'.jsonl'.length);

    await queries.importNative({
      type: 'sessions.importNative',
      requestId: 'codex-retry',
      provider: 'codex',
      nativeSessionId: codexThreadId,
    });
    const codexRetry = events.find(
      (e) => e.type === 'sessions.nativeImported' && e.requestId === 'codex-retry',
    );
    assert.equal(codexRetry?.type === 'sessions.nativeImported' && codexRetry.ok, true);
    if (codexRetry?.type === 'sessions.nativeImported' && codexRetry.ok) {
      assert.equal(codexRetry.session.appSessionId, keptAppSessionId);
    }
    const filesAfterRetry = readdirSync(providerDir).filter((f) => !filesBeforeCodex.has(f));
    assert.deepEqual(filesAfterRetry, remainingAfterClaimFail);
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});

test('a Bot chat neither crowds ordinary sessions out of the native list nor gets imported', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    for (const [sessionId, mtimeMs] of [
      ['claude-ordinary', 1_775_500_000_000],
      ['claude-bot', 1_775_600_000_000],
    ] as const)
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
    const events: ServerEvent[] = [];
    let indexCalls = 0;
    // The Bot has reserved this id for a chat it is still launching.
    const queries = new SessionHistoryQueries({
      searchSessions: () => Promise.resolve({ results: [], indexingIncomplete: false }),
      resolveSummary: () => undefined,
      isBotSession: (id) => id === 'claude-bot',
      botSessionAliases: () => ['claude-bot'],
      whenBootReconciled: () => Promise.resolve(),
      nativeSessionLookup:
        () =>
        ({ nativeSessionId }) =>
          nativeSessionId === 'claude-bot' ? 'claude-bot' : undefined,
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

    await queries.importNative({
      type: 'sessions.importNative',
      requestId: 'i',
      provider: 'claude',
      nativeSessionId: 'claude-bot',
    });
    const imported = events.find((event) => event.type === 'sessions.nativeImported');
    assert.ok(imported && !imported.ok);
    assert.match(imported.message, /Bot manages this chat/);
    assert.equal(indexCalls, 0);
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});
