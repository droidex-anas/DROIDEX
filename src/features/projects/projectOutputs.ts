import { useEffect, useState } from 'react';
import type { ArtifactRecord, ProjectView, TranscriptEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { postedProjectUpdates } from '../../lib/tools';
import { startsTurn } from '../../components/chatFeed';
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
 * The Library outputs each of the lead's updates announces, by the update's
 * call id. Only updates the chat shows qualify: each settled turn's reply, and
 * every update of the turn still running. An output goes to the first of them
 * posted once it was saved that names it, else that is about its task, else
 * that sums up the Project or points to the Library, so each shows once.
 */
export function outputsByUpdate(
  chats: readonly (readonly TranscriptEvent[] | undefined)[],
  project: ProjectView,
  artifacts: readonly ArtifactRecord[],
  live: boolean,
): Map<string, ArtifactRecord[]> {
  const found = new Map<string, ArtifactRecord[]>();
  if (artifacts.length === 0) return found;
  // Only the newest lead chat can still be taking a turn.
  const shown = chats.flatMap((chat, index) =>
    shownUpdates(chat ?? [], live && index === chats.length - 1),
  );
  const taskOf = tasksBySession(project);
  for (const artifact of artifacts) {
    const taskId = artifact.appSessionId ? taskOf.get(artifact.appSessionId) : undefined;
    const names = [artifact.title, artifact.sourcePath?.split('/').at(-1)].flatMap((name) =>
      name ? [name.toLowerCase()] : [],
    );
    const after = shown
      .filter((update) => update.call.ts >= artifact.createdAt)
      .map(({ call, args }) => ({ call, args, text: args.text.toLowerCase() }));
    const update =
      after.find(({ text }) => names.some((name) => text.includes(name))) ??
      after.find(({ args }) => taskId !== undefined && args.task === taskId) ??
      after.find(
        ({ args, text }) => !args.task && (args.kind === 'summary' || text.includes('library')),
      );
    if (update) found.set(update.call.id, [...(found.get(update.call.id) ?? []), artifact]);
  }
  return found;
}

interface ShownUpdate {
  call: TranscriptEvent;
  args: { kind?: string; text: string; task?: string };
}

// The updates a chat shows once its turns fold: each settled turn's reply,
// and all of the running turn's.
function shownUpdates(events: readonly TranscriptEvent[], live: boolean): ShownUpdate[] {
  const turns: TranscriptEvent[][] = [[]];
  for (const event of events) {
    if (startsTurn(event)) turns.push([]);
    turns[turns.length - 1].push(event);
  }
  return turns
    .flatMap((turn, index) => {
      const posted = postedProjectUpdates(turn);
      return live && index === turns.length - 1 ? posted : posted.slice(-1);
    })
    .map((call) => ({ call, args: updateArgs(call) }));
}

function updateArgs(call: TranscriptEvent): ShownUpdate['args'] {
  const args: Record<string, unknown> =
    call.toolArgs && typeof call.toolArgs === 'object' ? { ...call.toolArgs } : {};
  return {
    kind: typeof args.kind === 'string' ? args.kind : undefined,
    text: typeof args.text === 'string' ? args.text : '',
    task: typeof args.task === 'string' ? args.task : undefined,
  };
}
