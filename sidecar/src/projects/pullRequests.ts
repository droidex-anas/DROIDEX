import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import type { PullRequestSeen } from './types.js';

const execFileAsync = promisify(execFile);

const reading = z.object({
  number: z.number().int().optional(),
  url: z.string().min(1).optional(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean().optional(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']).optional(),
  reviewDecision: z.string().nullable(),
  statusCheckRollup: z.array(
    z.union([
      z.object({
        name: z.string().optional(),
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
      z.object({ context: z.string().optional(), state: z.string() }),
    ]),
  ),
});

export type PullRequestReading =
  | ReturnType<typeof readPullRequest>
  | { status: 'no-gh' | 'signed-out' | 'no-pr' };

export interface PullRequestPort {
  view(target: string, cwd?: string): Promise<PullRequestReading>;
}

const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const PENDING = new Set(['PENDING', 'EXPECTED']);

export function readPullRequest(json: string) {
  const { state, reviewDecision, statusCheckRollup, number, url, isDraft, mergeable } =
    reading.parse(JSON.parse(json));
  const counts = { passed: 0, failed: 0, pending: 0, failing: new Array<string>() };
  for (const check of statusCheckRollup) {
    const result = outcome(check);
    if (FAILED.has(result)) {
      counts.failed++;
      const name = 'state' in check ? check.context : check.name;
      if (name && counts.failing.length < 10) counts.failing.push(name);
    } else if (PENDING.has(result)) counts.pending++;
    else counts.passed++;
  }
  let checks: PullRequestSeen['checks'] = 'passed';
  if (counts.failed) checks = 'failed';
  else if (counts.pending) checks = 'pending';
  const summary = { status: 'ok' as const, state, checks, review: reviewDecision ?? '' };
  if (number === undefined || url === undefined || isDraft === undefined || mergeable === undefined)
    return summary;
  return { ...summary, number, url, isDraft, mergeable, counts };
}

/** A check run reports a conclusion once completed; a status context reports its state directly. */
function outcome(check: z.infer<typeof reading>['statusCheckRollup'][number]): string {
  if ('state' in check) return check.state;
  return check.status === 'COMPLETED' ? (check.conclusion ?? 'FAILURE') : 'PENDING';
}

/** The GitHub CLI at `gh`, or the first one on PATH. */
export function ghPullRequests(gh = 'gh'): PullRequestPort {
  return {
    async view(target, cwd) {
      try {
        const { stdout } = await execFileAsync(
          gh,
          [
            'pr',
            'view',
            target,
            '--json',
            'number,url,state,isDraft,mergeable,reviewDecision,statusCheckRollup',
          ],
          { cwd, timeout: 30_000 },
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
