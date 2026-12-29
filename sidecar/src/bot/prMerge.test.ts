import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { homeToolHandlers } from './botTools.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import { BotWatches } from './watches.js';
import { setupWatchHarness } from './watchesTestSupport.js';

const noInteractions: BotInteractionPort = {
  pendingApprovals: () => [],
  respondToApproval: () => Promise.resolve(false),
  isQuestionPending: () => false,
  answerQuestion: () => Promise.resolve(false),
  userChat: () => undefined,
  note: () => undefined,
  appQuestion: () => undefined,
  followUser: () => undefined,
};

/** Home's `pr_merge` and the user's card for it, over a GitHub whose `merge` the test decides. */
async function setup(t: TestContext) {
  const h = await setupWatchHarness(t);
  const merges: string[][] = [];
  const github = { merge: () => Promise.resolve(''), method: () => Promise.resolve('SQUASH\n') };
  const run = (args: string[]) => {
    if (args[0] === 'repo') return github.method();
    if (args.includes('url')) return Promise.resolve(h.prUrl);
    if (args.includes('repos/o/r/pulls/42'))
      return Promise.resolve(JSON.stringify([h.view.baseRefName, 'main', 'task']));
    if (args[1] === 'merge') {
      merges.push(args);
      return github.merge();
    }
    if (!args.includes('headRefOid,baseRefName,title,state')) return h.ghRun(args);
    const { headRefOid, baseRefName, title, state } = h.view;
    return Promise.resolve(JSON.stringify([headRefOid, baseRefName, title, state]));
  };
  const watches = new BotWatches(h.service, h.host.host, h.prWatch, () => undefined, { run });
  const decisions = new BotDecisions(
    h.service,
    noInteractions,
    1,
    (subject, requireCurrent) => watches.mergePr(subject, requireCurrent),
    run,
  );
  let turn = 0;
  const prMerge = () => {
    const { pr_merge } = homeToolHandlers({
      service: h.service,
      watches,
      decisions,
      requireCurrent: () => undefined,
      turn: () => ({ deliveryId: `turn-${String(turn)}`, memoryRevision: 0 }),
    });
    return pr_merge({ commitmentId: 'c_1', pr: h.prUrl });
  };
  const ask = async () => ((await prMerge()) as { decisionId: string }).decisionId;
  const settle = (id: string, kind: 'approve' | 'deny') =>
    decisions.settle(id, decision(id).revision, { kind }, `event-${id}`);
  const decision = (id: string) => {
    const found = h.service.peek(({ decisions }) => decisions.find((item) => item.id === id));
    assert.ok(found);
    return found;
  };
  const heard = () => h.service.readRecord().inbox.at(-1)?.text;
  const nextTurn = () => {
    turn += 1;
  };
  return { ...h, merges, github, prMerge, ask, settle, decision, heard, nextTurn };
}

test('a pull request merges only once the user approves it, at the head their card shows', async (t) => {
  const h = await setup(t);
  h.view.mergeable = 'CONFLICTING';
  await assert.rejects(h.ask(), /not ready to merge/);
  h.view.mergeable = 'MERGEABLE';
  const first = await h.ask();
  assert.equal(await h.ask(), first);

  // A push takes the card for the old head from the user, also within one turn.
  h.view.headRefOid = 'bbbb2222';
  const second = await h.ask();
  assert.deepEqual([h.decision(first).state, h.merges], ['expired', []]);

  h.github.merge = () => {
    h.view.state = 'MERGED';
    return Promise.resolve('');
  };
  const settled = await h.settle(second, 'approve');
  assert.deepEqual([settled.state, settled.result], ['approved', 'merged']);
  assert.deepEqual(h.merges, [
    ['pr', 'merge', h.prUrl, '--squash', '--match-head-commit', 'bbbb2222'],
  ]);
  assert.match(h.heard() ?? '', /Merged #42 into main\./);
});

test('a check DROIDEX cannot account for holds the card back only until GitHub calls the pull request clean', async (t) => {
  const h = await setup(t);
  const check = { __typename: 'StatusContext', context: 'ci', isRequired: true };
  h.setChecks(['ci'], [{ ...check, state: 'SOMETHING_NEW' }]);
  h.view.mergeStateStatus = 'UNSTABLE';
  await assert.rejects(h.ask(), /not ready to merge/);
  h.view.mergeStateStatus = 'CLEAN';
  assert.ok(await h.ask());
  // Nobody would decide on one that merges at once.
  h.view.baseRefName = 'integration/bot';
  await assert.rejects(h.prMerge(), /not ready to merge/);
  h.view.baseRefName = 'main';

  h.setChecks(['ci'], [{ ...check, state: 'FAILURE' }]);
  await assert.rejects(h.ask(), /not ready to merge/);
});

test('a merge the user denies never runs, and one that GitHub refuses or keeps waiting never reads as merged', async (t) => {
  const h = await setup(t);
  await h.settle(await h.ask(), 'deny');
  assert.deepEqual(h.merges, []);
  assert.match(h.heard() ?? '', /denied/);

  const outcomes = [
    [() => Promise.reject(new Error('Head branch was modified.')), 'not-merged', /was modified/],
    [() => Promise.resolve(''), 'merge-unconfirmed', /has not merged it yet/],
    [
      () => {
        Object.assign(h.view, { headRefOid: 'cccc3333', state: 'MERGED' });
        return Promise.reject(new Error('Head branch was modified.'));
      },
      'merge-unconfirmed',
      /with another head or base/,
    ],
  ] as const;
  for (const [merge, result, said] of outcomes) {
    h.nextTurn();
    h.github.merge = merge;
    const settled = await h.settle(await h.ask(), 'approve');
    assert.equal(settled.result, result);
    assert.match(h.heard() ?? '', said);
  }
});

test('an approval merges nothing once the pull request or the work behind it changed', async (t) => {
  const h = await setup(t);
  const retargeted = await h.ask();
  h.view.baseRefName = 'release';
  assert.equal((await h.settle(retargeted, 'approve')).result, 'not-merged');
  assert.match(h.heard() ?? '', /changed before it could merge/);

  h.nextTurn();
  h.view.baseRefName = 'main';
  const cancelled = await h.ask();
  h.github.method = async () => {
    const [{ revision } = { revision: 0 }] = h.service.peek(({ commitments }) => commitments);
    await h.service.cancelCommitment('c_1', revision);
    return 'SQUASH\n';
  };
  assert.equal((await h.settle(cancelled, 'approve')).result, 'not-merged');
  assert.deepEqual(h.merges, []);
});

test('a pull request into another branch than a default one merges at once, and only once', async (t) => {
  const h = await setup(t);
  const card = await h.ask();
  h.view.baseRefName = 'integration/bot';
  h.view.mergeable = 'CONFLICTING';
  await assert.rejects(h.prMerge(), /not ready to merge/);
  h.view.mergeable = 'MERGEABLE';
  h.github.merge = () => {
    h.view.state = 'MERGED';
    return Promise.resolve('');
  };
  assert.deepEqual(await h.prMerge(), { result: 'merged' });
  assert.deepEqual(await h.prMerge(), { result: 'merged' });
  assert.deepEqual(h.merges, [
    ['pr', 'merge', h.prUrl, '--squash', '--match-head-commit', 'aaaa1111'],
  ]);
  assert.equal(h.decision(card).state, 'expired');
});

test('the card for a merge goes once the user merged it on GitHub themselves', async (t) => {
  const h = await setup(t);
  const card = await h.ask();
  h.view.state = 'MERGED';
  assert.deepEqual(await h.prMerge(), { result: 'merged' });
  assert.equal(h.decision(card).state, 'expired');
});

test('a merge that a crash cut off is never tried again, and Home is told to look', async (t) => {
  const h = await setup(t);
  const id = await h.ask();
  const { revision } = h.decision(id);
  await h.service.beginDecisionSettlement(
    id,
    revision,
    { by: 'user', eventId: 'event' },
    { kind: 'approve' },
  );
  await h.service.recoverDecisions(2);
  assert.equal(h.decision(id).result, 'merge-unconfirmed');
  assert.deepEqual(h.merges, []);
  assert.match(h.heard() ?? '', /stopped while it was being merged/);
});
