import type { PermissionRequest, ProjectView, ProjectWaiting } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import type { Waited } from './statusWords';
import { gatedRequests } from './workerPermissions';

interface WorkerPermission {
  taskId: string;
  workerId: string;
  request: PermissionRequest;
}

/** One thing the Project waits on the user for. */
export type WaitingEntry =
  | ({ kind: 'permission'; key: string } & WorkerPermission)
  | {
      kind: 'waiting';
      key: string;
      item: ProjectWaiting;
      /** The worker's own request a gate holds, while the worker still waits on it. */
      permission: WorkerPermission | undefined;
    };

/* Everything the Project waits on the user for, most blocking first: a
   worker's approval, then failures, then the lead's questions, then the lead's
   wake cap. */
export function useWaitingEntries(project: ProjectView): WaitingEntry[] {
  const pending = useStoreSelector((state) => state.pendingPermissions);
  const gated = gatedRequests(project);
  const held = new Map<string, WorkerPermission>();
  const entries: WaitingEntry[] = [];
  for (const task of project.tasks) {
    for (const worker of task.workers) {
      const id = worker.appSessionId;
      const requests = (id && Object.hasOwn(pending, id) ? pending[id] : undefined) ?? [];
      // A worker asks one thing at a time; a gate holds its request by id.
      let asking = false;
      for (const request of requests) {
        const permission = { taskId: task.id, workerId: worker.id, request };
        if (gated.has(request.requestId)) held.set(request.requestId, permission);
        else if (!asking) {
          asking = true;
          entries.push({ kind: 'permission', key: request.requestId, ...permission });
        }
      }
    }
  }
  entries.push(
    ...[...project.waiting]
      .sort((a, b) => rank(a) - rank(b))
      .map((item) => ({
        kind: 'waiting' as const,
        key: item.id,
        item,
        permission: item.requestId ? held.get(item.requestId) : undefined,
      })),
  );
  return entries;
}

/** A request that does not say what it would do, which cannot be agreed to. */
export function unreadable(request: PermissionRequest): boolean {
  return !request.detail.trim() && !request.diff?.trim();
}

/** What a task waits on the user for, and the entry in the lead's chat that asks it. */
export interface NeedingYou {
  waited: Waited;
  key: string;
}

/** The tasks something waits on the user about, each with its most blocking entry. */
export function useTasksNeedingYou(project: ProjectView): Map<string, NeedingYou> {
  const needs = new Map<string, NeedingYou>();
  for (const entry of useWaitingEntries(project)) {
    const taskId = entry.kind === 'permission' ? entry.taskId : entry.item.taskId;
    if (taskId && !needs.has(taskId))
      needs.set(taskId, { waited: waitedFor(entry), key: entry.key });
  }
  return needs;
}

function waitedFor(entry: WaitingEntry): Waited {
  if (entry.kind === 'permission' || entry.item.kind === 'gate') return 'approval';
  return entry.item.kind === 'question' ? 'question' : 'decision';
}

function rank(item: ProjectWaiting): number {
  if (item.kind === 'gate') return 0;
  if (item.kind === 'failure') return 1;
  if (item.kind === 'question') return 2;
  return 3;
}
