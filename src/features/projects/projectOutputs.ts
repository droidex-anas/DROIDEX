import { useEffect, useState } from 'react';
import type { ArtifactRecord, ProjectView, TranscriptEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { postedProjectUpdates } from '../../lib/tools';
import { startsTurn } from '../../components/chatFeed';
import { classifyEvent } from '../../lib/transcript';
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
 * The Library outputs each of the lead's replies announces, by the event the
 * chat shows the reply on. Only replies the chat shows qualify: each settled
 * turn's reply, and every update and the latest note of the turn still
 * running. An output goes to the first of them written once it was saved that
 * names it, else that is about its task, else that sums up the Project or
 * points to the Library, so each shows once.
 */
export function outputsByReply(
  chats: readonly (readonly TranscriptEvent[] | undefined)[],
  project: ProjectView,
  artifacts: readonly ArtifactRecord[],
  live: boolean,
): Map<string, ArtifactRecord[]> {
  const found = new Map<string, ArtifactRecord[]>();
  if (artifacts.length === 0) return found;
  // Only the newest lead chat can still be taking a turn.
  const shown = chats.flatMap((chat, index) =>
    shownReplies(chat ?? [], live && index === chats.length - 1),
  );
  const taskOf = tasksBySession(project);
  for (const artifact of artifacts) {
    const taskId = artifact.appSessionId ? taskOf.get(artifact.appSessionId) : undefined;
    const names = [artifact.title, artifact.sourcePath?.split('/').at(-1)].flatMap((name) =>
      name ? [name.toLowerCase()] : [],
    );
    // The lead names a task by its title in what it writes for people.
    const title = project.tasks.find((task) => task.id === taskId)?.title.toLowerCase();
    const after = shown.filter((reply) => reply.ts >= artifact.createdAt);
    const reply =
      after.find(({ text }) => names.some((name) => text.toLowerCase().includes(name))) ??
      after.find(
        (entry) =>
          taskId !== undefined &&
          (entry.about(taskId) || (title && entry.text.toLowerCase().includes(title))),
      ) ??
      after.find((entry) => entry.sumsUp);
    if (reply) found.set(reply.id, [...(found.get(reply.id) ?? []), artifact]);
  }
  return found;
}

interface ShownReply {
  /** The event the chat shows the reply on. */
  id: string;
  ts: number;
  text: string;
  about: (task: string) => boolean;
  /** It sums up the Project or points to the Library. */
  sumsUp: boolean;
}

// The replies a chat shows once its turns fold, as chatFeedTurns folds them: a
// settled turn's last update, unless the lead wrote on after it; all of the
// running turn's updates and its latest note.
function shownReplies(events: readonly TranscriptEvent[], live: boolean): ShownReply[] {
  const turns: TranscriptEvent[][] = [[]];
  for (const event of events) {
    if (startsTurn(event)) turns.push([]);
    turns[turns.length - 1].push(event);
  }
  return turns.flatMap((turn, index) => {
    const running = live && index === turns.length - 1;
    const updates = postedProjectUpdates(turn);
    const prose = closingProse(turn, running);
    if (running)
      return turn.flatMap((event) => {
        if (updates.includes(event)) return [updateReply(event)];
        return event === prose?.event ? [proseReply(prose)] : [];
      });
    const update = updates.at(-1);
    if (prose && (!update || turn.indexOf(prose.event) > turn.indexOf(update)))
      return [proseReply(prose)];
    return update ? [updateReply(update)] : [];
  });
}

function updateReply(call: TranscriptEvent): ShownReply {
  const args: Record<string, unknown> =
    call.toolArgs && typeof call.toolArgs === 'object' ? { ...call.toolArgs } : {};
  const text = typeof args.text === 'string' ? args.text : '';
  const task = typeof args.task === 'string' ? args.task : undefined;
  return {
    id: call.id,
    ts: call.ts,
    text,
    about: (taskId) => task === taskId,
    sumsUp: !task && (args.kind === 'summary' || text.toLowerCase().includes('library')),
  };
}

function proseReply({ event, text }: { event: TranscriptEvent; text: string }): ShownReply {
  const words = text.split(/[^\w-]+/);
  return {
    id: event.id,
    ts: event.ts,
    text,
    about: (taskId) => words.includes(taskId),
    sumsUp: text.toLowerCase().includes('library'),
  };
}

function isProse(event: TranscriptEvent): boolean {
  return (
    event.kind === 'text' &&
    event.author !== 'user' &&
    event.spoken !== true &&
    (event.text ?? '').trim() !== ''
  );
}

// The lead's last written words in the turn. Once the turn settles, the chat
// joins fragments split only by reasoning, blank replies or plan bookkeeping
// into one message, shown on its last fragment's event.
function closingProse(
  turn: readonly TranscriptEvent[],
  running: boolean,
): { event: TranscriptEvent; text: string } | undefined {
  const last = turn.findLastIndex(isProse);
  if (last < 0) return undefined;
  const fragments = [turn[last].text ?? ''];
  for (let index = last - 1; !running && index >= 0; index--) {
    const event = turn[index];
    if (isProse(event)) fragments.unshift(event.text ?? '');
    else if (!(event.kind === 'thinking' || isBlankReply(event) || isPlanBookkeeping(event))) break;
  }
  return { event: turn[last], text: fragments.join('\n\n') };
}

function isBlankReply(event: TranscriptEvent): boolean {
  return event.kind === 'text' && event.author !== 'user' && (event.text ?? '').trim() === '';
}

function isPlanBookkeeping(event: TranscriptEvent): boolean {
  return classifyEvent(event) === 'plan_update' || (event.kind === 'tool_result' && !event.isError);
}
