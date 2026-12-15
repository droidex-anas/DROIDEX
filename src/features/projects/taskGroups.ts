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
 * The Tasks panel's groups below Needs you. `needsYou` holds the tasks whose
 * requests Needs you already shows; a task with no worker running is listed
 * there alone, as `held`, even when it is done. One that waits on the user
 * stays in Running until its request reaches Needs you.
 */
export function groupTasks(
  tasks: readonly ProjectTaskView[],
  needsYou: Pick<ReadonlySet<string>, 'has'>,
) {
  const running: ProjectTaskView[] = [];
  const checking: ProjectTaskView[] = [];
  const paused: ProjectTaskView[] = [];
  const upNext: ProjectTaskView[] = [];
  const done: ProjectTaskView[] = [];
  const held: ProjectTaskView[] = [];
  for (const task of tasks) {
    const state = shownTaskState(task);
    if (state === 'working' || state === 'queued') running.push(task);
    else if (state === 'planned') upNext.push(task);
    else if (needsYou.has(task.id)) held.push(task);
    else if (state === 'done') done.push(task);
    else if (state === 'paused') paused.push(task);
    else if (state === 'checking') checking.push(task);
    else running.push(task);
  }
  return { running, checking, paused, upNext, done, held };
}
