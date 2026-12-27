import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { BotSuggestedTask, SessionSummary, SuggestedTask } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';
import type { ProviderQuestion } from '../providers/session.js';
import { Suggestions, type BotReply } from '../suggestions/Suggestions.js';
import { newBotRecord } from './botStore.js';
import { child } from './decisionsTestSupport.js';
import { homeCheckpoint } from './homeCheckpoint.js';
import { homeReply } from './homeSuggestions.js';
import { home, OLD_HOME, pass, progressed, until } from './homeTestSupport.js';

const GUESS = 'Yes, merge it. | Not yet.';

/** The user's real suggestions, with a model that always guesses the same and Bot's chat in front of them. */
function suggesting(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'droidex-bot-suggestions-')));
  process.env.DROIDEX_USER_DATA_DIR = profile;
  const saved = {
    predictions: true,
    botPredictions: false,
    predictionModel: null,
    tasks: true,
    leftOut: [],
    tasksForgottenAt: 0,
  };
  writeFileSync(join(profile, 'suggestions.json'), JSON.stringify(saved));
  const asked: ProviderQuestion[] = [];
  const guesses: string[] = [];
  const lists: { bot: BotSuggestedTask[]; folder: SuggestedTask[] } = { bot: [], folder: [] };
  const suggestions = new Suggestions({
    emit: (event) => {
      assert.ok(isServerEvent(event), event.type);
      if (event.type === 'suggestions.prediction')
        guesses.push([event.prediction ?? [], event.others ?? []].flat().join(' | '));
      if (event.type === 'suggestions.botTasks') lists.bot = event.tasks;
      if (event.type === 'suggestions.tasks') lists.folder = event.tasks;
      progressed();
    },
    inFront: () => [OLD_HOME],
    ask: (_provider, question) => {
      asked.push(question);
      return Promise.resolve({
        text: '<message>Yes, merge it.</message><message>Not yet.</message>',
        tokens: 1,
      });
    },
    isReady: () => true,
    history: () => ({}),
    whenHistoryKnown: () => Promise.resolve(),
    chats: () => [],
    chat: (id) =>
      ({
        appSessionId: id,
        title: 'Juno',
        cwd: profile,
        botTools: 'home-1',
      }) as unknown as SessionSummary,
    organization: () => undefined,
    isOwnChat: () => false,
    isAutomationRun: () => Promise.resolve(false),
    pullRequests: () => [],
    liveSessionFile: () => undefined,
    automations: () => Promise.resolve([]),
    learning: () => undefined,
    isAgentWorking: () => false,
    isChatWorking: () => false,
    transcriptTail: () => Promise.resolve([]),
  });
  t.after(() => {
    suggestions.close();
    delete process.env.DROIDEX_USER_DATA_DIR;
    rmSync(profile, { recursive: true, force: true });
  });
  const folder = (name: string) => {
    const path = join(profile, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  return { suggestions, asked, guesses, lists, folder };
}

test('what Bot said last has one guess, made with its work, until something follows it', async (t) => {
  const { suggestions, asked, guesses } = suggesting(t);
  const { service, runtime, host, turns } = await home(t);
  host.suggestions = suggestions;
  const idle = () => !service.readRecord().home.busy;

  await service.saveCommitment(undefined, {
    commitmentId: 'c_1',
    title: 'Make the checkout test stable',
    goal: 'It passes every time.',
    scope: 'The checkout test',
    status: 'running',
    preview: 'The fix is in #412.',
    criteria: [],
    outputs: [],
    sourceMessageId: 'user-1',
    createdAt: 1,
    changedAt: Date.now(),
  });
  await runtime.send('Sort out the checkout test');
  await until(() => turns.length === 1);
  await service.recordHomeReply(OLD_HOME, 'It is stable now. Shall I merge it?');
  turns[0].end();
  await until(idle);
  assert.equal(asked.length, 0);

  // The switch of the user's own chats is on, which says nothing of Bot's.
  await suggestions.handle({ type: 'suggestions.configure', change: { botPredictions: true } });
  await pass(t, 500);
  await until(() => guesses.length === 1);
  assert.match(asked[0].prompt, /Make the checkout test stable \(running\): The fix is in #412\./);
  assert.match(asked[0].prompt, /<user>\nSort out the checkout test\n<\/user>/);

  // Bot looks at an update of its own and has nothing to say.
  await service.queueInboxItem({ source: 'timer', text: 'The checks passed.' }, Date.now());
  await pass(t, 1_000);
  await until(() => turns.length === 2);
  turns[1].end();
  await until(idle);
  assert.deepEqual(guesses, [GUESS]);

  await runtime.send('Yes, merge it.');
  assert.deepEqual(guesses, [GUESS, '']);
  await until(() => turns.length === 3);
  await service.recordHomeReply(OLD_HOME, 'Merged. Shall I deploy it?');
  turns[2].end();
  await until(() => guesses.length === 3);
  await runtime.restart();
  assert.deepEqual(guesses, [GUESS, '', GUESS, '']);
  assert.equal(asked.length, 2);
});

test('Bot is not guessed at while it works, long after, or about a skipped folder', async (t) => {
  const { suggestions, asked, guesses, folder } = suggesting(t);
  await suggestions.handle({ type: 'suggestions.configure', change: { botPredictions: true } });
  const [shop, skipped] = ['shop', 'skipped'].map(folder);
  await suggestions.handle({ type: 'suggestions.leaveOut', cwd: skipped, leftOut: true });
  const said = (messageId: string, folders: string[], change: Partial<BotReply> = {}) => {
    const exchanges = [{ prompt: 'Fix it', reply: `${messageId} Shall I merge it?` }];
    suggestions.botChanged({
      messageId,
      at: Date.now(),
      appSessionId: OLD_HOME,
      provider: 'claude',
      isBusy: false,
      read: () => ({ exchanges, work: [], folders: new Set(folders) }),
      ...change,
    });
  };
  said('At work.', [shop], { isBusy: true });
  said('Days ago.', [shop], { at: Date.now() - 4 * 24 * 60 * 60 * 1_000 });
  said('In a skipped folder too.', [shop, skipped]);
  said('Done.', [shop]);
  await until(() => guesses.length > 0);
  assert.equal(asked.length, 1);
  assert.match(asked[0].prompt, /Done\./);
});

test('what Bot leaves is in its panel only, and Home reads the brief of one it is given', async (t) => {
  const { suggestions, lists, folder } = suggesting(t);
  const { service, runtime, host, turns } = await home(t);
  host.suggestions = suggestions;
  const [shop, blog, skipped] = ['shop', 'blog', 'skipped'].map(folder);
  const inPanel = () => lists.bot.map(({ title }) => title).sort();

  await suggestions.handle({ type: 'suggestions.showBotTasks' });
  await suggestions.handle({ type: 'suggestions.showTasks', cwd: shop });
  const prompt = 'Try the export <once> more when the disk was full.';
  const outline = { summary: 'I’ll have it try once more.', steps: ['Read the export', 'Add it'] };
  for (const [title, cwd] of [
    ['Resize the cover images', blog],
    ['Add an archive page', blog],
    ['Check the feed for dead links', blog],
    ['Rename the pier page', shop],
    ['Rotate the signing certificate', skipped],
    ['Repeat a failed export', shop],
  ])
    suggestions.tasks.suggest(OLD_HOME, { title, prompt, outline }, cwd);
  assert.equal(lists.bot.length, 5);
  assert.deepEqual(lists.bot[0].outline, outline);
  assert.deepEqual(lists.folder, []);

  await suggestions.handle({ type: 'suggestions.leaveOut', cwd: skipped, leftOut: true });
  await suggestions.handle({ type: 'suggestions.showBotTasks' });
  const [hidden] = lists.bot.filter(({ title }) => title === 'Add an archive page');
  await suggestions.handle({
    type: 'suggestions.hideTask',
    cwd: hidden.workspace,
    key: hidden.key,
  });
  assert.deepEqual(inPanel(), [
    'Check the feed for dead links',
    'Rename the pier page',
    'Repeat a failed export',
    'Resize the cover images',
  ]);

  const [{ workspace, key }] = lists.bot.filter(({ title }) => title === 'Repeat a failed export');
  const send = (requestId: string) => runtime.send('Do this one', requestId, { workspace, key });
  const messageId = await send('first');
  assert.ok(!inPanel().includes('Repeat a failed export'));
  // A window that never heard back sends the same request again.
  assert.equal(await send('first'), messageId);
  await assert.rejects(send('second'), /no longer suggested/);
  await until(() => turns.length === 1);
  assert.match(turns[0].prompt, /Try the export &lt;once> more when the disk was full\./);
  assert.match(turns[0].prompt, /I’ll have it try once more\.\n- Read the export\n- Add it/);
  assert.ok(turns[0].prompt.endsWith('Do this one'));
  const { conversation } = service.readRecord();
  assert.deepEqual(
    conversation.flatMap((message) => (message.kind === 'user' ? [message.text] : [])),
    ['Do this one'],
  );
  // Another Home would not find it anywhere else yet.
  await until(() => service.readRecord().home.queued.length === 0);
  assert.match(homeCheckpoint(service.readRecord()) ?? '', /Try the export[^]*User: Do this one/);

  const [next] = lists.bot;
  const { workspace: cwd } = next;
  const unsent = await runtime.send('This one too', 'third', { workspace: cwd, key: next.key });
  assert.ok(!inPanel().includes(next.title));
  await runtime.withdraw(unsent);
  assert.ok(inPanel().includes(next.title));
  assert.equal(service.readRecord().handedTasks.length, 1);
});

test('a guess may be about work that ended before the words it is made from', () => {
  const bot = newBotRecord();
  const DAY = 24 * 60 * 60 * 1_000;
  const at = Date.now() - 2 * DAY;
  bot.home.activeAppSessionId = OLD_HOME;
  bot.segments = [
    { appSessionId: OLD_HOME, login: { provider: 'claude' }, botTools: 'home', startedAt: 1 },
  ];
  bot.conversation = [
    { kind: 'user', id: 'm1', at, text: 'Fix the prices', delivery: 'delivered' },
    { kind: 'bot', id: 'm2', at, text: 'Done. Push it?', segment: OLD_HOME },
  ];
  for (const [workspaceGrant, changedAt] of [
    ['/shop', at],
    ['/blog', at - 2 * DAY],
  ] as const) {
    const commitmentId = `c_${workspaceGrant.slice(1)}`;
    bot.commitments.push({
      commitmentId,
      title: 'Fix the prices',
      goal: '',
      scope: '',
      status: 'verified',
      revision: 0,
      sourceMessageId: 'm1',
      preview: 'Done and checked.',
      criteria: [],
      outputs: [],
      createdAt: 1,
      changedAt,
    });
    bot.intents.push({
      actionId: commitmentId,
      fingerprint: 'f',
      state: 'delivered',
      child: { ...child, commitmentId, workspaceGrant },
    });
  }
  const { brief, doneWhen, kind, depth, route } = child;
  for (const [commitmentId, workspace] of [
    ['c_shop', '/docs'],
    ['c_blog', '/news'],
  ]) {
    const input = {
      commitmentId,
      title: 'Next',
      brief,
      doneWhen,
      kind,
      depth,
      route,
      workspace,
    };
    bot.lineup.push({ chat: workspace, input, after: ['shop'] });
  }
  const { work, folders } = homeReply(bot)?.read() ?? {};
  assert.deepEqual([work, folders], [[], new Set(['/shop', '/docs'])]);
});
