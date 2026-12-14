import type { ProjectTaskState, ProjectTaskView } from '@droidex/protocol';

/* What a task's row says it is doing. A worker that is running or queued
   outranks a sibling that waits on the user or is paused, so the task reads
   Running while that sibling's own row says Needs you. */
export function shownTaskState(task: ProjectTaskView): ProjectTaskState {
  if (task.state === 'working' || task.state === 'queued') return task.state;
  if (task.workers.some((worker) => worker.state === 'working')) return 'working';
  if (task.workers.some((worker) => worker.state === 'queued')) return 'queued';
  return task.state;
}

/**
 * The Tasks panel's groups below Needs you. `needsYou` holds the tasks whose
 * requests Needs you already shows; a task with no worker running is listed
 * there alone. One that waits on the user stays in Running until its request
 * reaches Needs you.
 */
export function groupTasks(tasks: readonly ProjectTaskView[], needsYou: ReadonlySet<string>) {
  const running: ProjectTaskView[] = [];
  const paused: ProjectTaskView[] = [];
  const upNext: ProjectTaskView[] = [];
  const done: ProjectTaskView[] = [];
  for (const task of tasks) {
    const state = shownTaskState(task);
    if (state === 'working' || state === 'queued') running.push(task);
    else if (state === 'planned') upNext.push(task);
    else if (state === 'done') done.push(task);
    else if (needsYou.has(task.id)) continue;
    else if (state === 'paused') paused.push(task);
    else running.push(task);
  }
  return { running, paused, upNext, done };
}
