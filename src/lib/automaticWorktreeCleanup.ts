import type { AppState, useStoreApi } from '../hooks/useStore';
import type { GitWorktree } from '../types/vcs';
import { getGitWorktrees } from './git';
import { toast } from './toast';
import { removeTemporaryWorktree, safeTemporaryWorktrees } from './worktreeCleanup';
import {
  AUTOMATIC_CLEANUP_PREFERENCE_CHANGED,
  automaticWorktreeCleanupEnabled,
} from './worktreeCleanupPreference';
import { cleanupActiveCwds } from './worktreeCleanupOwnership';
import { temporaryWorktreeCandidates, uniqueWorktreeRepositories } from './worktreeSettings';

const SCAN_DEBOUNCE_MS = 1200;
const PERIODIC_SCAN_MS = 10 * 60 * 1000;

type CleanupStore = ReturnType<typeof useStoreApi>;

function cleanupSnapshot(state: AppState): {
  connection: AppState['connection'];
  workspacesKey: string;
  activeCwds: Set<string>;
} {
  return {
    connection: state.connection,
    workspacesKey: [...state.workspaceCwds].sort().join('\0'),
    activeCwds: new Set(cleanupActiveCwds(state)),
  };
}

interface CandidateRemoval {
  removed: boolean;
  stop: boolean;
}

async function cleanupRepositoriesForCwds(
  cwds: readonly string[],
): Promise<{ root: string; worktrees: GitWorktree[] }[]> {
  const candidates = await Promise.all(
    cwds.map(async (cwd) => ({ cwd, worktrees: await getGitWorktrees(cwd) })),
  );
  return uniqueWorktreeRepositories(candidates);
}

async function safeAutomaticCandidates(store: CleanupStore, isCancelled: () => boolean) {
  const initial = store.getState();
  if (initial.connection !== 'connected' || initial.workspaceCwds.length === 0) return null;

  const repositories = await cleanupRepositoriesForCwds(initial.workspaceCwds);
  if (isCancelled()) return null;
  const candidates = temporaryWorktreeCandidates(
    repositories,
    cleanupActiveCwds(initial, repositories),
  );
  if (candidates.length === 0) return null;
  const safe = await safeTemporaryWorktrees(candidates);
  if (isCancelled() || safe.length === 0) return null;
  return { candidates: safe, repositories };
}

async function removeCandidateIfStillSafe(
  candidate: { repositoryRoot: string; path: string },
  repositories: { root: string; worktrees: GitWorktree[] }[],
  store: CleanupStore,
  isCancelled: () => boolean,
  interrupt: AbortSignal,
): Promise<CandidateRemoval> {
  const inactive = { removed: false, stop: false };
  const latest = store.getState();
  if (latest.connection !== 'connected') return { ...inactive, stop: true };
  if (isCancelled() || !automaticWorktreeCleanupEnabled()) return { ...inactive, stop: true };

  const outcome = await removeTemporaryWorktree(
    candidate,
    () => cleanupActiveCwds(store.getState(), repositories),
    store.subscribe,
    () => !isCancelled() && automaticWorktreeCleanupEnabled(),
    interrupt,
  );
  if (outcome === 'removedWithoutReanchor')
    toast.error('A worktree was deleted, but its chats could not move to main.');
  return { removed: outcome === 'removed' || outcome === 'removedWithoutReanchor', stop: false };
}

/**
 * Deletes only provably empty temporary worktrees. A candidate must still be
 * detached, DROIDEX-shaped, unused, clean (including ignored files), and fully
 * integrated into the repository default ref immediately before removal.
 */
export function startAutomaticWorktreeCleanup(store: CleanupStore): () => void {
  const cancellation = new AbortController();
  const isCancelled = () => cancellation.signal.aborted;
  let running = false;
  let queued = false;
  let activeRun: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const scan = async () => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    const runCancellation = new AbortController();
    activeRun = runCancellation;
    try {
      if (!automaticWorktreeCleanupEnabled()) return;
      const automatic = await safeAutomaticCandidates(store, isCancelled);
      if (!automatic) return;

      let removed = 0;
      for (const candidate of automatic.candidates) {
        if (isCancelled() || !automaticWorktreeCleanupEnabled()) break;
        const outcome = await removeCandidateIfStillSafe(
          candidate,
          automatic.repositories,
          store,
          isCancelled,
          runCancellation.signal,
        );
        if (outcome.stop) break;
        if (outcome.removed) removed += 1;
      }

      if (removed > 0) {
        const label = removed === 1 ? 'temporary worktree' : 'temporary worktrees';
        toast.success(`Cleaned up ${String(removed)} ${label}.`);
      }
    } finally {
      if (activeRun === runCancellation) activeRun = undefined;
      running = false;
      if (queued && !isCancelled()) {
        queued = false;
        schedule();
      }
    }
  };

  const schedule = () => {
    if (isCancelled()) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      void scan().catch((error: unknown) => {
        console.warn('Automatic worktree cleanup failed', error);
      });
    }, SCAN_DEBOUNCE_MS);
  };

  // Startup and reconnection catch already-idle work; a vacated cwd catches
  // the exact moments a turn settles, a chat closes, or the user moves away.
  let previous = cleanupSnapshot(store.getState());
  schedule();
  const unsubscribe = store.subscribe(() => {
    const next = cleanupSnapshot(store.getState());
    const vacatedCwd = [...previous.activeCwds].some((cwd) => !next.activeCwds.has(cwd));
    const workspacesChanged = previous.workspacesKey !== next.workspacesKey;
    const reconnected = previous.connection !== 'connected' && next.connection === 'connected';
    previous = next;
    if (vacatedCwd || workspacesChanged || reconnected) schedule();
  });
  const periodic = setInterval(schedule, PERIODIC_SCAN_MS);
  const preferenceChanged = () => {
    if (!automaticWorktreeCleanupEnabled()) activeRun?.abort();
    schedule();
  };
  window.addEventListener(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED, preferenceChanged);

  return () => {
    cancellation.abort();
    activeRun?.abort();
    if (timer !== undefined) clearTimeout(timer);
    clearInterval(periodic);
    window.removeEventListener(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED, preferenceChanged);
    unsubscribe();
  };
}
