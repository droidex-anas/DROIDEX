import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { FactoryDroidMessageRole, type MessageOptions } from '@factory/droid-sdk/node';
import { newTeammate } from '@droidex/protocol';
import { assistantTextDelta, FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { fastForward } from '../testing/fastForward.js';
import { deferred } from '../testing/deferred.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from '../testing/sessionManagerTestContext.js';

/** Takes each prompt at once, and ends the turn once it is let go. */
class WorkingSession extends FakeFactorySession {
  readonly work = [deferred()];

  override async *stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ) {
    const turn = super.stream(prompt, options);
    const first = await turn.next();
    const content = [{ type: 'text' as const, text: prompt }];
    const at = Date.now();
    const role = FactoryDroidMessageRole.User;
    yield {
      type: 'user' as const,
      message: { id: options.turnId ?? '', role, content, createdAt: at, updatedAt: at },
    };
    yield assistantTextDelta('Looking. ', 'first');
    await this.work.shift()?.promise;
    if (!first.done) yield first.value;
    yield* turn;
  }
}

/** Two chats and the teammate Ava, over the whole session manager. */
async function team(t: TestContext) {
  const h = createSessionManagerTestContext({ realSessionTools: true });
  t.after(() => h.dispose());
  t.mock.method(h.manager, 'chatProviderCatalog', () =>
    Promise.resolve([
      { provider: 'droid', readiness: 'ready', defaultModelId: 'model-default', models: [] },
    ]),
  );
  await h.manager.teammates.save({
    ...newTeammate(),
    id: 'ava',
    name: 'Ava',
    ai: { use: 'picked', harness: 'droid' },
  });
  for (const chat of ['one', 'two']) await h.create(chatCommand(chat));
  const one = h.provider.session('provider-1');
  const two = h.provider.session('provider-2');
  await Promise.all([one.waitForPrompts(1), two.waitForPrompts(1)]);
  await h.waitForIdle();
  const queue = (id: string, ...says: string[]) => {
    const session = new WorkingSession(id, {}, h.calls);
    for (const text of says) session.queueStreamEvents([assistantTextDelta(text)]);
    h.runtime.createQueue.push(session);
    return session;
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const pass = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += 100) {
      t.mock.timers.tick(100);
      await h.waitForIdle();
    }
  };
  await h.manager.teammates.save({
    ...newTeammate(),
    id: 'ben',
    name: 'Ben',
    ai: { use: 'picked', harness: 'droid' },
  });
  const ask = (from: string, text: string, to = 'Ava') =>
    fastForward(t, h.manager['sidebarSessions'].send(from, to, text));
  const prompted = (chat: FakeFactorySession, count: number) =>
    fastForward(t, chat.waitForPrompts(count));
  return { h, one, two, queue, ask, prompted, pass };
}

test('two chats that ask at once reach one conversation, and each hears its own answer once', async (t) => {
  const { one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'For one.', 'For two.');
  ava.work[0].resolve();
  const [first, second] = await Promise.all([
    ask('provider-1', 'First?'),
    ask('provider-2', 'Second?'),
  ]);
  assert.equal(first.sessionId, second.sessionId);
  await Promise.all([prompted(one, 2), prompted(two, 2)]);
  assert.match(one.prompts[1], /For one\.\n\nThe user already read Ava's words above/);
  assert.match(two.prompts[1], /For two\.\n\nThe user already read Ava's words above/);
  await pass(10_000);
  assert.deepEqual(
    [ava, one, two].map(({ prompts }) => prompts.length),
    [2, 2, 2],
  );
});

test('closing a teammate wakes a teammate waiting on it, holds for ordinary chats until their next report, and sends it nothing more', async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ben = queue('ben', 'Asking Ava.', 'Ava was stopped; done.', 'All clear.');
  const [benFirst] = ben.work;
  const { sessionId: benChat } = await ask('provider-2', 'Check with Ava.', 'Ben');
  const ava = queue('ava', 'Too late.');
  const first = await ask('provider-1', 'First?');
  const second = await ask('provider-2', 'Second?');
  const third = await ask(benChat, 'Third?');
  assert.deepEqual(
    [first.delivery, second.delivery, third.delivery],
    ['started', 'waiting', 'waiting'],
  );
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(third.sessionId, first.sessionId);
  benFirst.resolve();
  await pass(1_000);
  const [turn] = ava.work;
  const closed = h.handle({ type: 'session.close', appSessionId: first.sessionId });
  turn?.resolve();
  await fastForward(t, closed);
  await prompted(ben, 2);
  assert.match(
    ben.prompts[1],
    /stopped, 1 line:\nAva was stopped\.\n\nThe run marked stopped was stopped/,
  );
  await pass(10_000);
  // Ben finishes its turn after hearing Ava stopped, which wakes two with both Ben's answer and Ava's stop; one stays quiet.
  await prompted(two, 2);
  assert.match(two.prompts[1], /stopped, 1 line:\nAva was stopped\./);
  assert.match(two.prompts[1], /Ava was stopped; done\./);
  assert.match(two.prompts[1], /The run marked stopped was stopped/);
  assert.equal(one.prompts.length, 1);
  assert.equal(h.manager.reportWakesDue(), 0);
  // One's next report carries the stored stop along with the new answer.
  await ask('provider-1', 'Take over.', 'Ben');
  await prompted(one, 2);
  assert.match(one.prompts[1], /stopped, 1 line:\nAva was stopped\./);
  assert.match(one.prompts[1], /All clear\./);
  assert.match(one.prompts[1], /The run marked stopped was stopped/);
  await pass(10_000);
  assert.deepEqual(
    [ava, one, two].map(({ prompts }) => prompts.length),
    [1, 2, 2],
  );
});

for (const askedBy of ['provider-1', undefined])
  test(`Stop ${askedBy ? 'in the chat that asked' : 'on its own page'} ends what a teammate works on, and the next in line goes in`, async (t) => {
    const { h, one, two, queue, ask, prompted, pass } = await team(t);
    const ava = queue('ava', 'Too late.', 'For two.');
    const [turn] = ava.work;
    const { sessionId } = await ask('provider-1', 'First?');
    assert.equal((await ask('provider-2', 'Second?')).delivery, 'waiting');
    const stopped = h.handle({ type: 'session.interrupt', appSessionId: sessionId, askedBy });
    turn?.resolve();
    await fastForward(t, stopped);
    await prompted(two, 2);
    assert.match(two.prompts[1], /For two\./);
    await pass(10_000);
    assert.deepEqual(
      [ava, one].map(({ prompts }) => prompts.length),
      [2, 1],
    );
  });

test("Stop in one chat leaves another chat's running job alone, and ends its own", async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'On it, one.', 'On it, two.', 'One is clean.');
  ava.work.push(deferred());
  const turns = [...ava.work];
  const review = async (chat: string) => {
    const { sessionId } = await ask(chat, 'Review it.');
    const [work] = queue(`job-${chat}`, `Reviewed for ${chat}.`).work;
    const { sessionId: jobId } = await fastForward(
      t,
      h.manager.spawnedChats.start(sessionId, {
        title: chat,
        prompt: 'Review it.',
        folder: h.home,
        teammate: 'Ava',
      }),
    );
    turns.shift()?.resolve();
    await pass(5_000);
    return {
      sessionId,
      work,
      isRunning: () => h.manager['registry'].resolveSummary(jobId)?.streaming,
    };
  };
  const first = await review('provider-1');
  const second = await review('provider-2');
  const stopped = h.handle({
    type: 'session.interrupt',
    appSessionId: second.sessionId,
    askedBy: 'provider-2',
  });
  second.work.resolve();
  await fastForward(t, stopped);
  await pass(5_000);
  assert.deepEqual([first.isRunning(), second.isRunning()], [true, false]);
  first.work.resolve();
  turns.shift()?.resolve();
  await prompted(one, 2);
  assert.match(one.prompts[1], /One is clean\./);
  await pass(10_000);
  assert.equal(two.prompts.length, 1);
});

test('an answer waits for the chat started for it, and for nothing else the teammate does', async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'I asked a helper.', 'For two.', 'It is the cache.');
  const [asked] = ava.work;
  const { sessionId } = await ask('provider-1', 'What broke?');
  const helper = queue('helper', 'Found it.');
  const [work] = helper.work;
  await fastForward(
    t,
    h.manager.spawnedChats.start(sessionId, {
      title: 'Look',
      prompt: 'Look.',
      folder: h.home,
      report_back: true,
    }),
  );
  asked.resolve();
  await pass(5_000);
  await ask('provider-2', 'Are you there?');
  await prompted(two, 2);
  assert.match(two.prompts[1], /For two\.\n\nThe user already read Ava's words above/);
  await pass(5_000);
  assert.equal(one.prompts.length, 1);
  work.resolve();
  await prompted(one, 2);
  assert.match(one.prompts[1], /It is the cache\.\n\nThe user already read Ava's words above/);
});

test('an answer travels back once through two teammates, without telling the first teammate to stay silent', async (t) => {
  const { one, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'Checking with Ben.', 'Ben confirmed it is the lock.');
  const [avaFirst] = ava.work;
  const { sessionId: avaChat } = await ask('provider-1', 'What broke?');
  const ben = queue('ben', 'It is the lock.');
  const [benWork] = ben.work;
  await ask(avaChat, 'Check the lock.', 'Ben');
  avaFirst?.resolve();
  await pass(5_000);
  assert.equal(one.prompts.length, 1);
  benWork?.resolve();
  await prompted(ava, 2);
  assert.doesNotMatch(ava.prompts[1], /The user already read/);
  await prompted(one, 2);
  assert.match(
    one.prompts[1],
    /Ben confirmed it is the lock\.\n\nThe user already read Ava's words above/,
  );
  await pass(10_000);
  assert.deepEqual(
    [ava, ben, one].map(({ prompts }) => prompts.length),
    [2, 1, 2],
  );
});

test('teammates can ask back and forth up to 3 handoffs in a row, never themselves, and every ask gets its own answer', async (t) => {
  const { one, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'Asked Ben.', 'Asked Ben again.', 'Answer for Ben.', 'Done for user.');
  const [avaT1] = ava.work;
  const avaT2 = deferred();
  ava.work.push(avaT2);
  const ben = queue('ben', 'Asking Ava back.', 'Fourth blocked, answering Ava.', 'Done for Ava.');
  const [benT1] = ben.work;
  const benT2 = deferred();
  ben.work.push(benT2);

  // 0: ordinary chat -> Ava
  const { sessionId: avaChat } = await ask('provider-1', 'Start.');
  await assert.rejects(ask(avaChat, 'Self?', 'Ava'), /can't message itself/);

  // 1: Ava -> Ben
  const { sessionId: benChat } = await ask(avaChat, 'Step 1.', 'Ben');
  avaT1?.resolve();
  await pass(5_000);
  assert.equal(one.prompts.length, 1);

  // 2: Ben -> Ava back
  await ask(benChat, 'Step 2.', 'Ava');
  benT1?.resolve();
  await prompted(ava, 2);

  // 3: Ava -> Ben again
  await ask(avaChat, 'Step 3.', 'Ben');
  avaT2.resolve();
  await prompted(ben, 2);

  // 4th handoff in a row is refused
  await assert.rejects(ask(benChat, 'Step 4.', 'Ava'), /Too many teammate handoffs in a row/);

  // Unwind: Ben T2 -> Ava T3 -> Ben T3 -> Ava T4 -> User
  benT2.resolve();
  await prompted(ava, 3);
  assert.match(ava.prompts[2], /Fourth blocked, answering Ava\./);
  await prompted(ben, 3);
  assert.match(ben.prompts[2], /Answer for Ben\./);
  await prompted(ava, 4);
  assert.match(ava.prompts[3], /Done for Ava\./);
  await prompted(one, 2);
  assert.match(one.prompts[1], /Done for user\.\n\nThe user already read Ava's words above/);
  await pass(10_000);
  assert.deepEqual(
    [ava, ben, one].map(({ prompts }) => prompts.length),
    [4, 3, 2],
  );
});

test('a long teammate reply keeps its start past 4,000 characters', async (t) => {
  const { one, queue, ask, prompted } = await team(t);
  const head = 'HEAD_MARKER ';
  const tail = ' TAIL_MARKER';
  const body = `${head}${'x'.repeat(5_000)}${tail}`;
  const ava = queue('ava', body);
  ava.work[0].resolve();
  await ask('provider-1', 'Review this.');
  await prompted(one, 2);
  assert.match(one.prompts[1], /HEAD_MARKER/);
  assert.match(one.prompts[1], /TAIL_MARKER/);
});

test("Stop on a teammate's reply leaves what it asked others for going, and that still reaches it", async (t) => {
  const { h, queue, ask, pass } = await team(t);
  const ava = queue('ava', 'Asked Ben.', 'Ben is done.');
  const [avaTurn] = ava.work;
  const { sessionId: avaChat } = await ask('provider-1', 'Check.');
  const ben = queue('ben', 'Ben answer.');
  const [benTurn] = ben.work;
  await ask(avaChat, 'Help.', 'Ben');
  const stop = h.handle({ type: 'session.interrupt', appSessionId: avaChat });
  avaTurn?.resolve();
  await fastForward(t, stop);
  benTurn?.resolve();
  await pass(5_000);
  assert.equal(ava.prompts.length, 2);
  assert.match(ava.prompts[1], /Ben answer\./);
});

test('removing a teammate stops its running turn and notifies waiting askers once', async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'Too late.');
  const first = await ask('provider-1', 'First?');
  const second = await ask('provider-2', 'Second?');
  assert.deepEqual([first.delivery, second.delivery], ['started', 'waiting']);
  const [turn] = ava.work;
  const removed = h.manager.teammateChats.remove('ava');
  turn?.resolve();
  await fastForward(t, removed);
  await Promise.all([prompted(one, 2), prompted(two, 2)]);
  for (const { prompts } of [one, two]) assert.match(prompts[1], /Ava was removed\./);
  await pass(10_000);
  assert.deepEqual(
    [ava, one, two].map(({ prompts }) => prompts.length),
    [1, 2, 2],
  );
});

test('a chained ask between teammates does not reset the target wake count', async (t) => {
  const { h, queue, ask, prompted } = await team(t);
  const ava = queue('ava', 'Asking Ben.', 'Done.');
  const [avaFirst] = ava.work;
  const { sessionId: avaChat } = await ask('provider-1', 'Start.');
  const ben = queue('ben', 'Asking Ava.', 'Done.');
  const [benFirst] = ben.work;
  const { sessionId: benChat } = await ask(avaChat, 'Check.', 'Ben');
  avaFirst?.resolve();
  h.manager['registry'].updateSummary(avaChat, { reportWakes: 5 });
  await ask(benChat, 'Clarify?', 'Ava');
  benFirst?.resolve();
  await prompted(ava, 2);
  assert.equal(h.manager['registry'].resolveSummary(avaChat)?.reportWakes, 5);
});

test("a teammate's own conversation can start a job of itself without a handoff, answers another ask meanwhile, and answers the first after the job; a job cannot start itself", async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'Starting a job.', 'Quick answer.', 'Clean on main@abc.');
  const [firstTurn] = ava.work;
  const { sessionId: avaOwn } = await ask('provider-1', 'Review the big branch.');
  const jobSession = queue('ava-job', 'Reviewed main@abc: clean.');
  const [jobWork] = jobSession.work;
  const job = await fastForward(
    t,
    h.manager.spawnedChats.start(avaOwn, {
      title: 'Review branch',
      prompt: 'Review the big branch.',
      folder: h.home,
      teammate: 'Ava',
    }),
  );
  assert.equal(job.teammate, 'Ava');
  assert.equal(job.report_back, true);
  const jobSummary = h.manager['registry'].resolveSummary(job.sessionId);
  assert.equal(jobSummary?.teammate?.own, undefined);
  assert.equal(jobSummary?.startedBy?.by, 'chat');
  // Starting itself is not a handoff to another teammate.
  assert.equal(jobSummary?.startedBy?.handoffs, undefined);
  // A job of the teammate still cannot start itself.
  await assert.rejects(
    fastForward(
      t,
      h.manager.spawnedChats.start(job.sessionId, {
        title: 'Loop',
        prompt: 'Loop.',
        folder: h.home,
        teammate: 'Ava',
      }),
    ),
    /decides itself how its work is done/,
  );

  // Ava's own conversation finishes turn 1 and stays free for chat two while the job runs.
  firstTurn?.resolve();
  await pass(5_000);
  const second = await ask('provider-2', 'Quick question?');
  assert.equal(second.delivery, 'started');
  await prompted(two, 2);
  assert.match(two.prompts[1], /Quick answer\.\n\nThe user already read Ava's words above/);
  await pass(5_000);
  assert.equal(one.prompts.length, 1);

  // Once the job finishes, Ava wakes with its report and answers chat one.
  jobWork?.resolve();
  await prompted(one, 2);
  assert.match(one.prompts[1], /Clean on main@abc\.\n\nThe user already read Ava's words above/);
  await pass(10_000);
  assert.deepEqual(
    [ava, jobSession, one, two].map(({ prompts }) => prompts.length),
    [3, 1, 2, 2],
  );
});

test('two jobs that end together answer their own chats, never one answer for both', async (t) => {
  const { h, one, two, queue, ask, prompted, pass } = await team(t);
  const ava = queue('ava', 'On it, one.', 'On it, two.', 'One is clean.', 'Two has a bug.');
  ava.work.push(deferred());
  const turns = [...ava.work];
  const jobs: WorkingSession['work'] = [];
  const review = async (chat: string, text: string) => {
    const { sessionId } = await ask(chat, text);
    jobs.push(...queue(`job-${chat}`, `Reviewed: ${text}`).work);
    await fastForward(
      t,
      h.manager.spawnedChats.start(sessionId, {
        title: text,
        prompt: text,
        folder: h.home,
        teammate: 'Ava',
      }),
    );
    turns.shift()?.resolve();
    await pass(5_000);
  };
  await review('provider-1', 'Review one.');
  await review('provider-2', 'Review two.');
  for (const job of jobs) job.resolve();
  await Promise.all([prompted(one, 2), prompted(two, 2)]);
  assert.match(one.prompts[1], /One is clean\./);
  assert.match(two.prompts[1], /Two has a bug\./);
});

test('a pull request a chat opened goes to the teammate as a message, whose answer wakes that chat to fix it', async (t) => {
  const { h, one, queue, prompted } = await team(t);
  const ava = queue('ava', 'Line 3 divides by zero.');
  ava.work[0].resolve();
  const url = 'https://github.com/o/r/pull/12';
  await fastForward(
    t,
    h.manager.sidebarSessions.askAboutPullRequest(
      'provider-1',
      { ...newTeammate(), id: 'ava', name: 'Ava' },
      url,
      0,
    ),
  );
  assert.match(ava.prompts[0], /This chat opened https:\/\/github\.com\/o\/r\/pull\/12\./);
  await prompted(one, 2);
  assert.match(one.prompts[1], /fix what is right[^]*Line 3 divides by zero\./);
});
