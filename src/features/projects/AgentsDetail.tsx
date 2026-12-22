import {
  PROJECT_TASK_STATES,
  PROJECT_WORKER_STATES,
  PROVIDER_KINDS,
  type ProjectTaskView,
  type ProjectView,
  type ProjectWorkerView,
} from '@droidex/protocol';
import { ProjectAgentStack } from './ProjectAgentAvatar';
import { findTask, workerAgent } from './projectNames';
import { taskStatus } from './statusWords';

type Fields = Record<string, unknown>;

/* What the lead found when it looked at its team: each task as the panel
   shows one, by name, with its workers' faces and its state in words, as it
   stood then. */
export function AgentsDetail({ project, result }: { project: ProjectView; result: Fields }) {
  const tasks = listOf(result.tasks).map((found) => taskAsFound(project, found));
  if (tasks.length === 0) return <p className="text-muted">No tasks in the plan yet.</p>;
  return (
    <ul className="space-y-1.5">
      {tasks.map(({ task, runner }) => (
        <li key={task.id} className="flex min-w-0 items-center gap-2.5">
          <span className="min-w-0 flex-1 truncate text-primary">{task.title}</span>
          <span className="shrink-0 text-caption text-muted">
            {/* The lead was mid-turn when it looked. */}
            {taskStatus(task, undefined, { runner, leadRunning: true }).text}
          </span>
          {task.workers.length > 0 && (
            <ProjectAgentStack
              agents={task.workers.map((worker) => workerAgent(worker))}
              size="sm"
            />
          )}
        </li>
      ))}
    </ul>
  );
}

// The task as list_agents reported it, named as the Project names it now, and
// its worker that was at work then.
function taskAsFound(
  project: ProjectView,
  found: Fields,
): { task: ProjectTaskView; runner: ProjectWorkerView | undefined } {
  const id = textOf(found.task) ?? '';
  const known = findTask(project, id);
  let runner: ProjectWorkerView | undefined;
  const workers = listOf(found.workers).flatMap((worker): ProjectWorkerView[] => {
    const harness = PROVIDER_KINDS.find((kind) => kind === worker.harness);
    const state = PROJECT_WORKER_STATES.find((each) => each === worker.state);
    if (!harness || !state) return [];
    const workerId = textOf(worker.worker) ?? '';
    const title = known?.workers.find((each) => each.id === workerId)?.title;
    const view = {
      id: workerId,
      title: title ?? known?.title ?? 'A worker',
      label: '',
      harness,
      state,
    };
    if (state === 'working' && worker.activity !== 'idle' && worker.activity !== 'stopped')
      runner = view;
    return [view];
  });
  const state =
    PROJECT_TASK_STATES.find((each) => each === found.state) ?? known?.state ?? 'planned';
  const title = known?.title ?? textOf(found.title) ?? 'A task';
  return { task: { id, title, state, workers }, runner };
}

function listOf(value: unknown): Fields[] {
  return Array.isArray(value)
    ? value.filter((item): item is Fields => typeof item === 'object' && item !== null)
    : [];
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
