import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { BotEvent, BotFileRef, BotServerEvent } from '@droidex/protocol';
import { LibraryService } from '../library/LibraryService.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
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
  return { ...h, otherWorktree, service, runtime, events, call, report, detail };
}

function workspaceRef(refs: readonly BotFileRef[]) {
  const ref = refs.find((item) => item.kind === 'workspace');
  assert.ok(ref);
  return ref;
}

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
