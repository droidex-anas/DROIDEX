import assert from 'node:assert/strict';
import test from 'node:test';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

type Harness = Awaited<ReturnType<typeof setupWatchHarness>>;

const failingCi = {
  __typename: 'CheckRun',
  name: 'ci',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  isRequired: true,
};

async function watchPr(h: Harness, watchId: string) {
  const until = Date.now() + 60_000;
  const pollerState = {
    baseline: true,
    seenFailedChecks: [],
    seenCommentIds: [],
    seenReviewIds: [],
    seenThreadIds: [],
    attemptedChecks: {},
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

/** Pushes `bbbb2222` with a failing check once the queued intent for `aaaa1111` is on disk and `push` runs. */
function pushAfterQueuedIntent(h: Harness) {
  let queued = false;
  const save = h.service.saveWatchPendingDelivery.bind(h.service);
  h.service.saveWatchPendingDelivery = async (watchId, delivery) => {
    await save(watchId, delivery);
    if (delivery?.state === 'queued' && delivery.head === 'aaaa1111') queued = true;
  };
  return () => {
    if (!queued || h.view.headRefOid !== 'aaaa1111') return;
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
