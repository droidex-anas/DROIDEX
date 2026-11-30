import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { git, gitRepository } from '../testing/projectServiceHarness.js';
import { ProjectFiles } from './projectFiles.js';

test('a repository and its worktrees share one memory, and another folder has its own', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-project-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = await gitRepository(t);
  const worktree = join(repository, '.worktrees', 'review');
  await git(repository, ['worktree', 'add', '-q', worktree]);
  const files = new ProjectFiles(root);

  files.memory(repository)?.add('The user merges to main themselves', 'user, in the brief');
  assert.deepEqual(files.memory(join(worktree, 'src'))?.read(), files.memory(repository)?.read());
  assert.equal(files.memory(repository)?.read().length, 1);
  assert.deepEqual(files.memory(root)?.read(), []);
  assert.equal(files.memory(''), undefined);
});
