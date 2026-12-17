import type { ProjectTaskState, ProjectTaskView } from '@droidex/protocol';

/** A task's state as its row tells it; `checking` is a task whose workers finished, waiting on the lead. */
export type ShownTaskState = ProjectTaskState | 'checking';

/* What a task's row says it is doing. A worker that is running or queued
   outranks a sibling that waits on the user or is paused, so the task reads
   Running while that sibling's own row says Needs you. */
export function shownTaskState(task: ProjectTaskView): ShownTaskState {
  if (task.state === 'done') return 'done';
  if (task.workers.some((worker) => worker.state === 'working')) return 'working';
  if (task.workers.some((worker) => worker.state === 'queued')) return 'queued';
  if (task.state !== 'working') return task.state;
  // The sidecar keeps a task working once a worker is done, until the lead
  // resolves it; a paused sibling still has work left, so the task is paused.
  if (
    task.workers.some((worker) => worker.state === 'done') &&
    task.workers.every((worker) => worker.state === 'done' || worker.state === 'stopped')
  )
    return 'checking';
  if (task.workers.some((worker) => worker.state === 'paused')) return 'paused';
  return 'working';
}

/**
 * The Tasks panel's four groups. `needsYou` holds the tasks whose requests the
 * lead's chat asks: such a task is listed under Needs you even while a worker
 * on it runs or when it is done. A paused task needs the user too; a queued
 * one is up next; the lead checking a result is still running. One that waits
 * on the user stays in Running until its request arrives.
 */
export function groupTasks(
  tasks: readonly ProjectTaskView[],
  needsYou: Pick<ReadonlySet<string>, 'has'>,
) {
  const groups = {
    needsYou: [] as ProjectTaskView[],
    running: [] as ProjectTaskView[],
    upNext: [] as ProjectTaskView[],
    done: [] as ProjectTaskView[],
  };
  for (const task of tasks) {
    const state = shownTaskState(task);
    if (needsYou.has(task.id) || state === 'paused') groups.needsYou.push(task);
    else if (state === 'working') groups.running.push(task);
    else if (state === 'queued' || state === 'planned') groups.upNext.push(task);
    else if (state === 'done') groups.done.push(task);
    else groups.running.push(task);
  }
  return groups;
}
