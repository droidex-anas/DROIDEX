import {
  temporaryWorktreeCandidates,
  uniqueWorktreeRepositories,
  type TemporaryWorktreeCandidate,
} from './worktreeSettings';
import type { GitWorktree } from '../types/vcs';
import { prepareWorktreeRemoval, reanchorSessionsForWorktreeRemoval } from './commands';
import {
  getGitWorktreeCleanupSafety,
  getGitWorktrees,
  isWorktreeInUse,
  removeGitWorktree,
} from './git';

const AUTOMATIC_CLEANUP_STORAGE_KEY = 'droid-worktree-automatic-cleanup-v1';
export const AUTOMATIC_CLEANUP_PREFERENCE_CHANGED = 'droid-worktree-automatic-cleanup-changed';

function localStorageOrUndefined(): Storage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}

// Temporary means disposable by default. The setting is an opt-out for users
// who keep even clean detached checkouts around for inspection or reuse.
export function automaticWorktreeCleanupEnabled(): boolean {
  try {
    return localStorageOrUndefined()?.getItem(AUTOMATIC_CLEANUP_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAutomaticWorktreeCleanupEnabled(enabled: boolean): void {
  try {
    localStorageOrUndefined()?.setItem(AUTOMATIC_CLEANUP_STORAGE_KEY, enabled ? 'on' : 'off');
    window.dispatchEvent(new Event(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED));
  } catch {
    // A full or unavailable localStorage must not break the settings surface.
  }
}

export async function cleanupRepositoriesForCwds(
  cwds: readonly string[],
): Promise<{ root: string; worktrees: GitWorktree[] }[]> {
  const candidates = await Promise.all(
    cwds.map(async (cwd) => ({ cwd, worktrees: await getGitWorktrees(cwd) })),
  );
  return uniqueWorktreeRepositories(candidates);
}

// Re-read the Git-owned shape at deletion time: a user may have attached a
// branch, locked the checkout, or started using it after the broader scan.
export async function temporaryWorktreeStillEligible(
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
export async function temporaryWorktreeIsSafe(
  candidate: TemporaryWorktreeCandidate,
): Promise<boolean> {
  const safety = await getGitWorktreeCleanupSafety(candidate.path);
  const ignoredFilesSafe = safety.ignoredFiles === 'none' || safety.ignoredFiles === 'disposable';
  return safety.clean && safety.integrated && ignoredFilesSafe;
}

export type TemporaryWorktreeRemoval = 'removed' | 'removedWithoutReanchor' | 'skipped' | 'failed';

export async function removeTemporaryWorktree(
  candidate: TemporaryWorktreeCandidate,
  getSessionCwds: () => string[],
  shouldContinue: () => boolean = () => true,
): Promise<TemporaryWorktreeRemoval> {
  const stillSafeAndUnused = async () => {
    const activeCwds = getSessionCwds();
    if (isWorktreeInUse(candidate.path, activeCwds)) return false;
    if (!(await temporaryWorktreeStillEligible(candidate, activeCwds))) return false;
    return temporaryWorktreeIsSafe(candidate);
  };

  if (!shouldContinue() || !(await stillSafeAndUnused())) return 'skipped';
  let releaseRemovalBlock: (() => void) | undefined;
  try {
    // The sidecar lease drains in-flight opens, releases retirable warm
    // runtimes, and blocks new opens until Git removal has finished.
    releaseRemovalBlock = await prepareWorktreeRemoval(candidate.path);
  } catch {
    return 'skipped';
  }

  try {
    if (!shouldContinue() || !(await stillSafeAndUnused())) return 'skipped';
    const result = await removeGitWorktree(candidate.repositoryRoot, {
      path: candidate.path,
      force: false,
    });
    if (!result.ok) return 'failed';
    try {
      await reanchorSessionsForWorktreeRemoval(candidate.path, candidate.repositoryRoot);
      return 'removed';
    } catch {
      return 'removedWithoutReanchor';
    }
  } finally {
    releaseRemovalBlock();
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
