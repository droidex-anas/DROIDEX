import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { droidexUserDataDir } from './droidexPaths.js';
import { HistoryIndex } from './history.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from './liveRuntimeJournal.js';
import { ordinaryEvent } from './ownedSession.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import {
  chatCommand,
  createSessionManagerTestContext,
  historicalSummary,
  type SessionManagerTestContext,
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
    { type: 'catalog.skills', providerSessionId: appSessionId },
    { type: 'canvas.detach', requestId: 'r', appSessionId },
  ];
}

/** As the bridge routes a window's command: Canvas commands go past the session manager. */
async function refused(h: SessionManagerTestContext, command: ClientCommand): Promise<void> {
  await h.manager.refuseBotTarget(command);
  if (!command.type.startsWith('canvas.')) await h.handle(command);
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
  await h.handle({ type: 'history.list' });
  const history = h.events.findLast((event) => event.type === 'history.list');
  assert.ok(history);
  const shown = ordinaryEvent(history, (id) => h.manager.isBotSession(id));
  assert.ok(shown?.type === 'history.list');
  assert.deepEqual(
    shown.sessions.map((entry) => entry.providerSessionId),
    [provider('chat')],
  );

  const restored: string[] = [];
  t.mock.method(h.browsers, 'restore', (browsers: { appSessionId: string }[]) => {
    restored.push(...browsers.map((browser) => browser.appSessionId));
    return [];
  });
  const viewport = { width: 800, height: 600, deviceScaleFactor: 1 };
  await h.handle({
    type: 'browser.restore',
    browsers: ['bot-home', 'chat'].map((appSessionId) => ({
      appSessionId,
      browserSessionId: `browser-${appSessionId}`,
      url: 'https://example.test',
      viewport,
      viewportMode: 'fit' as const,
    })),
  });
  assert.deepEqual(restored, ['chat']);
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
      await assert.rejects(refused(h, command), /^Error: Bot manages this chat\./, command.type);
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
    await assert.rejects(refused(h, command), /^Error: Bot manages this chat\./, command.type);
  assert.equal(h.calls.length, calls);
});

test('an ordinary message waiting behind a compaction is dropped once the Bot claims its chat', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  await h.create(chatCommand('live'));
  await h.waitForIdle();
  const created = h.events.find((event) => event.type === 'session.created');
  assert.ok(created?.type === 'session.created' && created.session.providerSessionId);
  const { appSessionId, providerSessionId } = created.session;
  const provider = h.provider.session(providerSessionId);
  const gate = provider.deferNextCompaction();
  const compacting = h.handle({ type: 'session.compact', appSessionId });
  const sending = h.handle({ type: 'session.send', appSessionId, text: 'Later' });
  await h.waitForIdle();
  t.after(h.manager.reserveBotSession(appSessionId));
  gate.resolve();
  await Promise.all([compacting, sending]);
  await h.waitForIdle();
  assert.equal(provider.prompts.includes('Later'), false);
});

test('a window sees no event about a Bot chat, and lists without their Bot entries', () => {
  const isBot = (id: string) => id === 'bot';
  const shown = (event: ServerEvent) => ordinaryEvent(event, isBot);
  const summary = (appSessionId: string) => historicalSummary(appSessionId, appSessionId);
  for (const event of [
    { type: 'session.updated', session: summary('bot') },
    { type: 'session.closed', appSessionId: 'bot' },
    {
      type: 'child.updated',
      parentAppSessionId: 'bot',
      childSessionId: 'c',
      requestId: 'r',
      access: 'history',
    },
    { type: 'question.answered', appSessionId: 'bot', requestId: 'r' },
  ] satisfies ServerEvent[])
    assert.equal(shown(event), undefined, event.type);
  const ordinary: ServerEvent = { type: 'session.updated', session: summary('chat') };
  assert.equal(shown(ordinary), ordinary);

  const processes = shown({ type: 'sessions.processes', processes: { bot: [], chat: [] } });
  assert.deepEqual(processes, { type: 'sessions.processes', processes: { chat: [] } });
  const organization = shown({
    type: 'chats.organization',
    chats: { bot: { pinnedAt: 1 }, chat: {} },
    imported: true,
  });
  assert.deepEqual(organization, {
    type: 'chats.organization',
    chats: { chat: {} },
    imported: true,
  });
  const ask = { kind: 'question' as const, questions: [] };
  const item = (parentAppSessionId: string, sourceAppSessionId: string) => ({
    id: 1,
    parentAppSessionId,
    sourceAppSessionId,
    createdAt: 0,
    live: true,
    ask,
  });
  const needsYou = shown({
    type: 'needsYou.items',
    items: [item('bot', 'chat'), item('chat', 'bot'), item('chat', 'other')],
  });
  assert.deepEqual(needsYou, { type: 'needsYou.items', items: [item('chat', 'other')] });
});

test('an ordinary resume still opening stops once the Bot claims its chat', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  h.fixture.seedHistorySummaries([stored('chat')]);
  writeStartedDroidConversation(h.home, provider('chat'));
  const gate = h.runtime.deferNextLoad();
  const resuming = h.handle({ type: 'session.resume', appSessionId: 'chat' });
  while (h.runtime.loadCalls.length === 0) await h.waitForIdle();
  t.after(h.manager.reserveBotSession('chat'));
  gate.resolve();
  await resuming;
  assert.equal(h.manager.registry.getLive('chat'), undefined);
});
