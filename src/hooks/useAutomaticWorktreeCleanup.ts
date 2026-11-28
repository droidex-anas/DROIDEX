import { useEffect } from 'react';
import { selectedChats } from '../features/tabs/tabStrip';
import { reanchorSessionsForWorktreeRemoval } from '../lib/commands';
import { isDesktop } from '../lib/desktop';
import { isWorktreeInUse, removeGitWorktree } from '../lib/git';
import { comparablePath } from '../lib/pathComparison';
import { activeSessionCwds } from '../lib/sessions';
import { sessionWorkingDirectoryForSource } from '../lib/sessionWorkingDirectory';
import { toast } from '../lib/toast';
import { utilityTerminalCwds } from '../lib/utilityPanel';
import {
  AUTOMATIC_CLEANUP_PREFERENCE_CHANGED,
  automaticWorktreeCleanupEnabled,
  cleanupRepositoriesForCwds,
  safeTemporaryWorktrees,
  temporaryWorktreeIsSafe,
  temporaryWorktreeStillEligible,
} from '../lib/worktreeCleanup';
import { temporaryWorktreeCandidates } from '../lib/worktreeSettings';
import type { GitWorktree } from '../types/vcs';
import { useStoreApi, type AppState } from './useStore';

const SCAN_DEBOUNCE_MS = 1200;
const PERIODIC_SCAN_MS = 10 * 60 * 1000;

function pathInside(root: string, path: string): boolean {
  const comparableRoot = comparablePath(root);
  const comparable = comparablePath(path);
  return comparable === comparableRoot || comparable.startsWith(`${comparableRoot}/`);
}

function cleanupActiveCwds(
  state: AppState,
  repositories: { root: string; worktrees: GitWorktree[] }[] = [],
): string[] {
  const transcripts = new Map(Object.entries(state.transcripts));
  const sessionsById = new Map(Object.entries(state.sessions));
  const sessions = Object.values(state.sessions).map((session) => {
    const transcript = transcripts.get(session.appSessionId);
    if (!transcript || transcript.length === 0) return session;
    const repository = repositories.find(
      (candidate) =>
        pathInside(candidate.root, session.cwd) ||
        candidate.worktrees.some(
          (worktree) => worktree.path && pathInside(worktree.path, session.cwd),
        ),
    );
    if (!repository) return session;
    const cwd = sessionWorkingDirectoryForSource(session.cwd, transcript, repository.worktrees);
    return cwd === session.cwd ? session : { ...session, cwd };
  });
  return activeSessionCwds({
    sessions,
    selectedAppSessionIds: selectedChats(state),
    draftCwd: state.draftChat?.cwd,
    childSessions: state.childSessions,
    childRuntime: state.childRuntime,
    pinnedCwds: [
      ...utilityTerminalCwds(
        state.utilityPanels,
        Object.fromEntries(
          Object.entries(state.sessions).map(([appSessionId, session]) => [
            appSessionId,
            session.cwd,
          ]),
        ),
      ),
      ...Object.entries(state.agentProcesses).flatMap(([appSessionId, processes]) => {
        const cwd = sessionsById.get(appSessionId)?.cwd;
        return processes.length > 0 && cwd ? [cwd] : [];
      }),
    ],
  });
}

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
  reanchorFailed: boolean;
  stop: boolean;
}

async function safeAutomaticCandidates(
  store: { getState: () => AppState },
  isCancelled: () => boolean,
) {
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
  repositories: Awaited<ReturnType<typeof cleanupRepositoriesForCwds>>,
  store: { getState: () => AppState },
  isCancelled: () => boolean,
): Promise<CandidateRemoval> {
  const inactive = { removed: false, reanchorFailed: false, stop: false };
  const latest = store.getState();
  if (latest.connection !== 'connected') return { ...inactive, stop: true };
  const activeCwds = cleanupActiveCwds(latest, repositories);
  if (isWorktreeInUse(candidate.path, activeCwds)) return inactive;
  if (!(await temporaryWorktreeStillEligible(candidate, activeCwds))) return inactive;
  if (!(await temporaryWorktreeIsSafe(candidate))) return inactive;

  // The Git checks above can take long enough for a chat or terminal to start.
  // Re-read ownership immediately before the destructive call.
  const beforeRemoval = store.getState();
  if (beforeRemoval.connection !== 'connected') return { ...inactive, stop: true };
  const removalCwds = cleanupActiveCwds(beforeRemoval, repositories);
  if (isWorktreeInUse(candidate.path, removalCwds)) return inactive;
  if (isCancelled() || !automaticWorktreeCleanupEnabled()) return { ...inactive, stop: true };

  // Re-anchor before deletion: the sidecar refuses this while any warm runtime
  // still belongs to the checkout, so a failed move is a skip rather than a
  // deletion out from under that runtime.
  try {
    await reanchorSessionsForWorktreeRemoval(candidate.path, candidate.repositoryRoot);
  } catch {
    return inactive;
  }
  const revalidatedCwds = cleanupActiveCwds(store.getState(), repositories);
  if (!(await temporaryWorktreeStillEligible(candidate, revalidatedCwds))) return inactive;
  if (!(await temporaryWorktreeIsSafe(candidate))) return inactive;

  const finalState = store.getState();
  if (finalState.connection !== 'connected') return { ...inactive, stop: true };
  if (isWorktreeInUse(candidate.path, cleanupActiveCwds(finalState, repositories))) return inactive;
  if (isCancelled() || !automaticWorktreeCleanupEnabled()) return { ...inactive, stop: true };

  const result = await removeGitWorktree(candidate.repositoryRoot, {
    path: candidate.path,
    force: false,
  });
  return { removed: result.ok, reanchorFailed: false, stop: false };
}

/**
 * Deletes only provably empty temporary worktrees. A candidate must still be
 * detached, DROIDEX-shaped, unused, clean (including ignored files), and fully
 * integrated into the repository default ref immediately before removal.
 */
export function useAutomaticWorktreeCleanup(enabled: boolean): void {
  const store = useStoreApi();

  useEffect(() => {
    if (!enabled || !isDesktop()) return;

    const cancellation = new AbortController();
    const isCancelled = () => cancellation.signal.aborted;
    let running = false;
    let queued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scan = async () => {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      try {
        if (!automaticWorktreeCleanupEnabled()) return;
        const automatic = await safeAutomaticCandidates(store, isCancelled);
        if (!automatic) return;

        let removed = 0;
        let reanchorFailed = false;
        for (const candidate of automatic.candidates) {
          if (isCancelled() || !automaticWorktreeCleanupEnabled()) break;
          const outcome = await removeCandidateIfStillSafe(
            candidate,
            automatic.repositories,
            store,
            isCancelled,
          );
          if (outcome.stop) break;
          if (outcome.removed) removed += 1;
          reanchorFailed ||= outcome.reanchorFailed;
        }

        if (removed > 0) {
          const label = removed === 1 ? 'temporary worktree' : 'temporary worktrees';
          toast.success(`Cleaned up ${String(removed)} ${label}.`);
        }
        if (reanchorFailed) toast.error('Some linked chats could not be moved to main.');
      } finally {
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
    window.addEventListener(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED, schedule);

    return () => {
      cancellation.abort();
      if (timer !== undefined) clearTimeout(timer);
      clearInterval(periodic);
      window.removeEventListener(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED, schedule);
      unsubscribe();
    };
  }, [enabled, store]);
}
