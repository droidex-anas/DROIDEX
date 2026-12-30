import { z } from 'zod';

import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { defaultBranches, type PullRequestMerge } from './gateNet.js';

/** An agent waits meanwhile. */
const LOOKUP_MS = 10_000;

const prUrl = /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)$/;
const branches = z.tuple([z.string().min(1), z.string().min(1)]);

/**
 * Whether GitHub says that each of these pull requests merges into a branch that
 * is neither `main`, `master` nor its repository's own default. Without a clear
 * answer it is false, which leaves the merge with the user.
 */
export async function mergesElsewhere(
  gh: GhRunner,
  merges: readonly PullRequestMerge[],
): Promise<boolean> {
  const signal = AbortSignal.timeout(LOOKUP_MS);
  // gh finds the pull request as the merge itself will.
  const urlOf = ({ pr, repo, cwd }: PullRequestMerge) => {
    if (pr && !repo && prUrl.test(pr)) return pr;
    const named = [...(repo ? ['-R', repo] : []), ...(pr ? ['--', pr] : [])];
    return gh(['pr', 'view', '--json', 'url', '--jq', '.url', ...named], cwd, signal);
  };
  const isElsewhere = async (merge: PullRequestMerge) => {
    const url = await urlOf(merge);
    const [, host, path, number] = prUrl.exec(url.trim()) ?? [];
    if (!number) return false;
    const endpoint = `repos/${path}/pulls/${number}`;
    const fields = '[.base.ref, .base.repo.default_branch]';
    const read = await gh(['api', '--hostname', host, endpoint, '--jq', fields], merge.cwd, signal);
    const [base, defaultBranch] = branches.parse(JSON.parse(read));
    return !defaultBranches({ defaultBranch }).includes(base);
  };
  try {
    return (await Promise.all(merges.map(isElsewhere))).every(Boolean);
  } catch {
    return false;
  }
}
