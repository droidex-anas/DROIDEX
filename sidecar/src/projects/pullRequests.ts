import {
  attachFailureLogs,
  ghFailure,
  ghRunner,
  enrichPr,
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
        const json = await viewPr(run, target, cwd);
        if (!details || !cwd) return readPullRequest(json);
        try {
          const snapshot = await enrichPr(run, cwd, json);
          await attachFailureLogs(run, cwd, snapshot.url, snapshot.failures);
          return { ...snapshot, status: 'ok', review: snapshot.reviewDecision ?? '' };
        } catch {
          return readPullRequest(json);
        }
      } catch (error) {
        const status = ghFailure(error);
        if (status) return { status };
        throw error;
      }
    },
  };
}
