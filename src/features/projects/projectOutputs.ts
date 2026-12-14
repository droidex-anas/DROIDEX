import { useEffect, useState } from 'react';
import type { ArtifactRecord, ProjectView, TranscriptEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { isProjectUpdateCall } from '../../lib/tools';
import { searchLibraryArtifacts } from '../library/libraryClient';

const LIBRARY_CHANGE_COALESCE_MS = 180;

/* What the Project made for the user, as the Library saved it. The team's own
   files (the plan, briefs and handoffs) live in the Project folder and are
   left out. */
export function useProjectOutputs(project: ProjectView): ArtifactRecord[] {
  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const { id, folder, updatedAt } = project;
  // A worker can save an output without the project itself changing.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'library.changed') return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        setLibraryRevision((revision) => revision + 1);
      }, LIBRARY_CHANGE_COALESCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    let current = true;
    searchLibraryArtifacts({ projectId: id }).then(
      (found) => {
        if (!current) return;
        setArtifacts(found.filter((artifact) => !artifact.sourcePath?.startsWith(folder)));
      },
      // Outputs are extras: the Library being unreachable leaves them out.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [id, folder, updatedAt, libraryRevision]);
  return artifacts;
}

// The task each worker's chat works on.
function tasksBySession(project: ProjectView): Map<string, string> {
  const taskOf = new Map<string, string>();
  for (const task of project.tasks)
    for (const worker of task.workers)
      if (worker.appSessionId) taskOf.set(worker.appSessionId, task.id);
  return taskOf;
}

/** The artifacts each task's workers made, by the chat that made them. */
export function outputsByTask(
  project: ProjectView,
  artifacts: readonly ArtifactRecord[],
): Map<string, ArtifactRecord[]> {
  const taskOf = tasksBySession(project);
  const found = new Map<string, ArtifactRecord[]>();
  for (const artifact of artifacts) {
    const taskId = artifact.appSessionId ? taskOf.get(artifact.appSessionId) : undefined;
    if (taskId) found.set(taskId, [...(found.get(taskId) ?? []), artifact]);
  }
  return found;
}

/**
 * The artifacts each of the lead's updates announces, by the update's call id,
 * across the Project's lead chats, oldest first.
 * An artifact goes with the first update posted once it was saved that is
 * about its task, or that sums up the whole Project, so each shows once.
 */
export function outputsByUpdate(
  chats: readonly (readonly TranscriptEvent[] | undefined)[],
  project: ProjectView,
  artifacts: readonly ArtifactRecord[],
): Map<string, ArtifactRecord[]> {
  const found = new Map<string, ArtifactRecord[]>();
  if (artifacts.length === 0) return found;
  const events = chats.flatMap((chat) => chat ?? []);
  const failed = new Set(
    events.flatMap((event) =>
      event.kind === 'tool_result' && event.isError && event.toolUseId ? [event.toolUseId] : [],
    ),
  );
  const updates = events.filter(
    (event) => isProjectUpdateCall(event) && !(event.toolUseId && failed.has(event.toolUseId)),
  );
  const taskOf = tasksBySession(project);
  for (const artifact of artifacts) {
    const taskId = artifact.appSessionId ? taskOf.get(artifact.appSessionId) : undefined;
    const update = updates.find((event) => {
      const task = updateTask(event);
      return event.ts >= artifact.createdAt && (task === undefined || task === taskId);
    });
    if (update) found.set(update.id, [...(found.get(update.id) ?? []), artifact]);
  }
  return found;
}

function updateTask(call: TranscriptEvent): string | undefined {
  const args: unknown = call.toolArgs;
  if (!args || typeof args !== 'object' || !('task' in args)) return undefined;
  return typeof args.task === 'string' ? args.task : undefined;
}
