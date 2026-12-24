import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  buildImportedProviderTranscript,
  listNativeSessionsDetailed,
  type NativeSessionSources,
} from './nativeSessionImport';

interface ParsedTranscriptMessage {
  role: string;
  content: Array<Record<string, unknown>>;
}

function parsedMessages(lines: readonly string[]): ParsedTranscriptMessage[] {
  const result: ParsedTranscriptMessage[] = [];
  for (const line of lines) {
    const parsed = JSON.parse(line) as {
      type?: string;
      message?: { role?: string; content?: Array<Record<string, unknown>> };
    };
    if (
      parsed.type === 'message' &&
      parsed.message?.role &&
      Array.isArray(parsed.message.content)
    ) {
      result.push({ role: parsed.message.role, content: parsed.message.content });
    }
  }
  return result;
}

function withTempRoot(fn: (root: string) => Promise<void> | void): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'droidex-phase2-test-'));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => {
      rmSync(root, { recursive: true, force: true });
    });
}

function emptySources(root: string): NativeSessionSources {
  return {
    claudeProjectsDir: join(root, 'claude', 'projects'),
    codexSessionsDir: join(root, 'codex', 'sessions'),
    opencodeDbPath: join(root, 'opencode', 'opencode.db'),
    droidMainSessionsDir: join(root, 'droid', 'sessions'),
    droidAltRoots: [],
  };
}

function makeUuid(n: number, prefix = '11111111-2222-4333-8444'): string {
  return `${prefix}-${String(n).padStart(12, '0')}`;
}

test('exact ID lookup finds sessions past the 2,000-file scan cap across harnesses and supports resume commands', async () => {
  await withTempRoot(async (root) => {
    const sources = emptySources(root);
    const claudeProject = join(sources.claudeProjectsDir, '-Users-dev-repo');
    const codexDayDir = join(sources.codexSessionsDir, '2026', '03', '30');
    const droidProject = join(sources.droidMainSessionsDir, '-Users-dev-repo');
    mkdirSync(claudeProject, { recursive: true });
    mkdirSync(codexDayDir, { recursive: true });
    mkdirSync(join(root, 'opencode'), { recursive: true });
    mkdirSync(droidProject, { recursive: true });

    // Create 2,050 Claude sessions where #1 is oldest (beyond the 2,000 browse cap).
    const oldestClaudeId = makeUuid(1, 'aaaaaaaa-1111-4222-8333');
    const baseSec = Math.floor(Date.now() / 1000) - 5000;
    for (let i = 1; i <= 2050; i += 1) {
      const id = i === 1 ? oldestClaudeId : makeUuid(i, 'aaaaaaaa-1111-4222-8333');
      const file = join(claudeProject, `${id}.jsonl`);
      writeFileSync(
        file,
        `${JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/repo',
          timestamp: new Date((baseSec + i) * 1000).toISOString(),
          message: { role: 'user', content: `Claude prompt ${i}` },
        })}\n`,
      );
      utimesSync(file, baseSec + i, baseSec + i);
    }

    // Create a Codex UUIDv7 session (2026-03-30 date-hint fast path)
    const codexId = '019d3e87-9c1c-7410-9657-e5c3bb318015';
    writeFileSync(
      join(codexDayDir, `rollout-2026-03-30T11-12-40-${codexId}.jsonl`),
      [
        JSON.stringify({
          timestamp: '2026-03-30T11:12:40.000Z',
          type: 'session_meta',
          payload: { id: codexId, cwd: '/Users/dev/codex-repo' },
        }),
        JSON.stringify({
          timestamp: '2026-03-30T11:12:41.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Codex direct lookup prompt' }],
          },
        }),
      ].join('\n') + '\n',
    );

    // Create an OpenCode SQLite session
    const openCodeId = 'ses_2c011f404ffe821A207W18ZIX0';
    const db = new DatabaseSync(sources.opencodeDbPath);
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        directory TEXT NOT NULL,
        title TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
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
    const now = Date.now();
    db.prepare(
      'INSERT INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived) VALUES (?, NULL, ?, ?, ?, ?, NULL)',
    ).run(openCodeId, '/Users/dev/oc-repo', 'OpenCode direct title', now - 1000, now);
    db.prepare('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)').run(
      'msg_1',
      openCodeId,
      now - 500,
      JSON.stringify({ role: 'user' }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'prt_1',
      'msg_1',
      openCodeId,
      now - 500,
      JSON.stringify({ type: 'text', text: 'OpenCode real prompt' }),
    );
    db.close();

    // Create a Droid session that shares an ID with a Claude session to test multi-harness collision
    const collidingId = 'bbbbbbbb-2222-4333-8444-555555555555';
    writeFileSync(
      join(claudeProject, `${collidingId}.jsonl`),
      `${JSON.stringify({
        type: 'user',
        sessionId: collidingId,
        cwd: '/Users/dev/claude-collision',
        timestamp: new Date(now - 2000).toISOString(),
        message: { role: 'user', content: 'Claude copy of shared ID' },
      })}\n`,
    );
    writeFileSync(
      join(droidProject, `${collidingId}.jsonl`),
      [
        JSON.stringify({
          type: 'session_start',
          id: collidingId,
          title: 'Droid copy of shared ID',
          cwd: '/Users/dev/droid-collision',
        }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          timestamp: new Date(now - 1000).toISOString(),
          message: { role: 'user', content: [{ type: 'text', text: 'Droid copy of shared ID' }] },
        }),
        JSON.stringify({
          type: 'message',
          id: 'm2',
          timestamp: new Date(now - 500).toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: 'Replied from Droid.' }] },
        }),
      ].join('\n') + '\n',
    );

    // 1. Bare ID lookup finds Claude session #1 even past 2,000-file cap
    const claudeRes = await listNativeSessionsDetailed({ query: oldestClaudeId }, sources);
    assert.equal(claudeRes.sessions.length, 1);
    assert.equal(claudeRes.sessions[0]?.provider, 'claude');
    assert.equal(claudeRes.sessions[0]?.nativeSessionId, oldestClaudeId);
    assert.equal(claudeRes.exactLookup?.nativeSessionId, oldestClaudeId);

    // 2. Resume command lookup finds Codex session
    const codexRes = await listNativeSessionsDetailed(
      { query: `codex resume ${codexId}` },
      sources,
    );
    assert.equal(codexRes.sessions.length, 1);
    assert.equal(codexRes.sessions[0]?.provider, 'codex');
    assert.equal(codexRes.sessions[0]?.nativeSessionId, codexId);
    assert.deepEqual(codexRes.exactLookup?.checkedProviders, ['codex']);

    // 3. Resume command lookup finds OpenCode session
    const ocRes = await listNativeSessionsDetailed(
      { query: `opencode --session ${openCodeId}` },
      sources,
    );
    assert.equal(ocRes.sessions.length, 1);
    assert.equal(ocRes.sessions[0]?.provider, 'opencode');
    assert.equal(ocRes.sessions[0]?.nativeSessionId, openCodeId);

    // 4. Bare colliding ID returns BOTH matches; explicit resume command narrows to one
    const bothRes = await listNativeSessionsDetailed({ query: collidingId }, sources);
    assert.equal(bothRes.sessions.length, 2);
    assert.deepEqual(bothRes.sessions.map((s) => s.provider).sort(), ['claude', 'droid']);
    const narrowedRes = await listNativeSessionsDetailed(
      { query: `droid --resume ${collidingId}` },
      sources,
    );
    assert.equal(narrowedRes.sessions.length, 1);
    assert.equal(narrowedRes.sessions[0]?.provider, 'droid');

    // 5. Missing ID reports every harness checked
    const missingId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const missingRes = await listNativeSessionsDetailed({ query: missingId }, sources);
    assert.equal(missingRes.sessions.length, 0);
    assert.equal(missingRes.exactLookup?.nativeSessionId, missingId);
    assert.deepEqual([...(missingRes.exactLookup?.checkedProviders ?? [])].sort(), [
      'claude',
      'codex',
      'droid',
      'opencode',
    ]);
  });
});

test('Claude import filters synthetic, tool-result, task-notification, and interrupt user rows', async () => {
  await withTempRoot(async (root) => {
    const sources = emptySources(root);
    const projectDir = join(sources.claudeProjectsDir, '-Users-dev-app');
    mkdirSync(projectDir, { recursive: true });
    const id = 'cccccccc-1111-4222-8333-444444444444';
    const file = join(projectDir, `${id}.jsonl`);

    writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:00.000Z',
          isCompactSummary: true,
          message: {
            role: 'user',
            content: 'Compacted summary text that must not become the title',
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:01.000Z',
          message: {
            role: 'user',
            content: '<task-notification><task-id>t1</task-id>MCP worker done</task-notification>',
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:02.000Z',
          origin: { kind: 'task-notification' },
          message: { role: 'user', content: '[Subagent hand-back] internal payload' },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:03.000Z',
          message: { role: 'user', content: 'Real human prompt about billing bug' },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:04.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'tool_use', id: 'tu_1', name: 'mcp__github__get_pr', input: { pr: 42 } },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:05.000Z',
          toolUseResult: { status: 'ok' },
          message: {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'tu_1', content: 'PR #42 merged' },
              { type: 'text', text: '<system-reminder>Injected reminder text</system-reminder>' },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: '/Users/dev/app',
          timestamp: '2026-04-01T10:00:06.000Z',
          message: { role: 'user', content: '[Request interrupted by user for tool use]' },
        }),
      ].join('\n') + '\n',
    );

    const imported = await buildImportedProviderTranscript(
      { provider: 'claude', nativeSessionId: id },
      sources,
    );
    const messages = parsedMessages(imported.lines);
    assert.equal(imported.title, 'Real human prompt about billing bug');

    const userTextMessages = messages.filter(
      (m) => m.role === 'user' && m.content.some((b) => b.type === 'text'),
    );
    assert.equal(userTextMessages.length, 1);
    assert.deepEqual(userTextMessages[0]?.content, [
      { type: 'text', text: 'Real human prompt about billing bug' },
    ]);

    const toolResultMessages = messages.filter(
      (m) => m.role === 'user' && m.content.some((b) => b.type === 'tool_result'),
    );
    assert.equal(toolResultMessages.length, 1);
    assert.equal(
      toolResultMessages[0]?.content.some((b) => b.type === 'text'),
      false,
    );
  });
});

test('Codex import skips subagent sessions, strips internal metadata/guardian prompts, and preserves MCP tool calls', async () => {
  await withTempRoot(async (root) => {
    const sources = emptySources(root);
    const dayDir = join(sources.codexSessionsDir, '2026', '04', '01');
    mkdirSync(dayDir, { recursive: true });

    const subagentId = '019d4800-0000-7000-8000-000000000001';
    writeFileSync(
      join(dayDir, `rollout-2026-04-01T10-00-00-${subagentId}.jsonl`),
      [
        JSON.stringify({
          timestamp: '2026-04-01T10:00:00.000Z',
          type: 'session_meta',
          payload: { id: subagentId, cwd: '/Users/dev/app', source: { subagent: 'review' } },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:00:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '>>> APPROVAL REQUEST' }],
          },
        }),
      ].join('\n') + '\n',
    );

    const realId = '019d4800-0000-7000-8000-000000000002';
    writeFileSync(
      join(dayDir, `rollout-2026-04-01T10-01-00-${realId}.jsonl`),
      [
        JSON.stringify({
          timestamp: '2026-04-01T10:01:00.000Z',
          type: 'session_meta',
          payload: { id: realId, cwd: '/Users/dev/app', source: 'cli' },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:01:01.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: '<codex_internal_context>internal</codex_internal_context>',
              },
              { type: 'input_text', text: 'Inspect the failing webhook handler' },
            ],
            internal_chat_message_metadata_passthrough: {
              content_item_kinds: ['user.instructions', 'user.text'],
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:01:02.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: '<guardian_tool_descriptions>...</guardian_tool_descriptions>',
              },
            ],
          },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:01:03.000Z',
          type: 'response_item',
          payload: {
            type: 'function_call',
            name: 'mcp__linear__get_issue',
            arguments: '{"id":"ENG-99"}',
            call_id: 'call_linear_1',
          },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:01:04.000Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'call_linear_1',
            output: '{"title":"Webhook 500"}',
          },
        }),
        JSON.stringify({
          timestamp: '2026-04-01T10:01:05.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Found the 500 in webhook.ts.' }],
          },
        }),
      ].join('\n') + '\n',
    );

    const listed = await listNativeSessionsDetailed({ provider: 'codex' }, sources);
    assert.deepEqual(
      listed.sessions.map((s) => s.nativeSessionId),
      [realId],
    );
    assert.equal(listed.sessions[0]?.title, 'Inspect the failing webhook handler');

    const imported = await buildImportedProviderTranscript(
      { provider: 'codex', nativeSessionId: realId },
      sources,
    );
    const messages = parsedMessages(imported.lines);
    const userTextMessages = messages.filter(
      (m) => m.role === 'user' && m.content.some((b) => b.type === 'text'),
    );
    assert.equal(userTextMessages.length, 1);
    assert.deepEqual(userTextMessages[0]?.content, [
      { type: 'text', text: 'Inspect the failing webhook handler' },
    ]);

    const toolUse = messages.find(
      (m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use'),
    );
    assert.ok(toolUse);
    assert.deepEqual(toolUse.content[0], {
      type: 'tool_use',
      id: 'call_linear_1',
      name: 'mcp__linear__get_issue',
      input: { id: 'ENG-99' },
    });

    const toolResult = messages.find(
      (m) => m.role === 'user' && m.content.some((b) => b.type === 'tool_result'),
    );
    assert.ok(toolResult);
    assert.deepEqual(toolResult.content[0], {
      type: 'tool_result',
      tool_use_id: 'call_linear_1',
      content: '{"title":"Webhook 500"}',
    });
  });
});

test('OpenCode import filters synthetic, ignored, and system-reminder user parts', async () => {
  await withTempRoot(async (root) => {
    const sources = emptySources(root);
    mkdirSync(join(root, 'opencode'), { recursive: true });
    const db = new DatabaseSync(sources.opencodeDbPath);
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        directory TEXT NOT NULL,
        title TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER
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

    const id = 'ses_3d011f404ffe821A207W18ZIX9';
    const now = Date.now();
    db.prepare(
      'INSERT INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived) VALUES (?, NULL, ?, ?, ?, ?, NULL)',
    ).run(id, '/Users/dev/oc', 'OpenCode clean test', now - 2000, now);
    db.prepare('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)').run(
      'm1',
      id,
      now - 1500,
      JSON.stringify({ role: 'user' }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'p1',
      'm1',
      id,
      now - 1500,
      JSON.stringify({ type: 'text', text: 'Synthetic hook prompt', synthetic: true }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'p2',
      'm1',
      id,
      now - 1499,
      JSON.stringify({ type: 'text', text: 'Ignored context', ignored: true }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'p3',
      'm1',
      id,
      now - 1498,
      JSON.stringify({ type: 'text', text: '<system-reminder>Do not leak</system-reminder>' }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'p4',
      'm1',
      id,
      now - 1497,
      JSON.stringify({ type: 'text', text: 'Real OpenCode user prompt' }),
    );
    db.close();

    const imported = await buildImportedProviderTranscript(
      { provider: 'opencode', nativeSessionId: id },
      sources,
    );
    const messages = parsedMessages(imported.lines);
    assert.equal(messages.length, 1);
    assert.deepEqual(messages[0]?.content, [{ type: 'text', text: 'Real OpenCode user prompt' }]);
  });
});
