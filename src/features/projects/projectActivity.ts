import type { ProjectView, ProjectWorkerState, SessionSummary } from '@droidex/protocol';
import { autoFixedPrs, type PrWatches } from '../../lib/prWatches';
import { sessionIsLive } from '../../lib/sessions';

// A worker here takes no turn of its own, even while its last one winds down.
// A paused worker's chat can still take a turn or have Auto-fix on.
const RESTING: ReadonlySet<ProjectWorkerState> = new Set(['done', 'stopped']);

function chatIds(project: ProjectView, keep: (state: ProjectWorkerState) => boolean): string[] {
  const ids = [
    project.lead.appSessionId,
    ...project.tasks.flatMap((task) =>
      task.workers.filter((worker) => keep(worker.state)).map((worker) => worker.appSessionId),
    ),
  ];
  return ids.filter((id) => id !== undefined);
}

/** Every chat a Project has started: the lead's and each worker's. */
export function projectChatIds(project: ProjectView): string[] {
  return chatIds(project, () => true);
}

/** The chats that can still act for a Project: the lead's and those of its workers still at work. */
export function projectSessionIds(project: ProjectView): string[] {
  return chatIds(project, (state) => !RESTING.has(state));
}

/** Whether one of the chats is taking a turn. */
export function projectIsBusy(
  ids: readonly string[],
  sessions: Partial<Record<string, SessionSummary>>,
): boolean {
  return ids.some((id) => {
    const session = sessions[id];
    return session !== undefined && sessionIsLive(session);
  });
}

/**
 * Whether Auto-fix is at work on a pull request of the lead or a worker. A done
 * worker's open PR keeps it on; stopping a worker turns it off.
 */
export function projectIsWatching(project: ProjectView, watches: PrWatches): boolean {
  return chatIds(project, (state) => state !== 'stopped').some((id) =>
    autoFixedPrs(watches, id).some(({ autoFix }) => autoFix?.status !== 'paused'),
  );
}
