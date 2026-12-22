import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { LibraryService } from '../library/LibraryService.js';
import { BotService } from './BotService.js';
import { BotStore, type BotCommitment, type BotRecord } from './botStore.js';
import { homeToolHandlers } from './botTools.js';
import { childToolHandlers } from './childTools.js';
import { BotWatches } from './watches.js';
import { READER_CHAT, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

const git = promisify(execFile);
const id = 'c_1';
const summary = 'Verified the requested outcome.';
type Criterion = BotCommitment['criteria'][number];
type Fact = NonNullable<Criterion['fact']> & { criterionId: string };
type Result = {
  status: 'verified' | 'unverified';
  revision: number;
  evidence: Fact[];
  blockers: object[];
  missing: { criterionId: string; reason: string }[];
  stale: { criterionId: string; reason: string }[];
  notVerifiable: { criterionId: string; reason: string }[];
};

function criterion(
  id: string,
  evidence: Criterion['evidence'],
  target?: Criterion['target'],
): Criterion {
  return { id, text: id, evidence, state: 'missing', ...(target && { target }) };
}

function item(service: BotService) {
  const found = service.readRecord().commitments.find((item) => item.commitmentId === id);
  assert.ok(found);
  return found;
}

async function setup(t: TestContext) {
  const h = await setupWatchHarness(t);
  const library = new LibraryService(h.dir);
  t.after(() => library.close());
  const requireCurrent = () => undefined;
  const watches = (service: BotService) =>
    new BotWatches(
      service,
      h.host.host,
      h.prAutoFix,
      () => undefined,
      () => false,
    );
  const tools = (service = h.service, guard = requireCurrent) =>
    homeToolHandlers({
      service,
      watches: watches(service),
      library,
      requireCurrent: guard,
      turn: () => ({ deliveryId: 'home-turn', sourceMessageId: 'm1' }),
    });
  const finish = (service = h.service, guard = requireCurrent) => {
    const handler = tools(service, guard).item_finish;
    assert.ok(handler);
    return async (claims: Fact[] = [], revision = item(service).revision) =>
      (await handler({
        id,
        revision,
        summary,
        claims: claims.map(({ criterionId, evidenceId }) => ({ criterionId, evidenceId })),
      })) as Result;
  };
  const setCriteria = async (...criteria: Criterion[]) => {
    const saved = item(h.service);
    await h.service.saveCommitment(saved.revision, { ...saved, criteria });
  };
  const head = async () =>
    (await git('git', ['rev-parse', 'HEAD'], { cwd: h.worktree })).stdout.trim();
  const saveOutput = async (input: Record<string, unknown>) => {
    const child = h.service
      .readRecord()
      .intents.find(({ child }) => child?.appSessionId === READER_CHAT)?.child;
    assert.ok(child);
    const save = childToolHandlers({
      service: h.service,
      library,
      watches: watches(h.service),
      child,
      requireCurrent,
      checkWorkspace: () => Promise.resolve(),
      wake: () => undefined,
    }).artifact_save;
    assert.ok(save);
    return save(input);
  };
  return { ...h, tools, finish, setCriteria, head, saveOutput, library };
}

test('finish accepts only green checks and requested PR state at the owned, clean writer head', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(
    criterion('ci', 'ci'),
    criterion('ready', 'pr', { prState: 'ready-to-merge' }),
  );
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  h.view.headRefOid = await h.head();
  const setWatch = h.tools().watch_set;
  assert.ok(setWatch);
  await setWatch({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Own the fix PR',
  });
  h.setChecks(['ci'], []);
  const missing = await finish();
  assert.equal(missing.status, 'unverified');
  assert.equal(missing.evidence.length, 0);
  assert.deepEqual(
    missing.missing.map((entry) => entry.criterionId),
    ['ci', 'ready'],
  );
  h.setChecks([], []);
  assert.equal((await finish()).evidence.length, 0);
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
  h.view.reviewDecision = 'CHANGES_REQUESTED';
  assert.deepEqual(
    (await finish()).evidence.map(({ criterionId }) => criterionId),
    ['ci'],
  );
  h.view.reviewDecision = 'APPROVED';
  const discovered = await finish();
  assert.equal(discovered.evidence.length, 2);
  assert.ok(discovered.evidence.every(({ boundTo }) => boundTo === h.view.headRefOid));

  await writeFile(join(h.worktree, 'README.md'), 'dirty but not committed\n');
  const dirty = await finish(discovered.evidence);
  assert.equal(dirty.status, 'unverified');
  assert.deepEqual(
    dirty.stale.map(({ criterionId }) => criterionId),
    ['ci', 'ready'],
  );
  await writeFile(join(h.worktree, 'README.md'), 'hello\n');
  await git('git', ['commit', '--allow-empty', '-m', 'new head'], { cwd: h.worktree });
  h.view.headRefOid = await h.head();
  assert.equal((await finish(discovered.evidence)).stale.length, 2);

  const fresh = await finish();
  const revision = fresh.revision;
  const save = BotStore.prototype.save;
  const interrupted = t.mock.method(
    BotStore.prototype,
    'save',
    function (this: BotStore, draft: BotRecord) {
      if (draft.commitments.some(({ status }) => status === 'verified'))
        return Promise.reject(new Error('interrupted before finish commit'));
      return save.call(this, draft);
    },
  );
  await assert.rejects(finish(fresh.evidence, revision), /before finish commit/);
  interrupted.mock.restore();
  const beforeFinish = await BotService.open(h.dir, () => undefined);
  assert.notEqual(item(beforeFinish).status, 'verified');
  assert.equal(item(beforeFinish).revision, revision);
  assert.equal((await finish(fresh.evidence, revision)).status, 'verified');
  assert.equal(h.service.readRecord().watches[0]?.state, 'ended');
  const reopened = await BotService.open(h.dir, () => undefined);
  assert.equal(item(reopened).status, 'verified');
  const seq = reopened.readRecord().seq;
  assert.equal((await h.finish(reopened)(fresh.evidence, revision)).status, 'verified');
  assert.equal(reopened.readRecord().seq, seq);
});

test('exact Library versions and independent reviews stay bound across restart and subsequent edits', async (t) => {
  const h = await setup(t);
  await h.setCriteria(
    criterion('review', 'review', { pr: h.prUrl }),
    criterion('artifact', 'artifact'),
  );
  await h.reserveChild(READER_CHAT, 'review', h.view.headRefName);
  const claim = await h.finish()();
  assert.equal(claim.evidence.length, 0);
  await assert.rejects(
    h.saveOutput({ title: 'Review', content: 'Wrong head', review: { pr: h.prUrl, head: 'old' } }),
    /current PR head/,
  );
  const args = {
    title: 'Review',
    kind: 'doc',
    content: '# Findings\nNo correctness issues found.',
    review: { pr: h.prUrl, head: h.view.headRefOid },
  };
  await writeFile(join(h.worktree, 'notes.md'), 'draft one');
  const saved = await h.saveOutput(args);
  const reopened = await BotService.open(h.dir, () => undefined);
  const finish = h.finish(reopened);
  const discovered = await finish();
  assert.equal(discovered.evidence.length, 2);
  assert.match(discovered.evidence[0]?.summary ?? '', /No correctness issues found/);
  assert.match(discovered.evidence[0]?.boundTo ?? '', new RegExp(`^${h.view.headRefOid}:`));
  assert.deepEqual(await h.saveOutput(args), saved);
  await writeFile(join(h.worktree, 'notes.md'), 'draft two');
  assert.equal((await finish(discovered.evidence)).stale.length, 2);
  await writeFile(join(h.worktree, 'notes.md'), 'draft one');
  h.view.headRefOid = 'bbbb2222';
  assert.equal((await finish(discovered.evidence)).stale.length, 2);
});

test('an open human decision, unknown local results and fabricated evidence cannot finish an item', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('choice', 'answer'), criterion('test', 'ci', { localCheck: true }));
  const ask = h.tools().ask_user;
  assert.ok(ask);
  await ask({
    items: [
      {
        commitmentId: id,
        question: 'Use the draft?',
        options: ['yes', 'no'],
        recommendation: 'yes',
      },
    ],
  });
  const [decision] = h.service.readRecord().decisions;
  assert.ok(decision);
  const open = await finish();
  assert.deepEqual(open.blockers, [{ kind: 'decision', decisionId: decision.id }]);
  assert.equal(open.evidence.length, 0);
  assert.equal(open.notVerifiable[0]?.criterionId, 'test');
  await h.service.beginDecisionSettlement(
    decision.id,
    decision.revision,
    { by: 'user', eventId: 'user-event' },
    { kind: 'option', option: 'yes' },
  );
  const answered = await finish();
  assert.equal(answered.evidence[0]?.boundTo, decision.id);
  assert.deepEqual(answered.blockers, []);
  const incomplete = await finish(answered.evidence);
  assert.equal(incomplete.status, 'unverified');
  assert.equal(item(h.service).status, 'needs-user');
  const [answer] = answered.evidence;
  assert.ok(answer);
  assert.equal(
    (await finish([{ ...answer, evidenceId: 'child-reported-success' }])).stale[0]?.criterionId,
    'choice',
  );
  await assert.rejects(finish([answer, answer]), /at most one claim/);
  await assert.rejects(finish([answer], 0), /commitment changed/);
});
