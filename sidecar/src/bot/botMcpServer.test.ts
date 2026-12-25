import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BOT_TOOL_ROLES,
  botSessionMetadataValid,
  type BotToolRole,
  type ProviderKind,
} from '@droidex/protocol';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { SessionToolServers, type SessionToolServersDependencies } from '../SessionToolServers.js';
import { botToolSet, createBotMcpServer, startBotSessionMcp } from './botMcpServer.js';
import { homeToolHandlers, type HomeToolContext } from './botTools.js';

test('every Bot role launches with its own hashed tool set the session contract accepts', () => {
  const sets = BOT_TOOL_ROLES.map(botToolSet);
  assert.equal(new Set(sets.map((set) => set.slice(-8))).size, sets.length);
  assert.ok(botSessionMetadataValid({ sessionPurpose: 'bot', botTools: botToolSet('home') }));
  const starter = { by: 'bot', botId: 'bot-1', commitmentId: 'c_1' };
  for (const role of ['reader', 'writer'] as const)
    assert.ok(botSessionMetadataValid({ startedBy: starter, botTools: botToolSet(role) }));
});

test('a Bot tool refuses extra fields, and one without a handler yet refuses with a typed code', async () => {
  const call = async (role: 'home' | 'reader', name: string, input: Record<string, unknown>) => {
    const tool = createBotMcpServer(role, {
      chat_stop: async ({ chat }) => ({ stopped: true, chat }),
    }).tools.find((entry) => entry.name === name);
    const result = await tool?.handler(input);
    return result && typeof result === 'object' ? result : undefined;
  };
  const text = (result: Awaited<ReturnType<typeof call>>) =>
    JSON.parse(result?.content[0]?.type === 'text' ? result.content[0].text : '{}');

  const stopped = await call('home', 'chat_stop', { chat: 'child-1' });
  assert.deepEqual(text(stopped), { stopped: true, chat: 'child-1' });
  const extra = await call('home', 'chat_stop', { chat: 'child-1', force: true });
  assert.equal(extra?.isError, true);
  assert.equal(text(extra).code, 'invalid');
  const unbuilt = await call('home', 'chat_read', { chat: 'child-1' });
  assert.equal(text(unbuilt).code, 'unavailable');
  // A reader child is served only its own tools.
  assert.equal(await call('reader', 'chat_stop', { chat: 'child-1' }), undefined);
});

test('Home is offered exactly the tools Bot can run for it', () => {
  const offered = createBotMcpServer('home').tools.map(({ name }) => name);
  const handled = Object.keys(homeToolHandlers({} as HomeToolContext));
  assert.deepEqual(offered.sort(), handled.sort());
});

test('a Bot chat on Droid opens with the live Bot serving its role, never on a harness only its children run on', async () => {
  const listened: SdkMcpServer[] = [];
  const listen = (server: SdkMcpServer) => {
    listened.push(server);
    return Promise.resolve({ servers: [], configs: [] });
  };
  const ref = { id: 'bot-droid', botTools: botToolSet('home') };
  const started = await startBotSessionMcp(ref, 'droid', listen, (id, role) => ({
    guidance: `${role} ${id}`,
    handlers: { chat_stop: async ({ chat }) => ({ stopped: chat }) },
  }));
  assert.equal(started.guidance, 'home bot-droid');
  const stop = listened[0]?.tools.find((tool) => tool.name === 'chat_stop');
  const result = await stop?.handler({ chat: 'child-1' });
  assert.deepEqual(result, { content: [{ type: 'text', text: '{"stopped":"child-1"}' }] });

  await assert.rejects(startBotSessionMcp(ref, 'droid', listen, undefined), /Bot is not running/);
  await assert.rejects(
    startBotSessionMcp(ref, 'opencode', listen, () => ({ guidance: '', handlers: {} })),
    /cannot run on this agent/,
  );
});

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
      ...(role === 'home' && { home: { name: () => 'Bot', sent: () => Promise.resolve() } }),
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
