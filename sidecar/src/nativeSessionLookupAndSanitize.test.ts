import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
