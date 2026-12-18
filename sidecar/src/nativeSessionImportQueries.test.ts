import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import { assertValidBridgeCommand } from './bridgeCommandValidation.js';
import {
  buildImportedProviderTranscript,
  listNativeSessions,
  type NativeSessionSources,
} from './nativeSessionImport.js';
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
