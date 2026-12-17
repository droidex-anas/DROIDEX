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
