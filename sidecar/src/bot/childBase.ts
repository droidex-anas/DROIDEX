import { git, HOOKS_OFF, resolveCommit } from '../gitWorktrees.js';
import type { BotChildKind } from '@droidex/protocol';
import { defaultBranches } from '../projects/gateNet.js';
import type { PrSnapshot } from '../pullRequests/prSnapshot.js';
import type { BotChildLaunch } from './botStore.js';
import { readCheckoutGit } from './checkoutGit.js';

// What a child starts from. A reviewer needs the work it reviews and a writer
// the newest base, and the user's own checkout may hold neither.

const FETCH_MS = 20_000;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const MAX_COMMITS = 50;
const MAX_FILES = 300;
const MAX_PATCH_CHARS = 60_000;
const MAX_BUFFER = 8 * 1024 * 1024;

type ReadPr = () => Promise<
  Pick<
    PrSnapshot,
    'number' | 'headRefOid' | 'baseRefName' | 'state' | 'headRefName' | 'isCrossRepository'
  >
>;

interface ChildBase {
  /** Where its worktree starts. */
  commit: string;
  /** What that commit is, in the words Home and the child read. */
  name: string;
  /** The branch of origin it is on, when a writer may add to it. */
  branch?: string;
  /** Where the work at `commit` began: the commit itself when it holds none, absent when Git cannot say. */
  since?: string;
}

export function namesPr(from: string): boolean {
  return /^https?:\/\//i.test(from);
}

/** A pull request as GitHub has it now, with what it changes. */
export async function prBase(root: string, readPr: ReadPr): Promise<ChildBase> {
  const { number, headRefOid, baseRefName, headRefName, isCrossRepository, state } = await readPr();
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
    ...(state === 'OPEN' && !isCrossRepository && { branch: headRefName }),
    since: await (baseRefName
      ? forkPoint(root, commit, remoteRef(baseRefName))
      : leftDefault(root, commit)),
  };
}

/**
 * A branch, or without one what the user's checkout is on. Origin's copy is used
 * when it only adds to the local one, and always for a branch named `origin/…`.
 * The user's checkout is never moved.
 */
export async function branchBase(
  root: string,
  from: string | undefined,
  children: readonly BotChildLaunch[],
): Promise<ChildBase> {
  const ofOrigin = /^origin\/(.+)$/.exec(from ?? '')?.[1];
  const named = ofOrigin ?? from;
  const branch = named ?? (await git(root, ['branch', '--show-current']));
  const start = async (commit: string, name: string) => ({
    commit,
    name: `${name} at ${short(commit)}`,
    branch: named,
    since: from === undefined ? commit : await workBegan(root, commit, branch, children),
  });
  if (branch) {
    if (!(await isBranchName(root, branch))) throw new Error(`${branch} is not a branch name.`);
    // Offline, or before the branch is pushed, the local copy is all there is.
    await fetchRefs(root, [remoteRefspec(branch)]).catch(() => undefined);
    const [local, remote] = await Promise.all([
      ofOrigin ? undefined : resolveCommit(root, `refs/heads/${branch}`),
      resolveCommit(root, remoteRef(branch)),
    ]);
    if (remote && remote !== local && (!local || (await isAncestor(root, local, remote))))
      return start(remote, `origin’s ${branch}`);
    if (local) return start(local, branch);
    if (from !== undefined) throw new Error(`This repository has no branch ${from}.`);
  }
  const head = await resolveCommit(root);
  if (!head) throw new Error('The granted checkout has no commit to start from.');
  return start(head, 'the checkout’s HEAD');
}

/** The branch of origin a writer adds to in place of its own, as Home asked with `continue`. */
export async function continuedBranch(
  root: string,
  { kind, from }: { kind: BotChildKind; from?: string },
  branch: string | undefined,
): Promise<string> {
  if (kind !== 'implement' || from === undefined)
    throw new Error('Only an implement child can continue work, which from has to name.');
  if (branch === undefined)
    throw new Error(
      'That pull request is closed or comes from a fork, so nobody can add to it from here. Start from it without continue.',
    );
  const current = await askDefault(root);
  if (current === undefined)
    throw new Error(
      `origin did not say which branch is its default, so ${branch} cannot be continued now. Try again, or start from it without continue.`,
    );
  if (defaultBranches({ defaultBranch: current }).includes(branch))
    throw new Error(`${branch} takes no commits directly. Start from it without continue.`);
  return branch;
}

/** Where a branch's work began: a child's own base, else where it left the default branch. */
async function workBegan(
  root: string,
  commit: string,
  branch: string,
  children: readonly BotChildLaunch[],
): Promise<string | undefined> {
  const author = children.find(
    (child) => child.workspace.root === root && pushBranch(child) === branch,
  )?.workspace;
  return author && 'baseCommit' in author ? author.baseCommit : leftDefault(root, commit);
}

/** The branch of its worktree, which holds its newest commit whether or not it is pushed. */
export function branchOf({ workspace }: Pick<BotChildLaunch, 'workspace'>): string | undefined {
  return 'branch' in workspace ? workspace.branch : undefined;
}

/** The branch of origin a writer's commits go to: its own, unless it continues another. Outside Git there is none. */
export function pushBranch({
  workspace,
  continues,
}: Pick<BotChildLaunch, 'workspace' | 'continues'>): string | undefined {
  return continues ?? branchOf({ workspace });
}

/** Whether the child starts from work somebody did, which there is something to read of. */
export function startsInWork({ base, workspace }: Pick<BotChildLaunch, 'base' | 'workspace'>) {
  return (
    base.since !== undefined && 'baseCommit' in workspace && base.since !== workspace.baseCommit
  );
}

/**
 * Brings the checkout of a reader, on its own branch, to the newest commit of `branch`, and returns
 * that. Git refuses when it would overwrite an edit there, and no other branch moves.
 */
export async function catchUp(reader: BotChildLaunch, branch: string): Promise<string> {
  const { cwd } = reader.workspace;
  const own = branchOf(reader);
  if (own === undefined) throw new Error('This folder is not in Git. Read the files themselves.');
  const newest = await resolveCommit(cwd, `refs/heads/${branch}`);
  await git(cwd, [
    ...HOOKS_OFF,
    'checkout',
    '--quiet',
    '--no-overwrite-ignore',
    '--no-track',
    '-B',
    own,
    newest,
  ]);
  return newest;
}

/** Reader tool `changes_read`: the files the work changed, or the patch of one. `later` is a stretch of it that came after the child started. */
export async function readChanges(
  child: BotChildLaunch,
  path?: string,
  later?: { since: string; head: string },
): Promise<object> {
  const { base, workspace } = child;
  const { name } = base;
  const since = later?.since ?? base.since;
  if (since === undefined || !('baseCommit' in workspace))
    throw new Error(
      'Git does not know which branch this work left, so its changes cannot be listed. Read the files themselves.',
    );
  const { cwd } = workspace;
  const read = async (args: string[]) => {
    const text = await readCheckoutGit(cwd, args, MAX_BUFFER);
    if (text === undefined) throw new Error('That could not be read. Read the files themselves.');
    return text;
  };
  const head = later?.head ?? workspace.baseCommit;
  if (!later && !startsInWork(child))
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
      ...HOOKS_OFF,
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

/** Whether `branch` is one branch's literal name, not a pattern or a way to look one up. */
async function isBranchName(root: string, branch: string): Promise<boolean> {
  return (await git(root, ['check-ref-format', '--branch', branch]).catch(() => '')) === branch;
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
async function defaultBranch(root: string): Promise<string | undefined> {
  const known = await git(root, ['symbolic-ref', '--short', ORIGIN_HEAD]).catch(() => '');
  return known ? known.slice('origin/'.length) : await askDefault(root);
}

/** As origin has it now. The copy a clone keeps stays behind when the branch is renamed. */
async function askDefault(root: string): Promise<string | undefined> {
  const answer = await git(root, ['ls-remote', '--symref', 'origin', 'HEAD'], FETCH_MS).catch(
    () => '',
  );
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(answer)?.[1];
}

/** Where `commit` left origin's default branch. */
async function leftDefault(root: string, commit: string): Promise<string | undefined> {
  const branch = await defaultBranch(root);
  if (branch === undefined) return undefined;
  if (!(await resolveCommit(root, remoteRef(branch))))
    await fetchRefs(root, [remoteRefspec(branch)]).catch(() => undefined);
  return forkPoint(root, commit, remoteRef(branch));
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
  return text.split(/\r?\n/).filter(Boolean);
}
