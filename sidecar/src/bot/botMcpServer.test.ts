import assert from 'node:assert/strict';
import test from 'node:test';

import { BOT_TOOL_ROLES, type BotToolRole, type ProviderKind } from '@droidex/protocol';
import { SessionToolServers, type SessionToolServersDependencies } from '../SessionToolServers.js';
import { botToolSet } from './botMcpServer.js';

test('a Bot chat is served its own tools, then the browser and computer use, and Bot itself the user’s chats and automations', async () => {
  const servers = new SessionToolServers({
    browsers: {},
    computerUse: {},
    create: {},
    canvas: {},
    projectsKnown: () => Promise.resolve(true),
    secretTools: {},
    serveBot: () => (_ref: unknown, role: BotToolRole) => ({
      guidance: '',
      handlers: {},
      ...(role === 'home' && {
        home: { name: () => 'Bot', said: () => assert.fail(), sent: () => Promise.resolve() },
      }),
    }),
  } as unknown as SessionToolServersDependencies);
  const served = async (kind: ProviderKind, role: BotToolRole) => {
    const ref = { id: 'bot-chat', botTools: botToolSet(role), isCurrent: () => true };
    const started = await servers.start(ref, kind);
    await Promise.all(started.servers.map((server) => server.close()));
    return started.ownedMcpServerNames ?? started.inAppServers?.map(({ name }) => name);
  };
  const all = ['droidex-bot', 'droidex-browser', 'droidex-computer'];
  const home = [
    'droidex-bot',
    'droidex-sessions',
    'droidex-automations',
    'droidex-browser',
    'droidex-computer',
  ];
  for (const kind of ['claude', 'codex', 'droid'] as const)
    for (const role of BOT_TOOL_ROLES)
      assert.deepEqual(await served(kind, role), role === 'home' ? home : all);
  assert.deepEqual(await served('opencode', 'reader'), all);
  assert.deepEqual(await served('devin', 'writer'), all);
  // Devin's read-only mode refuses a tool that acts.
  assert.deepEqual(await served('devin', 'reader'), ['droidex-bot']);
});
