export interface PrAutoFixWatch {
  appSessionId: string;
  repoCwd: string;
  prUrl?: string;
  prNumber?: number;
  enabled: boolean;
  status: 'watching' | 'fixing' | 'paused' | 'stopped' | 'error';
  maxWakes: number;
  wakesUsed: number;
  pausedReason?: string;
  lastError?: string;
  lastCheckedAt?: number;
  lastWokeAt?: number;
  lastTriggerSummary?: string;
  headRefOid?: string;
  prState?: 'OPEN' | 'CLOSED' | 'MERGED';
  checks?: { passed: number; failed: number; pending: number; failing: string[] };
  unresolvedThreads?: number;
}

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
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function validChecks(v: unknown): boolean {
  return (
    record(v) &&
    count(v.passed) &&
    count(v.failed) &&
    count(v.pending) &&
    Array.isArray(v.failing) &&
    v.failing.every((name: unknown) => typeof name === 'string')
  );
}
export function isPrAutoFixWatch(w: unknown): w is PrAutoFixWatch {
  return (
    record(w) &&
    typeof w.appSessionId === 'string' &&
    !!w.appSessionId &&
    typeof w.repoCwd === 'string' &&
    !!w.repoCwd &&
    typeof w.enabled === 'boolean' &&
    typeof w.status === 'string' &&
    ['watching', 'fixing', 'paused', 'stopped', 'error'].includes(w.status) &&
    count(w.maxWakes) &&
    w.maxWakes >= 1 &&
    w.maxWakes <= 10 &&
    count(w.wakesUsed) &&
    w.wakesUsed <= 10 &&
    (w.prUrl === undefined || (typeof w.prUrl === 'string' && githubPrUrl.test(w.prUrl))) &&
    (w.prNumber === undefined || (count(w.prNumber) && w.prNumber > 0)) &&
    (w.prState === undefined ||
      w.prState === 'OPEN' ||
      w.prState === 'CLOSED' ||
      w.prState === 'MERGED') &&
    [w.lastCheckedAt, w.lastWokeAt, w.unresolvedThreads].every(
      (v) => v === undefined || count(v),
    ) &&
    [w.lastTriggerSummary, w.lastError, w.headRefOid, w.pausedReason].every(
      (v) => v === undefined || typeof v === 'string',
    ) &&
    (w.checks === undefined || validChecks(w.checks))
  );
}
