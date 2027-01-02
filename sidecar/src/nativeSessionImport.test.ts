import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  buildImportedProviderTranscript,
  listNativeSessions,
  locateNativeDroidSessionFile,
  writeImportedProviderTranscriptFile,
  type NativeSessionSources,
} from './nativeSessionImport.js';
import { readSessionFileHead } from './sessionFileHead.js';
import { parseTranscriptLines } from './sessionTranscript.js';

function createFixtureRoot(): { root: string; sources: NativeSessionSources; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'droidex-native-import-'));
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
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  if (mtimeMs !== undefined) {
    const t = new Date(mtimeMs);
    utimesSync(filePath, t, t);
  }
}

function createOpenCodeDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(
    'CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, parent_id TEXT, time_updated INTEGER);' +
      'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);' +
      'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);',
  );
  return db;
}

test('listNativeSessions discovers Claude Code sessions and skips sidechains, agents, and project threads', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    writeJsonl(
      join(projectDir, 'claude-main-1.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-1',
          sessionId: 'claude-main-1',
          cwd: '/Users/dev/repo',
          timestamp: '2026-04-01T10:00:00.000Z',
          message: { role: 'user', content: 'Refactor the sidebar cache' },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          sessionId: 'claude-main-1',
          timestamp: '2026-04-01T10:00:05.000Z',
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'text', text: 'I will inspect the sidebar cache.' }],
          },
        },
        {
          type: 'custom-title',
          sessionId: 'claude-main-1',
          customTitle: 'Sidebar cache refactor',
        },
      ],
      1_775_000_000_000,
    );
    // Agent subagent file must be ignored.
    writeJsonl(
      join(projectDir, 'agent-sub-1.jsonl'),
      [
        {
          type: 'user',
          sessionId: 'agent-sub-1',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Subagent task' },
        },
      ],
      1_775_000_001_000,
    );
    // Sidechain-only file must be ignored.
    writeJsonl(
      join(projectDir, 'claude-sidechain.jsonl'),
      [
        {
          type: 'user',
          isSidechain: true,
          sessionId: 'claude-sidechain',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Sidechain prompt' },
        },
        {
          type: 'assistant',
          isSidechain: true,
          message: {
            role: 'assistant',
            model: '<synthetic>',
            content: [{ type: 'text', text: 'x' }],
          },
        },
      ],
      1_775_000_002_000,
    );
    // DROIDEX project-thread brief must be ignored.
    writeJsonl(
      join(projectDir, 'claude-project-thread.jsonl'),
      [
        {
          type: 'user',
          sessionId: 'claude-project-thread',
          cwd: '/Users/dev/repo',
          message: {
            role: 'user',
            content:
              'You are an independent DROIDEX thread: a separate conversation started to carry one task on its own.\nDo work.',
          },
        },
      ],
      1_775_000_003_000,
    );

    // Resumed/forked transcript whose records carry an earlier sessionId still lists under filename ID.
    writeJsonl(
      join(projectDir, 'claude-fork-file.jsonl'),
      [
        {
          type: 'user',
          uuid: 'fu-1',
          sessionId: 'original-parent-session-id',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Forked session prompt' },
        },
      ],
      1_774_999_000_000,
    );

    const listed = await listNativeSessions({ provider: 'claude' }, sources);
    assert.equal(listed.length, 2);
    assert.deepEqual(listed[0], {
      provider: 'claude',
      nativeSessionId: 'claude-main-1',
      title: 'Sidebar cache refactor',
      preview: 'Refactor the sidebar cache',
      cwd: '/Users/dev/repo',
      updatedAt: 1_775_000_000_000,
      modelId: 'claude-sonnet-4-6',
    });
    assert.equal(listed[1]?.nativeSessionId, 'claude-fork-file');
  } finally {
    cleanup();
  }
});

test('Claude transcript import round-trips through readSessionFileHead and parseTranscriptLines', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    writeJsonl(
      join(projectDir, 'claude-rt-1.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-1',
          sessionId: 'claude-rt-1',
          cwd: '/Users/dev/repo',
          timestamp: '2026-04-02T12:00:00.000Z',
          message: { role: 'user', content: 'Check test status' },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          sessionId: 'claude-rt-1',
          timestamp: '2026-04-02T12:00:02.000Z',
          message: {
            role: 'assistant',
            model: 'claude-opus-4-6',
            content: [
              { type: 'thinking', thinking: 'Let me run npm test.' },
              { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npm test' } },
            ],
          },
        },
        {
          type: 'user',
          uuid: 'u-2',
          sessionId: 'claude-rt-1',
          timestamp: '2026-04-02T12:00:03.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'All passed' }],
          },
        },
        {
          type: 'assistant',
          uuid: 'a-2',
          sessionId: 'claude-rt-1',
          timestamp: '2026-04-02T12:00:05.000Z',
          message: {
            role: 'assistant',
            model: 'claude-opus-4-6',
            content: [{ type: 'text', text: 'All tests pass.' }],
          },
        },
      ],
      1_775_100_000_000,
    );

    const transcript = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: 'claude-rt-1' },
      sources,
    );
    assert.equal(transcript.appSessionId, 'claude-rt-1');
    assert.equal(transcript.providerSessionId, 'claude-rt-1');
    assert.equal(transcript.resumeId, undefined);
    assert.equal(transcript.modelId, 'claude-opus-4-6');

    const { path, alreadyExisted } = await writeImportedProviderTranscriptFile(transcript);
    assert.equal(alreadyExisted, false);
    assert.equal(existsSync(path), true);

    const head = readSessionFileHead(path, statSync(path).size);
    assert.equal(head.start?.provider, 'claude');
    assert.equal(head.start?.id, 'claude-rt-1');
    assert.equal(head.hasPrompt, true);
    assert.equal(head.hasCompletedConversation, true);

    const events = parseTranscriptLines(
      transcript.appSessionId,
      transcript.providerSessionId,
      transcript.lines,
      'primary',
    );
    assert.deepEqual(
      events.map((e) => [e.sourceSessionId, e.kind]),
      [
        ['user', 'text'],
        ['primary', 'thinking'],
        ['primary', 'tool_call'],
        ['primary', 'tool_result'],
        ['primary', 'text'],
      ],
    );
    assert.equal(events[0]?.text, 'Check test status');
    assert.equal(events[4]?.text, 'All tests pass.');
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});

test('a Claude chat left in plan mode is imported still planning, not free to act', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const importEndingIn = async (id: string, permissionModes: string[]) => {
      writeJsonl(
        join(sources.claudeProjectsDir, '-Users-dev-repo', `${id}.jsonl`),
        permissionModes.map((permissionMode) => ({
          type: 'user',
          cwd: '/Users/dev/repo',
          permissionMode,
          message: { role: 'user', content: 'Plan the migration' },
        })),
      );
      const { lines } = await buildImportedProviderTranscript(
        { provider: 'claude', nativeSessionId: id },
        sources,
      );
      const head = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
      return [head.interactionMode, head.autonomyLevel];
    };
    assert.deepEqual(await importEndingIn('planning', ['bypassPermissions', 'plan']), [
      'spec',
      'bypass',
    ]);
    assert.deepEqual(await importEndingIn('planned', ['plan', 'acceptEdits']), ['auto', 'low']);
    assert.deepEqual(await importEndingIn('asks', ['bypassPermissions', 'dontAsk']), [
      'auto',
      'off',
    ]);
  } finally {
    cleanup();
  }
});

test('Codex discovery skips boilerplate and import prefers complete response_item stream with resumeId', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    const threadId = '019fd2fa-3413-74f1-9374-43340d4300e1';
    const filePath = join(
      sources.codexSessionsDir,
      '2026',
      '04',
      '10',
      `rollout-2026-04-10T10-00-00-${threadId}.jsonl`,
    );
    // Mimic real Codex rollouts where event_msg only emits an AgentMessage
    // while response_item holds the full user + assistant messages.
    writeJsonl(
      filePath,
      [
        {
          type: 'session_meta',
          timestamp: '2026-04-10T10:00:00.000Z',
          payload: { id: threadId, cwd: '/Users/dev/codex-repo' },
        },
        {
          type: 'turn_context',
          timestamp: '2026-04-10T10:00:01.000Z',
          payload: { model: 'gpt-5.4' },
        },
        {
          type: 'response_item',
          timestamp: '2026-04-10T10:00:02.000Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: '# AGENTS.md instructions for /Users/dev/codex-repo' },
            ],
          },
        },
        {
          type: 'response_item',
          timestamp: '2026-04-10T10:00:02.500Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '[12] user: an earlier request' }],
          },
        },
        {
          type: 'response_item',
          timestamp: '2026-04-10T10:00:03.000Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Review PR #826 for shutdown races' }],
          },
        },
        {
          type: 'response_item',
          timestamp: '2026-04-10T10:00:08.000Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'I found two races in shutdown handling.' }],
          },
        },
        {
          type: 'event_msg',
          timestamp: '2026-04-10T10:00:08.500Z',
          payload: {
            type: 'item_completed',
            item: {
              type: 'AgentMessage',
              id: 'msg-final',
              content: [{ type: 'output_text', text: 'I found two races in shutdown handling.' }],
            },
          },
        },
      ],
      1_775_800_000_000,
    );

    const listed = await listNativeSessions({ provider: 'codex' }, sources);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.nativeSessionId, threadId);
    assert.equal(listed[0]?.title, 'Review PR #826 for shutdown races');
    assert.equal(listed[0]?.modelId, 'gpt-5.4');

    const transcript = await buildImportedProviderTranscript(
      { provider: 'codex', nativeSessionId: threadId },
      sources,
    );
    assert.notEqual(transcript.appSessionId, threadId);
    assert.equal(transcript.providerSessionId, transcript.appSessionId);
    assert.equal(transcript.resumeId, threadId);

    const { path } = await writeImportedProviderTranscriptFile(transcript);
    const head = readSessionFileHead(path, statSync(path).size);
    assert.equal(head.start?.provider, 'codex');
    assert.equal(head.start?.resumeId, threadId);
    assert.equal(head.hasPrompt, true);
    assert.equal(head.hasCompletedConversation, true);

    const events = parseTranscriptLines(
      transcript.appSessionId,
      transcript.providerSessionId,
      transcript.lines,
      'primary',
    );
    assert.deepEqual(
      events.map((e) => [e.sourceSessionId, e.kind, e.text]),
      [
        ['user', 'text', 'Review PR #826 for shutdown races'],
        ['primary', 'text', 'I found two races in shutdown handling.'],
      ],
    );
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});

test('OpenCode discovery and import reads SQLite sessions, skips subagents, and preserves tools', async () => {
  const { root, sources, cleanup } = createFixtureRoot();
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  try {
    const db = createOpenCodeDb(sources.opencodeDbPath);
    try {
      db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)').run(
        'ses_top_1',
        'New session - 2026-04-11',
        '/Users/dev/oc-repo',
        null,
        1_775_900_000_000,
      );
      const addMsg = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
      const addPart = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)');
      // Subagent session must be filtered out even when it has importable user text.
      db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)').run(
        'ses_child_1',
        'Child task',
        '/Users/dev/oc-repo',
        'ses_top_1',
        1_775_900_001_000,
      );
      addMsg.run(
        'msg-child-u1',
        'ses_child_1',
        1_775_900_000_500,
        JSON.stringify({ role: 'user' }),
      );
      addPart.run(
        'part-child-u1',
        'msg-child-u1',
        'ses_child_1',
        1_775_900_000_500,
        JSON.stringify({ type: 'text', text: 'Subagent prompt' }),
      );
      addMsg.run('msg-u1', 'ses_top_1', 1_775_899_990_000, JSON.stringify({ role: 'user' }));
      addPart.run(
        'part-u1',
        'msg-u1',
        'ses_top_1',
        1_775_899_990_000,
        JSON.stringify({ type: 'text', text: 'Optimize SQLite FTS5 indexing' }),
      );
      addMsg.run(
        'msg-a1',
        'ses_top_1',
        1_775_899_995_000,
        JSON.stringify({
          role: 'assistant',
          providerID: 'anthropic',
          modelID: 'claude-sonnet-4-6',
        }),
      );
      addPart.run(
        'part-a1-r',
        'msg-a1',
        'ses_top_1',
        1_775_899_995_000,
        JSON.stringify({ type: 'reasoning', text: 'Checking schema' }),
      );
      addPart.run(
        'part-a1-t',
        'msg-a1',
        'ses_top_1',
        1_775_899_996_000,
        JSON.stringify({
          type: 'tool',
          callID: 'call-1',
          tool: 'read',
          state: { input: { filePath: 'schema.ts' }, output: 'CREATE VIRTUAL TABLE...' },
        }),
      );
      addPart.run(
        'part-a1-txt',
        'msg-a1',
        'ses_top_1',
        1_775_899_997_000,
        JSON.stringify({ type: 'text', text: 'Use contentless detail=none.' }),
      );
    } finally {
      db.close();
    }

    const listed = await listNativeSessions({ provider: 'opencode' }, sources);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.nativeSessionId, 'ses_top_1');
    assert.equal(listed[0]?.title, 'Optimize SQLite FTS5 indexing');
    assert.equal(listed[0]?.modelId, 'anthropic/claude-sonnet-4-6');

    const transcript = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: 'ses_top_1' },
      sources,
    );
    assert.equal(transcript.appSessionId, 'ses_top_1');
    const { path } = await writeImportedProviderTranscriptFile(transcript);
    const head = readSessionFileHead(path, statSync(path).size);
    assert.equal(head.start?.provider, 'opencode');
    assert.equal(head.hasPrompt, true);
    assert.equal(head.hasCompletedConversation, true);

    const events = parseTranscriptLines(
      transcript.appSessionId,
      transcript.providerSessionId,
      transcript.lines,
      'primary',
    );
    assert.deepEqual(
      events.map((e) => [e.sourceSessionId, e.kind]),
      [
        ['user', 'text'],
        ['primary', 'thinking'],
        ['primary', 'tool_call'],
        ['primary', 'text'],
        ['primary', 'tool_result'],
      ],
    );
  } finally {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    cleanup();
  }
});

for (const layout of ['in the message', 'in session_part'] as const) {
  test(`OpenCode 2 import keeps replies stored ${layout}`, async () => {
    const { sources, cleanup } = createFixtureRoot();
    try {
      const blocks = [
        { type: 'text', text: 'Reading it.' },
        {
          type: 'tool',
          id: 'call-1',
          name: 'read',
          state: { input: { filePath: 'a.ts' }, content: [{ type: 'text', text: 'contents' }] },
        },
      ];
      const isSplit = layout === 'in session_part';
      const db = createOpenCodeDb(sources.opencodeDbPath);
      try {
        db.exec(
          'CREATE TABLE session_v2 AS SELECT * FROM session;' +
            'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);' +
            "INSERT INTO session_v2 VALUES ('ses_v2', 'Read a file', '/Users/dev/oc-repo', null, 1775900000000);",
        );
        const addMessage = db.prepare("INSERT INTO session_message VALUES (?, 'ses_v2', ?, ?, ?)");
        addMessage.run('m1', 'user', 1, JSON.stringify({ text: 'Read a.ts' }));
        addMessage.run('m2', 'assistant', 2, JSON.stringify({ content: isSplit ? [] : blocks }));
        if (isSplit) {
          db.exec('CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, data TEXT)');
          const addPart = db.prepare("INSERT INTO session_part VALUES ('m2', ?, ?)");
          blocks.forEach((block, ordinal) => addPart.run(ordinal, JSON.stringify(block)));
        }
      } finally {
        db.close();
      }

      const { appSessionId, providerSessionId, lines } = await buildImportedProviderTranscript(
        { provider: 'opencode', nativeSessionId: 'ses_v2' },
        sources,
      );
      assert.deepEqual(
        parseTranscriptLines(appSessionId, providerSessionId, lines, 'primary').map((e) => e.kind),
        ['text', 'text', 'tool_call', 'tool_result'],
      );
    } finally {
      cleanup();
    }
  });
}

test('Droid discovery includes older CLI sessions, skips workers/subagents, and locates alt profiles', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const oldMtime = Date.now() - 45 * 24 * 60 * 60 * 1_000;
    const slugDir = join(sources.droidMainSessionsDir, '-Users-dev-proj');
    writeJsonl(
      join(slugDir, 'droid-old-1.jsonl'),
      [
        { type: 'session_start', id: 'droid-old-1', cwd: '/Users/dev/proj', title: 'Old CLI chat' },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
        },
      ],
      oldMtime,
    );
    // Worker session must be excluded.
    writeJsonl(
      join(slugDir, 'droid-worker-1.jsonl'),
      [
        {
          type: 'session_start',
          id: 'droid-worker-1',
          cwd: '/Users/dev/proj',
          title: 'Worker',
          decompSessionType: 'worker',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Task' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
        },
      ],
      oldMtime + 1_000,
    );
    // Alt profile session.
    const altSlugDir = join(sources.droidAltRoots[0]!.root, '-Users-dev-proj');
    writeJsonl(
      join(altSlugDir, 'droid-alt-1.jsonl'),
      [
        { type: 'session_start', id: 'droid-alt-1', cwd: '/Users/dev/proj', title: 'Alt CLI chat' },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hey' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Yo' }] },
        },
      ],
      oldMtime + 2_000,
    );

    const listed = await listNativeSessions({ provider: 'droid' }, sources);
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map((c) => [c.nativeSessionId, c.droidProfile]),
      [
        ['droid-alt-1', 'alt'],
        ['droid-old-1', undefined],
      ],
    );

    const locatedMain = locateNativeDroidSessionFile('droid-old-1', undefined, sources);
    assert.ok(locatedMain?.path.endsWith('droid-old-1.jsonl'));
    assert.equal(locatedMain?.droidProfile, undefined);

    assert.equal(locateNativeDroidSessionFile('droid-alt-1', undefined, sources), null);
    const locatedAlt = locateNativeDroidSessionFile('droid-alt-1', 'alt', sources);
    assert.ok(locatedAlt?.path.endsWith('droid-alt-1.jsonl'));
    assert.equal(locatedAlt?.droidProfile, 'alt');
  } finally {
    cleanup();
  }
});
