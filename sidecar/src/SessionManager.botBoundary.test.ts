import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { droidexUserDataDir } from './droidexPaths.js';
import { HistoryIndex } from './history.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from './liveRuntimeJournal.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import {
  chatCommand,
  createSessionManagerTestContext,
  historicalSummary,
  writeStartedDroidConversation,
} from './testing/sessionManagerTestContext.js';

const provider = (appSessionId: string) => `${appSessionId}-provider`;
const stored = (appSessionId: string) => historicalSummary(appSessionId, provider(appSessionId));

// Bot chats as a restart reads them back (the history refuses one missing a
// mark), and an ordinary stored chat the Bot has since reserved.
const STORED = [
  {
    ...stored('bot-home'),
    sessionPurpose: 'bot' as const,
    botTools: 'home-0123abcd' as const,
  },
  {
    ...stored('bot-child'),
    startedBy: { by: 'bot' as const, botId: 'bot', commitmentId: 'c_1' },
    botTools: 'writer-0123abcd' as const,
  },
  stored('claimed'),
  stored('chat'),
];
const BOT_IDS = ['bot-home', 'bot-child', 'claimed'];

function ordinaryCommands(appSessionId: string): ClientCommand[] {
  const child = { parentAppSessionId: appSessionId, childSessionId: 'c' };
  return [
    { type: 'approval.respond', appSessionId, requestId: 'r', outcome: 'proceed_once' },
    { type: 'question.respond', appSessionId, requestId: 'r', cancelled: true, answers: [] },
    { type: 'session.send', appSessionId, text: 'hi' },
    { type: 'session.sendNow', appSessionId, steerId: 's' },
    { type: 'session.withdrawSteer', appSessionId, steerId: 's', requestId: 'r' },
    { type: 'session.resume', appSessionId },
    { type: 'session.processes.stop', appSessionId, pid: 1 },
    { type: 'session.updateSettings', appSessionId, modelId: 'other' },
    { type: 'session.repairApp', appSessionId, error: 'e', source: 's' },
    { type: 'session.interrupt', appSessionId },
    { type: 'session.close', appSessionId },
    { type: 'session.compact', appSessionId },
    { type: 'session.fork', appSessionId, clientRef: 'f', lineage: 'fork', title: 'Copy' },
    { type: 'session.rename', appSessionId, title: 'Mine' },
    { type: 'session.loadHistory', appSessionId },
    { type: 'session.exportMarkdown', appSessionId, requestId: 'r' },
    { type: 'browser.design.sendPrompt', appSessionId, instruction: 'x', references: [] },
    { type: 'child.send', ...child, text: 'hi' },
    { type: 'child.interrupt', ...child },
    { type: 'pr_autofix.set', appSessionId, enabled: false },
    { type: 'pr_autofix.check', appSessionId },
    { type: 'chats.organize', appSessionId, change: { kind: 'archive' } },
  ];
}

const listedIds = (events: ServerEvent[]) =>
  events.flatMap((event) =>
    event.type === 'sessions.list' ? event.sessions.map((chat) => chat.appSessionId) : [],
  );

test('ordinary commands, tools, history and startup can neither list nor reach a Bot chat', async (t) => {
  const h = createSessionManagerTestContext();
  const index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  // The real index, so the Bot marks come back the way a restart reads them.
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());
  for (const chat of STORED) writeStartedDroidConversation(h.home, provider(chat.appSessionId));
  persistTestSummaries(STORED);
  t.after(h.manager.reserveBotSession('claimed'));
  // Each was running when the last run died; only the ordinary chat comes back.
  new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir())).write({
    sessions: STORED.map((chat) => ({
      appSessionId: chat.appSessionId,
      providerSessionId: provider(chat.appSessionId),
      phase: 'running',
      streaming: true,
      lastActiveAt: Date.now(),
    })),
    children: [],
    processes: [],
  });
  await h.whenSessionHistoryReady();
  assert.deepEqual(
    h.runtime.loadCalls.map((call) => call.sessionId),
    [provider('chat')],
  );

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

  await h.handle({ type: 'sessions.list' });
  assert.deepEqual(listedIds(h.events), ['chat']);
  await h.handle({ type: 'chats.import', chats: { 'bot-home': { pinnedAt: 1 }, chat: {} } });
  assert.equal(h.manager.chatOrganization.get('bot-home'), undefined);

  const calls = h.calls.length;
  // Addressed by provider id, so ownership must hold through the alias.
  for (const sessionId of BOT_IDS.map(provider)) {
    assert.equal((await call('session_read', { sessionId })).isError, true, sessionId);
    assert.equal((await call('session_send', { sessionId, text: 'hi' })).isError, true);
    assert.equal(
      h.manager.canRunOutsideWatch(sessionId, undefined, () => 'high'),
      false,
    );
    for (const command of ordinaryCommands(sessionId))
      await assert.rejects(h.handle(command), /^Error: Bot manages this chat\./, command.type);
  }
  for (const id of BOT_IDS) assert.equal(h.manager.chatOrganization.get(id), undefined);
  assert.equal(h.calls.length, calls);
});

test('a live chat the Bot claims leaves the runtime snapshot and every ordinary control', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  await h.create(chatCommand('live'));
  await h.waitForIdle();
  const created = h.events.find((event) => event.type === 'session.created');
  assert.ok(created?.type === 'session.created');
  const { appSessionId, providerSessionId } = created.session;
  assert.ok(providerSessionId);
  t.after(h.manager.reserveBotSession(appSessionId));

  const snapshot = await h.manager.runtimeSnapshot();
  assert.deepEqual(snapshot.sessions, []);
  const calls = h.calls.length;
  for (const command of ordinaryCommands(providerSessionId))
    await assert.rejects(h.handle(command), /^Error: Bot manages this chat\./, command.type);
  assert.equal(h.calls.length, calls);
});
