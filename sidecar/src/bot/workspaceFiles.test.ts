import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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

async function openWorktree(t: TestContext, refFormat: 'files' | 'reftable') {
  const root = await realpath(await mkdtemp(join(tmpdir(), `bot-${refFormat}-`)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git(root, 'init', `--ref-format=${refFormat}`, '-b', 'main');
  const author = ['-c', 'user.name=Bot', '-c', 'user.email=bot@example.com'];
  git(root, ...author, 'commit', '--allow-empty', '-m', 'init');

  const workspace = threadWorkspaceTarget(root, WRITER_CHAT, git(root, 'rev-parse', 'HEAD'));
  await openThreadWorkspace(workspace, () => undefined);
  const state = () => reservedWorktree({ workspaceGrant: root, workspace });
  return { git, workspace, state };
}

test('a reftable repository’s worktree is the reserved one only while it is on the reserved branch', async (t) => {
  const { git, workspace, state } = await openWorktree(t, 'reftable');
  assert.equal(await hasThreadWorkspace(workspace), true);
  assert.equal(state(), 'available');

  git(workspace.cwd, 'checkout', '--detach');
  assert.equal(state(), 'revoked');
  git(workspace.cwd, 'checkout', '-b', 'bot/other');
  assert.equal(state(), 'revoked');
  git(workspace.cwd, 'checkout', workspace.branch);
  assert.equal(state(), 'available');
});

test('a HEAD file that names the reserved branch without `ref: ` is not on it', async (t) => {
  const { git, workspace, state } = await openWorktree(t, 'files');
  assert.equal(state(), 'available');

  const headPath = git(workspace.cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'HEAD');
  const head = await readFile(headPath, 'utf8');
  assert.equal(head, `ref: refs/heads/${workspace.branch}\n`);
  await writeFile(headPath, head.replace('ref: ', ''));
  await assert.rejects(hasThreadWorkspace(workspace), /no longer on/);
  assert.equal(state(), 'revoked');
});
