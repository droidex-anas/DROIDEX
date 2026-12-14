import {
  attachFailureLogs,
  ghFailure,
  ghRunner,
  readPrSnapshot,
  readPullRequest,
  viewPr,
  type PrSnapshot,
} from '../pullRequests/prSnapshot.js';
export { readPullRequest };
export type PullRequestReading =
  | ReturnType<typeof readPullRequest>
  | (PrSnapshot & { status: 'ok'; review: string })
  | { status: 'no-gh' | 'signed-out' | 'no-pr' };
export interface PullRequestPort {
  view(target: string, cwd?: string, details?: boolean): Promise<PullRequestReading>;
}
export function ghPullRequests(gh = 'gh'): PullRequestPort {
  const run = ghRunner(gh);
  return {
    async view(target, cwd, details) {
      try {
        if (details && cwd) {
          const snapshot = await readPrSnapshot(run, cwd, target);
          await attachFailureLogs(run, cwd, snapshot.url, snapshot.failures);
          return { ...snapshot, status: 'ok', review: snapshot.reviewDecision ?? '' };
        }
        return readPullRequest(await viewPr(run, target, cwd));
      } catch (error) {
        const status = ghFailure(error);
        if (status) return { status };
        throw error;
      }
    },
  };
}
