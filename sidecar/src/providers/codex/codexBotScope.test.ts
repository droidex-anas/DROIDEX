import assert from 'node:assert/strict';
import test from 'node:test';

import type { Autonomy, BotToolSet } from '@droidex/protocol';
import { botToolSet } from '../../bot/botMcpServer.js';
import { CodexSession } from './codexSession.js';
import { fakeClient } from './codexTestSupport.js';
import { turnStartParams } from './codexTurn.js';

function botSession(botTools: BotToolSet, autonomy: Autonomy) {
  const opened: { method: string; params: Record<string, unknown> }[] = [];
  const { client } = fakeClient((method, params) => {
    if (method === 'config/read')
      return { config: { mcp_servers: { mine: { command: 'x' }, 'droidex-chats': { url: 'u' } } } };
    if (method !== 'thread/start' && method !== 'thread/resume') return undefined;
    opened.push({ method, params });
    return { thread: { id: 'thread-1' }, model: 'model' };
  });
  const session = new CodexSession({
    appSessionId: 'bot-1',
    client,
    cwd: '/tmp',
    autonomy,
    botTools,
    model: {},
    interactions: {
      requestApproval: () => Promise.reject(new Error('unused')),
      requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
      isActive: () => true,
      cancelPending: () => undefined,
    },
  });
  return { session, opened };
}

test('Codex opens Bot roles in their sandbox with every user server off, on start and resume', async () => {
  const expected = {
    home: { sandbox: 'read-only', approvalPolicy: 'never' },
    reader: { sandbox: 'read-only', approvalPolicy: 'never' },
    writer: { sandbox: 'workspace-write', approvalPolicy: 'on-request' },
  };
  for (const role of ['home', 'reader', 'writer'] as const) {
    const { session, opened } = botSession(botToolSet(role), 'high');
    await session.open();
    await session.open('thread-1');
    assert.deepEqual(
      opened.map(({ method }) => method),
      ['thread/start', 'thread/resume'],
    );
    for (const { params } of opened) {
      assert.equal(params.sandbox, expected[role].sandbox, role);
      assert.equal(params.approvalPolicy, expected[role].approvalPolicy, role);
      assert.deepEqual(params.config, {
        'mcp_servers.mine.enabled': false,
        'mcp_servers.droidex-chats.enabled': false,
      });
    }
  }
});

test('a Bot writer turn never leaves its worktree or reaches the network, and a lower cap holds', () => {
  const turn = (autonomy: Autonomy) =>
    turnStartParams('thread-1', 'go', undefined, { autonomy, role: 'writer', model: {} });
  assert.equal(turn('high').approvalPolicy, 'on-request');
  assert.deepEqual(turn('high').sandboxPolicy, {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  });
  assert.equal(turn('off').sandboxPolicy.type, 'readOnly');
});

test('a Codex Bot thread declared under another tool set is refused before it resumes', async () => {
  const { session, opened } = botSession('home-00000000', 'off');
  await assert.rejects(session.open('thread-1'), /declared tools home-00000000/);
  assert.deepEqual(opened, []);
});
