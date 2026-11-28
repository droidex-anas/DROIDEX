import type { SessionSummary } from '@droidex/protocol';
import type { GitWorktree } from '../types/vcs';
import { isChatWorktreePath } from './chatWorkspace';
import { isWorktreeInUse } from './git';
import { sessionIsLive } from './sessions';

export function linkedSessionsForWorktree(
  path: string | null,
  worktrees: GitWorktree[],
  sessions: SessionSummary[],
): SessionSummary[] {
  if (!path) return [];
  const worktreesByDepth = worktrees
    .filter((worktree) => worktree.path)
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0));
  return sessions
    .filter((session) => {
      const owner = worktreesByDepth.find(
        (worktree) => worktree.path && isWorktreeInUse(worktree.path, [session.cwd]),
      );
      return owner?.path === path;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function uniqueWorktreeRepositories(
  candidates: { cwd: string; worktrees: GitWorktree[] }[],
): { root: string; worktrees: GitWorktree[] }[] {
  const roots = new Set<string>();
  const repositories: { root: string; worktrees: GitWorktree[] }[] = [];
  for (const candidate of candidates) {
    const main = candidate.worktrees.find((worktree) => worktree.isMain);
    const root = main?.path ?? candidate.worktrees.at(0)?.path ?? candidate.cwd;
    if (!root || roots.has(root)) continue;
    roots.add(root);
    repositories.push({ root, worktrees: candidate.worktrees });
  }
  return repositories;
}

export function worktreeChatStatus(
  session: SessionSummary,
  activeAppSessionId: string | null,
): 'open' | 'working' | 'idle' {
  if (session.appSessionId === activeAppSessionId) return 'open';
  if (sessionIsLive(session)) return 'working';
  return 'idle';
}

export interface TemporaryWorktreeCandidate {
  repositoryRoot: string;
  path: string;
}

const TEMPORARY_WORKTREE_CREATION_GRACE_MS = 2 * 60 * 1000;

// Cleanup eligibility is deliberately narrow: only detached per-chat checkouts
// DROIDEX created, never a branch-backed checkout a user may be keeping.
export function temporaryWorktreeCandidates(
  repositories: { root: string; worktrees: GitWorktree[] }[],
  sessionCwds: Iterable<string>,
): TemporaryWorktreeCandidate[] {
  const candidates: TemporaryWorktreeCandidate[] = [];
  for (const repository of repositories) {
    for (const worktree of repository.worktrees) {
      if (!worktree.path || worktree.isMain || worktree.bare || worktree.locked) continue;
      if (worktree.branch || !worktree.detached || !isChatWorktreePath(worktree.path)) continue;
      if (worktree.droidexTemporary !== true) continue;
      // The marker's creation time covers the handoff between Git creation and
      // session registration; lifecycle admission owns the longer provider open.
      if (
        worktree.droidexTemporaryCreatedAt !== undefined &&
        Date.now() - worktree.droidexTemporaryCreatedAt < TEMPORARY_WORKTREE_CREATION_GRACE_MS
      )
        continue;
      if (isWorktreeInUse(worktree.path, sessionCwds)) continue;
      candidates.push({ repositoryRoot: repository.root, path: worktree.path });
    }
  }
  return candidates;
}
