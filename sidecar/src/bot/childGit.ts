import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalPrUrl, githubPrUrl } from '@droidex/protocol';
import { git } from '../gitWorktrees.js';
import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { objectValue } from '../values.js';
import type { BotChildLaunch } from './botStore.js';
import { requireNoOwnPrograms } from './childAllowList.js';
import {
  defaultBranch,
  fetchRefs,
  HOOKS_OFF,
  isAncestor,
  isBranchName,
  pushBranch,
  remoteRef,
  remoteRefspec,
} from './childBase.js';

// What a writer does with Git and its pull request. Its sandbox keeps it from
// the repository's Git folder and the network, and hooks a repository keeps
// among its files are ones the child can edit. So DROIDEX runs these steps
// itself, with nothing of the repository's own, and only on the child's branch.

const PUSH_MS = 120_000;
const MERGE_MS = 90_000;
const MAX_ERROR_CHARS = 2_000;
const CONFLICT_MARKER = /^(?:<{7}|>{7}) /m;

type Require = () => void;

/** Writer tool `commit`. */
export async function commitWork(
  { workspace: { cwd, branch } }: BotChildLaunch,
  { message, paths = ['.'] }: { message: string; paths?: string[] },
  requireCurrent: Require,
) {
  await requireNoOwnPrograms(cwd);
  const unsettled = await unsettledFiles(cwd);
  if (unsettled.length > 0)
    throw new Error(`These files still hold conflict markers: ${unsettled.join(', ')}.`);
  const merging = await isMerging(cwd);
  requireCurrent();
  // A merge is committed whole. Anything else takes only what is named, whatever an earlier call left staged.
  if (!merging) await runGit(cwd, ['reset', '--quiet']);
  requireCurrent();
  await runGit(cwd, ['--literal-pathspecs', 'add', '--all', '--', ...paths]);
  requireCurrent();
  await runGit(cwd, ['commit', '--quiet', '-m', message]);
  return { branch, head: await headOf(cwd) };
}

/** Writer tool `branch_update`: merges what origin has of the branch it pushes to, then of the one it targets. */
export async function updateBranch(
  child: BotChildLaunch,
  base: string | undefined,
  requireCurrent: Require,
) {
  const { root, cwd } = child.workspace;
  const target = base ?? (await defaultBranch(root));
  if (target === undefined || !(await isBranchName(root, target)))
    throw new Error('Name the branch your pull request targets in base.');
  await requireNoOwnPrograms(cwd);
  const own = pushBranch(child);
  requireCurrent();
  // Not on origin until it is first pushed.
  const hasOwn = await fetchRefs(root, [remoteRefspec(own)]).then(
    () => true,
    () => false,
  );
  requireCurrent();
  await fetchRefs(root, [remoteRefspec(target)]).catch(() => {
    throw new Error(`origin has no branch ${target}, or it could not be reached.`);
  });
  for (const ref of [...(hasOwn ? [remoteRef(own)] : []), remoteRef(target)]) {
    if (await isAncestor(cwd, ref, 'HEAD')) continue;
    requireCurrent();
    try {
      await runGit(
        cwd,
        ['merge', '--quiet', '--no-edit', '--ff', '--no-overwrite-ignore', ref],
        MERGE_MS,
      );
    } catch (error) {
      const conflicts = await unmergedFiles(cwd);
      if (conflicts.length === 0) throw error;
      const next = 'Settle these files, commit, then call branch_update again.';
      return { merged: false, conflicts, next };
    }
  }
  return { merged: true, head: await headOf(cwd) };
}

/** Writer tool `push`. Never forced, so a branch that moved on origin refuses it. */
export async function pushWork(child: BotChildLaunch, requireCurrent: Require) {
  const { cwd } = child.workspace;
  const branch = pushBranch(child);
  const refs = ['--no-follow-tags', '--recurse-submodules=no', 'origin'];
  requireCurrent();
  try {
    await runGit(cwd, ['push', '--quiet', ...refs, `HEAD:refs/heads/${branch}`], PUSH_MS);
  } catch (error) {
    if (error instanceof Error && /\(fetch first\)|\(non-fast-forward\)/.test(error.message))
      throw new Error(
        `origin’s ${branch} has commits yours lacks. Merge them with branch_update, then push again.`,
      );
    throw error;
  }
  return { branch, head: await headOf(cwd) };
}

export interface PrOpenInput {
  title: string;
  body: string;
  base?: string;
  draft?: boolean;
}

interface OpenPr {
  url: string;
  baseRefName: string;
  isCrossRepository: boolean;
}

/** The open pull request of this branch: `own`, else the one into `base`, opened now unless there is one. */
export async function openPullRequest(
  gh: GhRunner,
  repo: string,
  branch: string,
  { title, body, base, draft }: PrOpenInput,
  own: string | undefined,
  requireCurrent: Require,
): Promise<string> {
  const target = ['-R', repo, `--head=${branch}`];
  const fields = 'url,baseRefName,isCrossRepository';
  const listed = await runGh(gh, ['pr', 'list', ...target, '--state', 'open', '--json', fields]);
  const open = (JSON.parse(listed) as OpenPr[]).filter((pr) => !pr.isCrossRepository);
  const mine = open.find(({ url }) => canonicalPrUrl(url) === own);
  if (mine && base !== undefined && mine.baseRefName !== base)
    throw new Error(`Your pull request is ${mine.url}, into ${mine.baseRefName}. A chat has one.`);
  const found =
    mine ??
    (base === undefined && open.length === 1
      ? open[0]
      : open.find((pr) => pr.baseRefName === base));
  if (found) return found.url;
  if (open.length > 0)
    throw new Error(
      `This branch already has a pull request into ${open.map((pr) => pr.baseRefName).join(', and one into ')}. Name the one that is yours in base.`,
    );
  requireCurrent();
  const printed = await runGh(gh, [
    ...['pr', 'create', ...target, `--title=${title}`, `--body=${body}`],
    ...(base === undefined ? [] : [`--base=${base}`]),
    ...(draft ? ['--draft'] : []),
  ]);
  const url = printed.split(/\s+/).find((word) => githubPrUrl.test(word));
  if (!url) throw new Error('GitHub did not say which pull request it opened. Call pr_open again.');
  return url;
}

export interface PrReplyInput {
  body: string;
  threadId?: string;
  resolve?: boolean;
}

export interface PrUpdateInput {
  title?: string;
  body?: string;
  draft?: boolean;
}

export async function updatePullRequest(
  gh: GhRunner,
  pr: string,
  { title, body, draft }: PrUpdateInput,
  requireCurrent: Require,
): Promise<void> {
  const text = Object.entries({ title, body }).flatMap(([field, value]) =>
    value === undefined ? [] : ['-f', `${field}=${value}`],
  );
  if (text.length > 0) {
    const { hostname, pathname } = new URL(pr);
    const [, owner, name, , number] = pathname.split('/');
    const path = `repos/${owner}/${name}/pulls/${number}`;
    requireCurrent();
    await runGh(gh, ['api', '--hostname', hostname, '-X', 'PATCH', path, ...text]);
  }
  if (draft === undefined) return;
  requireCurrent();
  await runGh(gh, ['pr', 'ready', pr, ...(draft ? ['--undo'] : [])]);
}

const THREAD_PR = `query($id:ID!){
 node(id:$id){... on PullRequestReviewThread{pullRequest{url}}}}`;
const REPLY = `mutation($id:ID!,$body:String!){
 addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){clientMutationId}}`;
const RESOLVE = `mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){clientMutationId}}`;

/** A comment on the pull request, or an answer in one of its review threads. */
export async function replyOnPullRequest(
  gh: GhRunner,
  pr: string,
  { body, threadId, resolve }: PrReplyInput,
  requireCurrent: Require,
): Promise<void> {
  if (threadId === undefined) {
    requireCurrent();
    await runGh(gh, ['pr', 'comment', pr, `--body=${body}`]);
    return;
  }
  const api = ['api', 'graphql', '--hostname', new URL(pr).hostname, '-f', `id=${threadId}`];
  const jq = ['--jq', '.data.node.pullRequest.url // ""'];
  const on = (await runGh(gh, [...api, '-f', `query=${THREAD_PR}`, ...jq])).trim();
  if (!on || canonicalPrUrl(on) !== pr)
    throw new Error('That is not a review thread of your pull request.');
  requireCurrent();
  await runGh(gh, [...api, '-f', `query=${REPLY}`, '-f', `body=${body}`]);
  if (!resolve) return;
  requireCurrent();
  await runGh(gh, [...api, '-f', `query=${RESOLVE}`]);
}

function runGit(cwd: string, args: string[], timeout?: number): Promise<string> {
  return explained(git(cwd, [...HOOKS_OFF, '-c', 'core.quotePath=false', ...args], timeout));
}

function runGh(gh: GhRunner, args: string[]): Promise<string> {
  return explained(gh(args));
}

function explained(step: Promise<string>): Promise<string> {
  return step.catch((error: unknown) => {
    throw new Error(whatItSaid(error));
  });
}

/** What the program printed as it failed, which says more than its command line. */
export function whatItSaid(error: unknown): string {
  const { stderr, stdout, message } = error as { stderr?: string; stdout?: string } & Error;
  const said = [stderr, stdout, message].map((text) => text?.trim()).find(Boolean) ?? 'It failed.';
  return said.slice(0, MAX_ERROR_CHARS);
}

function headOf(cwd: string): Promise<string> {
  return runGit(cwd, ['rev-parse', 'HEAD']);
}

function isMerging(cwd: string): Promise<boolean> {
  return git(cwd, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).then(
    () => true,
    (error: unknown) => {
      // What Git answers when there is none.
      if (objectValue(error)?.code === 1) return false;
      throw error;
    },
  );
}

async function unmergedFiles(cwd: string): Promise<string[]> {
  const listed = await runGit(cwd, ['diff', '--name-only', '--diff-filter=U']);
  return listed.split('\n').filter(Boolean);
}

async function unsettledFiles(cwd: string): Promise<string[]> {
  const files = await Promise.all(
    (await unmergedFiles(cwd)).map(async (file) => {
      // One side may have removed it.
      const text = await readFile(join(cwd, file), 'utf8').catch(() => '');
      return CONFLICT_MARKER.test(text) ? [file] : [];
    }),
  );
  return files.flat();
}
