import { selectedChats } from '../features/tabs/tabStrip';
import { gridTiles } from '../features/tabs/tileGrid';
import { comparablePath } from './pathComparison';
import { activeSessionCwds } from './sessions';
import { sessionWorkingDirectoryForSource } from './sessionWorkingDirectory';
import { utilityTerminalCwds } from './utilityPanel';
import type { GitWorktree } from '../types/vcs';
import type { AppState } from '../hooks/useStore';

function pathInside(root: string, path: string): boolean {
  const comparableRoot = comparablePath(root);
  const comparable = comparablePath(path);
  return comparable === comparableRoot || comparable.startsWith(`${comparableRoot}/`);
}

type TabPage = AppState['tabStrip']['tabs'][number]['page'];

function draftCwds(page: TabPage): string[] {
  if (page.kind === 'new-chat') return page.draft?.cwd ? [page.draft.cwd] : [];
  if (page.kind !== 'tiles') return [];
  return gridTiles(page.grid).flatMap((tile) => draftCwds(tile.page));
}

export function cleanupActiveCwds(
  state: AppState,
  repositories: { root: string; worktrees: GitWorktree[] }[] = [],
): string[] {
  // Every draft page still parked anywhere in the strip is uncommitted user
  // intent: focusing away from it must not drop its checkout's cleanup claim.
  const parkedDraftCwds = state.tabStrip.tabs.flatMap((tab) => draftCwds(tab.page));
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
      ...parkedDraftCwds,
      ...Object.entries(state.agentProcesses).flatMap(([appSessionId, processes]) => {
        const cwd = inferredCwds.get(appSessionId);
        return processes.length > 0 && cwd ? [cwd] : [];
      }),
    ],
  });
}
