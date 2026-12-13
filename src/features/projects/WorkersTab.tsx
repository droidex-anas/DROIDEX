import type { ReactNode } from 'react';
import { Activity, ChevronRight } from '@droidex/icons';
import type {
  ProjectPlan,
  ProjectPlanTask,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
  SessionSummary,
} from '@droidex/protocol';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { PullRequestMark, SharedWorktreeMark, StateBadge, WorkerHarness } from './TaskBadges';

const GROUPS = [
  { label: 'Active', states: ['working', 'waiting on you', 'paused'] },
  { label: 'Queued', states: ['queued'] },
  { label: 'Finished', states: ['done'] },
] as const satisfies readonly { label: string; states: readonly ProjectTaskView['state'][] }[];

const ROW = 'flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-left';

type Sessions = Record<string, SessionSummary>;

/* The tasks that have workers or wait for one. A task with several workers
   lists them under its own line. Opening a worker shows its conversation in
   the panel. */
export function WorkersTab({
  project,
  plan,
  onOpen,
}: {
  project: ProjectView;
  plan: ProjectPlan | null | undefined;
  onOpen: (workerId: string) => void;
}) {
  const sessions = useStoreSelector((state) => workerSessions(state, project), shallowEqual);
  const groups = GROUPS.map((group) => ({
    label: group.label,
    tasks: project.tasks.filter((task) =>
      group.states.some((state: ProjectTaskView['state']) => state === task.state),
    ),
  })).filter((group) => group.tasks.length > 0);

  if (groups.length === 0)
    return (
      <EmptyState
        icon={Activity}
        title="No workers yet"
        description="The lead starts a worker for each task once the plan is ready."
      />
    );

  return (
    <div className="flex flex-col gap-4 px-2 py-3">
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label} className="flex flex-col">
          <h2 className="px-3 pb-1 text-label text-secondary">{group.label}</h2>
          <ul className="flex flex-col">
            {group.tasks.map((task) => (
              <TaskWorkers
                key={task.id}
                task={task}
                spec={plan?.tasks.find((entry) => entry.id === task.id)}
                sessions={sessions}
                onOpen={onOpen}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function TaskWorkers({
  task,
  spec,
  sessions,
  onOpen,
}: {
  task: ProjectTaskView;
  spec: ProjectPlanTask | undefined;
  sessions: Sessions;
  onOpen: (workerId: string) => void;
}) {
  const heading = (
    <>
      <span className="shrink-0 text-body-strong tabular-nums text-muted">{task.id}</span>
      <span className="min-w-0 truncate text-body text-primary">{spec?.title ?? task.id}</span>
    </>
  );
  if (task.workers.length < 2) {
    const worker = task.workers.at(0);
    return (
      <li>
        <WorkerRow
          heading={heading}
          role={worker?.label}
          note={worker && worker.state !== task.state ? `${worker.id} ${worker.state}` : undefined}
          state={task.state}
          provider={worker?.harness ?? spec?.harness}
          worker={worker}
          session={worker?.appSessionId ? sessions[worker.appSessionId] : undefined}
          onOpen={onOpen}
        />
      </li>
    );
  }
  return (
    <li aria-label={`${task.id} workers`} data-testid="project-task-workers">
      <div className={ROW}>
        <span className="flex min-w-0 flex-1 items-center gap-2">{heading}</span>
        <StateBadge state={task.state} />
        <span aria-hidden="true" className="w-4 shrink-0" />
      </div>
      <ul className="flex flex-col pl-4">
        {task.workers.map((worker) => (
          <li key={worker.id}>
            <WorkerRow
              heading={
                <>
                  <span className="shrink-0 text-body-strong tabular-nums text-muted">
                    {worker.id}
                  </span>
                  <span className="min-w-0 truncate text-body text-primary">{worker.label}</span>
                </>
              }
              state={worker.state}
              provider={worker.harness}
              worker={worker}
              session={worker.appSessionId ? sessions[worker.appSessionId] : undefined}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ul>
    </li>
  );
}

function WorkerRow({
  heading,
  role,
  note,
  state,
  provider,
  worker,
  session,
  onOpen,
}: {
  heading: ReactNode;
  /** Shown beside the harness when the heading names the task, not the worker. */
  role?: string;
  /** The worker's own state, when the row's badge shows its task's. */
  note?: string;
  state: ProjectTaskView['state'] | ProjectWorkerView['state'];
  provider: SessionSummary['provider'] | undefined;
  worker: ProjectWorkerView | undefined;
  session: SessionSummary | undefined;
  onOpen: (workerId: string) => void;
}) {
  const harness = session?.provider ?? provider;
  // The status and the chevron's slot centre on the row's two lines, so every
  // badge ends on one edge whether or not its row opens.
  const content = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">{heading}</span>
        <span className="flex min-w-0 items-center gap-3">
          {role && <span className="shrink-0 text-caption text-muted">{role}</span>}
          {note && <span className="shrink-0 text-caption text-muted">{note}</span>}
          {harness && (
            <WorkerHarness provider={harness} modelId={session?.modelId ?? worker?.modelId} />
          )}
          {worker && <WorkerMarks worker={worker} />}
        </span>
      </span>
      <StateBadge state={state} />
      <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
        {worker?.appSessionId && <ChevronRight className="size-icon-sm text-muted/60" />}
      </span>
    </>
  );
  if (!worker?.appSessionId) return <div className={ROW}>{content}</div>;
  const { id } = worker;
  return (
    <button
      type="button"
      data-testid="project-worker"
      onClick={() => {
        onOpen(id);
      }}
      className={`group ${ROW} transition-colors duration-150 ease-out hover:bg-elevated`}
    >
      {content}
    </button>
  );
}

function WorkerMarks({ worker }: { worker: ProjectWorkerView }) {
  return (
    <>
      {worker.sharedWorktreeFrom && <SharedWorktreeMark from={worker.sharedWorktreeFrom} />}
      {worker.pullRequestUrl && <PullRequestMark url={worker.pullRequestUrl} />}
    </>
  );
}

function workerSessions(state: AppState, project: ProjectView): Sessions {
  const sessions: Partial<AppState['sessions']> = state.sessions;
  const found: Sessions = {};
  for (const worker of project.tasks.flatMap((task) => task.workers)) {
    const session = worker.appSessionId ? sessions[worker.appSessionId] : undefined;
    if (session) found[session.appSessionId] = session;
  }
  return found;
}
