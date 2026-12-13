import { ListTodo } from '@droidex/icons';
import type { ProjectPlan, ProjectPlanTask, ProjectTaskView, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { StateBadge } from './TaskBadges';
import type { ProjectRead } from './useProjectRead';

/* PLAN.md as the user reads it: the goal, then the tasks step by step. Tasks
   in one step may run at once. */
export function PlanTab({
  project,
  plan,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
}) {
  const steps = groupSteps(plan.value?.tasks ?? []);
  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <section aria-labelledby="project-goal" className="flex flex-col gap-1">
        <h2 id="project-goal" className="text-label text-secondary">
          Goal
        </h2>
        <p className="whitespace-pre-wrap break-words text-body text-primary">{project.goal}</p>
      </section>
      {plan.error && (
        <div role="alert" className="flex items-center gap-2 text-body text-danger">
          <span className="min-w-0 flex-1">Couldn&apos;t read PLAN.md: {plan.error}</span>
          <Button size="sm" onClick={plan.retry}>
            Retry
          </Button>
        </div>
      )}
      {plan.value === undefined ? (
        !plan.error && <p className="text-body text-muted">Loading plan…</p>
      ) : steps.length === 0 ? (
        <EmptyState
          icon={ListTodo}
          title="No plan yet"
          description="The lead writes the plan once it has read the goal."
        />
      ) : (
        steps.map(([order, tasks]) => (
          <section key={order} aria-label={`Step ${String(order)}`} className="flex flex-col gap-2">
            <h2 className="text-label text-secondary">
              Step {order}
              {tasks.length > 1 && <span className="text-muted"> · runs at once</span>}
            </h2>
            <ol className="flex flex-col gap-2">
              {tasks.map((task) => (
                <PlanTaskCard
                  key={task.id}
                  task={task}
                  view={project.tasks.find((entry) => entry.id === task.id)}
                />
              ))}
            </ol>
          </section>
        ))
      )}
    </div>
  );
}

function PlanTaskCard({
  task,
  view,
}: {
  task: ProjectPlanTask;
  view: ProjectTaskView | undefined;
}) {
  const workers = view?.workers ?? [];
  return (
    <li className="flex flex-col gap-1.5 rounded-lg bg-surface px-3 py-2.5">
      <div className="flex items-start gap-2">
        <span className="shrink-0 text-body-strong tabular-nums text-muted">{task.id}</span>
        <span className="min-w-0 flex-1 break-words text-body-strong text-primary">
          {task.title}
        </span>
        <StateBadge state={view?.state ?? 'planned'} />
      </div>
      <p className="text-caption text-muted">
        {task.owner} · {PROVIDER_LABELS[task.harness]}
        {task.reviews && ` · reviews ${task.reviews}`}
        {workers.length > 0 && ` · ${workerCount(workers)}`}
      </p>
      <p className="break-words text-body text-secondary">
        <span className="text-muted">Done when: </span>
        {task.doneWhen}
      </p>
      {view?.resolvedSummary && (
        <p className="break-words text-body text-secondary">
          <span className="text-muted">Verified: </span>
          {view.resolvedSummary}
        </p>
      )}
      {task.assumptions.length > 0 && (
        <ul aria-label="Assumptions" className="flex flex-col gap-0.5">
          {task.assumptions.map((assumption) => (
            <li key={assumption} className="break-words text-caption text-muted">
              Assumes {assumption}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// Active workers are the ones the lead still waits on before it can resolve the task.
function workerCount(workers: ProjectTaskView['workers']): string {
  const active = workers.filter(
    ({ state }) => state === 'working' || state === 'queued' || state === 'waiting on you',
  ).length;
  const total = `${String(workers.length)} ${workers.length === 1 ? 'worker' : 'workers'}`;
  return active > 0 ? `${total}, ${String(active)} active` : total;
}

function groupSteps(tasks: readonly ProjectPlanTask[]): [number, ProjectPlanTask[]][] {
  const steps = new Map<number, ProjectPlanTask[]>();
  for (const task of tasks) steps.set(task.order, [...(steps.get(task.order) ?? []), task]);
  return [...steps].sort(([a], [b]) => a - b);
}
