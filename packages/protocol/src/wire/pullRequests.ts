import { z } from 'zod/v3';
import { githubPrUrl } from '../pullRequests.js';
import { finiteNum, nonEmptyStr, nonNegInt, posInt } from './primitives.js';

export const prAutoFixWatchSchema = z.object({
  appSessionId: nonEmptyStr,
  repoCwd: nonEmptyStr,
  prUrl: z.string().regex(githubPrUrl).optional(),
  prNumber: posInt.optional(),
  enabled: z.boolean(),
  status: z.enum(['watching', 'fixing', 'paused', 'stopped', 'error']),
  maxWakes: posInt.max(10),
  wakesUsed: nonNegInt.max(10),
  pausedReason: z.string().optional(),
  lastError: z.string().optional(),
  lastCheckedAt: nonNegInt.optional(),
  lastWokeAt: nonNegInt.optional(),
  lastTriggerSummary: z.string().optional(),
  headRefOid: z.string().optional(),
  prState: z.enum(['OPEN', 'CLOSED', 'MERGED']).optional(),
  checks: z
    .object({
      passed: nonNegInt,
      failed: nonNegInt,
      pending: nonNegInt,
      failing: z.array(z.string()),
    })
    .optional(),
  unresolvedThreads: nonNegInt.optional(),
});

export const prWatchSchema = z.object({
  /** Canonical, so one PR is one watch however its link was written. */
  prUrl: z.string().regex(githubPrUrl),
  prNumber: posInt,
  /** The chats that follow the PR. */
  chats: z.array(nonEmptyStr),
  title: z.string().optional(),
  /** Unset until GitHub has answered once. */
  prState: z.enum(['OPEN', 'CLOSED', 'MERGED']).optional(),
  isDraft: z.boolean().optional(),
  headRefOid: z.string().optional(),
  checks: z
    .object({
      passed: nonNegInt,
      failed: nonNegInt,
      pending: nonNegInt,
      failing: z.array(z.string()),
    })
    .optional(),
  unresolvedThreads: nonNegInt.optional(),
  lastCheckedAt: nonNegInt.optional(),
  lastError: z.string().optional(),
  /** When something the user should know about last changed, which marks its chats unread. */
  newsAt: nonNegInt.optional(),
  /** The one chat the PR may wake. */
  autoFix: z
    .object({
      appSessionId: nonEmptyStr,
      /** `settling` has news and waits for checks and reviewers to finish. */
      status: z.enum(['watching', 'settling', 'fixing', 'paused']),
      /** Reports the checks once, then turns itself off. */
      once: z.boolean().optional(),
      maxWakes: posInt.max(10),
      wakesUsed: nonNegInt.max(10),
      pausedReason: z.string().optional(),
      /** Why the chat could not be woken; it is tried again. */
      error: z.string().optional(),
    })
    .optional(),
});

export const pullRequestUpdateSchema = z.object({
  url: z.string(),
  number: nonNegInt,
  change: z.enum(['merged', 'closed', 'comment', 'other']),
  from: z.string().optional(),
});

export const timedPullRequestUpdateSchema = z.object({
  ts: finiteNum,
  update: pullRequestUpdateSchema,
});
