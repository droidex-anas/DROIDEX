import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotDecisionChoice } from '@droidex/protocol';
import { AppLevels } from '../computerUse/appLevels.js';
import { ComputerUse, type AppRequest } from '../computerUse/ComputerUse.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import { chat, noMerge, seeded } from './decisionsTestSupport.js';
import { fakeHost } from './watchesTestSupport.js';

const HOME = '22222222-2222-4222-8222-222222222222';
const NOTES = { name: 'Notes', bundleId: 'com.apple.Notes' };

// Stands in for agent-desktop. Every read is a new snapshot, whose refs are its own.
const AGENT_DESKTOP = `#!${process.execPath}
const [command, ...args] = process.argv.slice(2);
const id = 's' + process.pid;
const window = args[args.indexOf('--window-id') + 1];
const answers = {
  'list-apps': { apps: [{ name: 'Notes', pid: 11, bundle_id: 'com.apple.Notes' }] },
  session: { session_id: 'run-1' },
  'list-windows': [{ id: 'w1' }, { id: 'w2' }],
  snapshot: {
    snapshot_id: id,
    window: { id: window },
    tree: { role: 'window', children: [{ role: 'button', name: 'Save', ref_id: '@' + id + ':e1' }] },
  },
};
console.log(JSON.stringify({ ok: true, data: answers[command] ?? {} }));
`;

/** Bot Home and one child, each able to use apps through the real tool and its real cards. */
async function setup(t: TestContext) {
  const { directory, service } = await seeded(t);
  await service.startHomeSegment(
    {
      appSessionId: HOME,
      login: { provider: 'codex' },
      botTools: botToolSet('home'),
      startedAt: 1,
    },
    { login: { provider: 'codex' }, modelId: 'gpt-x' },
  );
  const folder = await mkdtemp(join(tmpdir(), 'droidex-bot-apps-'));
  const program = join(folder, 'agent-desktop');
  await writeFile(program, AGENT_DESKTOP);
  await chmod(program, 0o755);

  let opened = () => undefined as void;
  const closing: Promise<void>[] = [];
  const h = createInteractionsHarness({
    requestOpened: (id, requestId) => {
      void decisions.approvalRequested(id, requestId).then(() => {
        opened();
      });
    },
    requestClosed: (id, requestId) => {
      closing.push(decisions.requestClosed(id, requestId));
    },
  });
  h.addLiveSession(chat).summary.botTools = botToolSet('writer');
  h.addLiveSession(HOME).summary.botTools = botToolSet('home');
  const apps = new ComputerUse(
    { program, cursors: folder },
    {
      interactionsFor: (id) => h.interactions.interactionsFor({ id }),
      agentName: () => 'Bot',
      isBotChat: () => true,
      changed: () => undefined,
      released: () => undefined,
    },
    new AppLevels(join(folder, 'levels.json')),
    join(folder, 'state'),
  );
  t.after(async () => {
    await apps.close();
    await rm(folder, { recursive: true, force: true });
  });
  const port: BotInteractionPort = {
    pendingApprovals: (id) => h.interactions.pendingApprovals(id),
    respondToApproval: (id, requestId, outcome) =>
      h.interactions.respondToApproval(id, requestId, outcome),
    isQuestionPending: () => false,
    answerQuestion: () => Promise.resolve(false),
    userChat: () => undefined,
    note: () => undefined,
    appQuestion: (requestId) => apps.question(requestId),
    followUser: (text, show) => {
      closing.push(
        apps.heardUser(text).then(async (changes) => {
          for (const change of changes) await show(change);
        }),
      );
    },
  };
  const decisions = new BotDecisions(service, port, 1, noMerge);

  /** Starts a call that needs the user, and returns it with the decision it became. */
  const asking = async (start: () => Promise<unknown>) => {
    const isOpen = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const call = start();
    await isOpen;
    const decision = service.snapshot().decisions.at(-1);
    assert.ok(decision);
    const answer = (kind: 'approve' | 'always' | 'deny') =>
      decisions.settle(decision.id, decision.revision, { kind } as BotDecisionChoice, kind);
    return { call, decision, answer };
  };
  const ask = (id: string, request: Omit<AppRequest, 'app'>) =>
    asking(() => apps.run(id, { ...request, app: 'Notes' }));
  const closed = () => Promise.all(closing);
  const heardByHome = () => service.readRecord().inbox.map(({ text }) => text);
  const { interactions } = h;
  return {
    ...{ service, directory, apps, interactions, decisions, port },
    ...{ asking, ask, closed, heardByHome },
  };
}

test("a child's app card is the user's decision alone, and Always allow sets the level for every chat", async (t) => {
  const { service, apps, decisions, ask, closed, heardByHome } = await setup(t);
  const { call, decision, answer } = await ask(chat, { action: 'read' });
  const { subject } = decision;
  assert.ok(subject.kind === 'app-use');
  assert.deepEqual(
    [decision.commitmentId, subject.app, subject.does, subject.access],
    ['c_ship', { ...NOTES, level: 'read' }, 'Read Notes', undefined],
  );
  const [row] = service.snapshot().activity;
  assert.equal(row.blocker?.text, 'An agent wants to read Notes');
  assert.match(heardByHome()[0], /Only the user can allow that/);

  // Bot can neither answer it nor take it off the user's list, and no rule can approve it.
  await assert.rejects(
    service.closeQuestion(decision.id, () => undefined),
    /Only what you asked/,
  );
  assert.throws(() => decisions.isNativeQuestion(chat, subject.requestId), /only the user/);
  await assert.rejects(
    service.beginDecisionSettlement(
      decision.id,
      decision.revision,
      { by: 'rule', eventId: 'rule' },
      { kind: 'approve' },
    ),
    /never app use/,
  );

  assert.equal((await answer('always')).state, 'approved');
  assert.match(String(await call), /Save/);
  await apps.run(HOME, { action: 'read', app: 'Notes' });
  await closed();
  assert.equal(service.snapshot().activity[0].status, 'running');
  // Its call was waiting, so there is nothing to tell Home.
  assert.deepEqual(heardByHome(), []);
});

test("Home's own app cards are for no commitment, and each answer reaches its waiting call", async (t) => {
  const { directory, apps, asking, ask, heardByHome } = await setup(t);
  const access = await asking(() =>
    apps.requestAccess(HOME, { app: 'Notes', level: 'read', reason: 'To file the list' }),
  );
  const { subject, commitmentId } = access.decision;
  assert.ok(subject.kind === 'app-use');
  assert.deepEqual(
    [commitmentId, subject.does, subject.access],
    [undefined, 'Let agents read Notes in every chat', { reason: 'To file the list' }],
  );
  await access.answer('approve');
  assert.equal(await access.call, 'Notes now allows this, in every chat.');

  const step = await ask(HOME, { action: 'press', key: 'cmd+s' });
  assert.equal((await step.answer('deny')).state, 'denied');
  assert.match(String(await step.call), /did not allow this in Notes/);
  assert.deepEqual(heardByHome(), []);
  const kept = await BotService.open(directory, () => undefined);
  assert.deepEqual(
    kept.readRecord().decisions.map(({ state }) => state),
    ['approved', 'denied'],
  );
});

test('an answer nobody waits for reaches Home, and the same step then runs once after a new read', async (t) => {
  const { apps, interactions, ask, closed, heardByHome } = await setup(t);
  await apps.setLevel({ ...NOTES, level: 'read' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await apps.run(chat, { action: 'read', app: 'Notes' });
  const click = { action: 'click', ref: 'e1' } as const;
  const { call, decision, answer } = await ask(chat, click);
  t.mock.timers.tick(45_000);
  assert.match(String(await call), /has not answered yet/);
  // The chat is told other things meanwhile.
  assert.equal(interactions.hasPending(chat), false);

  t.mock.timers.tick(5 * 60 * 60_000);
  assert.equal((await answer('approve')).result, 'callback-settled');
  const [heard, ...more] = heardByHome();
  assert.match(heard, new RegExp(`yes, once, to what chat ${chat} asked: Click "Save" in Notes`));
  assert.deepEqual(more, []);

  t.mock.timers.tick(20 * 60_000);
  // The yes was for this window's button, not for its namesake in another one.
  await apps.run(chat, { action: 'read', window: 'w2', app: 'Notes' });
  const elsewhere = await ask(chat, click);
  await elsewhere.answer('deny');
  assert.match(String(await elsewhere.call), /did not allow this/);
  await apps.run(chat, { action: 'read', window: 'w1', app: 'Notes' });
  assert.match(String(await apps.run(chat, { ...click, app: 'Notes' })), /^Done: Click "Save"/);
  const again = await ask(chat, click);
  assert.notEqual(again.decision.id, decision.id);

  // An answer in Settings closes the card too, and reaches Home the same way.
  t.mock.timers.tick(45_000);
  await again.call;
  await apps.setLevel({ ...NOTES, level: 'click' });
  await closed();
  assert.match(heardByHome().at(-1) ?? '', /yes, from now on, .*Click "Save" in Notes/);
});

test('a question nothing can answer any more ends, and no agent hears that the user refused', async (t) => {
  const { service, directory, decisions, ask, closed } = await setup(t);
  const paused = [await ask(chat, { action: 'read' }), await ask(HOME, { action: 'read' })];
  await service.setPaused(true);
  await decisions.releaseStale();
  for (const { call } of paused) assert.match(String(await call), /did not refuse/);
  await closed();
  assert.deepEqual(
    service.readRecord().decisions.map(({ state }) => state),
    ['expired', 'expired'],
  );

  await service.setPaused(false);
  await ask(chat, { action: 'read' });
  const restarted = await BotService.open(directory, () => undefined);
  await restarted.recoverDecisions(2);
  assert.deepEqual(restarted.snapshot().decisions, []);
  assert.equal(restarted.snapshot().activity[0].status, 'running');
});

test('what the user types to Bot about an app counts once, and Home shows what it changed', async (t) => {
  const { service, port, apps, closed } = await setup(t);
  const runtime = new BotRuntime(service, fakeHost(() => undefined).host, undefined, port);
  runtime.stop();
  await runtime.send('You can always use Notes.', 'r1');
  await closed();
  await apps.setLevel({ ...NOTES, level: 'ask' });
  await runtime.send('You can always use Notes.', 'r1');
  await closed();
  assert.deepEqual(
    service.readRecord().conversation.map((message) => 'text' in message && message.text),
    [false, 'You can always use Notes.', 'Agents can now always use Notes.'],
  );
});
