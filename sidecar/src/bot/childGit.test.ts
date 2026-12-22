import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import type { BotChildLaunch } from './botStore.js';
import { branchBase, continuedBranch, prBase } from './childBase.js';
import {
  commitWork,
  openPullRequest,
  pushWork,
  replyOnPullRequest,
  updateBranch,
  updatePullRequest,
} from './childGit.js';

const current = () => undefined;
const PR = 'https://github.com/o/r/pull/42';

/** A child's worktree of the user's checkout, and a colleague who shares its origin. */
async function repositories(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-git-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [origin, root, cwd, colleague] = ['origin.git', 'user', 'child', 'colleague'].map((name) =>
    join(dir, name),
  );
  const identify = async (repo: string) => {
    await git(repo, ['config', 'user.name', 'Bot Test']);
    await git(repo, ['config', 'user.email', 'bot@example.com']);
  };
  const write = (repo: string, file: string, text: string) => writeFile(join(repo, file), text);
  await git(dir, ['init', '--quiet', '--bare', '-b', 'main', origin]);
  await git(dir, ['clone', '--quiet', origin, colleague]);
  await identify(colleague);
  await write(colleague, 'app.txt', 'one\n');
  await git(colleague, ['add', '.']);
  await git(colleague, ['commit', '--quiet', '-m', 'first']);
  await git(colleague, ['push', '--quiet', 'origin', 'HEAD:main']);
  await git(dir, ['clone', '--quiet', origin, root]);
  await identify(root);
  const branch = 'thread/bot-1';
  await git(root, ['worktree', 'add', '--quiet', '-b', branch, cwd]);
  const child = { workspace: { root, cwd, branch } } as BotChildLaunch;
  /** The colleague changes a file on a branch of origin. */
  const lands = async (on: string, file: string, text: string) => {
    await git(colleague, ['fetch', '--quiet', 'origin']);
    await git(colleague, ['checkout', '--quiet', '--detach', `origin/${on}`]);
    await write(colleague, file, text);
    await git(colleague, ['add', '.']);
    await git(colleague, ['commit', '--quiet', '-m', `${file} on ${on}`]);
    await git(colleague, ['push', '--quiet', 'origin', `HEAD:refs/heads/${on}`]);
    return git(colleague, ['rev-parse', 'HEAD']);
  };
  const onOrigin = (ref: string) => git(origin, ['rev-parse', ref]);
  return { root, cwd, child, branch, write, lands, onOrigin };
}

test('a writer commits what it names and pushes only its own branch, running nothing the repository keeps', async (t) => {
  const { root, cwd, child, branch, write, onOrigin } = await repositories(t);
  const main = await onOrigin('main');
  // The repository keeps its hooks among files the child may edit.
  await mkdir(join(cwd, 'hooks'));
  for (const hook of ['pre-commit', 'pre-push', 'post-merge']) {
    await write(cwd, `hooks/${hook}`, `#!/bin/sh\necho ran > "${cwd}/ran"\nexit 1\n`);
    await chmod(join(cwd, 'hooks', hook), 0o755);
  }
  await git(root, ['config', 'core.hooksPath', 'hooks']);
  await write(cwd, 'app.txt', 'two\n');
  await write(cwd, 'notes.txt', 'later\n');
  // Left staged by a commit that a pause cut short.
  await git(cwd, ['add', 'notes.txt']);

  const { head } = await commitWork(child, { message: 'Two', paths: ['app.txt'] }, current);
  assert.equal(await git(cwd, ['show', '--name-only', '--format=%s', 'HEAD']), 'Two\n\napp.txt');
  assert.deepEqual(await pushWork(child, current), { branch, head });
  assert.equal(await onOrigin(branch), head);
  assert.equal(await onOrigin('main'), main);
  await assert.rejects(readFile(join(cwd, 'ran')), { code: 'ENOENT' });

  await commitWork(child, { message: 'The rest' }, current);
  await assert.rejects(commitWork(child, { message: 'Again' }, current), /nothing to commit/);
  const stopped = () => {
    throw new Error('stopped');
  };
  await assert.rejects(pushWork(child, stopped), /stopped/);
  assert.equal(await onOrigin(branch), head);

  await git(root, ['config', 'filter.lfs.clean', 'git-lfs clean -- %f']);
  await updateBranch(child, 'main', current);
  await git(root, ['config', 'filter.own.clean', './clean.sh']);
  await assert.rejects(commitWork(child, { message: 'Own' }, current), /filter\.own\.clean/);
  await assert.rejects(updateBranch(child, 'main', current), /filter\.own\.clean/);
});

test('a writer brings in newer work, settles conflicts and pushes without force', async (t) => {
  const { cwd, child, branch, write, lands, onOrigin } = await repositories(t);
  await write(cwd, 'app.txt', 'mine\n');
  await commitWork(child, { message: 'Mine' }, current);
  await pushWork(child, current);
  const review = await lands(branch, 'review.txt', 'suggested\n');
  await write(cwd, 'more.txt', 'more\n');
  await commitWork(child, { message: 'More' }, current);
  await assert.rejects(pushWork(child, current), /branch_update/);
  assert.equal(await onOrigin(branch), review);

  await lands('main', 'app.txt', 'theirs\n');
  const update = await updateBranch(child, undefined, current);
  assert.deepEqual('conflicts' in update && update.conflicts, ['app.txt']);
  assert.equal(await readFile(join(cwd, 'review.txt'), 'utf8'), 'suggested\n');
  await assert.rejects(commitWork(child, { message: 'Merge' }, current), /conflict markers: app/);
  await write(cwd, 'app.txt', 'both\n');
  await commitWork(child, { message: 'Merge main' }, current);
  assert.equal((await updateBranch(child, 'main', current)).merged, true);
  const { head } = await pushWork(child, current);
  assert.equal(await onOrigin(branch), head);
  await assert.rejects(updateBranch(child, 'missing', current), /no branch missing/);
  await assert.rejects(updateBranch(child, '*', current), /Name the branch/);
});

test('a writer that continues a pull request adds to its branch from a worktree of its own', async (t) => {
  const { root, cwd, child, write, lands, onOrigin } = await repositories(t);
  await git(root, ['push', '--quiet', 'origin', 'HEAD:refs/heads/feature']);
  const headRefOid = await lands('feature', 'feature.txt', 'half\n');
  await git(root, ['fetch', '--quiet', 'origin']);
  await git(root, ['push', '--quiet', 'origin', `${headRefOid}:refs/pull/7/head`]);
  const pr = { number: 7, headRefOid, baseRefName: 'main', state: 'OPEN' as const };
  const base = (more: object) =>
    prBase(root, () => Promise.resolve({ ...pr, headRefName: 'feature', ...more }));
  const continues = (branch: string | undefined, kind: 'implement' | 'review' = 'implement') =>
    continuedBranch(root, { kind, from: PR }, branch);

  const { branch, commit } = await base({ isCrossRepository: false });
  assert.equal(await continues(branch), 'feature');
  await assert.rejects(continues((await base({ isCrossRepository: true })).branch), /fork/);
  await assert.rejects(continues((await base({ state: 'MERGED' })).branch), /closed/);
  await assert.rejects(continues((await branchBase(root, 'main', [])).branch), /takes no commits/);
  await assert.rejects(continues(branch, 'review'), /Only an implement child/);

  await git(cwd, ['reset', '--quiet', '--hard', commit]);
  await write(cwd, 'feature.txt', 'whole\n');
  const own = { ...child, continues: 'feature' };
  const { head } = await commitWork(own, { message: 'Finish' }, current);
  assert.deepEqual(await pushWork(own, current), { branch: 'feature', head });
  assert.equal(await onOrigin('feature'), head);
  await assert.rejects(onOrigin(child.workspace.branch));
});

test('a branch gets one pull request, and a reply reaches only its own threads', async () => {
  const calls: string[][] = [];
  const OTHER = 'https://github.com/o/r/pull/9';
  let open: object[] = [{ url: OTHER, baseRefName: 'next', isCrossRepository: true }];
  const gh = (args: string[]) => {
    calls.push(args);
    if (args[1] === 'list') return Promise.resolve(JSON.stringify(open));
    if (args[1] === 'create') return Promise.resolve(`Creating pull request\n${PR}\n`);
    if (args.includes('--jq')) return Promise.resolve(`${OTHER}\n`);
    return Promise.reject(Object.assign(new Error('Command failed: gh'), { stderr: 'HTTP 403\n' }));
  };
  const input = { title: '--fill', body: 'Why', base: 'next', draft: true };
  const opened = (base?: string, own?: string) =>
    openPullRequest(gh, 'github.com/o/r', 'thread/bot-1', { ...input, base }, own, current);
  assert.equal(await opened('next'), PR);
  assert.deepEqual(calls[1].slice(4), [
    '--head=thread/bot-1',
    '--title=--fill',
    '--body=Why',
    '--base=next',
    '--draft',
  ]);
  open = [{ url: PR, baseRefName: 'main', isCrossRepository: false }];
  assert.equal(await opened(), PR);
  await assert.rejects(opened('next'), /already has a pull request into main\. /);
  open.push({ url: OTHER, baseRefName: 'next', isCrossRepository: false });
  assert.equal(await opened('next'), OTHER);
  await assert.rejects(opened(), /into main, and one into next/);
  assert.equal(await opened(undefined, PR), PR);
  await assert.rejects(opened('next', PR), /into main\. A chat has one/);
  assert.equal(calls.filter(([, verb]) => verb === 'create').length, 1);

  await assert.rejects(
    updatePullRequest(gh, PR, { body: '@/etc/passwd' }, current),
    /^Error: HTTP 403$/,
  );
  assert.deepEqual(calls.at(-1)?.slice(-3), ['repos/o/r/pulls/42', '-f', 'body=@/etc/passwd']);
  await assert.rejects(replyOnPullRequest(gh, PR, { body: 'Done' }, current), /^Error: HTTP 403$/);
  assert.deepEqual(calls.at(-1), ['pr', 'comment', PR, '--body=Done']);
  await assert.rejects(
    replyOnPullRequest(gh, PR, { body: 'Done', threadId: 'T_9' }, current),
    /not a review thread of your pull request/,
  );
});
