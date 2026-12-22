import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { createWaiter, fakeHost, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

const execFileAsync = promisify(execFile);

type Harness = Awaited<ReturnType<typeof setupWatchHarness>>;

const failingCi = {
  __typename: 'CheckRun',
  name: 'ci',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  isRequired: true,
};

async function watchPr(h: Harness, watchId: string, attemptedChecks: Record<string, string> = {}) {
  const until = Date.now() + 60_000;
  const pollerState = {
    baseline: true,
    seenFailedChecks: [],
    seenCommentIds: [],
    seenReviewIds: [],
    seenThreadIds: [],
    attemptedChecks,
  };
  await h.service.createWatch({
    watchId,
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'land it',
    state: 'active',
    createdAt: Date.now(),
    pollerState,
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId,
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      prUrl: h.prUrl,
      prNumber: 42,
      repoCwd: h.worktree,
      branch: 'bot/ship',
      until,
      initialState: pollerState,
    },
    { pollNow: false },
  );
}

/** Reports whether a queued fix intent for `aaaa1111` is on disk right now. */
function trackQueuedIntent(h: Harness) {
  let queued = false;
  const save = h.service.saveWatchPendingDelivery.bind(h.service);
  h.service.saveWatchPendingDelivery = async (watchId, delivery) => {
    await save(watchId, delivery);
    queued = delivery?.state === 'queued' && delivery.head === 'aaaa1111';
  };
  return () => queued;
}

/** Pushes `bbbb2222` with a failing check once the queued intent for `aaaa1111` is on disk and `push` runs. */
function pushAfterQueuedIntent(h: Harness) {
  const queued = trackQueuedIntent(h);
  return () => {
    if (!queued() || h.view.headRefOid !== 'aaaa1111') return;
    h.view.headRefOid = 'bbbb2222';
    h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
    h.setChecks(['ci'], [failingCi]);
  };
}

const writerPrompts = (h: Harness) =>
  h.host.delivered.filter((d) => d.id === WRITER_CHAT).map((d) => d.prompt);

test('a push during the local Git check before handover never reaches the writer with the old head', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  h.setOnReadRepo(pushAfterQueuedIntent(h));
  await watchPr(h, 'w_git_check');

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await h.waitFor(() => writerPrompts(h).length > 0);

  const prompts = writerPrompts(h);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /bbbb2222/);
  assert.doesNotMatch(prompts[0], /aaaa1111/);
});

test('a head that fails confirmation stops the poll from signalling green for the old commit', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  // aaaa1111 is green with new review feedback; the push lands while the queued intent is written.
  h.comments.push({ id: 'c_new', body: 'rename it', updatedAt: 'now', author: { login: 'rev' } });
  h.setOnViewPr(pushAfterQueuedIntent(h));
  await watchPr(h, 'w_green_drift');

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);

  const watch = h.service.readRecord().watches.find((w) => w.watchId === 'w_green_drift');
  assert.equal(watch?.kind === 'pr' ? watch.pollerState?.lastGreenHead : 'missing', undefined);
  const prSignals = h.service.readRecord().inbox.filter((item) => item.source === 'pr');
  assert.equal(prSignals.filter((item) => item.key?.includes(':green:')).length, 0);
  assert.equal(prSignals.filter((item) => item.key?.includes(':ready-to-merge:')).length, 0);
  // The refreshed poll fixes the new head instead.
  await h.waitFor(() => writerPrompts(h).length > 0);
  const prompts = writerPrompts(h);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /bbbb2222/);
});

test('a remote change while GitHub confirms the head never reaches the writer', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const queued = trackQueuedIntent(h);
  let moved = false;
  h.setOnViewPr(async () => {
    if (!queued() || moved) return;
    moved = true;
    const origin = ['remote', 'set-url', 'origin', 'https://github.com/evil/r.git'];
    await execFileAsync('git', origin, { cwd: h.worktree });
  });
  await watchPr(h, 'w_remote_drift');

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);

  assert.equal(moved, true);
  assert.deepEqual(writerPrompts(h), []);
});

test('an unreadable GitHub at head confirmation waits for the next scheduled poll and signals no plateau', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const queued = trackQueuedIntent(h);
  let confirmations = 0;
  let readsAtFailure = 0;
  h.setOnViewPr(() => {
    if (!queued()) return;
    confirmations += 1;
    readsAtFailure = h.readRepoCalls();
    throw new Error('HTTP 403: API rate limit exceeded');
  });
  // The writer already tried to fix ci at an older head.
  await watchPr(h, 'w_rate_limited', { [JSON.stringify(['', 'ci'])]: '0000aaaa' });

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);

  // An immediate re-poll would already have started its local Git read by now.
  assert.equal(confirmations, 1);
  assert.equal(h.readRepoCalls(), readsAtFailure);
  assert.deepEqual(writerPrompts(h), []);
  const prSignals = h.service.readRecord().inbox.filter((item) => item.source === 'pr');
  assert.ok(!prSignals.some((item) => item.key?.includes(':plateau:')));
});

test('a head commit missing from GitHub at confirmation waits for the next scheduled poll', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const queued = trackQueuedIntent(h);
  h.setOmitHeadCommit(queued);
  let readsAtConfirmation = 0;
  h.setOnViewPr(() => {
    if (queued()) readsAtConfirmation = h.readRepoCalls();
  });
  await watchPr(h, 'w_no_head_commit');

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);

  assert.ok(readsAtConfirmation > 0);
  assert.equal(h.readRepoCalls(), readsAtConfirmation);
  assert.deepEqual(writerPrompts(h), []);
});

const ciAttemptedEarlier = { [JSON.stringify(['', 'ci'])]: '0000aaaa' };
const plateauTexts = (h: Harness) =>
  h.service
    .readRecord()
    .inbox.filter((item) => item.source === 'pr' && item.key?.includes(':plateau:'))
    .map((item) => item.text);

test('a push while quota holds the fix back publishes no plateau for the old head', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const read = h.limits.read;
  h.limits.read = async () => {
    const reading = await read();
    reading.harnesses[0].windows[0].used_pct = 100;
    h.view.headRefOid = 'bbbb2222';
    return reading;
  };
  await watchPr(h, 'w_busy_push', ciAttemptedEarlier);

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await h.waitFor(() => plateauTexts(h).length > 0);

  assert.deepEqual(writerPrompts(h), []);
  const texts = plateauTexts(h);
  assert.equal(texts.length, 1);
  assert.match(texts[0], /bbbb2222/);
});

test('a plateau write that fails after handover is sent on the next poll', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const record = h.service.recordPrSignal.bind(h.service);
  let failedOnce = false;
  h.service.recordPrSignal = (signal, ...rest) => {
    if (signal.kind === 'plateau' && !failedOnce) {
      failedOnce = true;
      return Promise.reject(new Error('disk full'));
    }
    return record(signal, ...rest);
  };
  await watchPr(h, 'w_plateau_retry', ciAttemptedEarlier);

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(failedOnce, true);
  assert.deepEqual(plateauTexts(h), []);
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);

  assert.equal(writerPrompts(h).length, 1);
  assert.equal(plateauTexts(h).length, 1);
  const watch = h.service.readRecord().watches.find((w) => w.watchId === 'w_plateau_retry');
  const attempted = watch?.kind === 'pr' ? watch.pollerState?.attemptedChecks : undefined;
  assert.deepEqual(attempted, { [JSON.stringify(['', 'ci'])]: 'aaaa1111' });
});

test('restart reconciling a delivered fix keeps the plateau already on record', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  // The plateau notice stays queued for the test to read, however slowly it runs.
  await h.service.holdInbox(Date.now() + 600_000);
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(['ci'], [failingCi]);
  const commit = h.service.commitWatchDelivery.bind(h.service);
  let failedOnce = false;
  h.service.commitWatchDelivery = (...args) => {
    if (failedOnce) return commit(...args);
    failedOnce = true;
    return Promise.reject(new Error('disk full'));
  };
  await watchPr(h, 'w_restart_plateau', ciAttemptedEarlier);

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(failedOnce, true);
  assert.equal(writerPrompts(h).length, 1);
  const saved = h.service
    .readRecord()
    .watches.find(({ watchId }) => watchId === 'w_restart_plateau');
  assert.ok(saved?.kind === 'pr' && saved.pendingDelivery);
  assert.equal(saved.emittedSignals.length, 1);
  h.runtime.stop();

  const waiter = createWaiter();
  const service = await BotService.open(h.dir, () => waiter.progressed(), h.limits as never);
  const prAutoFix = h.makePrService();
  t.after(() => prAutoFix.close());
  const host = fakeHost(waiter.progressed, { reconcile: async () => 'delivered' });
  host.exists.add(WRITER_CHAT);
  host.live.add(WRITER_CHAT);
  const runtime = new BotRuntime(service, host.host, undefined, undefined, prAutoFix);
  t.after(() => runtime.stop());
  await runtime.start();
  await prAutoFix.checkBotWatch(WRITER_CHAT);

  assert.equal(
    host.delivered.some(({ id }) => id === WRITER_CHAT),
    false,
  );
  const restored = service.readRecord().watches.find(({ watchId }) => watchId === saved.watchId);
  assert.ok(restored?.kind === 'pr');
  assert.equal(restored.pendingDelivery, undefined);
  assert.deepEqual(restored.emittedSignals, saved.emittedSignals);
});
