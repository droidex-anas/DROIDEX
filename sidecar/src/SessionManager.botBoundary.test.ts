import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand } from '@droidex/protocol';
import { HistoryIndex } from './history.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import {
  createSessionManagerTestContext,
  historicalSummary,
  writeStartedDroidConversation,
} from './testing/sessionManagerTestContext.js';

// Each Bot chat as it comes back after a restart, and one the Bot has only reserved.
const home = {
  ...historicalSummary('bot-home', 'bot-home'),
  sessionPurpose: 'bot' as const,
  botTools: 'home-0123abcd' as const,
};
const child = {
  ...historicalSummary('bot-child', 'bot-child'),
  startedBy: { by: 'bot' as const, botId: 'bot', commitmentId: 'c_1' },
  botTools: 'writer-0123abcd' as const,
};
const BOT_CHATS = ['bot-home', 'bot-child', 'bot-reserved'];

function ordinaryCommands(appSessionId: string): ClientCommand[] {
  return [
    { type: 'approval.respond', appSessionId, requestId: 'r', outcome: 'proceed_once' },
    { type: 'question.respond', appSessionId, requestId: 'r', cancelled: true, answers: [] },
    { type: 'session.send', appSessionId, text: 'hi' },
    { type: 'session.updateSettings', appSessionId, modelId: 'other' },
    { type: 'session.repairApp', appSessionId, error: 'e', source: 's' },
    { type: 'session.interrupt', appSessionId },
    { type: 'session.close', appSessionId },
    { type: 'session.compact', appSessionId },
    { type: 'session.fork', appSessionId, clientRef: 'f', lineage: 'fork', title: 'Copy' },
    { type: 'session.rename', appSessionId, title: 'Mine' },
    { type: 'chats.organize', appSessionId, change: { kind: 'archive' } },
  ];
}

test('ordinary commands and session tools can neither list nor reach a Bot chat', async (t) => {
  const h = createSessionManagerTestContext();
  const index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  // The real index, so the Bot marks come back the way a restart reads them.
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());
  for (const id of ['bot-home', 'bot-child', 'chat']) writeStartedDroidConversation(h.home, id);
  persistTestSummaries([home, child, historicalSummary('chat', 'chat')]);
  await h.whenSessionHistoryReady();
  assert.equal(h.manager.sessionSummary('bot-child')?.botTools, 'writer-0123abcd');
  t.after(h.manager.reserveBotSession('bot-reserved'));

  const tools = await h.manager.outsideSessionTools({
    clientId: 'outside',
    name: 'Agent',
    cap: () => 'high',
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await tools.find((tool) => tool.name === name)?.handler(args);
    assert.ok(reply && typeof reply !== 'string');
    return reply;
  };
  const listing = await call('session_list', {});
  assert.ok(listing.content[0]?.type === 'text');
  const listed = (JSON.parse(listing.content[0].text) as { sessions: { sessionId: string }[] })
    .sessions;
  assert.deepEqual(
    listed.map((chat) => chat.sessionId),
    ['chat'],
  );

  for (const sessionId of BOT_CHATS) {
    assert.equal((await call('session_read', { sessionId })).isError, true, sessionId);
    assert.equal((await call('session_send', { sessionId, text: 'hi' })).isError, true);
    assert.equal(
      h.manager.canRunOutsideWatch(sessionId, undefined, () => 'high'),
      false,
    );
    for (const command of ordinaryCommands(sessionId))
      await assert.rejects(h.handle(command), /^Error: Bot manages this chat\./, command.type);
  }
  assert.equal(h.manager.chatOrganization.get('bot-child'), undefined);
  assert.deepEqual(h.calls, []);
});
