import { temporaryWorktreeCandidates, type TemporaryWorktreeCandidate } from './worktreeSettings';
import { removeUnusedTemporaryWorktree } from './worktreeCommands';
import { getGitWorktreeCleanupSafety, getGitWorktrees, isWorktreeInUse } from './git';

// Re-read the Git-owned shape at deletion time: a user may have attached a
// branch, locked the checkout, or started using it after the broader scan.
async function temporaryWorktreeStillEligible(
  candidate: TemporaryWorktreeCandidate,
  sessionCwds: Iterable<string>,
): Promise<boolean> {
  const worktrees = await getGitWorktrees(candidate.repositoryRoot, { live: true });
  return temporaryWorktreeCandidates(
    [{ root: candidate.repositoryRoot, worktrees }],
    sessionCwds,
  ).some((current) => current.path === candidate.path);
}

// Cleanup is safe only when the checkout has no uncommitted or unknown ignored
// files and every commit at HEAD is already reachable from the repository
// default ref. Generated dependency/build output is disposable; squash merges
// intentionally fail the ancestry proof and stay for explicit review.
async function temporaryWorktreeIsSafe(candidate: TemporaryWorktreeCandidate): Promise<boolean> {
  const safety = await getGitWorktreeCleanupSafety(candidate.path);
  const ignoredFilesSafe = safety.ignoredFiles === 'none' || safety.ignoredFiles === 'disposable';
  return safety.clean && safety.integrated && ignoredFilesSafe;
}

export type TemporaryWorktreeRemoval = 'removed' | 'removedWithoutReanchor' | 'skipped' | 'failed';

export async function removeTemporaryWorktree(
  candidate: TemporaryWorktreeCandidate,
  getSessionCwds: () => string[],
  subscribe: (listener: () => void) => () => void,
  shouldContinue: () => boolean = () => true,
  interrupt?: AbortSignal,
): Promise<TemporaryWorktreeRemoval> {
  const stillSafeAndUnused = async () => {
    const activeCwds = getSessionCwds();
    if (isWorktreeInUse(candidate.path, activeCwds)) return false;
    if (!(await temporaryWorktreeStillEligible(candidate, activeCwds))) return false;
    return temporaryWorktreeIsSafe(candidate);
  };

  if (!shouldContinue() || !(await stillSafeAndUnused())) return 'skipped';
  // The sidecar rechecks Git safety and owns admission through the actual
  // removal. A renderer suspended here carries no lease or deletion authority.
  if (!shouldContinue() || isWorktreeInUse(candidate.path, getSessionCwds())) return 'skipped';
  const cancellation = new AbortController();
  const abort = () => {
    cancellation.abort();
  };
  if (interrupt?.aborted) abort();
  else interrupt?.addEventListener('abort', abort, { once: true });
  const checkClaims = () => {
    if (!shouldContinue() || isWorktreeInUse(candidate.path, getSessionCwds()))
      cancellation.abort();
  };
  const unsubscribe = subscribe(checkClaims);
  try {
    checkClaims();
    return await removeUnusedTemporaryWorktree(
      candidate.path,
      candidate.repositoryRoot,
      cancellation.signal,
    );
  } finally {
    interrupt?.removeEventListener('abort', abort);
    unsubscribe();
  }
}

export async function safeTemporaryWorktrees(
  candidates: TemporaryWorktreeCandidate[],
): Promise<TemporaryWorktreeCandidate[]> {
  const safe: TemporaryWorktreeCandidate[] = [];
  for (const candidate of candidates) {
    if (await temporaryWorktreeIsSafe(candidate)) safe.push(candidate);
  }
  return safe;
}
