import assert from 'node:assert/strict';
import test from 'node:test';

import { BOT_TOOL_ROLES, botSessionMetadataValid } from '@droidex/protocol';
import { botToolSet, createBotMcpServer } from './botMcpServer.js';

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
