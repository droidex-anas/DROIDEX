import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { addWorktree, folderInMainCheckout, git } from './gitWorktrees.js';

test('a worktree answers to its main checkout, and a copy of one to nobody', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'main-checkout-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const main = join(root, 'app');
  const worktree = join(root, 'worktree');
  await mkdir(main);
  await git(main, ['init', '-q']);
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  await git(main, [...who, 'commit', '-q', '--allow-empty', '-m', 'start']);
  await addWorktree(main, worktree, 'HEAD');
  await mkdir(join(worktree, 'ios'));
  assert.equal(await folderInMainCheckout(main), main);
  assert.equal(await folderInMainCheckout(join(worktree, 'ios')), join(main, 'ios'));

  // A link in the main checkout leads to another project, which did not say yes to this one.
  await mkdir(join(root, 'other'));
  await symlink(join(root, 'other'), join(main, 'linked'));
  await mkdir(join(worktree, 'linked'));
  assert.equal(await folderInMainCheckout(join(worktree, 'linked')), join(worktree, 'linked'));

  // Its .git file still names the repository, which knows nothing of it.
  const copy = join(root, 'copy');
  await cp(worktree, copy, { recursive: true });
  assert.equal(await folderInMainCheckout(copy), copy);

  assert.equal(await folderInMainCheckout(root), root);
});
