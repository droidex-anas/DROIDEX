import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred } from '../testing/deferred.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { createWaiter, fakeHost, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

test('resumed PR fixes route through the fenced poller (no overlap during poll/turn, drop stale head, respect pause during admission)', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');

  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        isRequired: true,
      },
    ],
  );

  // 1. Head change while paused: failure at aaaa1111 is held while paused, then head moves to bbbb2222 (green) -> resume sends ZERO stale fix.
  const c0 = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(c0.revision, { ...c0, status: 'paused' });
  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_f4',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'fix CI',
    state: 'active',
    createdAt: Date.now(),
    pollerState: {
      baseline: true,
      seenFailedChecks: [],
      seenCommentIds: [],
      seenReviewIds: [],
      seenThreadIds: [],
      attemptedChecks: {},
    },
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId: 'w_f4',
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      prUrl: h.prUrl,
      prNumber: 42,
      repoCwd: h.worktree,
      branch: 'bot/ship',
      until,
      initialState: {
        baseline: true,
        seenFailedChecks: [],
        seenCommentIds: [],
        seenReviewIds: [],
        seenThreadIds: [],
        attemptedChecks: {},
      },
    },
    { pollNow: false },
  );

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);
  const pausedWatch = h.service.readRecord().watches[0];
  assert.equal(pausedWatch.kind === 'pr' && pausedWatch.pendingDelivery?.state, 'paused');
  assert.equal(pausedWatch.kind === 'pr' && pausedWatch.pendingDelivery?.head, 'aaaa1111');

  // While paused, PR head advances to bbbb2222 and CI turns green.
  h.view.headRefOid = 'bbbb2222';
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: true,
      },
    ],
  );
  const cPaused = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(cPaused.revision, { ...cPaused, status: 'running' });
  await h.waitFor(() => {
    const w = h.service.readRecord().watches[0];
    return w.kind === 'pr' && w.pendingDelivery === undefined;
  });
  // Drain the resumed bbbb2222 poll completely before switching the PR head to cccc3333.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);

  // 2. Pause during admission: pause commitment while admit() is awaiting -> zero handover while paused; pendingDelivery saved as paused.
  h.view.headRefOid = 'cccc3333';
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        isRequired: true,
      },
    ],
  );
  const inAdmit = deferred<void>();
  const releaseAdmit = deferred<void>();
  let viewedNewHead = false;
  h.setOnViewPr(() => {
    viewedNewHead = true;
  });
  h.setOnLimitsRead(async () => {
    if (!viewedNewHead) return;
    inAdmit.resolve(undefined);
    await releaseAdmit.promise;
  });
  const pollDuringAdmit = h.prAutoFix.requestBotPoll(WRITER_CHAT);
  await inAdmit.promise;
  const cBeforePause = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(cBeforePause.revision, { ...cBeforePause, status: 'paused' });
  h.setOnViewPr(undefined);
  h.setOnLimitsRead(undefined);
  releaseAdmit.resolve(undefined);
  await pollDuringAdmit;
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);
  const afterAdmitPause = h.service.readRecord().watches[0];
  assert.equal(afterAdmitPause.kind === 'pr' && afterAdmitPause.pendingDelivery?.state, 'paused');

  // 3. Resume during an active poll: start a poll while still paused, unpause mid-poll -> queues one follow-up fenced poll, delivers once with no overlapping dispatch.
  const inPoll = deferred<void>();
  const releasePoll = deferred<void>();
  let pollCount = 0;
  h.setOnViewPr(async () => {
    pollCount += 1;
    if (pollCount === 1) {
      inPoll.resolve(undefined);
      await releasePoll.promise;
    }
  });
  const turn1Settle = deferred<void>();
  h.setDeliverSettle(() => turn1Settle.promise);
  const midPoll = h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await inPoll.promise;
  const cPaused2 = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(cPaused2.revision, { ...cPaused2, status: 'running' });
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);
  h.setOnViewPr(undefined);
  releasePoll.resolve(undefined);
  await midPoll;
  await h.waitFor(() => h.host.delivered.filter((d) => d.id === WRITER_CHAT).length === 1);

  // 4. Poll/resume while turn #1 is still active: activeWakes blocks overlap until turn #1 settles.
  h.comments.push({
    id: 'c_during_turn',
    body: 'fix typo',
    updatedAt: 'now',
    author: { login: 'rev' },
  });
  await h.prAutoFix.requestBotPoll(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);

  h.setDeliverSettle(undefined);
  turn1Settle.resolve(undefined);
  await h.waitFor(() => h.host.delivered.filter((d) => d.id === WRITER_CHAT).length === 2);
  h.runtime.stop();
});

test('crash recovery reconciles queued PR fix deliveryId (no replay on delivered, retry on not-delivered) and preserves offline comments across restarts', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        isRequired: true,
      },
    ],
  );
  const failKey = JSON.stringify(['aaaa1111', undefined, 'ci', 'FAILURE']);
  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_crash',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'fix CI',
    state: 'active',
    createdAt: Date.now(),
    pollerState: {
      baseline: true,
      seenFailedChecks: [],
      seenCommentIds: [],
      seenReviewIds: [],
      seenThreadIds: [],
      attemptedChecks: {},
    },
    pendingDelivery: {
      deliveryId: 'del-delivered',
      state: 'queued',
      head: 'aaaa1111',
      summary: 'Failed: ci',
      prompt: 'Fix ci',
      sourceRevision: 'rev1',
      failedCheckKeys: [JSON.stringify(['', 'ci'])],
      consumed: {
        baseline: true,
        seenFailedChecks: [failKey],
        seenCommentIds: [],
        seenReviewIds: [],
        seenThreadIds: [],
        attemptedChecks: { [JSON.stringify(['', 'ci'])]: 'aaaa1111' },
      },
      queuedAt: Date.now(),
    },
    emittedSignals: [],
  });
  h.runtime.stop();

  // Case A: Transcript HAS 'del-delivered' AND an offline comment arrived while down -> delivers ONLY offline comment, zero replay of 'ci' failure.
  h.comments.push({
    id: 'c_offline',
    body: 'offline review',
    updatedAt: 'now',
    author: { login: 'rev' },
  });
  const w2 = createWaiter();
  const svc2 = await BotService.open(h.dir, () => w2.progressed(), h.limits as never);
  const prSvc2 = h.makePrService();
  t.after(() => prSvc2.close());
  const f2 = fakeHost(w2.progressed, {
    reconcile: async (_id, deliveryId) =>
      deliveryId === 'del-delivered' ? 'delivered' : 'not-delivered',
  });
  f2.exists.add(WRITER_CHAT);
  f2.live.add(WRITER_CHAT);
  const rt2 = new BotRuntime(svc2, f2.host, undefined, undefined, prSvc2);
  t.after(() => rt2.stop());
  await rt2.start();

  await w2.waitFor(() => f2.delivered.filter((d) => d.id === WRITER_CHAT).length === 1);
  const writerDelivered2 = f2.delivered.filter((d) => d.id === WRITER_CHAT);
  assert.equal(writerDelivered2.length, 1);
  assert.match(writerDelivered2[0].prompt, /offline review/);
  assert.doesNotMatch(writerDelivered2[0].prompt, /"failures":\[\{/);
  rt2.stop();

  // Case B: Crash BEFORE handover -> reconcile returns 'not-delivered' -> next poll delivers the new failure once.
  h.view.headRefOid = 'dddd4444';
  const newFailKey = JSON.stringify(['dddd4444', undefined, 'ci', 'FAILURE']);
  await svc2.saveWatchPendingDelivery('w_crash', {
    deliveryId: 'del-missing',
    state: 'queued',
    head: 'dddd4444',
    summary: 'Failed: ci',
    prompt: 'Fix ci at dddd4444',
    sourceRevision: 'rev2',
    failedCheckKeys: [JSON.stringify(['', 'ci'])],
    consumed: {
      baseline: true,
      seenFailedChecks: [failKey, newFailKey],
      seenCommentIds: ['c_offline'],
      seenReviewIds: [],
      seenThreadIds: [],
      attemptedChecks: { [JSON.stringify(['', 'ci'])]: 'dddd4444' },
    },
    queuedAt: Date.now(),
  });

  const w3 = createWaiter();
  const svc3 = await BotService.open(h.dir, () => w3.progressed(), h.limits as never);
  const prSvc3 = h.makePrService();
  t.after(() => prSvc3.close());
  const f3 = fakeHost(w3.progressed, {
    reconcile: async () => 'not-delivered',
  });
  f3.exists.add(WRITER_CHAT);
  f3.live.add(WRITER_CHAT);
  const rt3 = new BotRuntime(svc3, f3.host, undefined, undefined, prSvc3);
  t.after(() => rt3.stop());
  await rt3.start();

  await w3.waitFor(() => f3.delivered.filter((d) => d.id === WRITER_CHAT).length === 1);
  const writerDelivered3 = f3.delivered.filter((d) => d.id === WRITER_CHAT);
  assert.equal(writerDelivered3.length, 1);
  assert.match(writerDelivered3[0].prompt, /dddd4444/);
  rt3.stop();
});

test('receipt write failure after child handover does not replay fix, and head drift during admission cancels stale handover', async (t) => {
  // Part A (Finding 3): commitWatchDelivery throws after host.deliver returns accepted -> no replay, reconciles on next poll.
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.host.exists.add(WRITER_CHAT);
  h.host.live.add(WRITER_CHAT);
  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        isRequired: true,
      },
    ],
  );
  const deliveredIds = new Set<string>();
  const origDeliver = h.host.host.deliver;
  h.host.host.deliver = (id, prompt, isCurrent, deliveryId) => {
    deliveredIds.add(deliveryId);
    return origDeliver(id, prompt, isCurrent, deliveryId);
  };
  h.host.host.reconcile = async (_id, deliveryId) =>
    deliveredIds.has(deliveryId) ? 'delivered' : 'not-delivered';

  const origCommit = h.service.commitWatchDelivery.bind(h.service);
  let failCommitOnce = true;
  h.service.commitWatchDelivery = async (...args) => {
    if (failCommitOnce) {
      failCommitOnce = false;
      throw new Error('transient receipt write failure');
    }
    return origCommit(...args);
  };

  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_receipt_fail',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'fix CI',
    state: 'active',
    createdAt: Date.now(),
    pollerState: {
      baseline: true,
      seenFailedChecks: [],
      seenCommentIds: [],
      seenReviewIds: [],
      seenThreadIds: [],
      attemptedChecks: {},
    },
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId: 'w_receipt_fail',
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      prUrl: h.prUrl,
      prNumber: 42,
      repoCwd: h.worktree,
      branch: 'bot/ship',
      until,
    },
    { pollNow: false },
  );

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);
  // Receipt write failed -> pendingDelivery stays queued on disk, no fix-failed signal emitted.
  const watchBeforeReconcile = h.service
    .readRecord()
    .watches.find((w) => w.watchId === 'w_receipt_fail');
  assert.equal(
    watchBeforeReconcile?.kind === 'pr' ? watchBeforeReconcile.pendingDelivery?.state : undefined,
    'queued',
  );
  assert.equal(
    h.service.readRecord().inbox.filter((item) => item.key?.includes(':fix-failed:')).length,
    0,
  );

  // Next poll before any restart must NOT replay the fix, and reconciles the queued receipt cleanly.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);
  const watchAfterReconcile = h.service
    .readRecord()
    .watches.find((w) => w.watchId === 'w_receipt_fail');
  assert.equal(
    watchAfterReconcile?.kind === 'pr' ? watchAfterReconcile.pendingDelivery : 'missing',
    undefined,
  );
  assert.equal(
    watchAfterReconcile?.kind === 'pr'
      ? watchAfterReconcile.pollerState?.seenFailedChecks.length
      : 0,
    1,
  );

  // Part B (Finding 4b): PR head moves while service.admit() is waiting -> stale head is NOT delivered.
  h.view.headRefOid = 'eeee5555';
  let admitEntered!: () => void;
  let releaseAdmit!: () => void;
  const admitGate = new Promise<void>((resolve) => {
    admitEntered = resolve;
  });
  const origAdmit = h.service.admit.bind(h.service);
  let holdAdmitOnce = true;
  h.service.admit = async (login) => {
    if (holdAdmitOnce) {
      holdAdmitOnce = false;
      admitEntered();
      await new Promise<void>((resolve) => {
        releaseAdmit = resolve;
      });
    }
    return origAdmit(login);
  };

  const pollPromise = h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await admitGate;
  // Advance PR head on GitHub while deliverFix is awaiting service.admit().
  h.view.headRefOid = 'ffff6666';
  releaseAdmit();
  await pollPromise;

  // Superseded head eeee5555 must NEVER reach host.deliver.
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);

  // Next poll delivers cleanly for the new head ffff6666.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  const writerDeliveries = h.host.delivered.filter((d) => d.id === WRITER_CHAT);
  assert.equal(writerDeliveries.length, 2);
  assert.match(writerDeliveries[1].prompt, /ffff6666/);

  // Part C: the head advances while the queued intent is being written -> no stale handover,
  // and the refused intent settles as undelivered so the new head is fixed on the next poll.
  h.view.headRefOid = 'gggg7777';
  const origSave = h.service.saveWatchPendingDelivery.bind(h.service);
  h.service.saveWatchPendingDelivery = async (watchId, delivery) => {
    if (delivery?.state === 'queued' && delivery.head === 'gggg7777')
      h.view.headRefOid = 'hhhh8888';
    return origSave(watchId, delivery);
  };
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 2);
  const settled = h.service.readRecord().watches.find((w) => w.watchId === 'w_receipt_fail');
  assert.equal(settled?.kind === 'pr' ? settled.pendingDelivery : 'missing', undefined);

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  const afterDrift = h.host.delivered.filter((d) => d.id === WRITER_CHAT);
  assert.equal(afterDrift.length, 3);
  assert.match(afterDrift[2].prompt, /hhhh8888/);
});

test('a ready-to-merge signal keeps an unreconciled queued fix delivery so restart reconciles it instead of replaying', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const review = { id: 'c_review', body: 'rename it', updatedAt: 'now', author: { login: 'rev' } };
  h.comments.push(review);
  const pollerState = {
    baseline: true,
    seenFailedChecks: [],
    seenCommentIds: [],
    seenReviewIds: [],
    seenThreadIds: [],
    attemptedChecks: {},
  };
  await h.service.createWatch({
    watchId: 'w_ready',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until: Date.now() + 60_000,
    reason: 'land it',
    state: 'active',
    createdAt: Date.now(),
    pollerState,
    // The child took the review prompt, answered unknown, and the receipt write failed.
    pendingDelivery: {
      deliveryId: 'del-review',
      state: 'queued',
      head: 'aaaa1111',
      summary: 'Review: rename it',
      prompt: 'Address rename it',
      sourceRevision: 'rev-review',
      failedCheckKeys: [],
      consumed: { ...pollerState, seenCommentIds: [review.id] },
      queuedAt: Date.now(),
    },
    emittedSignals: [],
  });
  await h.service.recordPrSignal(
    {
      watchId: 'w_ready',
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      pr: h.prUrl,
      head: 'aaaa1111',
      kind: 'ready-to-merge',
      checks: {
        status: 'passed',
        head: 'aaaa1111',
        passed: 1,
        failed: 0,
        pending: 0,
        total: 1,
        failing: [],
        missing: [],
        checks: [],
      },
      unresolved: 0,
      sourceRevision: 'rev-ready',
      summary: 'PR #42 is ready to merge',
    },
    Date.now(),
    Date.now(),
  );
  const kept = h.service.readRecord().watches.find((w) => w.watchId === 'w_ready');
  assert.equal(kept?.kind === 'pr' ? kept.pendingDelivery?.deliveryId : undefined, 'del-review');
  h.runtime.stop();

  const w2 = createWaiter();
  const svc2 = await BotService.open(h.dir, () => w2.progressed(), h.limits as never);
  const prSvc2 = h.makePrService();
  t.after(() => prSvc2.close());
  const f2 = fakeHost(w2.progressed, {
    reconcile: async (_id, deliveryId) =>
      deliveryId === 'del-review' ? 'delivered' : 'not-delivered',
  });
  f2.exists.add(WRITER_CHAT);
  f2.live.add(WRITER_CHAT);
  const rt2 = new BotRuntime(svc2, f2.host, undefined, undefined, prSvc2);
  t.after(() => rt2.stop());
  await rt2.start();
  await prSvc2.checkBotWatch(WRITER_CHAT);

  assert.equal(f2.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);
  const reconciled = svc2.readRecord().watches.find((w) => w.watchId === 'w_ready');
  assert.deepEqual(reconciled?.kind === 'pr' ? reconciled.pollerState?.seenCommentIds : [], [
    review.id,
  ]);
  rt2.stop();
});
