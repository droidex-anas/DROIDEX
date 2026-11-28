import { selectedChats } from '../features/tabs/tabStrip';
import { comparablePath } from './pathComparison';
import { activeSessionCwds } from './sessions';
import { sessionWorkingDirectoryForSource } from './sessionWorkingDirectory';
import { utilityTerminalCwds } from './utilityPanel';
import type { GitWorktree } from '../types/vcs';
import type { AppState } from '../hooks/useStore';

export function pathInside(root: string, path: string): boolean {
  const comparableRoot = comparablePath(root);
  const comparable = comparablePath(path);
  return comparable === comparableRoot || comparable.startsWith(`${comparableRoot}/`);
}

export function cleanupActiveCwds(
  state: AppState,
  repositories: { root: string; worktrees: GitWorktree[] }[] = [],
): string[] {
  const transcripts = new Map(Object.entries(state.transcripts));
  const inferredCwds = new Map<string, string>();
  const sessions = Object.values(state.sessions).map((session) => {
    inferredCwds.set(session.appSessionId, session.cwd);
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
    inferredCwds.set(session.appSessionId, cwd);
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
        const cwd = inferredCwds.get(appSessionId);
        return processes.length > 0 && cwd ? [cwd] : [];
      }),
    ],
  });
}
