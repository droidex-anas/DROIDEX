import { git, resolveCommit } from '../gitWorktrees.js';
import type { PrSnapshot } from '../pullRequests/prSnapshot.js';
import type { BotChildLaunch } from './botStore.js';
import { readCheckoutGit } from './childAllowList.js';

// What a child starts from. A reviewer needs the work it reviews and a writer
// the newest base, and the user's own checkout may hold neither.

const FETCH_MS = 20_000;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const MAX_COMMITS = 50;
const MAX_FILES = 300;
const MAX_PATCH_CHARS = 60_000;
const MAX_BUFFER = 8 * 1024 * 1024;

type ReadPr = () => Promise<Pick<PrSnapshot, 'number' | 'headRefOid' | 'baseRefName'>>;

export interface ChildBase {
  /** Where its worktree starts. */
  commit: string;
  /** What that commit is, in the words Home and the child read. */
  name: string;
  /** Where the work at `commit` began: the commit itself when it holds none, absent when Git cannot say. */
  since?: string;
}

export function namesPr(from: string): boolean {
  return /^https?:\/\//i.test(from);
}

/** A pull request as GitHub has it now, with what it changes. */
export async function prBase(root: string, readPr: ReadPr): Promise<ChildBase> {
  const { number, headRefOid, baseRefName } = await readPr();
  const pr = `refs/droidex/pull/${String(number)}`;
  await fetchRefs(root, [
    `+refs/pull/${String(number)}/head:${pr}`,
    ...(baseRefName ? [remoteRefspec(baseRefName)] : []),
  ]).catch(() => {
    throw new Error('That pull request could not be fetched from origin. Try again.');
  });
  const commit = await resolveCommit(root, pr);
  if (!commit || commit !== headRefOid)
    throw new Error('That pull request is not in this checkout’s origin, or it just moved.');
  return {
    commit,
    name: `pull request #${String(number)} at ${short(commit)}`,
    since: await forkPoint(
      root,
      commit,
      baseRefName ? remoteRef(baseRefName) : await defaultBranch(root),
    ),
  };
}

/**
 * A branch, or without one what the user's checkout is on. Origin's copy is used
 * when it only adds to the local one. The user's checkout is never moved.
 */
export async function branchBase(
  root: string,
  from: string | undefined,
  children: readonly BotChildLaunch[],
): Promise<ChildBase> {
  const branch = from ?? (await git(root, ['branch', '--show-current']));
  const start = async (commit: string, name: string) => ({
    commit,
    name: `${name} at ${short(commit)}`,
    since: from === undefined ? commit : await workBegan(root, commit, branch, children),
  });
  if (branch) {
    await git(root, ['check-ref-format', '--branch', branch]).catch(() => {
      throw new Error('Pass a branch name or the full URL of a pull request in from.');
    });
    // Offline, or before the branch is pushed, the local copy is all there is.
    await fetchRefs(root, [remoteRefspec(branch)]).catch(() => undefined);
    const [local, remote] = await Promise.all([
      resolveCommit(root, `refs/heads/${branch}`),
      resolveCommit(root, remoteRef(branch)),
    ]);
    if (remote && remote !== local && (!local || (await isAncestor(root, local, remote))))
      return start(remote, `origin’s ${branch}`);
    if (local) return start(local, branch);
    if (from !== undefined) throw new Error(`This repository has no branch ${branch}.`);
  }
  const head = await resolveCommit(root);
  if (!head) throw new Error('The granted checkout has no commit to start from.');
  return start(head, 'the checkout’s HEAD');
}

/** Where a branch's work began: a child's own base, else where it left the default branch. */
async function workBegan(
  root: string,
  commit: string,
  branch: string,
  children: readonly BotChildLaunch[],
): Promise<string | undefined> {
  const author = children.find(
    ({ workspace }) => workspace.root === root && workspace.branch === branch,
  );
  return author?.workspace.baseCommit ?? (await forkPoint(root, commit, await defaultBranch(root)));
}

/** Whether the child starts from work somebody did, which there is something to read of. */
export function startsInWork({ base, workspace }: Pick<BotChildLaunch, 'base' | 'workspace'>) {
  return base.since !== undefined && base.since !== workspace.baseCommit;
}

/** Reader tool `changes_read`: the files the work changed, or the patch of one. */
export async function readChanges(child: BotChildLaunch, path?: string): Promise<object> {
  const {
    base: { name, since },
    workspace: { cwd, baseCommit: head },
  } = child;
  const read = async (args: string[]) => {
    const text = await readCheckoutGit(cwd, args, MAX_BUFFER);
    if (text === undefined) throw new Error('That could not be read. Read the files themselves.');
    return text;
  };
  if (since === undefined)
    throw new Error(
      'Git does not know which branch this work left, so its changes cannot be listed. Read the files themselves.',
    );
  if (!startsInWork(child))
    return {
      startsAt: name,
      changed: [],
      note: 'This checkout starts where the work does, so there are no changes to read.',
    };
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
  if (path !== undefined) {
    const patch = await read([...diff, since, head, '--', `:(literal)${path}`]);
    if (!patch)
      throw new Error(
        'That file did not change. Call changes_read without a path to list the ones that did.',
      );
    return {
      path,
      patch: patch.slice(0, MAX_PATCH_CHARS),
      ...(patch.length > MAX_PATCH_CHARS && { truncated: true }),
    };
  }
  const [log, stat] = await Promise.all([
    read([
      'log',
      '--oneline',
      '--no-decorate',
      `--max-count=${String(MAX_COMMITS)}`,
      `${since}..${head}`,
    ]),
    read([...diff, '--numstat', '--no-renames', since, head]),
  ]);
  const files = lines(stat);
  return {
    startsAt: name,
    since,
    head,
    commits: lines(log),
    // Added and removed lines, then the path.
    changed: files.slice(0, MAX_FILES),
    ...(files.length > MAX_FILES && { notListed: files.length - MAX_FILES }),
  };
}

function fetchRefs(root: string, refspecs: string[]): Promise<string> {
  return git(
    root,
    [
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      // Only what is named here, whatever else the user's own fetch updates.
      '--refmap=',
      'origin',
      ...refspecs,
    ],
    FETCH_MS,
  );
}

function remoteRef(branch: string): string {
  return `refs/remotes/origin/${branch}`;
}

function remoteRefspec(branch: string): string {
  return `+refs/heads/${branch}:${remoteRef(branch)}`;
}

/** Where `commit` left another branch, when Git knows of both. */
function forkPoint(root: string, commit: string, other: string): Promise<string | undefined> {
  return git(root, ['merge-base', commit, other]).catch(() => undefined);
}

/** Origin's default branch. A repository that was not cloned knows it only by asking. */
async function defaultBranch(root: string): Promise<string> {
  const known = await resolveCommit(root, ORIGIN_HEAD);
  if (known) return ORIGIN_HEAD;
  const answer = await git(root, ['ls-remote', '--symref', 'origin', 'HEAD'], FETCH_MS).catch(
    () => '',
  );
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(answer)?.[1];
  if (!branch) return ORIGIN_HEAD;
  await fetchRefs(root, [remoteRefspec(branch)]).catch(() => undefined);
  return remoteRef(branch);
}

function isAncestor(root: string, older: string, newer: string): Promise<boolean> {
  return git(root, ['merge-base', '--is-ancestor', older, newer]).then(
    () => true,
    () => false,
  );
}

function short(commit: string): string {
  return commit.slice(0, 9);
}

function lines(text: string): string[] {
  return text.split('\n').filter(Boolean);
}
