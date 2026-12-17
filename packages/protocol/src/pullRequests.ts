import type { z } from 'zod/v3';
import type { prAutoFixWatchSchema } from './wire/pullRequests.js';

export type PrAutoFixWatch = z.infer<typeof prAutoFixWatchSchema>;

export interface PrAutoFixSet {
  type: 'pr_autofix.set';
  appSessionId: string;
  enabled: boolean;
  prUrl?: string;
  prNumber?: number;
  cwd?: string;
  resetCap?: boolean;
  maxWakes?: number;
}
export type PrAutoFixEvent =
  | { type: 'pr_autofix.snapshot'; prAutoFixWatches: PrAutoFixWatch[] }
  | { type: 'pr_autofix.updated'; appSessionId: string; watch: PrAutoFixWatch | null };

export const githubPrUrl =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/([1-9]\d*)\/?(?:[?#]\S*)?$/i;
export function canonicalPrUrl(url: string) {
  return url
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
    .toLowerCase();
}
