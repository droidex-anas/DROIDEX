import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { PROJECT_THREAD_TAG } from './historySessionFileCache.js';
import {
  buildImportedProviderTranscript,
  listNativeSessions,
  locateNativeDroidSessionFile,
  type NativeSessionSources,
} from './nativeSessionImport.js';
import { PROJECT_THREAD_BRIEF_PREFIX } from './projects/projectThreadBrief.js';

function createFixtureRoot(): { root: string; sources: NativeSessionSources; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'droidex-native-import-edge-'));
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

function createOpenCodeDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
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
  return db;
}

test('1-prompt + >4,000-assistant transcripts preserve the opening user prompt while enforcing 24 MiB cap and rejecting tool-result-only chats', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    // 1. Claude: 1 user prompt followed by 4,010 assistant turns.
    const claudeDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    const claudeRows: unknown[] = [
      {
        type: 'user',
        uuid: 'u-0',
        sessionId: 'claude-one-prompt',
        cwd: '/Users/dev/repo',
        message: { role: 'user', content: 'Run the whole migration' },
      },
    ];
    for (let i = 0; i < 4_010; i += 1) {
      claudeRows.push({
        type: 'assistant',
        uuid: `a-${String(i)}`,
        sessionId: 'claude-one-prompt',
        cwd: '/Users/dev/repo',
        message: { role: 'assistant', content: [{ type: 'text', text: `Step ${String(i)}` }] },
      });
    }
    writeJsonl(join(claudeDir, 'claude-one-prompt.jsonl'), claudeRows, 1_775_650_000_000);
    const claudeImported = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: 'claude-one-prompt' },
      sources,
    );
    assert.equal(claudeImported.lines.length, 4_001);
    assert.match(claudeImported.lines[1] ?? '', /Run the whole migration/);
    assert.match(claudeImported.lines[claudeImported.lines.length - 1] ?? '', /Step 4009/);

    // 2. OpenCode: 1 user prompt + 4,005 assistant turns, tool-result-only session, and >24 MiB user message.
    const db = createOpenCodeDb(sources.opencodeDbPath);
    try {
      const insSession = db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      );
      const insMsg = db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      );
      const insPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );

      insSession.run(
        'oc-one-prompt',
        'Long run',
        '/Users/dev/repo',
        1_775_650_000_000,
        1_775_650_100_000,
      );
      db.exec('BEGIN');
      insMsg.run('m-0000', 'oc-one-prompt', 1_775_650_000_000, JSON.stringify({ role: 'user' }));
      insPart.run(
        'p-0000',
        'm-0000',
        'oc-one-prompt',
        1_775_650_000_000,
        JSON.stringify({ type: 'text', text: 'Only user prompt' }),
      );
      for (let i = 1; i <= 4_005; i += 1) {
        const msgId = `m-${String(i).padStart(4, '0')}`;
        insMsg.run(
          msgId,
          'oc-one-prompt',
          1_775_650_000_000 + i,
          JSON.stringify({ role: 'assistant' }),
        );
        insPart.run(
          `p-${String(i).padStart(4, '0')}`,
          msgId,
          'oc-one-prompt',
          1_775_650_000_000 + i,
          JSON.stringify({ type: 'text', text: `Assistant reply ${String(i)}` }),
        );
      }

      insSession.run(
        'oc-tool-only',
        'Tool only',
        '/Users/dev/repo',
        1_775_650_200_000,
        1_775_650_201_000,
      );
      insMsg.run('mt-1', 'oc-tool-only', 1_775_650_200_100, JSON.stringify({ role: 'assistant' }));
      insPart.run(
        'pt-1',
        'mt-1',
        'oc-tool-only',
        1_775_650_200_100,
        JSON.stringify({
          type: 'tool',
          tool: 'shell',
          callID: 'c-1',
          state: { input: { cmd: 'ls' }, output: 'file.ts' },
        }),
      );

      insSession.run(
        'oc-giant',
        'Giant prompt',
        '/Users/dev/repo',
        1_775_650_300_000,
        1_775_650_301_000,
      );
      insMsg.run('mg-1', 'oc-giant', 1_775_650_300_100, JSON.stringify({ role: 'user' }));
      const chunk = 'a'.repeat(5 * 1024 * 1024);
      for (let i = 0; i < 6; i += 1) {
        insPart.run(
          `pg-${String(i)}`,
          'mg-1',
          'oc-giant',
          1_775_650_300_100 + i,
          JSON.stringify({ type: 'text', text: chunk }),
        );
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }

    const ocOnePrompt = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: 'oc-one-prompt' },
      sources,
    );
    assert.equal(ocOnePrompt.lines.length, 4_001);
    assert.match(ocOnePrompt.lines[1] ?? '', /Only user prompt/);
    assert.match(ocOnePrompt.lines[ocOnePrompt.lines.length - 1] ?? '', /Assistant reply 4005/);

    await assert.rejects(
      buildImportedProviderTranscript(
        { provider: 'opencode', nativeSessionId: 'oc-tool-only' },
        sources,
      ),
      /no importable messages/,
    );

    const ocGiant = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: 'oc-giant' },
      sources,
    );
    const bodyBytes = ocGiant.lines
      .slice(1)
      .reduce((sum, line) => sum + Buffer.byteLength(line, 'utf8') + 1, 0);
    assert.ok(bodyBytes <= 24 * 1024 * 1024, `expected <= 24 MiB, got ${String(bodyBytes)}`);
    assert.match(ocGiant.lines[1] ?? '', /\[truncated\]/);
  } finally {
    cleanup();
  }
});

test('native listing filters unsafe IDs across providers, handles >256 KiB Codex prompts, OpenCode SQL edge cases, and Droid eligibility dedupe', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    // 1. Unsafe filename ".jsonl" produces empty ID and must be skipped for Claude.
    const claudeDir = join(sources.claudeProjectsDir, '-Users-dev-repo');
    writeJsonl(
      join(claudeDir, '.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-empty',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Bad empty filename' },
        },
      ],
      1_775_700_009_000,
    );
    writeJsonl(
      join(claudeDir, 'claude-ok.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-ok',
          cwd: '/Users/dev/repo',
          message: { role: 'user', content: 'Healthy claude session' },
        },
      ],
      1_775_700_001_000,
    );
    const claudeListed = await listNativeSessions({ provider: 'claude', limit: 1 }, sources);
    assert.deepEqual(
      claudeListed.map((c) => c.nativeSessionId),
      ['claude-ok'],
    );

    // 2. Codex: unsafe thread ID rejected, >256 KiB first prompt listed, >256 KiB project brief skipped.
    const codexDir = join(sources.codexSessionsDir, '2026', '04', '18');
    const codexPadding = 'z'.repeat(270_000);
    writeJsonl(
      join(codexDir, 'rollout-bad-id.jsonl'),
      [
        { type: 'session_meta', payload: { id: '../escape', cwd: '/Users/dev/repo' } },
        { type: 'event_msg', payload: { type: 'user_message', message: 'Should not list' } },
      ],
      1_775_700_010_000,
    );
    writeJsonl(
      join(codexDir, 'rollout-big-prompt.jsonl'),
      [
        { type: 'session_meta', payload: { id: 'codex-big', cwd: '/Users/dev/repo' } },
        {
          type: 'event_msg',
          payload: { type: 'user_message', message: `Oversized Codex prompt\n${codexPadding}` },
        },
      ],
      1_775_700_008_000,
    );
    writeJsonl(
      join(codexDir, 'rollout-big-brief.jsonl'),
      [
        { type: 'session_meta', payload: { id: 'codex-brief', cwd: '/Users/dev/repo' } },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: `${PROJECT_THREAD_BRIEF_PREFIX}${codexPadding}` },
            ],
          },
        },
      ],
      1_775_700_009_000,
    );
    const codexListed = await listNativeSessions({ provider: 'codex' }, sources);
    assert.deepEqual(
      codexListed.map((c) => [c.nativeSessionId, c.title]),
      [['codex-big', 'Oversized Codex prompt']],
    );

    // 3. OpenCode: numeric text, tab/newline-only text, and unsafe IDs skipped without consuming limit.
    const db = createOpenCodeDb(sources.opencodeDbPath);
    try {
      const insSession = db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      );
      const insMsg = db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      );
      const insPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );
      insSession.run('oc-num', 'Numeric', '/Users/dev/repo', 1, 1_775_700_020_000);
      insMsg.run('mn', 'oc-num', 1, JSON.stringify({ role: 'user' }));
      insPart.run('pn', 'mn', 'oc-num', 1, JSON.stringify({ type: 'text', text: 12345 }));

      insSession.run('oc-ws', 'Blank', '/Users/dev/repo', 1, 1_775_700_019_000);
      insMsg.run('mw', 'oc-ws', 1, JSON.stringify({ role: 'user' }));
      insPart.run('pw', 'mw', 'oc-ws', 1, JSON.stringify({ type: 'text', text: '\t\n\r ' }));

      insSession.run('../bad', 'Bad ID', '/Users/dev/repo', 1, 1_775_700_018_000);
      insMsg.run('mb', '../bad', 1, JSON.stringify({ role: 'user' }));
      insPart.run('pb', 'mb', '../bad', 1, JSON.stringify({ type: 'text', text: 'Real prompt' }));

      insSession.run('oc-valid', 'Valid', '/Users/dev/repo', 1, 1_775_700_010_000);
      insMsg.run('mv', 'oc-valid', 1, JSON.stringify({ role: 'user' }));
      insPart.run(
        'pv',
        'mv',
        'oc-valid',
        1,
        JSON.stringify({ type: 'text', text: 'Valid prompt' }),
      );
    } finally {
      db.close();
    }
    const ocListed = await listNativeSessions({ provider: 'opencode', limit: 1 }, sources);
    assert.deepEqual(
      ocListed.map((c) => c.nativeSessionId),
      ['oc-valid'],
    );

    // 4. Droid: ineligible Main stub does not hide eligible Alt; eligible Main beats newer Alt;
    //    callingToolUseId child and empty ".jsonl" are excluded.
    const mainSlug = join(sources.droidMainSessionsDir, '-Users-dev-repo');
    const altSlug = join(sources.droidAltRoots[0]!.root, '-Users-dev-repo');
    writeJsonl(
      join(mainSlug, '.jsonl'),
      [
        { type: 'session_start', id: '', cwd: '/Users/dev/repo', title: 'Empty' },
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
      ],
      1_775_700_030_000,
    );
    writeJsonl(
      join(mainSlug, 'droid-tool-child.jsonl'),
      [
        {
          type: 'session_start',
          id: 'droid-tool-child',
          cwd: '/Users/dev/repo',
          title: 'Task child',
          callingToolUseId: 'toolu_123',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Subtask' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
        },
      ],
      1_775_700_029_000,
    );
    writeJsonl(
      join(mainSlug, 'shared-alt-wins.jsonl'),
      [
        {
          type: 'session_start',
          id: 'shared-alt-wins',
          cwd: '/Users/dev/repo',
          title: 'Incomplete Main',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        },
      ],
      1_775_700_028_000,
    );
    writeJsonl(
      join(altSlug, 'shared-alt-wins.jsonl'),
      [
        {
          type: 'session_start',
          id: 'shared-alt-wins',
          cwd: '/Users/dev/repo',
          title: 'Eligible Alt',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] },
        },
      ],
      1_775_700_025_000,
    );
    writeJsonl(
      join(mainSlug, 'shared-main-wins.jsonl'),
      [
        {
          type: 'session_start',
          id: 'shared-main-wins',
          cwd: '/Users/dev/repo',
          title: 'Eligible Main',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Back' }] },
        },
      ],
      1_775_700_020_000,
    );
    writeJsonl(
      join(altSlug, 'shared-main-wins.jsonl'),
      [
        {
          type: 'session_start',
          id: 'shared-main-wins',
          cwd: '/Users/dev/repo',
          title: 'Newer Alt Duplicate',
        },
        {
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Back' }] },
        },
      ],
      1_775_700_027_000,
    );

    const droidListed = await listNativeSessions({ provider: 'droid' }, sources);
    assert.deepEqual(
      droidListed.map((c) => [c.nativeSessionId, c.droidProfile, c.title]),
      [
        ['shared-alt-wins', 'alt', 'Eligible Alt'],
        ['shared-main-wins', undefined, 'Eligible Main'],
      ],
    );
  } finally {
    cleanup();
  }
});

test('Droid duplicate ranking respects limit, OpenCode fallback keeps all text parts, and >16 MiB prompts import cleanly', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    // 1. Droid: Alt A (t=30) + Main B (t=20) + Main A (t=10) with limit: 1 must return Main B, not older Main A.
    const mainSlug = join(sources.droidMainSessionsDir, '-Users-dev-repo');
    const altSlug = join(sources.droidAltRoots[0]!.root, '-Users-dev-repo');
    const makeDroid = (id: string, title: string) => [
      { type: 'session_start', id, cwd: '/Users/dev/repo', title },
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
    writeJsonl(join(altSlug, 'dup-a.jsonl'), makeDroid('dup-a', 'Alt A'), 1_775_800_030_000);
    writeJsonl(join(mainSlug, 'only-b.jsonl'), makeDroid('only-b', 'Main B'), 1_775_800_020_000);
    writeJsonl(join(mainSlug, 'dup-a.jsonl'), makeDroid('dup-a', 'Main A'), 1_775_800_010_000);

    const top1 = await listNativeSessions({ provider: 'droid', limit: 1 }, sources);
    assert.deepEqual(
      top1.map((c) => [c.nativeSessionId, c.title]),
      [['only-b', 'Main B']],
    );
    const top2 = await listNativeSessions({ provider: 'droid', limit: 2 }, sources);
    assert.deepEqual(
      top2.map((c) => [c.nativeSessionId, c.title]),
      [
        ['only-b', 'Main B'],
        ['dup-a', 'Main A'],
      ],
    );

    // 2. OpenCode fallback user message (>4,000 rows deep) with multiple text parts preserves all parts.
    const db = createOpenCodeDb(sources.opencodeDbPath);
    try {
      db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      ).run('oc-multipart-fallback', 'New session - 2026', '/Users/dev/repo', 1, 1_775_800_050_000);
      const insMsg = db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      );
      const insPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );
      db.exec('BEGIN');
      insMsg.run('u-0', 'oc-multipart-fallback', 1_000, JSON.stringify({ role: 'user' }));
      insPart.run(
        'p-0a',
        'u-0',
        'oc-multipart-fallback',
        1_001,
        JSON.stringify({ type: 'text', text: 'Part one context' }),
      );
      insPart.run(
        'p-0b',
        'u-0',
        'oc-multipart-fallback',
        1_002,
        JSON.stringify({ type: 'text', text: 'Part two instructions' }),
      );
      for (let i = 0; i < 4_005; i += 1) {
        const msgId = `a-${String(i).padStart(4, '0')}`;
        const ts = 2_000 + i;
        insMsg.run(msgId, 'oc-multipart-fallback', ts, JSON.stringify({ role: 'assistant' }));
        insPart.run(
          `pa-${String(i).padStart(4, '0')}`,
          msgId,
          'oc-multipart-fallback',
          ts,
          JSON.stringify({ type: 'text', text: `Reply ${String(i)}` }),
        );
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    const ocFallback = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: 'oc-multipart-fallback' },
      sources,
    );
    const parsedFallback = JSON.parse(ocFallback.lines[1] ?? '{}') as {
      message?: { content?: { text?: string }[] };
    };
    assert.equal(
      parsedFallback.message?.content?.[0]?.text,
      'Part one context\n\nPart two instructions',
    );

    // 3. Claude and Codex single-prompt sessions exceeding MAX_JSONL_LINE_BYTES (16 MiB) both list and import.
    const huge17MiB = 'a'.repeat(16 * 1024 * 1024 + 4_096);
    writeJsonl(
      join(sources.claudeProjectsDir, '-Users-dev-repo', 'claude-17mb.jsonl'),
      [
        {
          type: 'user',
          uuid: 'u-big',
          sessionId: 'claude-17mb',
          cwd: '/Users/dev/repo',
          timestamp: '2026-04-01T10:00:00.000Z',
          message: { role: 'user', content: `Giant Claude prompt\n${huge17MiB}` },
        },
      ],
      1_775_800_060_000,
    );
    const claudeListed = await listNativeSessions({ provider: 'claude' }, sources);
    assert.equal(claudeListed[0]?.nativeSessionId, 'claude-17mb');
    const claudeImported = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: 'claude-17mb' },
      sources,
    );
    assert.equal(claudeImported.title, 'Giant Claude prompt');
    assert.match(claudeImported.lines[1] ?? '', /Giant Claude prompt/);
    assert.match(claudeImported.lines[1] ?? '', /[truncated]/);

    const codexBigId = '019d0000-0000-7000-8000-000000000170';
    writeJsonl(
      join(sources.codexSessionsDir, '2026', '04', `rollout-${codexBigId}.jsonl`),
      [
        { type: 'session_meta', payload: { id: codexBigId, cwd: '/Users/dev/repo' } },
        {
          type: 'response_item',
          timestamp: '2026-04-01T10:00:00.000Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: `Giant Codex prompt\n${huge17MiB}` }],
          },
        },
      ],
      1_775_800_065_000,
    );
    const codexListed = await listNativeSessions({ provider: 'codex' }, sources);
    assert.equal(codexListed[0]?.nativeSessionId, codexBigId);
    const codexImported = await buildImportedProviderTranscript(
      { provider: 'codex', nativeSessionId: codexBigId },
      sources,
    );
    assert.equal(codexImported.title, 'Giant Codex prompt');
    assert.match(codexImported.lines[1] ?? '', /Giant Codex prompt/);
    assert.match(codexImported.lines[1] ?? '', /[truncated]/);
  } finally {
    cleanup();
  }
});

test('Droid excludes tag-only project threads, aligns canonical duplicate location with listing, and OpenCode imports in a read-only transaction', async () => {
  const { sources, cleanup } = createFixtureRoot();
  try {
    const dirA = join(sources.droidMainSessionsDir, '-Users-dev-aaa-older');
    const dirZ = join(sources.droidMainSessionsDir, '-Users-dev-zzz-newer');
    const makeDroid = (id: string, cwd: string, title: string) => [
      { type: 'session_start', id, cwd, title },
      {
        type: 'message',
        id: 'm1',
        message: { role: 'user', content: [{ type: 'text', text: 'Question' }] },
      },
      {
        type: 'message',
        id: 'm2',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
      },
    ];

    // 1. Tag-only Droid project thread (no brief prefix in JSONL) is excluded.
    const tagThreadPath = join(dirA, 'droid-tag-thread.jsonl');
    writeJsonl(
      tagThreadPath,
      makeDroid('droid-tag-thread', '/Users/dev/aaa-older', 'Tag-only thread'),
      1_775_900_050_000,
    );
    writeFileSync(
      tagThreadPath.replace(/\.jsonl$/, '.settings.json'),
      JSON.stringify({ tags: [{ name: PROJECT_THREAD_TAG }] }),
      'utf8',
    );

    // 2. Duplicate Droid ID across workspace dirs: newer eligible copy in zzz-newer wins over older aaa-older.
    const olderDupPath = join(dirA, 'dup-canonical.jsonl');
    const newerDupPath = join(dirZ, 'dup-canonical.jsonl');
    writeJsonl(
      olderDupPath,
      makeDroid('dup-canonical', '/Users/dev/aaa-older', 'Older copy'),
      1_775_900_010_000,
    );
    writeJsonl(
      newerDupPath,
      makeDroid('dup-canonical', '/Users/dev/zzz-newer', 'Newer copy'),
      1_775_900_020_000,
    );

    // 3. Duplicate Droid ID where newer copy is an ineligible tag-only project thread: older eligible copy wins.
    const ineligibleNewerPath = join(dirA, 'dup-skip-ineligible.jsonl');
    const eligibleOlderPath = join(dirZ, 'dup-skip-ineligible.jsonl');
    writeJsonl(
      ineligibleNewerPath,
      makeDroid('dup-skip-ineligible', '/Users/dev/aaa-older', 'Ineligible newer'),
      1_775_900_040_000,
    );
    writeFileSync(
      ineligibleNewerPath.replace(/\.jsonl$/, '.settings.json'),
      JSON.stringify({ tags: [{ name: PROJECT_THREAD_TAG }] }),
      'utf8',
    );
    writeJsonl(
      eligibleOlderPath,
      makeDroid('dup-skip-ineligible', '/Users/dev/zzz-newer', 'Eligible older'),
      1_775_900_015_000,
    );

    const listedAll = await listNativeSessions({ provider: 'droid' }, sources);
    assert.deepEqual(
      listedAll.map((c) => [c.nativeSessionId, c.title, c.cwd]),
      [
        ['dup-canonical', 'Newer copy', '/Users/dev/zzz-newer'],
        ['dup-skip-ineligible', 'Eligible older', '/Users/dev/zzz-newer'],
      ],
    );
    // Filtering by the older duplicate's cwd must not surface the superseded older copy.
    const listedOlderCwd = await listNativeSessions(
      { provider: 'droid', cwd: '/Users/dev/aaa-older' },
      sources,
    );
    assert.deepEqual(listedOlderCwd, []);

    assert.equal(
      locateNativeDroidSessionFile('dup-canonical', undefined, sources)?.path,
      newerDupPath,
    );
    assert.equal(
      locateNativeDroidSessionFile('dup-skip-ineligible', undefined, sources)?.path,
      eligibleOlderPath,
    );

    // 4. OpenCode multi-batch (>200 messages) import runs cleanly inside a read transaction on a 0o444 DB.
    const db = createOpenCodeDb(sources.opencodeDbPath);
    try {
      db.exec('PRAGMA journal_mode = DELETE');
      db.prepare(
        'INSERT INTO session (id, parent_id, title, directory, time_created, time_updated) VALUES (?, NULL, ?, ?, ?, ?)',
      ).run('oc-tx-ro', 'Read-only tx', '/Users/dev/repo', 1, 1_775_900_060_000);
      const insMsg = db.prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)',
      );
      const insPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );
      db.exec('BEGIN');
      for (let i = 0; i < 250; i += 1) {
        const msgId = `m-${String(i).padStart(3, '0')}`;
        const role = i % 2 === 0 ? 'user' : 'assistant';
        insMsg.run(msgId, 'oc-tx-ro', 1_000 + i, JSON.stringify({ role }));
        insPart.run(
          `p-${String(i).padStart(3, '0')}`,
          msgId,
          'oc-tx-ro',
          1_000 + i,
          JSON.stringify({ type: 'text', text: `Msg ${String(i)}` }),
        );
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    chmodSync(sources.opencodeDbPath, 0o444);
    try {
      const imported = await buildImportedProviderTranscript(
        { provider: 'opencode', nativeSessionId: 'oc-tx-ro' },
        sources,
      );
      assert.equal(imported.lines.length, 251);
      assert.equal(imported.title, 'Read-only tx');
    } finally {
      chmodSync(sources.opencodeDbPath, 0o644);
    }
  } finally {
    cleanup();
  }
});
