import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { BotEvent, BotFileRef, BotServerEvent } from '@droidex/protocol';
import { botActivityDetailSchema, botFileRowSchema } from '@droidex/protocol/wire';
import { LibraryService } from '../library/LibraryService.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import { recordPrReading } from './prWatchRecord.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

const execFileAsync = promisify(execFile);

type Batch = Extract<BotServerEvent, { type: 'bot.batch' }>;

/** A running writer on commitment c_1, with every batch its commits publish. */
async function writing(t: TestContext) {
  const h = await setupWatchHarness(t, undefined, true);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.runtime.stop();
  const batches: Batch[] = [];
  const service = await BotService.open(h.dir, (batch) => batches.push(batch), h.limits as never);
  const library = new LibraryService(h.dir);
  t.after(() => library.close());
  const runtime = new BotRuntime(service, h.host.host, library);
  t.after(() => {
    runtime.stop();
  });
  const call = async (tool: string, input: Record<string, unknown>) => {
    const handler = runtime.serve(WRITER_CHAT, 'writer').handlers[tool];
    assert.ok(handler);
    return handler(input);
  };
  const report = (input: Record<string, unknown> = {}) =>
    call('report', { status: 'done', summary: 'Shipped it.', next: 'Review.', ...input });
  const detail = () => runtime.commitment('c_1').detail;
  const events = () => batches.flatMap((batch): BotEvent[] => batch.events);
  const otherWorktree = h.readerWorktree;
  return { ...h, otherWorktree, service, runtime, library, batches, events, call, report, detail };
}

function workspaceRef(refs: readonly BotFileRef[]) {
  const ref = refs.find((item) => item.kind === 'workspace');
  assert.ok(ref);
  return ref;
}

test('an Activity row offers each exact action, and its detail follows the child from its brief to its report', async (t) => {
  const h = await writing(t);
  const { seq, rows } = h.runtime.activity();
  assert.equal(seq, h.service.snapshot().seq);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    rows[0]?.actions.filter(({ command }) => command === 'bot.chat.stop'),
    [{ command: 'bot.chat.stop', chat: WRITER_CHAT, epoch: 1 }],
  );
  assert.deepEqual(h.runtime.activity(['paused']).rows, []);
  assert.equal(h.detail().children[0]?.state, 'running');

  await h.call('ask', { question: 'Which base branch?' });
  assert.equal(h.detail().children[0]?.state, 'waiting');
  await h.service.openDecision({
    id: 'd_deploy',
    commitmentId: 'c_1',
    bindingEpoch: 1,
    subject: {
      kind: 'gate-request',
      chat: WRITER_CHAT,
      toolCallId: 'd_deploy',
      action: 'deploy',
      command: 'npm run deploy',
      reason: 'It is green',
    },
  });
  const waiting = h.detail();
  assert.equal(waiting.status, 'needs-user');
  assert.deepEqual(
    waiting.actions.filter(({ command }) => command === 'bot.decision.settle'),
    [{ command: 'bot.decision.settle', decisionId: 'd_deploy', revision: 0 }],
  );

  await h.report();
  const reported = h.detail();
  assert.equal(reported.preview, 'An agent reported its work done.');
  assert.deepEqual(
    reported.timeline
      .filter(({ chat }) => chat === WRITER_CHAT)
      .map(({ kind, text, command }) => [kind, text, command]),
    [
      ['question', 'Which base branch?', undefined],
      ['decision', 'An agent asks to deploy', 'npm run deploy'],
      ['report', 'Shipped it.', undefined],
    ],
  );
  botActivityDetailSchema.strict().parse(reported);

  // Bot closes an agent whose work it has, which is not the same as cutting one short.
  await h.service.cancelChild(WRITER_CHAT);
  assert.equal(h.detail().children[0]?.state, 'finished');
});

test('an agent closed after reporting itself blocked was stopped, not finished', async (t) => {
  const h = await writing(t);
  await h.report({ status: 'blocked', summary: 'No access to the repository.' });
  await h.service.cancelChild(WRITER_CHAT);
  assert.equal(h.detail().children[0]?.state, 'stopped');
});

test('a row says whether an agent works on it, and offers a pause only while something is under way', async (t) => {
  const h = await writing(t);
  const shown = () => {
    const { working, actions, children } = h.detail();
    const pauses = actions.some(({ command }) => command === 'bot.commitment.pause');
    return { working, pauses, child: children[0]?.state };
  };
  assert.deepEqual(shown(), { working: true, pauses: true, child: 'running' });
  await h.call('ask', { question: 'Which base branch?' });
  h.host.live.delete(WRITER_CHAT);
  assert.deepEqual(shown(), { working: false, pauses: true, child: 'waiting' });
  await h.report({ status: 'blocked' });
  assert.equal(shown().child, 'waiting', 'it still needs the answer');
  assert.equal(h.detail().children[0]?.done, undefined);
  await h.report();
  assert.deepEqual(shown(), { working: false, pauses: false, child: 'idle' });
  assert.equal(h.detail().children[0]?.done, true);
});

test('each commit is one batch at the next seq, and a change no commitment holds still refreshes its row', async (t) => {
  const h = await writing(t);
  const start = h.service.snapshot().seq;
  const child = h.service.readRecord().intents.find((intent) => intent.child)?.child;
  assert.ok(child && 'branch' in child.workspace);
  const watch = await h.service.addPrWatch({
    watchId: 'w_1',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'o/r',
    chat: WRITER_CHAT,
    bindingEpoch: child.epoch,
    branch: child.workspace.branch,
    until: Date.now() + 3_600_000,
    reason: 'Land it',
    state: 'active',
    createdAt: Date.now(),
    handled: [],
    attempted: {},
    told: [],
    lastHead: 'aaaa1111',
    lastCheckStatus: 'passed',
  });
  assert.deepEqual(h.detail().pullRequests, [
    { url: h.prUrl, head: 'aaaa1111', state: 'open', ci: 'passed', owner: WRITER_CHAT },
  ]);

  await h.service.updatePrWatch(watch.watchId, (draft, saved) =>
    recordPrReading(draft, saved, { head: 'bbbb2222', checks: 'unknown', checksDone: 0, news: [] }),
  );
  assert.deepEqual(h.detail().pullRequests[0]?.head, 'bbbb2222');
  assert.equal(h.detail().pullRequests[0]?.ci, 'unknown');
  assert.deepEqual(
    h.batches.map(({ seq, events }) => [seq, events.map(({ kind }) => kind)]),
    [
      [start + 1, ['activityChanged']],
      [start + 2, ['activityChanged']],
    ],
  );
});

test('Files opens only recorded outputs, inside the worktree, while their workspace is granted', async (t) => {
  const h = await writing(t);
  const notes = join(h.worktree, 'notes.md');
  const outside = join(h.dir, 'secret.txt');
  await writeFile(notes, 'draft');
  await writeFile(outside, 'secret');
  await symlink(outside, join(h.worktree, 'link.txt'));
  await h.report({ artifacts: ['notes.md', outside, '../README.md', 'link.txt', 'PR #42'] });

  const { rows } = h.runtime.files();
  assert.deepEqual(
    rows.map(({ title, chat, availability }) => ({ title, chat, availability })),
    [{ title: 'notes.md', chat: WRITER_CHAT, availability: 'available' }],
  );
  assert.deepEqual(
    h.events().findLast(({ kind }) => kind === 'filesChanged'),
    {
      kind: 'filesChanged',
      rows,
    },
  );
  const ref = workspaceRef(rows.map((row) => row.ref));
  const opened = { ref, availability: 'available', path: notes, root: h.worktree };
  assert.deepEqual(h.runtime.openFile(ref), opened);
  assert.throws(() => h.runtime.openFile({ ...ref, path: outside }), { code: 'not-found' });

  await writeFile(notes, 'edited');
  assert.deepEqual(h.runtime.openFile(ref), { ...opened, changedSince: true });

  await rm(notes);
  assert.deepEqual(h.runtime.openFile(ref), { ref, availability: 'missing' });
  await symlink(outside, notes);
  assert.deepEqual(h.runtime.openFile(ref), { ref, availability: 'revoked' });

  await rm(notes);
  await writeFile(notes, 'draft');
  const { revision, ...delegation } = h.service.snapshot().delegation;
  await h.service.updateDelegation(revision, { ...delegation, workspaces: [] });
  assert.deepEqual(h.runtime.openFile(ref), { ref, availability: 'revoked' });
  const changed = h.events().findLast((event) => event.kind === 'filesChanged');
  assert.equal(changed?.rows[0]?.availability, 'revoked');
});

test('Files follows the reserved worktree, never whatever else stands at its path', async (t) => {
  const h = await writing(t);
  await writeFile(join(h.worktree, 'notes.md'), 'draft');
  await h.report({ artifacts: ['notes.md'] });
  const ref = workspaceRef(h.runtime.files().rows.map((row) => row.ref));
  const revoked = () => {
    assert.deepEqual(h.runtime.openFile(ref), { ref, availability: 'revoked' });
    assert.equal(h.runtime.files().rows[0]?.availability, 'revoked');
  };

  const moved = join(h.repo, 'moved');
  await rename(h.worktree, moved);
  assert.deepEqual(h.runtime.openFile(ref), { ref, availability: 'missing' });
  await symlink(moved, h.worktree);
  revoked();

  await rm(h.worktree);
  await mkdir(h.worktree);
  await writeFile(join(h.worktree, 'notes.md'), 'draft');
  revoked();

  // Another worktree of the same repository is still not the reserved one.
  await rename(h.worktree, join(h.repo, 'plain'));
  await rename(h.otherWorktree, h.worktree);
  await writeFile(join(h.worktree, 'notes.md'), 'draft');
  revoked();

  await rename(h.worktree, h.otherWorktree);
  await rename(moved, h.worktree);
  assert.equal(h.runtime.openFile(ref).availability, 'available');

  // Nor is one Git registered at that very path for another branch.
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: h.repo });
  await git('worktree', 'remove', '--force', h.worktree);
  await git('worktree', 'add', '-b', 'bot/other', h.worktree);
  await writeFile(join(h.worktree, 'notes.md'), 'draft');
  revoked();
});

test('a Library output opens at its exact version until the user deletes it', async (t) => {
  const h = await writing(t);
  await h.call('artifact_save', { title: 'Release notes', kind: 'doc', content: '# One' });
  const [row] = h.runtime.files().rows;
  assert.ok(row?.ref.kind === 'library');
  assert.equal(row.title, 'Release notes');
  assert.equal(row.ref.version, 1);
  botFileRowSchema.strict().parse(row);
  assert.deepEqual(h.runtime.openFile(row.ref), { ref: row.ref, availability: 'available' });
  assert.throws(() => h.runtime.openFile({ ...row.ref, version: 2 } as BotFileRef), {
    code: 'not-found',
  });

  h.library.deleteArtifact(row.ref.artifactId);
  assert.deepEqual(h.runtime.openFile(row.ref), { ref: row.ref, availability: 'missing' });
});

test('a commitment keeps the whole message it answers, after Home has moved on to later ones', async (t) => {
  const { service, runtime, homeId } = await writing(t);
  const say = async (text: string) => {
    const { messageId } = await service.queueHomeMessage(text);
    const delivery = {
      deliveryId: messageId,
      segment: homeId,
      messageIds: [messageId],
      itemIds: [],
    };
    assert.ok(await service.claimHomeDelivery(delivery));
    await service.settleHomeDelivery(messageId, 'delivered');
    await service.endHomeTurn();
    return messageId;
  };
  const text = `Fix the release. ${'x'.repeat(12_000)}`;
  const sourceMessageId = await say(text);
  await service.createCommitment(
    { actionId: 'save', fingerprint: 'save' },
    {
      commitmentId: 'c_2',
      title: 'Fix the release',
      goal: 'Fix it',
      scope: 'repo',
      sourceMessageId,
      status: 'ready',
      preview: 'Not started.',
      criteria: [],
      outputs: [],
      changedAt: 1,
      createdAt: 1,
    },
  );
  await say('y'.repeat(8_000));
  assert.equal(runtime.commitment('c_2').detail.source.text, text);
});

test('a step a child went on without waits on the user until its work is done', async (t) => {
  const { report, service } = await writing(t);
  const request = {
    ...{ appSessionId: WRITER_CHAT, requestId: 'r1', kind: 'exec', canAlwaysAllow: false },
    ...{ title: 'Merge', detail: '', raw: { command: 'gh pr merge 42' } },
  };
  const port: Pick<BotInteractionPort, 'pendingApprovals' | 'appQuestion'> = {
    pendingApprovals: () => [{ request, confirmationType: 'exec' }] as never,
    appQuestion: () => undefined,
  };
  const noMerge = () => Promise.reject(new Error('Nothing here merges.'));
  const decisions = new BotDecisions(service, port as BotInteractionPort, 1, noMerge, () =>
    Promise.reject(new Error('No GitHub here.')),
  );
  await decisions.approvalRequested(WRITER_CHAT, 'r1');
  await decisions.requestClosed(WRITER_CHAT, 'r1');
  await report({ status: 'blocked' });
  assert.equal(service.snapshot().decisions.length, 1);
  await report();
  assert.deepEqual(service.snapshot().decisions, []);
});
