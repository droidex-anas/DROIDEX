import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  hasThreadWorkspace,
  openThreadWorkspace,
  threadWorkspaceTarget,
} from '../projects/threadWorkspace.js';
import { WRITER_CHAT } from './watchesTestSupport.js';
import { reservedWorktree } from './workspaceFiles.js';

async function openReftableWorktree(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bot-reftable-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git(root, 'init', '--ref-format=reftable', '-b', 'main');
  const author = ['-c', 'user.name=Bot', '-c', 'user.email=bot@example.com'];
  git(root, ...author, 'commit', '--allow-empty', '-m', 'init');

  const workspace = threadWorkspaceTarget(
    root,
    WRITER_CHAT,
    'Fix it',
    git(root, 'rev-parse', 'HEAD'),
  );
  await openThreadWorkspace(workspace, () => undefined);
  const state = () => reservedWorktree({ workspaceGrant: root, workspace });
  return { git, workspace, state };
}

test('a reftable repository’s worktree is the reserved one only while it is on the reserved branch', async (t) => {
  if (!spawnSync('git', ['init', '-h'], { encoding: 'utf8' }).stdout.includes('--ref-format')) {
    t.skip('Git makes reftable repositories from 2.45 on, and this one is older.');
    return;
  }
  const { git, workspace, state } = await openReftableWorktree(t);
  assert.equal(await hasThreadWorkspace(workspace), true);
  assert.equal(state(), 'available');

  git(workspace.cwd, 'checkout', '--detach');
  assert.equal(state(), 'revoked');
  git(workspace.cwd, 'checkout', '-b', 'bot/other');
  assert.equal(state(), 'revoked');
  git(workspace.cwd, 'checkout', workspace.branch);
  assert.equal(state(), 'available');
});
