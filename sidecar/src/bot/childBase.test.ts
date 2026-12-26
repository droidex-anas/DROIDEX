import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import type { BotChildLaunch } from './botStore.js';
import { branchBase, continuedBranch, prBase, readChanges } from './childBase.js';

/** The user's checkout, and a colleague's that shares its origin. */
async function repositories(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-base-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [origin, user, colleague] = ['origin.git', 'user', 'colleague'].map((name) =>
    join(dir, name),
  );
  await git(dir, ['init', '--quiet', '--bare', '-b', 'main', origin]);
  const commit = async (cwd: string, file: string) => {
    await writeFile(join(cwd, file), `${file}\n`);
    await git(cwd, ['add', '.']);
    const author = ['-c', 'user.name=Bot Test', '-c', 'user.email=bot@example.com'];
    await git(cwd, [...author, 'commit', '--quiet', '-m', file]);
    return git(cwd, ['rev-parse', 'HEAD']);
  };
  await git(dir, ['clone', '--quiet', origin, colleague]);
  const first = await commit(colleague, 'first.txt');
  await git(colleague, ['push', '--quiet', 'origin', 'HEAD:main']);
  await git(dir, ['clone', '--quiet', origin, user]);
  return { user, colleague, commit, first };
}

test('a child starts from the newest commit of the branch, and the user’s checkout stays', async (t) => {
  const { user, colleague, commit, first } = await repositories(t);
  const pushed = await commit(colleague, 'second.txt');
  await git(colleague, ['push', '--quiet', 'origin', 'HEAD:main']);

  const base = await branchBase(user, undefined, []);
  assert.equal(base.commit, pushed);
  assert.equal(base.since, pushed);
  assert.equal(await git(user, ['rev-parse', 'HEAD']), first);

  // Commits of the user's own are the newest there are, and go nowhere without them.
  const own = await commit(user, 'own.txt');
  assert.equal((await branchBase(user, 'main', [])).commit, own);
  const origins = await branchBase(user, 'origin/main', []);
  assert.deepEqual([origins.commit, origins.branch], [pushed, 'main']);
  await assert.rejects(branchBase(user, 'missing', []), /no branch missing/);
  await assert.rejects(branchBase(user, '--upload-pack=x', []), /branch name/);
});

test('a reviewer starts from the pull request and reads only what it changed', async (t) => {
  const { user, colleague, commit, first } = await repositories(t);
  const head = await commit(colleague, 'feature.txt');
  await git(colleague, ['push', '--quiet', 'origin', 'HEAD:refs/pull/7/head']);
  const pr = (headRefOid: string) => () =>
    Promise.resolve({
      number: 7,
      headRefOid,
      headRefName: 'feature',
      baseRefName: 'main',
      state: 'OPEN' as const,
      isCrossRepository: false,
    });

  await assert.rejects(prBase(user, pr(first)), /just moved/);
  const { commit: start, ...base } = await prBase(user, pr(head));
  assert.deepEqual([start, base.since], [head, first]);

  const workspace = { root: user, cwd: user, branch: 'review', baseCommit: head };
  const child = { base, workspace } as BotChildLaunch;
  const listed = JSON.stringify(await readChanges(child));
  assert.match(listed, /1\\t0\\tfeature\.txt/);
  assert.doesNotMatch(listed, /first\.txt/);
  assert.match(JSON.stringify(await readChanges(child, 'feature.txt')), /\+feature\.txt/);
  await assert.rejects(readChanges(child, 'first.txt'), /did not change/);

  // The branch of another child began where that child did, whatever it is called.
  await git(user, ['branch', 'thread/bot-1', head]);
  const author = { workspace: { ...workspace, branch: 'thread/bot-1', baseCommit: first } };
  const written = await branchBase(user, 'thread/bot-1', [author as BotChildLaunch]);
  assert.deepEqual([written.commit, written.since], [head, first]);

  // A writer may add to it while it is open, on a branch of this repository that takes commits.
  const continued = async (more: object, kind: 'implement' | 'review' = 'implement') => {
    const found = await prBase(user, async () => ({ ...(await pr(head)()), ...more }));
    return continuedBranch(user, { kind, from: 'https://github.com/o/r/pull/7' }, found.branch);
  };
  assert.equal(await continued({}), 'feature');
  await assert.rejects(continued({ isCrossRepository: true }), /fork/);
  await assert.rejects(continued({ state: 'MERGED' }), /closed/);
  await assert.rejects(continued({ headRefName: 'main' }), /takes no commits/);
  await assert.rejects(continued({}, 'review'), /Only an implement child/);

  // A repository that was not cloned has no record of origin's default branch.
  await git(user, ['remote', 'set-head', 'origin', '--delete']);
  assert.equal((await branchBase(user, 'thread/bot-1', [])).since, first);
});
