import { useSyncExternalStore } from 'react';
import type {
  ProjectCommand,
  ProjectEvent,
  ProjectFileEntry,
  ProjectPlan,
  ProjectView,
  ProviderKind,
  ServerEvent,
} from '@droidex/protocol';
import { bridge } from '../../lib/bridge';

/** The Projects the sidecar last published; `loaded` stays false until its first list arrives. */
export interface ProjectsSnapshot {
  projects: ProjectView[];
  loaded: boolean;
  error: string | null;
}

type Reply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;
type Request = Exclude<ProjectCommand, { type: 'projects.list' }>;
type Success<Type extends Reply['type']> = Extract<Reply, { type: Type; ok: true }>;

export interface ProjectLeadChoice {
  provider: ProviderKind;
  modelId?: string;
}

let snapshot: ProjectsSnapshot = { projects: [], loaded: false, error: null };
let initialized = false;
const listeners = new Set<() => void>();
const pending = new Map<
  string,
  { resolve: (reply: Reply) => void; reject: (error: Error) => void; timeout: number }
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

export async function createProject(input: {
  name: string;
  goal: string;
  cwd: string;
  lead: ProjectLeadChoice;
}): Promise<ProjectView> {
  const reply = await request('project.result', (requestId) => ({
    type: 'project.create',
    requestId,
    ...input,
  }));
  if (!reply.project) throw new Error('DROIDEX did not return the new Project.');
  return reply.project;
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.rename',
    requestId,
    projectId,
    name,
  }));
}

export async function setProjectLead(projectId: string, lead: ProjectLeadChoice): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.lead.set',
    requestId,
    projectId,
    lead,
  }));
}

export async function archiveProject(projectId: string, archived: boolean): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.archive',
    requestId,
    projectId,
    archived,
  }));
}

export async function deleteProject(projectId: string): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.delete',
    requestId,
    projectId,
  }));
}

export async function messageProject(projectId: string, text: string): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.message',
    requestId,
    projectId,
    text,
  }));
}

export async function answerProject(
  projectId: string,
  waitingId: string,
  answer: string,
): Promise<void> {
  await request('project.result', (requestId) => ({
    type: 'project.answer',
    requestId,
    projectId,
    waitingId,
    answer,
  }));
}

export async function readProjectPlan(projectId: string): Promise<ProjectPlan | null> {
  return (
    await request('project.plan.result', (requestId) => ({
      type: 'project.plan.read',
      requestId,
      projectId,
    }))
  ).plan;
}

export async function listProjectFiles(projectId: string): Promise<ProjectFileEntry[]> {
  return (
    await request('project.files.result', (requestId) => ({
      type: 'project.files.list',
      requestId,
      projectId,
    }))
  ).files;
}

export function readProjectFile(projectId: string, path: string) {
  return request('project.file.result', (requestId) => ({
    type: 'project.file.read',
    requestId,
    projectId,
    path,
  }));
}

export function writeProjectFile(
  projectId: string,
  path: string,
  content: string,
  baseVersion: string | undefined,
) {
  return request('project.file.result', (requestId) => ({
    type: 'project.file.write',
    requestId,
    projectId,
    path,
    content,
    ...(baseVersion === undefined ? {} : { baseVersion }),
  }));
}

function initialize(): void {
  if (initialized) return;
  initialized = true;
  bridge.subscribe(handleEvent);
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
// was told the request failed.
function request<Type extends Reply['type']>(
  type: Type,
  build: (requestId: string) => Request,
): Promise<Success<Type>> {
  initialize();
  // Replies are broadcast to every window, so an id must not repeat in another one.
  const requestId = `project-${crypto.randomUUID()}`;
  const command = build(requestId);
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new Error('DROIDEX did not answer. Check the Project before trying again.'));
    }, 15_000);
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
