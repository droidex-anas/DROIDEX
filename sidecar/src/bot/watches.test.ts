import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { deferred } from '../testing/deferred.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { activeChild, type BotPrWatch } from './botStore.js';
import { nextBotDeadline } from './botTimers.js';
import { noteStandstills, tellStandstills } from './childSupervision.js';
import { newsForHome } from './homeNews.js';
import { BotWatches } from './watches.js';
import {
  createWaiter,
  fakeHost,
  READER_CHAT,
  setupWatchHarness,
  WRITER_CHAT,
} from './watchesTestSupport.js';

const BRANCH = 'bot/ship';
const now = () => undefined;

function check(name: string, conclusion: 'SUCCESS' | 'FAILURE', job = 1) {
  const detailsUrl = `https://github.com/o/r/actions/runs/${String(job)}/job/${String(job)}`;
  const status = 'COMPLETED';
  return {
    rollup: { name, status, conclusion, detailsUrl },
    head: { __typename: 'CheckRun', name, status, conclusion, isRequired: true },
  };
}

async function setup(t: TestContext) {
  const h = await setupWatchHarness(t, BRANCH);
  await h.reserveChild(WRITER_CHAT, 'implement', BRANCH);
  const github = {
    checks(...checks: ReturnType<typeof check>[]) {
      h.view.statusCheckRollup = checks.map(({ rollup }) => rollup);
      h.setChecks(
        ['ci'],
        checks.map(({ head }) => head),
      );
    },
    push(head: string, ...checks: ReturnType<typeof check>[]) {
      h.view.headRefOid = head;
      this.checks(...checks);
    },
  };
  const watch = (service = h.service) =>
    service.readRecord().watches.findLast((item): item is BotPrWatch => item.kind === 'pr');
  const events = () =>
    h.service
      .readRecord()
      .timeline.filter(({ kind }) => kind === 'pr')
      .map(({ text }) => text);
  const fixes = () => h.host.delivered.filter(({ id }) => id === WRITER_CHAT);
  const home = () =>
    h.host.delivered.filter(({ id }) => id === h.homeId).map(({ prompt }) => prompt);
  const report = async (summary: string) => {
    const { handlers } = h.runtime.serve(WRITER_CHAT, 'writer');
    await handlers.report?.({ status: 'done', summary, next: 'Merge it.' });
  };
  const opened = async () => {
    const watches = new BotWatches(h.service, h.host.host, h.prWatch, now, { run: h.ghRun });
    const child = h.service.readRecord().intents.find((intent) => intent.child)?.child;
    assert.ok(child);
    await watches.followPr(child, h.prUrl);
    await h.waitFor(() => watch()?.lastHead !== undefined);
  };
  /** Another run of DROIDEX on the same store. */
  const restart = async (found: 'delivered' | 'not-delivered' | 'unknown') => {
    h.runtime.stop();
    const { progressed, waitFor } = createWaiter();
    const holder: { runtime?: BotRuntime } = {};
    const service = await BotService.open(
      h.dir,
      () => {
        holder.runtime?.committed();
        progressed();
      },
      h.limits as never,
    );
    const { host, delivered, exists } = fakeHost(progressed, {
      reconcile: () => Promise.resolve(found),
    });
    exists.add(WRITER_CHAT);
    const runtime = new BotRuntime(service, host, undefined, undefined, h.prWatch, {
      run: h.ghRun,
    });
    holder.runtime = runtime;
    h.runs.push({ runtime, service });
    await runtime.start();
    return {
      service,
      waitFor,
      fixes: () => delivered.filter(({ id }) => id === WRITER_CHAT),
      home: () => delivered.filter(({ id }) => id !== WRITER_CHAT).map(({ prompt }) => prompt),
    };
  };
  return { ...h, github, watch, events, fixes, home, report, opened, restart };
}

test('a PR a writer opens is watched, and each failure goes to the writer once', async (t) => {
  const h = await setup(t);
  h.github.checks(check('ci', 'FAILURE'));
  await h.opened();
  await h.waitFor(() => h.fixes().length === 1 && h.watch()?.fix === undefined);
  assert.match(h.fixes()[0].prompt, /missing semicolon/);

  await h.prWatch.check();
  // A rerun that fails is news again; the same failure is not.
  h.github.checks(check('ci', 'FAILURE', 2));
  await h.prWatch.check();
  await h.waitFor(() => h.fixes().length === 2);

  h.github.push('bbbb2222', check('ci', 'FAILURE', 3));
  await h.prWatch.check();
  await h.waitFor(() => h.fixes().length === 3 && h.events().length > 0);
  assert.match(h.events().join('\n'), /ci failed again after the last fix/);
});

test('Home hears once that a PR is ready, and that it merged, never while a required check is missing', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  assert.equal(h.watch()?.lastCheckStatus, 'pending');
  assert.deepEqual(h.events(), []);

  h.github.checks(check('ci', 'SUCCESS'));
  await h.prWatch.check();
  await h.waitFor(() => h.events().length === 1);
  await h.prWatch.check();
  const { url: pr, number, title, baseRefName: base, headRefOid: head } = h.view;
  await h.service.openDecision(
    {
      id: 'd_merge',
      commitmentId: 'c_1',
      subject: { kind: 'merge', pr, number, title, base, head },
    },
    () => undefined,
  );
  // Another commit went in just before the merge, and nobody read its checks.
  Object.assign(h.view, { state: 'MERGED', headRefOid: 'bbbb2222' });
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.state === 'ended');
  assert.deepEqual(h.events(), [
    'PR #42 is ready to merge: checks passed at aaaa1111 (1/1).',
    'PR #42 was merged.',
  ]);
  const { endedReason, lastHead, lastCheckStatus } = h.watch() ?? {};
  assert.deepEqual([endedReason, lastHead, lastCheckStatus], ['merged', 'bbbb2222', undefined]);
  // Nobody can approve that merge any more.
  assert.deepEqual(h.service.snapshot().decisions, []);
});

test('done and ready reach Home in one turn, whichever comes first', async (t) => {
  for (const first of ['done', 'ready']) {
    const h = await setup(t);
    h.github.checks();
    await h.opened();
    const passed = async () => {
      h.github.checks(check('ci', 'SUCCESS'));
      await h.prWatch.check();
      await h.waitFor(() => h.events().length === 1);
    };
    if (first === 'done') await h.report('Fixed it.');
    else await passed();
    assert.deepEqual(newsForHome(h.service.readRecord()), [], first);
    if (first === 'done') await passed();
    else await h.report('Fixed it.');
    await h.waitFor(() => h.home().length > 0);
    assert.match(h.home()[0], /Fixed it\./);
    assert.match(h.home()[0], /ready to merge/);
  }
});

test('a failure after done goes to the writer, and that done no longer counts', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  await h.report('First try.');
  h.github.checks(check('ci', 'FAILURE'));
  await h.prWatch.check();
  await h.waitFor(() => h.fixes().length === 1 && h.watch()?.fix === undefined);
  h.github.push('bbbb2222', check('ci', 'SUCCESS', 2));
  await h.prWatch.check();
  await h.waitFor(() => h.events().some((text) => text.includes('ready to merge')));
  assert.deepEqual(newsForHome(h.service.readRecord()), []);
  await h.report('Second try.');
  await h.waitFor(() => h.home().length > 0);
  assert.match(h.home()[0], /Second try/);
  assert.doesNotMatch(h.home()[0], /First try/);
});

test('a done that a fix put out of date is not told once its writer is stopped', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  await h.report('First try.');
  h.github.checks(check('ci', 'FAILURE'));
  await h.prWatch.check();
  await h.waitFor(() => h.fixes().length === 1 && h.watch()?.fix === undefined);
  await h.service.cancelChild(WRITER_CHAT);
  assert.deepEqual(newsForHome(h.service.readRecord()), []);
});

test('a merge card goes when the pull request changes under it', async (t) => {
  const h = await setup(t);
  h.github.checks(check('ci', 'SUCCESS'));
  await h.opened();
  const { url: pr, number, title, baseRefName: base, headRefOid: head } = h.view;
  const subject = { kind: 'merge' as const, pr, number, title, base, head };
  await h.service.openDecision({ id: 'd_merge', commitmentId: 'c_1', subject }, now);
  await h.prWatch.check();
  assert.equal(h.service.snapshot().decisions.length, 1);
  h.comments.push({
    id: 'x1',
    body: 'This breaks on empty input.',
    updatedAt: new Date().toISOString(),
    author: { login: 'reviewer', __typename: 'User' },
    authorAssociation: 'OWNER',
  });
  await h.prWatch.check();
  await h.waitFor(() => h.service.snapshot().decisions.length === 0);
  assert.ok(!h.watch()?.told.includes('ready'));
});

test('news that waits for checks reaches Home with the look at a standstill, which still counts', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  await h.report('Fixed it.');
  const bot = h.service.readRecord();
  bot.home.busy = false;
  noteStandstills(bot, Date.now());
  assert.deepEqual(newsForHome(bot), []);
  const later = Date.now() + 4 * 60 * 60_000;
  tellStandstills(bot, later, () => false);
  noteStandstills(bot, later);
  assert.equal(bot.commitments[0].standstill?.told, 1);
  assert.deepEqual(
    newsForHome(bot).map(({ key }) => key?.split(':')[0]),
    ['done', 'standstill'],
  );
});

test('Home looks at a pull request that has not moved for hours, and again after a longer wait', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  // The writer is done, and Home is idle and has heard of the pull request.
  const bot = { ...h.service.readRecord(), inbox: [], intents: [] };
  bot.home.busy = false;
  const [pr] = bot.watches;
  assert.ok(pr?.kind === 'pr');
  const HOUR = 60 * 60_000;
  let now = 1;
  const toldAfter = (hours: number) => {
    const before = bot.inbox.length;
    now += hours * HOUR;
    tellStandstills(bot, now, () => false);
    noteStandstills(bot, now);
    return bot.inbox.length - before;
  };
  noteStandstills(bot, now);
  assert.equal(toldAfter(2), 0);
  assert.equal(toldAfter(2), 1);
  bot.inbox = [];
  assert.equal(toldAfter(5), 0);
  assert.equal(toldAfter(2), 1);
  bot.inbox = [];
  pr.lastHead = 'bbbb2222';
  assert.equal(toldAfter(0), 0);
  assert.equal(toldAfter(4), 1);
});

test('a busy Home never hears that a PR is ready once that is no longer so', async (t) => {
  const h = await setup(t);
  h.github.checks();
  await h.opened();
  const turn = deferred<void>();
  h.setDeliverSettle(() => turn.promise);
  await h.runtime.send('What is next?');
  await h.waitFor(() => h.host.delivered.some(({ prompt }) => prompt.includes('What is next?')));
  h.github.checks(check('ci', 'SUCCESS'));
  await h.prWatch.check();
  await h.waitFor(() => h.events().length === 1);
  h.github.push('bbbb2222');
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.lastHead === 'bbbb2222');
  h.view.state = 'MERGED';
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.state === 'ended');
  h.setDeliverSettle(undefined);
  turn.resolve();
  await h.waitFor(() => h.host.delivered.some(({ prompt }) => prompt.includes('was merged')));
  assert.ok(!h.host.delivered.some(({ prompt }) => prompt.includes('ready to merge')));
});

test('a paused Bot holds a fix until the user resumes it', async (t) => {
  const h = await setup(t);
  await h.service.setPaused(true);
  h.github.checks(check('ci', 'FAILURE'));
  await h.opened();
  await h.prWatch.check();
  assert.equal(h.fixes().length, 0);
  await h.service.setPaused(false);
  await h.waitFor(() => h.fixes().length === 1);
});

test('news during a fix waits for its turn to end', async (t) => {
  const h = await setup(t);
  const turn = deferred<void>();
  h.setDeliverSettle(() => turn.promise);
  h.github.checks(check('ci', 'FAILURE'));
  await h.opened();
  await h.waitFor(() => h.fixes().length === 1);
  h.github.push('bbbb2222', check('ci', 'FAILURE', 2));
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.lastHead === 'bbbb2222');
  assert.equal(h.fixes().length, 1);
  h.setDeliverSettle(undefined);
  turn.resolve();
  await h.waitFor(() => h.fixes().length === 2);
});

test('Home hears of a fix whose turn fails before its receipt is saved', async (t) => {
  const h = await setup(t);
  h.host.host.isWorking = () => false;
  const { deliver } = h.host.host;
  h.host.host.deliver = async (chat, ...handover) => {
    const receipt = await deliver(chat, ...handover);
    if (chat === WRITER_CHAT) h.runtime.chatTurnEnded(chat, '', 'The model is overloaded.');
    return receipt;
  };
  h.github.checks(check('ci', 'FAILURE'));
  await h.opened();
  await h.waitFor(() =>
    h.host.delivered.some(({ prompt }) => prompt.includes('The model is overloaded.')),
  );
});

test('a push while the fix is on its way keeps the old head from the writer', async (t) => {
  const h = await setup(t);
  await h.opened();
  h.github.checks(check('ci', 'FAILURE'));
  h.setOnLimitsRead(() => {
    h.setOnLimitsRead(undefined);
    h.github.push('bbbb2222', check('ci', 'SUCCESS'));
  });
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.lastHead === 'bbbb2222');
  assert.equal(h.fixes().length, 0);
});

for (const [found, resent, heard] of [
  ['delivered', 0, /its turn may have ended early/],
  ['unknown', 0, /It is not certain/],
  ['not-delivered', 1, undefined],
] as const) {
  test(`after a restart, a fix that was ${found} is ${resent ? 'sent again' : 'not sent again'}`, async (t) => {
    const h = await setup(t);
    // The run ends between the handover and its receipt.
    const receipt = deferred<never>();
    const { deliver } = h.host.host;
    h.host.host.deliver = (id, ...rest) =>
      id === WRITER_CHAT ? receipt.promise : deliver(id, ...rest);
    h.github.checks(check('ci', 'FAILURE'));
    await h.opened();
    await h.waitFor(() => h.watch()?.fix !== undefined);
    const next = await h.restart(found);
    await next.waitFor(() =>
      heard ? next.home().some((text) => heard.test(text)) : next.fixes().length > 0,
    );
    await h.prWatch.check();
    assert.equal(next.fixes().length, resent);
  });
}

test('watch_set binds only the PR of its own writer, which nothing else fixes', async (t) => {
  const h = await setup(t);
  await h.saveSecondJob();
  await h.reserveChild(READER_CHAT, 'investigate', BRANCH, 'c_2');
  const watches = new BotWatches(h.service, h.host.host, h.prWatch, now, { run: h.ghRun });
  const set = (more: object = {}) =>
    watches.setWatch(
      { commitmentId: 'c_1', kind: 'pr', pr: h.prUrl, chat: WRITER_CHAT, reason: 'CI', ...more },
      'turn',
      now,
    );
  await assert.rejects(set({ commitmentId: 'c_2', chat: READER_CHAT }), /read-only child/);
  await assert.rejects(set({ pr: 'https://github.com/other/repo/pull/42' }), /another repository/);
  h.view.isCrossRepository = true;
  await assert.rejects(set(), /comes from a fork/);
  h.view.isCrossRepository = false;
  h.view.headRefName = 'other-branch';
  await assert.rejects(set(), /is on other-branch/);
  h.view.headRefName = BRANCH;
  await h.prWatch.set({ appSessionId: 'chat', mode: 'fix', prUrl: h.prUrl });
  await assert.rejects(set(), /Another chat has Auto-fix on/);
  await h.prWatch.set({ appSessionId: 'chat', mode: 'off', prUrl: h.prUrl });

  const { watchId } = await set();
  await assert.rejects(
    h.prWatch.set({ appSessionId: 'chat', mode: 'fix', prUrl: h.prUrl }),
    /Bot already fixes/,
  );
  assert.equal((await set({ reason: 'again' })).watchId, watchId);
  await h.served.handlers.watch_cancel?.({ watchId });
  await h.prWatch.set({ appSessionId: 'chat', mode: 'fix', prUrl: h.prUrl });
});

test('a pull request the writer opened in its shell is found, unless its watch was taken away', async (t) => {
  const h = await setup(t);
  const OTHER = 'https://github.com/o/r/pull/9';
  const run = (args: string[]) => {
    if (args[1] === 'list') {
      const fork = { url: OTHER, state: 'OPEN', isCrossRepository: true };
      const own = { url: h.prUrl, state: 'OPEN', isCrossRepository: false };
      return Promise.resolve(JSON.stringify([fork, own]));
    }
    return args.includes('--jq') ? Promise.resolve(`${OTHER}\n`) : h.ghRun(args);
  };
  const watches = new BotWatches(h.service, h.host.host, h.prWatch, now, { run });
  const child = activeChild(h.service.readRecord(), WRITER_CHAT);
  assert.ok(child);
  await watches.findPr(child);
  assert.equal(h.watch()?.pr, h.prUrl);
  await assert.rejects(
    watches.replyOnPr(child, { threadId: 'T_9', body: 'Done' }, now),
    /not a review thread of your pull request/,
  );

  await watches.cancelWatch({ watchId: h.watch()?.watchId ?? '' }, now);
  await watches.findPr(child);
  assert.equal(h.watch()?.state, 'cancelled');
});

test('a pull request its writer merged before it reported is found once, though not on a branch it continues', async (t) => {
  const h = await setup(t);
  h.view.state = 'MERGED';
  const merged = { url: h.prUrl, state: 'MERGED', isCrossRepository: false };
  const run = (args: string[]) =>
    args[1] === 'list' ? Promise.resolve(JSON.stringify([merged])) : h.ghRun(args);
  const watches = new BotWatches(h.service, h.host.host, h.prWatch, now, { run });
  const child = activeChild(h.service.readRecord(), WRITER_CHAT);
  assert.ok(child);
  await watches.findPr({ ...child, continues: BRANCH });
  assert.equal(h.watch(), undefined);

  await watches.findPr(child);
  await h.waitFor(() => h.watch()?.state === 'ended');
  await watches.findPr(child);
  assert.deepEqual(
    h.service.readRecord().watches.map((watch) => watch.kind === 'pr' && watch.endedReason),
    ['merged'],
  );
  assert.deepEqual(h.events(), ['PR #42 was merged.']);
});

test('a watch ends when its PR no longer belongs to the writer, and Home hears why', async (t) => {
  const h = await setup(t);
  await h.opened();
  const { revision, ...delegation } = h.service.readRecord().delegation;
  await h.service.updateDelegation(revision, { ...delegation, workspaces: [] });
  await h.prWatch.check();
  await h.waitFor(() => h.watch()?.state === 'ended');
  assert.equal(h.watch()?.endedReason, 'binding-invalid');
  assert.match(h.events().join('\n'), /no longer matches/);
  assert.ok(activeChild(h.service.readRecord(), WRITER_CHAT));
});

test('pr_status reads only granted repositories, and only passed checks are green', async (t) => {
  const h = await setup(t);
  const read = async (pr = h.prUrl) =>
    (await h.served.handlers.pr_status?.({ pr })) as { checks: { status: string; green: boolean } };
  await assert.rejects(read('https://github.com/ungranted/other/pull/9'), /has not granted/);
  h.github.checks();
  assert.equal((await read()).checks.green, false);
  h.github.checks(check('ci', 'SUCCESS'));
  assert.equal((await read()).checks.green, true);

  h.setOnViewPr(async () => {
    h.setOnViewPr(undefined);
    const { revision, ...delegation } = h.service.readRecord().delegation;
    await h.service.updateDelegation(revision, { ...delegation, workspaces: [] });
  });
  await assert.rejects(read(), /has not granted/);
});

test('a time watch wakes Home once, and one past the longest timer waits', async (t) => {
  const h = await setup(t);
  const base = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: base });
  const set = (watchId: string, at: number) =>
    h.service.setTimeWatch({
      watchId,
      kind: 'time',
      commitmentId: 'c_1',
      at,
      reason: 'check deploy status',
      state: 'active',
      createdAt: base,
    });
  const month = base + 30 * 24 * 60 * 60 * 1000;
  await set('w_month', month);
  t.mock.timers.tick(10);
  await set('w_soon', base + 5_000);
  t.mock.timers.tick(4_980);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.length, 0);
  t.mock.timers.tick(10);
  await h.waitFor(
    () => h.host.delivered.length === 1 && nextBotDeadline(h.service.readRecord()) === month,
  );
  assert.match(h.host.delivered[0].prompt, /check deploy status/);
});
