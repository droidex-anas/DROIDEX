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
