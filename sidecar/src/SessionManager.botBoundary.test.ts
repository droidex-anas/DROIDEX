import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { droidexUserDataDir, providerSessionsDir } from './droidexPaths.js';
import { HistoryIndex } from './history.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from './liveRuntimeJournal.js';
import { windowEvent } from './ownedSession.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { providerIdentityCli } from './testing/providerIdentityCli.js';
import { botToolSet } from './bot/botMcpServer.js';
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
    { type: 'pr_watch.set', appSessionId, mode: 'off' },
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
  t.after(h.manager.botChats.reserve('claimed'));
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
  const shown = windowEvent(history, (id) => h.manager.isBotSession(id));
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

// A suggested task names the chats it came from.
test('suggested tasks are read from no Bot chat', async (t) => {
  const h = createSessionManagerTestContext();
  const index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());
  for (const chat of STORED) writeStartedDroidConversation(h.home, provider(chat.appSessionId));
  persistTestSummaries(STORED.map((chat) => ({ ...chat, cwd: h.home })));
  t.after(h.manager.botChats.reserve('claimed'));
  await h.whenSessionHistoryReady();

  const read = new Promise<string[]>((resolve) => {
    h.history.openTasks = (request) => {
      resolve(request.chats.map((chat) => chat.appSessionId));
      return Promise.resolve(null);
    };
  });
  await h.handle({ type: 'suggestions.configure', change: { tasks: true } });
  const cwd = h.manager.sessionSummary('chat')?.cwd;
  assert.ok(cwd);
  await h.handle({ type: 'suggestions.showTasks', cwd });
  assert.deepEqual(await read, ['chat']);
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
  t.after(h.manager.botChats.reserve(appSessionId));

  const snapshot = await h.manager.runtimeSnapshot('no_cursor');
  assert.deepEqual(snapshot.sessions, []);
  const calls = h.calls.length;
  for (const command of ordinaryCommands(providerSessionId))
    await assert.rejects(refused(h, command), /^Error: Bot manages this chat\./, command.type);
  assert.equal(h.calls.length, calls);

  // Its composer shows guesses as any other does, and that the user looks at it counts for those alone.
  await refused(h, { type: 'suggestions.drafting', appSessionId, drafting: true });
  await refused(h, { type: 'suggestions.dismissPrediction', appSessionId });
  await h.handle({
    type: 'app.backgroundWork',
    tier: 'interactive',
    focusedAppSessionId: appSessionId,
    visibleAppSessionIds: [appSessionId],
  });
  assert.equal(h.manager.isSeen(appSessionId), false);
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
  t.after(h.manager.botChats.reserve(appSessionId));
  gate.resolve();
  await Promise.all([compacting, sending]);
  await h.waitForIdle();
  assert.equal(provider.prompts.includes('Later'), false);
});

test('a window sees a Bot chat only through the events of Bot, and lists without its entries', () => {
  const isBot = (id: string) => id === 'bot';
  const shown = (event: ServerEvent) => windowEvent(event, isBot);
  const summary = (appSessionId: string) => historicalSummary(appSessionId, appSessionId);
  for (const event of [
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
  assert.deepEqual(shown({ type: 'session.updated', session: summary('bot') }), {
    type: 'bot.chat.live',
    chat: 'bot',
    streaming: summary('bot').streaming,
  });
  const ordinary: ServerEvent = { type: 'session.updated', session: summary('chat') };
  assert.equal(shown(ordinary), ordinary);

  // The app's one browser shows a Bot chat's page, marked as no list names its chat.
  const page = (appSessionId: string) => ({
    ...{ browserSessionId: 'browser-1', appSessionId, url: 'https://example.test/' },
    ...{
      viewport: { width: 800, height: 600, deviceScaleFactor: 1 },
      viewportMode: 'fit' as const,
    },
    scroll: { x: 0, y: 0 },
  });
  assert.deepEqual(shown({ type: 'browser.updated', state: page('bot') }), {
    type: 'browser.updated',
    state: { ...page('bot'), bot: true },
  });
  for (const event of [
    { type: 'browser.closed', appSessionId: 'bot' },
    { type: 'suggestions.prediction', appSessionId: 'bot', prediction: 'Merge it.' },
  ] satisfies ServerEvent[])
    assert.equal(shown(event), event);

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
  t.after(h.manager.botChats.reserve('chat'));
  gate.resolve();
  await resuming;
  assert.equal(h.manager.registry.getLive('chat'), undefined);
});

test('a restored Bot transcript with a path but no display summary is omitted from history and refused on load or resume', async (t) => {
  const h = createSessionManagerTestContext();
  const index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());

  const sessionsDir = path.join(h.home, '.factory', 'sessions');
  mkdirSync(sessionsDir, { recursive: true });

  // 1. Persisted Bot row whose Droid transcript never finished a turn, so it has a path
  //    in the file index but no admitted display summary.
  const incompleteProvider = provider('bot-incomplete');
  writeFileSync(
    path.join(sessionsDir, `${incompleteProvider}.jsonl`),
    `${JSON.stringify({ type: 'session_start', id: incompleteProvider, title: 'Incomplete Bot', cwd: '/tmp' })}\n` +
      `${JSON.stringify({ type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'Only prompt' }] } })}\n`,
  );
  persistTestSummaries([
    {
      ...stored('bot-incomplete'),
      sessionPurpose: 'bot' as const,
      botTools: 'home-0123abcd' as const,
    },
    stored('chat'),
  ]);

  // 2. Unpersisted transcript of DROIDEX's own whose session_start carries a Bot mark directly.
  const markedOnly = 'bot-marked-only-provider';
  mkdirSync(providerSessionsDir(), { recursive: true });
  writeFileSync(
    path.join(providerSessionsDir(), `${markedOnly}.jsonl`),
    `${JSON.stringify({ type: 'session_start', id: markedOnly, title: 'Marked Bot', cwd: '/tmp', sessionPurpose: 'bot' })}\n` +
      `${JSON.stringify({ type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] } })}\n`,
  );
  writeStartedDroidConversation(h.home, provider('chat'));

  await h.whenSessionHistoryReady();

  assert.equal(h.manager.sessionSummary('bot-incomplete'), undefined);
  assert.equal(h.manager.sessionSummary(markedOnly), undefined);
  assert.equal(h.manager.isBotSession('bot-incomplete'), true);
  assert.equal(h.manager.isBotSession(incompleteProvider), true);
  assert.equal(h.manager.isBotSession(markedOnly), true);

  await h.handle({ type: 'history.list' });
  const history = h.events.findLast((event) => event.type === 'history.list');
  assert.ok(history);
  // loadSessionHistory skips Bot-marked files directly; windowEvent omits persisted-only Bot rows.
  assert.equal(
    history.sessions.some((entry) => entry.providerSessionId === markedOnly),
    false,
  );
  const shown = windowEvent(history, (id) => h.manager.isBotSession(id));
  assert.ok(shown?.type === 'history.list');
  assert.deepEqual(
    shown.sessions.map((entry) => entry.providerSessionId),
    [provider('chat')],
  );

  for (const target of ['bot-incomplete', incompleteProvider, markedOnly]) {
    await assert.rejects(
      refused(h, { type: 'session.loadHistory', appSessionId: target }),
      /^Error: Bot manages this chat\./,
    );
    await assert.rejects(
      refused(h, { type: 'session.resume', appSessionId: target }),
      /^Error: Bot manages this chat\./,
    );
  }
});

test('windowEvent drops Bot-scoped skill catalog updates', () => {
  const isBot = (id: string) => id === 'bot';
  const shown = (event: ServerEvent) => windowEvent(event, isBot);

  assert.equal(
    shown({
      type: 'catalog.updated',
      catalog: 'skills',
      items: [],
      providerSessionId: 'bot',
    }),
    undefined,
  );
  const globalSkills: ServerEvent = {
    type: 'catalog.updated',
    catalog: 'skills',
    items: [],
    providerSessionId: null,
  };
  assert.equal(shown(globalSkills), globalSkills);
});

test('a live Bot session neither emits Bot-scoped skill updates nor lends its runtime to global catalog.skills', async (t) => {
  const { executable } = await providerIdentityCli(t);
  const priorCodexPath = process.env.CODEX_PATH;
  process.env.CODEX_PATH = executable;
  const h = createSessionManagerTestContext();
  t.after(async () => {
    await h.dispose();
    if (priorCodexPath === undefined) delete process.env.CODEX_PATH;
    else process.env.CODEX_PATH = priorCodexPath;
  });
  // A Bot session opens only when Bot serves it.
  h.manager.serveBot = () => ({ guidance: 'Bot Home.', handlers: {} });

  await h.manager.lifecycle.createAutomatic(
    {
      type: 'session.create',
      ...chatCommand('bot-live', { provider: 'codex', sessionPurpose: 'bot' }),
    },
    'bot-live',
    {
      firstTurn: { prompt: () => 'hello', isCurrent: () => true, dispatched: () => undefined },
      botTools: botToolSet('home'),
    },
  );
  await h.waitForIdle();
  const created = h.events.find((event) => event.type === 'session.created');
  assert.ok(created?.type === 'session.created');
  const botProviderId = created.session.providerSessionId;
  const botCatalog = () =>
    h.events.some(
      (event) => event.type === 'catalog.updated' && event.providerSessionId === botProviderId,
    );
  // The live Bot session's own catalog never reaches an ordinary window.
  await h.manager.registry.getLive(created.session.appSessionId)?.session.catalogItems?.();
  await h.waitForIdle();
  assert.equal(botCatalog(), false);

  // Global catalog.skills opens a fresh non-Bot session rather than querying the live Bot session.
  const createsBefore = h.runtime.createCalls.length;
  await h.handle({ type: 'catalog.skills' }).catch(() => undefined);
  assert.equal(h.runtime.createCalls.length, createsBefore + 1);
  assert.equal(botCatalog(), false);
});

test('a restored Codex Bot transcript with a distinct native resumeId and no display summary is skipped in native discovery and refused before indexing on import', async (t) => {
  const previousCodexHome = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  const h = createSessionManagerTestContext();
  t.after(async () => {
    await h.dispose();
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
  });

  const botTranscriptUuid = 'bot-codex-transcript-uuid';
  const botResumeId = '019d0000-0000-7000-8000-000000000b07';
  const ordinaryResumeId = '019d0000-0000-7000-8000-000000000001';

  const codexDir = path.join(h.home, '.codex', 'sessions', '2026', '04');
  mkdirSync(codexDir, { recursive: true });
  for (const [id, promptText] of [
    [botResumeId, 'Secret Bot Codex Thread'],
    [ordinaryResumeId, 'Ordinary Codex Thread'],
  ] as const) {
    writeFileSync(
      path.join(codexDir, `rollout-${id}.jsonl`),
      `${JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/tmp' } })}\n` +
        `${JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: promptText }],
          },
        })}\n`,
    );
  }

  // Restored Codex Bot transcript with a distinct resumeId and no prompt, so it has no display summary.
  const sessionsDir = providerSessionsDir();
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(
    path.join(sessionsDir, `${botTranscriptUuid}.jsonl`),
    `${JSON.stringify({
      type: 'session_start',
      id: botTranscriptUuid,
      provider: 'codex',
      resumeId: botResumeId,
      title: 'Restored Codex Bot',
      cwd: '/tmp',
      sessionPurpose: 'bot',
    })}\n`,
  );

  await h.whenSessionHistoryReady();

  assert.equal(h.manager.sessionSummary(botTranscriptUuid), undefined);
  assert.equal(h.manager.sessionSummary(botResumeId), undefined);
  assert.equal(h.manager.isBotSession(botTranscriptUuid), true);
  assert.equal(h.manager.isBotSession(botResumeId), true);

  await h.handle({ type: 'sessions.listNative', requestId: 'native-list-bot', provider: 'codex' });
  const listed = h.events.findLast(
    (event) => event.type === 'sessions.nativeList' && event.requestId === 'native-list-bot',
  );
  assert.ok(listed?.type === 'sessions.nativeList');
  assert.deepEqual(
    listed.sessions.map((session) => session.nativeSessionId),
    [ordinaryResumeId],
  );
  assert.equal(
    listed.sessions.some((session) => session.title.includes('Secret Bot Codex Thread')),
    false,
  );

  await h.handle({
    type: 'sessions.importNative',
    requestId: 'native-import-bot',
    provider: 'codex',
    nativeSessionId: botResumeId,
  });
  const imported = h.events.findLast(
    (event) => event.type === 'sessions.nativeImported' && event.requestId === 'native-import-bot',
  );
  assert.ok(imported?.type === 'sessions.nativeImported');
  assert.equal(imported.ok, false);
  assert.match(imported.message, /Bot manages this chat/);
  assert.deepEqual(h.history.targetedReconcileCalls, []);
});
