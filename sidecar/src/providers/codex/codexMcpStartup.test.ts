import assert from 'node:assert/strict';
import test from 'node:test';

import type { NormalizedEvent } from '../../normalize.js';
import { CodexEventMapper, mcpServerStatus } from './codexEvents.js';
import { codexSession, fakeClient } from './codexTestSupport.js';

// Exactly what `codex app-server` sends for a server whose command is missing.
const FAILED = {
  threadId: 'thread-1',
  name: 'broken_probe',
  status: 'failed',
  error:
    'MCP client for `broken_probe` failed to start: MCP startup failed: No such file or directory (os error 2)',
  failureReason: null,
};

test('failed MCP servers are reported together once every server has settled', () => {
  const mapper = new CodexEventMapper('app-1');
  const update = (name: string, status: string) =>
    mapper.mcpStatusEvents(mcpServerStatus({ ...FAILED, name, status })!);

  assert.deepEqual(mcpServerStatus(FAILED), { name: 'broken_probe', status: 'failed' });
  assert.deepEqual(update('figma', 'starting'), []);
  assert.deepEqual(update('broken_probe', 'starting'), []);
  assert.deepEqual(update('docs', 'starting'), []);
  assert.deepEqual(update('figma', 'failed'), []);
  assert.deepEqual(update('docs', 'ready'), []);
  assert.deepEqual(update('broken_probe', 'failed'), [
    { failedMcpServers: ['figma', 'broken_probe'] },
  ]);

  // The same server failing again is the same fact; a retry that starts it is not.
  assert.deepEqual(update('figma', 'failed'), []);
  assert.deepEqual(update('figma', 'ready'), [{ failedMcpServers: ['broken_probe'] }]);
});

// The servers start before the session's first turn, so the failure reaches
// the chat without waiting for one.
test('a server that failed before the first turn is reported at once', async () => {
  const { client, notifications } = fakeClient((method) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  await session.open();
  notifications.get('mcpServer/startupStatus/updated')?.(FAILED);
  const events: NormalizedEvent[] = [];
  session.onBackgroundEvent((event) => events.push(event));

  assert.deepEqual(events, [{ failedMcpServers: ['broken_probe'] }]);
  await session.close();
});

test('a server failure is reported even when Codex rejects the typed turn start', async (t) => {
  const { client, notifications } = fakeClient((method) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') {
      notifications.get('mcpServer/startupStatus/updated')?.(FAILED);
      throw new Error('Turn refused');
    }
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  const events: NormalizedEvent[] = [];
  session.onBackgroundEvent((event) => events.push(event));

  await assert.rejects(session.stream('hello').next(), /Turn refused/);
  assert.deepEqual(events, [{ failedMcpServers: ['broken_probe'] }]);
});

test('a Codex computer-use plugin call is named computer use, whatever server runs it', () => {
  const mapper = new CodexEventMapper('app-1');
  const call = (id: string, server: string, pluginId: string | null) =>
    mapper.map('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        type: 'mcpToolCall',
        id,
        server,
        tool: 'js',
        status: 'inProgress',
        arguments: { code: 'await cua.getState();' },
        pluginId,
        result: null,
        error: null,
      },
    })[0]?.transcript?.toolName;
  assert.equal(
    call('computer', 'renamed_repl', 'unified-computer-use@openai-bundled'),
    'computer_use',
  );
  assert.equal(call('other', 'cua_repl', null), 'mcp__cua_repl__js');
});
