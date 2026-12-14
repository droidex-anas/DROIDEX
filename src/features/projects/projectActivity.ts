import type {
  PrAutoFixWatch,
  ProjectView,
  ProjectWorkerState,
  SessionSummary,
} from '@droidex/protocol';
import { sessionIsLive } from '../../lib/sessions';

// A worker here takes no turn of its own, even while its last one winds down.
// A paused worker's chat can still take a turn or have Auto-fix PR watching.
const RESTING: ReadonlySet<ProjectWorkerState> = new Set(['done', 'stopped']);

/** The chats that can still act for a Project: the lead's and those of its workers still at work. */
export function projectSessionIds(project: ProjectView): string[] {
  const ids = [
    project.lead.appSessionId,
    ...project.tasks.flatMap((task) =>
      task.workers
        .filter((worker) => !RESTING.has(worker.state))
        .map((worker) => worker.appSessionId),
    ),
  ];
  return ids.filter((id) => id !== undefined);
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

/** Whether Auto-fix PR watches a pull request for one of the chats. */
export function projectIsWatching(
  ids: readonly string[],
  watches: Partial<Record<string, PrAutoFixWatch>>,
): boolean {
  return ids.some((id) => {
    const watch = watches[id];
    return watch?.enabled === true && (watch.status === 'watching' || watch.status === 'fixing');
  });
}
