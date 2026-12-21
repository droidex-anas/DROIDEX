import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git, resolveCommit } from '../gitWorktrees.js';
import {
  hasThreadWorkspace,
  openThreadWorkspace,
  threadWorkspaceTarget,
} from './threadWorkspace.js';

async function gitRepo(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-thread-ws-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, ['init', '-b', 'main']);
  const commit = (message: string) =>
    git(root, [
      '-c',
      'user.name=Bot Test',
      '-c',
      'user.email=bot@example.com',
      'commit',
      '--allow-empty',
      '-m',
      message,
    ]);
  await commit('base');
  const baseCommit = await resolveCommit(root);
  assert.ok(baseCommit);
  return { root, baseCommit, commit };
}

test('openThreadWorkspace reuses an unattached reserved branch left at baseCommit after an interrupted add', async (t) => {
  const { root, baseCommit } = await gitRepo(t);
  const target = threadWorkspaceTarget(root, '11111111-1111-4111-8111-111111111111', baseCommit);
  // Simulate `git worktree add -b` killed after creating the branch and cleaning up the partial checkout.
  await git(root, ['branch', target.branch, baseCommit]);

  await openThreadWorkspace(target, () => undefined);
  assert.equal(await hasThreadWorkspace(target), true);
  assert.equal(await git(target.cwd, ['branch', '--show-current']), target.branch);
  assert.equal(await git(target.cwd, ['rev-parse', 'HEAD']), baseCommit);
});

test('openThreadWorkspace refuses a reserved branch that already points at a different commit', async (t) => {
  const { root, baseCommit, commit } = await gitRepo(t);
  await commit('newer');
  const newerCommit = await resolveCommit(root);
  assert.notEqual(newerCommit, baseCommit);

  const target = threadWorkspaceTarget(root, '22222222-2222-4222-8222-222222222222', baseCommit);
  await git(root, ['branch', target.branch, newerCommit]);

  await assert.rejects(
    openThreadWorkspace(target, () => undefined),
    /already exists at a different commit/,
  );
  assert.equal(await hasThreadWorkspace(target), false);
});

test('openThreadWorkspace refuses a reserved branch already checked out elsewhere', async (t) => {
  const { root, baseCommit } = await gitRepo(t);
  const target = threadWorkspaceTarget(root, '33333333-3333-4333-8333-333333333333', baseCommit);
  const otherCwd = join(root, '.worktrees', 'other', 'repo');
  await git(root, ['worktree', 'add', '-b', target.branch, otherCwd, baseCommit]);

  await assert.rejects(
    openThreadWorkspace(target, () => undefined),
    /already checked out elsewhere/,
  );
  assert.equal(await hasThreadWorkspace(target), false);
});
