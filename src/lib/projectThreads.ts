import type { ProjectView } from '@droidex/protocol';
import type { AppState } from '../hooks/useStore';

/* What the app's chrome needs to know about projects, without loading the
   Projects feature or walking a transcript: which sessions are threads (the
   chat list leaves those to Projects) and whether any project is moving or
   waiting on the user. */

/** Whether the runtime has said which sessions are threads. One that cannot
    answer counts as having answered, or the chat list would never draw. */
export function projectsAnswered(state: Pick<AppState, 'projectsLoaded' | 'connection'>): boolean {
  return state.projectsLoaded || state.connection === 'error';
}

/** The threads `projects` names. Returns `known` itself when they are the same
    sessions, so the chat list keeps its rows through an unrelated update. */
export function projectThreadIds(
  projects: readonly ProjectView[],
  known: ReadonlySet<string>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const project of projects) {
    for (const thread of project.threads) {
      if (thread.ownerAppSessionId) ids.add(thread.appSessionId);
    }
  }
  const unchanged = ids.size === known.size && [...ids].every((id) => known.has(id));
  return unchanged ? known : ids;
}

const KNOWN_THREADS_STORAGE_KEY = 'droid-project-thread-ids-v1';

function getLocalStorage(): Storage | undefined {
  if (typeof window !== 'undefined') return window.localStorage;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  return descriptor && 'value' in descriptor ? (descriptor.value as Storage) : undefined;
}

/* The chat list is restored from a local snapshot before the runtime connects,
   and that snapshot holds threads too. Remembering which ones the last project
   snapshot named keeps them out of the list when the runtime never answers for
   projects: a bridge that cannot connect, or a ledger this build cannot read. */
export function loadKnownThreadIds(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(getLocalStorage()?.getItem(KNOWN_THREADS_STORAGE_KEY) ?? '');
    if (!Array.isArray(stored)) return new Set();
    return new Set(stored.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

export function saveKnownThreadIds(ids: ReadonlySet<string>): void {
  try {
    getLocalStorage()?.setItem(KNOWN_THREADS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    /* A full or denied store costs only the next launch's memory of threads. */
  }
}

/** The project a conversation belongs to, if it is in one. */
export function projectForSession(
  projects: readonly ProjectView[],
  appSessionId: string | null | undefined,
): ProjectView | undefined {
  if (!appSessionId) return undefined;
  return projects.find((project) =>
    project.threads.some((thread) => thread.appSessionId === appSessionId),
  );
}

/** Where an open thread came from, so its chat can offer the way back. */
export interface ThreadOrigin {
  ownerAppSessionId: string;
  /** The conversation that started it: the project's name for the lead,
      otherwise the owning thread's own title. */
  ownerTitle: string;
  threadTitle: string;
}

export function threadOrigin(
  projects: readonly ProjectView[],
  appSessionId: string | undefined,
): ThreadOrigin | undefined {
  if (!appSessionId) return undefined;
  for (const project of projects) {
    const thread = project.threads.find((item) => item.appSessionId === appSessionId);
    if (!thread?.ownerAppSessionId) continue;
    const owner = project.threads.find((item) => item.appSessionId === thread.ownerAppSessionId);
    return {
      ownerAppSessionId: thread.ownerAppSessionId,
      ownerTitle: owner?.ownerAppSessionId ? owner.title : project.title,
      threadTitle: thread.title,
    };
  }
  return undefined;
}

/** What the Projects entry in the navigation shows: a count of threads
    stopped on an approval or a question, else whether any are working. */
export interface ProjectsNavSignal {
  attention: number;
  live: boolean;
}

export function projectsNavSignal(
  projects: readonly ProjectView[],
  signals: {
    streaming: (appSessionId: string) => boolean;
    blocked: (appSessionId: string) => boolean;
  },
): ProjectsNavSignal {
  let attention = 0;
  let live = false;
  for (const project of projects) {
    if (project.launching > 0) live = true;
    for (const thread of project.threads) {
      if (!thread.ownerAppSessionId) continue;
      if (signals.blocked(thread.appSessionId)) attention += 1;
      else if (signals.streaming(thread.appSessionId)) live = true;
    }
  }
  return { attention, live };
}
