import type { z } from 'zod/v3';
import type { prWatchSchema } from './wire/pullRequests.js';

/** One pull request DROIDEX watches, for every chat that follows it. */
export type PrWatch = z.infer<typeof prWatchSchema>;

/**
 * What a chat asks of a pull request: `notify` follows it and never starts a
 * turn; `fix` also wakes the chat with failing checks and review feedback;
 * `once` wakes it only when the checks of a commit finish or the PR becomes ready
 * to merge; `off` stops following it.
 */
export const PR_WATCH_MODES = ['off', 'notify', 'fix', 'once'] as const;
export type PrWatchMode = (typeof PR_WATCH_MODES)[number];

export interface PrWatchSet {
  type: 'pr_watch.set';
  appSessionId: string;
  mode: PrWatchMode;
  /** Without a PR, `off` and `notify` reach every PR the chat follows, and the others its branch's PR. */
  prUrl?: string;
  prNumber?: number;
  /** Starts the wake count over, which also resumes a paused Auto-fix. */
  resetCap?: boolean;
  maxWakes?: number;
}
export type PrWatchEvent =
  | { type: 'pr_watch.snapshot'; prWatches: PrWatch[] }
  | { type: 'pr_watch.updated'; prUrl: string; watch: PrWatch | null };

/** How a prompt from Auto-fix reads: its PR first and, on the fourth line, what is new on it. */
export const autoFixPrompt =
  /^Auto-fix PR (https:\/\/github\.com\/\S+\/pull\/(\d+)) \(head \S+\)\.\n(?:.*\n){2}(.*)/;

export const githubPrUrl =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/([1-9]\d*)\/?(?:[?#]\S*)?$/i;
export function canonicalPrUrl(url: string) {
  return url
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .toLowerCase();
}
