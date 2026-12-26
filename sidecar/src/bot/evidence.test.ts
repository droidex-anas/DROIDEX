import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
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
import { readWorktreeEvidence } from './worktreeEvidence.js';

const git = promisify(execFile);
const id = 'c_1';
type Criterion = BotCommitment['criteria'][number];
type Claim = { criterionId: string; evidenceId?: string; seen?: string };
type Result = {
  status: 'verified' | 'unverified' | 'ready';
  revision: number;
  evidence: (NonNullable<Criterion['fact']> & Claim)[];
  claims: Claim[];
  blockers: { kind: string; chat?: string; reason?: string }[];
  missing: { criterionId: string; reason: string }[];
  stale: { criterionId: string; reason: string }[];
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

async function setup(t: TestContext, run?: (args: string[]) => Promise<string>) {
  const h = await setupWatchHarness(t, undefined, true);
  const library = new LibraryService(h.dir);
  t.after(() => library.close());
  const requireCurrent = () => undefined;
  const watches = (service: BotService) =>
    new BotWatches(service, h.host.host, h.prWatch, () => undefined, { run: run ?? h.ghRun });
  const tools = (service = h.service, guard = requireCurrent) =>
    homeToolHandlers({
      service,
      watches: watches(service),
      library,
      requireCurrent: guard,
      turn: () => ({ deliveryId: 'home-turn', sourceMessageId: 'm1', memoryRevision: 0 }),
    });
  const finish = (service = h.service, guard = requireCurrent) => {
    const handler = tools(service, guard).item_finish;
    assert.ok(handler);
    return async (claims: Claim[] = [], revision = item(service).revision) =>
      (await handler({
        id,
        revision,
        claims: claims.map(({ criterionId, evidenceId, seen }) => ({
          criterionId,
          evidenceId,
          seen,
        })),
      })) as Result;
  };
  const setCriteria = async (...criteria: Criterion[]) => {
    const saved = item(h.service);
    await h.service.saveCommitment(saved.revision, { ...saved, criteria });
  };
  const head = async () =>
    (await git('git', ['rev-parse', 'HEAD'], { cwd: h.worktree })).stdout.trim();
  const childTools = (chat: string) => {
    const child = h.service
      .readRecord()
      .intents.find(({ child }) => child?.appSessionId === chat)?.child;
    assert.ok(child);
    return childToolHandlers({
      service: h.service,
      library,
      watches: watches(h.service),
      child,
      requireCurrent,
      checkWorkspace: () => Promise.resolve(),
      requireDispatch: () => undefined,
      wake: () => undefined,
    });
  };
  const saveOutput = (input: Record<string, unknown>) =>
    childTools(READER_CHAT).artifact_save(input);
  const reportDone = (chat: string) =>
    childTools(chat).report({ status: 'done', summary: 'It is done.', next: 'Check it.' });
  return { ...h, tools, finish, setCriteria, head, childTools, saveOutput, reportDone, library };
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
  await h.reportDone(WRITER_CHAT);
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

const NEXT_CHAT = '33333333-3333-4333-8333-333333333333';

test('a job is closed neither beside an agent at work nor on an output Bot was only handed', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('artifact', 'artifact'));
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  await h.saveOutput({ title: 'Findings', content: 'No issues.' });
  const early = await finish();
  assert.deepEqual(
    early.blockers.map(({ kind, chat }) => [kind, chat]),
    [['agent', READER_CHAT]],
  );
  assert.equal((await finish(early.evidence)).status, 'unverified');
  await h.childTools(READER_CHAT).ask({ question: 'The docs too?' });
  assert.match((await finish(early.evidence)).blockers[0]?.reason ?? '', /waits for an answer/);

  await h.reportDone(READER_CHAT);
  const { evidence, blockers, status } = await finish();
  assert.deepEqual([status, blockers], ['unverified', []], 'Home has to say that it proves it');

  await h.service.lineUpChild(
    {
      chat: NEXT_CHAT,
      input: {
        commitmentId: id,
        title: 'Second look',
        brief: 'Look again',
        doneWhen: 'It holds',
        workspace: h.worktree,
        kind: 'review',
        depth: 'standard',
        route: 'auto',
      },
      after: [READER_CHAT],
    },
    () => undefined,
  );
  assert.deepEqual(
    (await finish(evidence)).blockers.map(({ chat }) => chat),
    [NEXT_CHAT],
  );
  await h.service.cancelChild(NEXT_CHAT);
  assert.equal((await finish(evidence)).status, 'verified');
  assert.deepEqual(h.runtime.commitment(id).detail.actions, []);
});

test('criteria without a target hold for the pull request of every writer', async (t) => {
  const pulls = {
    [WRITER_CHAT]: { url: 'https://github.com/o/r/pull/41', number: 41, state: 'MERGED' },
    [READER_CHAT]: { url: 'https://github.com/o/r/pull/42', number: 42, state: 'OPEN' },
  };
  const h = await setup(t, (args) => {
    const named = args.join(' ');
    const pull = Object.values(pulls).find(({ url }) => named.includes(url));
    Object.assign(h.view, pull);
    return h.ghRun(args);
  });
  h.runtime.stop();
  await h.setCriteria(criterion('merged', 'pr', { prState: 'merged' }));
  for (const [chat, headRefName] of [
    [WRITER_CHAT, 'bot/ship'],
    [READER_CHAT, h.readerBranch],
  ] as const) {
    await h.reserveChild(chat, 'implement', headRefName);
    h.view.headRefName = headRefName;
    const until = new Date(Date.now() + 60_000).toISOString();
    const pr = pulls[chat].url;
    await h
      .tools()
      .watch_set({ commitmentId: id, kind: 'pr', pr, chat, until, reason: 'Track it' });
    await h.reportDone(chat);
  }
  const finish = h.finish();
  assert.match((await finish()).missing[0]?.reason ?? '', /pull\/42: .* not merged/);
  pulls[READER_CHAT].state = 'MERGED';
  const { status, evidence } = await finish();
  assert.equal(status, 'ready');
  assert.match(evidence[0].summary, /#41 is merged.*#42 is merged/);

  // Finished work still counts once its writer is stopped, until GitHub closes it.
  pulls[WRITER_CHAT].state = 'OPEN';
  await h.service.cancelChild(WRITER_CHAT);
  assert.match((await finish()).missing[0]?.reason ?? '', /pull\/41: .* not merged/);
  pulls[WRITER_CHAT].state = 'CLOSED';
  const left = await finish();
  assert.equal(left.status, 'ready');
  assert.doesNotMatch(left.evidence[0].summary, /#41/);
});

test('a merged pull request is past open and ready, whatever its writer left behind', async (t) => {
  const h = await setup(t);
  const target = { pr: h.prUrl };
  await h.setCriteria(
    criterion('open', 'pr', { ...target, prState: 'open' }),
    criterion('ready', 'pr', { ...target, prState: 'ready-to-merge' }),
    criterion('ci', 'ci', target),
  );
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  await h.service.cancelChild(WRITER_CHAT);
  await writeFile(join(h.worktree, 'README.md'), 'left over after the merge\n');
  h.view.state = 'MERGED';
  h.view.mergeable = 'UNKNOWN';
  const { status, evidence } = await h.finish()();
  assert.equal(status, 'ready');
  assert.match(evidence[0].summary, /#42 is merged/);
});

test('exact Library versions and independent reviews stay bound across restart and subsequent edits', async (t) => {
  const h = await setup(t);
  await h.setCriteria(
    criterion('review', 'review', { pr: h.prUrl }),
    criterion('artifact', 'artifact'),
  );
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  const claim = await h.finish()();
  assert.equal(claim.evidence.length, 0);
  await assert.rejects(
    h.saveOutput({ title: 'Review', content: 'Wrong head', reviewOf: h.prUrl }),
    /the pull request is at aaaa1111 now/,
  );
  h.view.headRefOid = await h.head();
  const args = {
    title: 'Review',
    kind: 'doc',
    content: '# Findings\nNo correctness issues found.',
    reviewOf: h.prUrl,
  };
  await writeFile(join(h.readerWorktree, 'notes.md'), 'draft one');
  const saved = await h.saveOutput(args);
  const reopened = await BotService.open(h.dir, () => undefined);
  const finish = h.finish(reopened);
  const discovered = await finish();
  assert.equal(discovered.evidence.length, 2);
  assert.match(discovered.evidence[0]?.summary ?? '', /No correctness issues found/);
  assert.match(discovered.evidence[0]?.boundTo ?? '', new RegExp(`^${h.view.headRefOid}:`));
  assert.deepEqual(await h.saveOutput(args), saved);
  await writeFile(join(h.readerWorktree, 'notes.md'), 'draft two');
  assert.equal((await finish(discovered.evidence)).stale.length, 2);
  await writeFile(join(h.readerWorktree, 'notes.md'), 'draft one');
  h.view.headRefOid = 'bbbb2222';
  assert.equal((await finish(discovered.evidence)).stale.length, 2);
});

test('a review without a PR and a review of an untargeted PR cannot verify a writer outcome', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('review', 'review'));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  await h.saveOutput({ title: 'Local review', kind: 'doc', content: 'This checkout looks fine.' });
  await writeFile(join(h.worktree, 'README.md'), 'new writer change\n');
  await git('git', ['commit', '-am', 'change after review'], { cwd: h.worktree });
  await writeFile(join(h.worktree, 'README.md'), 'more uncommitted work\n');
  assert.deepEqual((await finish()).evidence, []);

  h.view.headRefOid = await h.head();
  await git('git', ['merge', '--ff-only', h.view.headRefOid], { cwd: h.readerWorktree });
  await h.saveOutput({
    title: 'Unbound PR review',
    content: 'Reviewed the PR.',
    reviewOf: h.prUrl,
  });
  assert.deepEqual((await finish()).evidence, []);

  const setWatch = h.tools().watch_set;
  await setWatch({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Own the reviewed PR',
  });
  assert.deepEqual((await finish()).evidence, []);
  await git('git', ['restore', 'README.md'], { cwd: h.worktree });
  const clean = await finish();
  assert.equal(clean.evidence.length, 1);
  await writeFile(join(h.worktree, 'README.md'), 'edited again after discovery\n');
  assert.equal((await finish(clean.evidence)).status, 'unverified');
});

test('an exact PR review requires a clean writer before and after watch_cancel', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('review', 'review', { pr: h.prUrl }));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  h.view.headRefOid = await h.head();
  await h.saveOutput({
    title: 'Reviewed PR',
    content: 'No issues at the published head.',
    reviewOf: h.prUrl,
  });
  await h.reportDone(READER_CHAT);
  const clean = await finish();
  assert.equal(clean.evidence.length, 1);

  await writeFile(join(h.worktree, 'README.md'), 'unreviewed edits\n');
  const unwatched = await finish();
  const tools = h.tools();
  const { watchId } = (await tools.watch_set({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Track the reviewed PR',
  })) as { watchId: string };
  assert.equal((await finish()).evidence.length, 0);
  await h.reportDone(WRITER_CHAT);
  await tools.watch_cancel({ watchId });
  const cancelled = await finish(clean.evidence);
  assert.deepEqual(
    [unwatched, cancelled].map(({ evidence, status }) => ({ evidence, status })),
    [
      { evidence: [], status: 'unverified' },
      { evidence: [], status: 'unverified' },
    ],
  );
  await git('git', ['restore', 'README.md'], { cwd: h.worktree });
  assert.equal((await finish(clean.evidence)).status, 'verified');
});

test('green CI and PR state still verify against a stopped writer’s worktree', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(
    criterion('ci', 'ci', { pr: h.prUrl }),
    criterion('pr', 'pr', { prState: 'open' }),
  );
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  h.view.headRefOid = await h.head();
  await h.tools().watch_set({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Track the fix PR',
  });
  const running = await finish();
  assert.equal(running.evidence.length, 2);
  const stop = h.served.handlers.chat_stop;
  assert.ok(stop);
  await stop({ chat: WRITER_CHAT });
  const watch = h.service.readRecord().watches.at(0);
  assert.ok(watch?.kind === 'pr');
  assert.equal(watch.endedReason, 'child-stopped');
  const stopped = await finish();
  assert.deepEqual(
    stopped.evidence.map(({ evidenceId }) => evidenceId),
    running.evidence.map(({ evidenceId }) => evidenceId),
  );
  // A writer that continues the branch takes it over.
  const next = randomUUID();
  await h.reserveChild(next, 'implement', h.view.headRefName);
  assert.equal((await finish()).evidence.length, 2);
  await writeFile(join(h.worktree, 'README.md'), 'edited after stopping\n');
  const dirty = await finish(stopped.evidence);
  assert.equal(dirty.status, 'unverified');
  assert.deepEqual(
    dirty.stale.map(({ criterionId }) => criterionId),
    ['ci', 'pr'],
  );
  await git('git', ['restore', 'README.md'], { cwd: h.worktree });
  const writerBranch = h.view.headRefName;
  h.view.headRefName = 'bot/another-branch';
  assert.deepEqual((await finish()).evidence, []);
  h.view.headRefName = writerBranch;
  await h.service.cancelChild(next);
  assert.equal((await finish(stopped.evidence)).status, 'verified');
});

test('a replacement writer invalidates the stopped writer’s implicit CI and PR targets', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('ci', 'ci'), criterion('pr', 'pr', { prState: 'open' }));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  h.view.headRefOid = await h.head();
  await h.tools().watch_set({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Track the fix PR',
  });
  const stop = h.served.handlers.chat_stop;
  assert.ok(stop);
  await stop({ chat: WRITER_CHAT });
  const stopped = await finish();
  assert.equal(stopped.evidence.length, 2);

  await h.reserveChild(randomUUID(), 'implement', 'bot/replacement');
  const result = await finish(stopped.evidence);
  assert.equal(result.status, 'unverified');
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(
    result.stale.map(({ criterionId }) => criterionId),
    ['ci', 'pr'],
  );
  assert.deepEqual((await finish()).evidence, []);
});

test('an exact approved replacement repairs a frozen PR criterion without supplying answer evidence', async (t) => {
  const h = await setup(t);
  const save = h.tools().item_save;
  const pr = { text: 'PR is merged', evidence: 'pr' };
  const answer = { text: 'User picks', evidence: 'answer' };
  const fields = { title: 'Ship PR', goal: 'Land PR #42', scope: 'repo' };
  await assert.rejects(save({ ...fields, criteria: [pr] }), /required PR state/);
  await h.setCriteria(criterion(pr.text, 'pr'), criterion(answer.text, 'answer'));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  h.view.headRefOid = await h.head();
  await h.tools().watch_set({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Own the merge PR',
  });
  await h.reportDone(WRITER_CHAT);
  const update = (goal = fields.goal) =>
    save({
      ...fields,
      goal,
      id,
      expectedRevision: item(h.service).revision,
      criteria: [{ ...pr, target: { pr: h.prUrl, prState: 'merged' } }, answer],
    });
  await update();
  const [decision] = h.service.readRecord().decisions;
  assert.ok(decision?.subject.kind === 'user-choice');
  const approval = decision.subject.options[1];
  assert.ok(approval);
  await h.service.beginDecisionSettlement(
    decision.id,
    decision.revision,
    { by: 'user', eventId: 'approval-event' },
    { kind: 'option', option: approval },
  );
  assert.deepEqual((await h.finish()()).evidence, []);
  await update('A different outcome');
  const different = h.service.readRecord().decisions.find(({ id }) => id !== decision.id);
  assert.ok(different?.subject.kind === 'user-choice');
  await h.service.beginDecisionSettlement(
    different.id,
    different.revision,
    { by: 'user', eventId: 'keep-original-event' },
    { kind: 'option', option: 'Keep original commitment' },
  );
  assert.equal(item(h.service).criteria[0]?.target, undefined);
  await update();
  assert.equal(item(h.service).criteria[0]?.target?.prState, 'merged');
  assert.equal(item(h.service).criteria[1]?.id, answer.text);
  h.view.state = 'MERGED';
  // What the writer left behind says nothing about a merge that happened.
  await writeFile(join(h.worktree, 'README.md'), 'left over after the merge\n');
  const { evidence } = await h.finish()();
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0]?.criterionId, item(h.service).criteria[0]?.id);
  assert.deepEqual(
    (await h.finish()(evidence)).missing.map(({ criterionId }) => criterionId),
    [answer.text],
  );
  await h.tools().ask_user({
    items: [
      { commitmentId: id, question: 'Which option?', options: ['A', 'B'], recommendation: 'A' },
    ],
  });
  const choice = h.service.readRecord().decisions.at(-1);
  assert.ok(choice);
  await h.service.beginDecisionSettlement(
    choice.id,
    choice.revision,
    { by: 'user', eventId: 'answer-event' },
    { kind: 'option', option: 'A' },
  );
  assert.equal((await h.finish()((await h.finish()()).evidence)).status, 'verified');
});

test('a failed file save can retry and an identical output can refresh its worktree evidence', async (t) => {
  const h = await setup(t);
  await h.setCriteria(criterion('artifact', 'artifact'));
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  const path = join(h.readerWorktree, 'draft.md');
  const args = { title: 'Draft', path };
  await assert.rejects(h.saveOutput(args));
  await writeFile(path, 'verified draft\n');
  const saved = await h.saveOutput(args);
  assert.deepEqual(await h.saveOutput(args), saved);
  const first = await h.finish()();
  assert.equal(first.evidence.length, 1);
  await writeFile(join(h.readerWorktree, 'README.md'), 'unrelated edit\n');
  assert.equal((await h.finish()(first.evidence)).status, 'unverified');
  assert.deepEqual(await h.saveOutput(args), saved);
  await h.reportDone(READER_CHAT);
  const fresh = await h.finish()();
  assert.equal(fresh.evidence.length, 1);
  assert.notEqual(fresh.evidence[0]?.evidenceId, first.evidence[0]?.evidenceId);
  assert.equal((await h.finish()(fresh.evidence)).status, 'verified');
});

test('a committed Library write is reconciled after receipt failure even if the source changed', async (t) => {
  const h = await setup(t);
  await h.setCriteria(criterion('artifact', 'artifact'));
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  const path = join(h.readerWorktree, 'draft.md');
  const args = { title: 'Draft', path };
  await writeFile(path, 'original contents\n');
  const save = BotStore.prototype.save;
  const interrupted = t.mock.method(
    BotStore.prototype,
    'save',
    function (this: BotStore, draft: BotRecord) {
      if (draft.commitments.some(({ outputs }) => outputs.length))
        return Promise.reject(new Error('interrupted before the Bot receipt'));
      return save.call(this, draft);
    },
  );
  await assert.rejects(h.saveOutput(args), /before the Bot receipt/);
  interrupted.mock.restore();
  await writeFile(path, 'changed contents\n');
  const recovered = item(h.service).outputs;
  assert.equal(recovered.length, 0);
  await h.saveOutput(args);
  const [ref] = item(h.service).outputs;
  assert.ok(ref?.kind === 'library');
  assert.equal(h.library.readArtifact(ref.artifactId, ref.version).content, 'original contents\n');
  assert.equal((await h.finish()()).stale[0]?.criterionId, 'artifact');
  await h.saveOutput(args);
  const outputs = item(h.service).outputs;
  assert.deepEqual(outputs, [ref, { ...ref, version: ref.version + 1 }]);
  assert.equal((await h.finish()()).evidence.length, 1);
});

test('finish prefers a renewed PR watch and ignores unrelated poll bookkeeping', async (t) => {
  const h = await setup(t);
  await h.setCriteria(criterion('ci', 'ci', { pr: h.prUrl }));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  h.view.headRefOid = await h.head();
  const now = Date.now();
  const addWatch = (watchId: string, until: number) =>
    h.service.addPrWatch({
      watchId,
      kind: 'pr',
      commitmentId: id,
      pr: h.prUrl,
      prNumber: h.view.number,
      repo: 'github.com/o/r',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      branch: h.view.headRefName,
      state: 'active',
      reason: 'Track CI',
      createdAt: now,
      until,
      handled: [],
      attempted: {},
      told: [],
    });
  const old = await addWatch('w_old', now + 1000);
  await h.service.fireDue(old.until, () => true);
  const renewed = await addWatch('w_renewed', now + 60_000);
  await h.reportDone(WRITER_CHAT);
  const { evidence } = await h.finish()();
  assert.equal(evidence.length, 1);
  h.setOnViewPr(async () => {
    h.setOnViewPr(undefined);
    await h.service.updatePrWatch(renewed.watchId, (_draft, watch) => {
      watch.handled = ['new comment'];
    });
  });
  assert.equal((await h.finish()(evidence)).status, 'verified');
  await h.service.cancelChild(WRITER_CHAT);
  assert.equal(item(h.service).preview, 'Done and checked.');
});

test('clean CRLF and submodule checkouts retain PR and Library evidence', async (t) => {
  const h = await setup(t);
  const run = (cwd: string, ...args: string[]) => git('git', args, { cwd });
  const sub = join(h.dir, 'sub');
  await mkdir(sub);
  await run(sub, 'init', '-b', 'main');
  await writeFile(join(sub, 'code.txt'), 'first revision\n');
  await run(sub, 'add', 'code.txt');
  await run(
    sub,
    '-c',
    'user.name=Bot',
    '-c',
    'user.email=bot@example.com',
    'commit',
    '-m',
    'initial',
  );
  await run(h.worktree, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'vendor/sub');
  await writeFile(join(h.worktree, '.gitattributes'), 'README.md text eol=crlf\n');
  await run(h.worktree, 'add', '.gitattributes', 'README.md');
  await run(h.worktree, 'commit', '-m', 'add submodule and line endings');
  await unlink(join(h.worktree, 'README.md'));
  await run(h.worktree, 'checkout-index', '--force', '--index', 'README.md');
  assert.equal(await readFile(join(h.worktree, 'README.md'), 'utf8'), 'hello\r\n');
  assert.equal((await run(h.worktree, 'status', '--porcelain')).stdout, '');
  await run(h.readerWorktree, 'cherry-pick', await h.head());
  // A linked worktree can legitimately leave its submodule uninitialized.
  assert.equal((await run(h.readerWorktree, 'status', '--porcelain')).stdout, '');
  await h.setCriteria(criterion('ci', 'ci'), criterion('artifact', 'artifact'));
  await h.reserveChild(WRITER_CHAT, 'implement', h.view.headRefName);
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  h.view.headRefOid = await h.head();
  await h.tools().watch_set({
    commitmentId: id,
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until: new Date(Date.now() + 60_000).toISOString(),
    reason: 'Track submodule PR',
  });
  await h.saveOutput({ title: 'Deliverable', content: 'Contents.' });
  const { evidence } = await h.finish()();
  assert.equal(evidence.length, 2);
  const dirty = join(h.worktree, 'vendor/sub/code.txt');
  await writeFile(dirty, 'first uncommitted submodule edit\n');
  const before = await readWorktreeEvidence(h.worktree, h.view.headRefName);
  assert.equal(before?.clean, false);
  await writeFile(dirty, 'second uncommitted submodule edit\n');
  const after = await readWorktreeEvidence(h.worktree, h.view.headRefName);
  assert.ok(after && after.worktree !== before.worktree);
  assert.equal((await h.finish()(evidence)).stale[0]?.criterionId, 'ci');
});

test('a worktree with 12,000 tracked files yields a current fingerprint', async (t) => {
  const h = await setup(t);
  for (let batch = 0; batch < 120; batch++) {
    await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        writeFile(
          join(
            h.worktree,
            `a-long-but-ordinary-generated-file-name-for-the-test-${batch}-${index}.txt`,
          ),
          'contents\n',
        ),
      ),
    );
  }
  await git('git', ['add', '.'], { cwd: h.worktree });
  await git('git', ['commit', '-qm', 'add 12000 files'], { cwd: h.worktree });
  const local = await readWorktreeEvidence(h.worktree, h.view.headRefName);
  assert.equal(local?.head, await h.head());
  assert.equal(local?.clean, true);
});

test('an open decision, a missing output or made-up evidence cannot finish a job, and Bot’s own check can', async (t) => {
  const h = await setup(t);
  const finish = h.finish();
  await h.setCriteria(criterion('choice', 'answer'), criterion('test', 'artifact'));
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
  assert.ok(open.missing.some(({ criterionId }) => criterionId === 'test'));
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
  const [answer] = answered.evidence;
  assert.ok(answer);
  assert.equal(
    (await finish([{ ...answer, evidenceId: 'child-reported-success' }])).stale[0]?.criterionId,
    'choice',
  );
  await assert.rejects(finish([answer, answer]), /at most one claim/);
  await assert.rejects(finish([answer], 0), /is at revision/);
  const seen = 'Ran it: 3 tests pass.';
  await assert.rejects(finish([{ criterionId: 'choice', seen }]), /needs an evidenceId/);
  const done = await finish([answer, { criterionId: 'test', seen }]);
  assert.equal(done.status, 'verified', 'what Bot checked itself proves work it can look at');
  assert.equal(item(h.service).criteria[1]?.fact?.summary, seen);
});
