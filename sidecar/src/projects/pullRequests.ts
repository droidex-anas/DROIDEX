import { ghFailure, ghRunner, readPullRequest, viewPr } from '../pullRequests/prSnapshot.js';
export { readPullRequest };
export type PullRequestReading =
  | ReturnType<typeof readPullRequest>
  | { status: 'no-gh' | 'signed-out' | 'no-pr' };
export interface PullRequestPort {
  view(target: string, cwd?: string): Promise<PullRequestReading>;
}
export function ghPullRequests(gh = 'gh'): PullRequestPort {
  const run = ghRunner(gh);
  return {
    async view(target, cwd) {
      try {
        return readPullRequest(await viewPr(run, target, cwd));
      } catch (error) {
        const status = ghFailure(error);
        if (status) return { status };
        throw error;
      }
    },
  };
}
