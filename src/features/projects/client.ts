import { useSyncExternalStore } from 'react';
import type { ProjectCommand, ProjectEvent, ProjectView, ServerEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { getLocalStorage } from '../../lib/localStorage';

/** The Projects the sidecar last published; `loaded` stays false until its first list arrives. */
export interface ProjectsSnapshot {
  projects: ProjectView[];
  loaded: boolean;
  error: string | null;
}

type Reply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;
type Request = Exclude<ProjectCommand, { type: 'projects.list' }>;
type Success<Type extends Reply['type']> = Extract<Reply, { type: Type; ok: true }>;

// How many rows the sidebar's Projects took last time, so it can keep their
// place until the list arrives instead of pushing the chats down with it.
const SIDEBAR_ROWS_KEY = 'droid-sidebar-project-rows';

let snapshot: ProjectsSnapshot = { projects: [], loaded: false, error: null };
let initialized = false;
const listeners = new Set<() => void>();
const pending = new Map<
  string,
  { resolve: (reply: Reply) => void; reject: (error: Error) => void; timeout?: number }
>();

export function useProjects(): ProjectsSnapshot {
  initialize();
  return useSyncExternalStore(subscribeProjects, getSnapshot, getSnapshot);
}

/** The Projects as last published, for code outside React. */
export function readProjects(): ProjectsSnapshot {
  initialize();
  return snapshot;
}

export function useProject(projectId: string): ProjectView | undefined {
  return useProjects().projects.find((project) => project.id === projectId);
}

/** The rows Projects took in the sidebar at the last launch; read only until the list loads. */
export function lastSidebarProjectRows(): number {
  const rows = Number(getLocalStorage()?.getItem(SIDEBAR_ROWS_KEY));
  return Number.isInteger(rows) && rows > 0 ? rows : 0;
}

function rememberSidebarRows(projects: ProjectView[]): void {
  const live = projects.filter((project) => project.archivedAt === undefined).length;
  // The archived ones fold into one row.
  const rows = live + (live < projects.length ? 1 : 0);
  try {
    getLocalStorage()?.setItem(SIDEBAR_ROWS_KEY, String(rows));
  } catch {
    // Full storage only costs the placeholders, never the event being handled.
  }
}

function initialize(): void {
  if (initialized) return;
  initialized = true;
  bridge.subscribe(handleEvent);
  // A replaced sidecar never answers what the old one was still working on.
  bridge.subscribeRuntimeReplaced(() => {
    for (const [requestId, waiter] of pending) {
      window.clearTimeout(waiter.timeout);
      pending.delete(requestId);
      waiter.reject(new Error('DROIDEX restarted. Check the Project before trying again.'));
    }
  });
  bridge.send({ type: 'projects.list' });
}

function publish(next: ProjectsSnapshot): void {
  snapshot = next;
  listeners.forEach((listener) => {
    listener();
  });
}

function handleEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'projects.snapshot':
      publish({ projects: event.projects, loaded: true, error: null });
      rememberSidebarRows(event.projects);
      return;
    case 'connection':
      if (event.status === 'connected') bridge.send({ type: 'projects.list' });
      return;
    case 'error':
      if (event.code === 'project.load_failed') publish({ ...snapshot, error: event.message });
      return;
    case 'project.result':
    case 'project.files.result':
    case 'project.plan.result':
    case 'project.file.result': {
      const waiter = pending.get(event.requestId);
      if (!waiter) return;
      window.clearTimeout(waiter.timeout);
      pending.delete(event.requestId);
      if (event.ok) waiter.resolve(event);
      else waiter.reject(new Error(event.error));
      return;
    }
    default:
      return;
  }
}

// Requests never wait in the bridge's offline queue: a replay after a
// reconnect could message the lead or delete a Project long after the caller
// was told the request failed. One that can take as long as a lead's turn
// or a checkout passes `null` and waits for its answer.
export function requestProject<Type extends Reply['type']>(
  type: Type,
  build: (requestId: string) => Request,
  timeoutMs: number | null = 15_000,
): Promise<Success<Type>> {
  initialize();
  // Replies are broadcast to every window, so an id must not repeat in another one.
  const requestId = `project-${crypto.randomUUID()}`;
  const command = build(requestId);
  return new Promise((resolve, reject) => {
    const timeout =
      timeoutMs === null
        ? undefined
        : window.setTimeout(() => {
            pending.delete(requestId);
            reject(new Error('DROIDEX did not answer. Check the Project before trying again.'));
          }, timeoutMs);
    pending.set(requestId, {
      resolve: (reply) => {
        if (isSuccess(reply, type)) resolve(reply);
        else reject(new Error('DROIDEX answered with the wrong kind of result.'));
      },
      reject,
      timeout,
    });
    if (bridge.sendIfConnected(command)) return;
    window.clearTimeout(timeout);
    pending.delete(requestId);
    reject(new Error('DROIDEX is not connected.'));
  });
}

function isSuccess<Type extends Reply['type']>(reply: Reply, type: Type): reply is Success<Type> {
  return reply.type === type && reply.ok;
}

/** Calls `listener` after each change to what `readProjects` returns. */
export function subscribeProjects(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ProjectsSnapshot {
  return snapshot;
}
