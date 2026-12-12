import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import type { PullRequestSeen } from './types.js';

const execFileAsync = promisify(execFile);

/** What a pull request shows, reduced to what a wake decides on. */
export type PullRequestReading =
  | {
      status: 'ok';
      state: 'OPEN' | 'MERGED' | 'CLOSED';
      checks: PullRequestSeen['checks'];
      review: string;
    }
  | { status: 'no-gh' | 'signed-out' | 'no-pr' };

/** The one read-only GitHub call a Project makes: polling a pull request. */
export interface PullRequestPort {
  view(url: string): Promise<PullRequestReading>;
}

const reading = z.object({
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  reviewDecision: z.string().nullable(),
  statusCheckRollup: z.array(
    z.union([
      z.object({ status: z.string(), conclusion: z.string().nullable() }),
      z.object({ state: z.string() }),
    ]),
  ),
});

const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const PENDING = new Set(['PENDING', 'EXPECTED']);

/** Reads `gh pr view --json state,reviewDecision,statusCheckRollup`. Neutral and skipped checks count as passed. */
export function readPullRequest(json: string): PullRequestReading {
  const { state, reviewDecision, statusCheckRollup } = reading.parse(JSON.parse(json));
  const outcomes = statusCheckRollup.map(outcome);
  let checks: PullRequestSeen['checks'] = 'passed';
  if (outcomes.some((known) => FAILED.has(known))) checks = 'failed';
  else if (outcomes.some((known) => PENDING.has(known))) checks = 'pending';
  return { status: 'ok', state, checks, review: reviewDecision ?? '' };
}

/** A check run reports a conclusion once completed; a status context reports its state directly. */
function outcome(check: z.infer<typeof reading>['statusCheckRollup'][number]): string {
  if ('state' in check) return check.state;
  return check.status === 'COMPLETED' ? (check.conclusion ?? 'FAILURE') : 'PENDING';
}

/** The GitHub CLI at `gh`, or the first one on PATH. */
export function ghPullRequests(gh = 'gh'): PullRequestPort {
  return {
    async view(url) {
      try {
        const { stdout } = await execFileAsync(
          gh,
          ['pr', 'view', url, '--json', 'state,reviewDecision,statusCheckRollup'],
          { timeout: 30_000 },
        );
        return readPullRequest(stdout);
      } catch (error) {
        const failure = ghFailure(error);
        if (failure) return { status: failure };
        throw error;
      }
    },
  };
}

function ghFailure(error: unknown): 'no-gh' | 'signed-out' | 'no-pr' | undefined {
  if (!(error instanceof Error)) return undefined;
  if ('code' in error && error.code === 'ENOENT') return 'no-gh';
  const stderr = 'stderr' in error ? String(error.stderr) : '';
  if (/gh auth login|not logged in/i.test(stderr)) return 'signed-out';
  if (/no pull requests? found|could not resolve to a pullrequest/i.test(stderr)) return 'no-pr';
  return undefined;
}
