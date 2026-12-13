import { Activity, ChevronRight } from '@droidex/icons';
import type { ProjectPlan, ProjectTaskView, ProjectView, SessionSummary } from '@droidex/protocol';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { PullRequestMark, TaskStateBadge, WorkerHarness } from './TaskBadges';

const GROUPS = [
  { label: 'Active', states: ['working', 'waiting on you', 'paused'] },
  { label: 'Queued', states: ['queued'] },
  { label: 'Finished', states: ['done'] },
] as const satisfies readonly { label: string; states: readonly ProjectTaskView['state'][] }[];

/* The tasks that have a worker or wait for one. Opening one shows its
   conversation in the panel. */
export function WorkersTab({
  project,
  plan,
  onOpen,
}: {
  project: ProjectView;
  plan: ProjectPlan | null | undefined;
  onOpen: (taskId: string) => void;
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
              <WorkerRow
                key={task.id}
                task={task}
                title={plan?.tasks.find((entry) => entry.id === task.id)?.title}
                harness={plan?.tasks.find((entry) => entry.id === task.id)?.harness}
                session={task.workerAppSessionId ? sessions[task.workerAppSessionId] : undefined}
                onOpen={onOpen}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function WorkerRow({
  task,
  title,
  harness,
  session,
  onOpen,
}: {
  task: ProjectTaskView;
  title: string | undefined;
  harness: SessionSummary['provider'] | undefined;
  session: SessionSummary | undefined;
  onOpen: (taskId: string) => void;
}) {
  const provider = session?.provider ?? harness;
  const opens = task.workerAppSessionId !== undefined;
  // The status and the chevron's slot centre on the row's two lines, so every
  // badge ends on one edge whether or not its row opens.
  const content = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-body-strong tabular-nums text-muted">{task.id}</span>
          <span className="min-w-0 truncate text-body text-primary">{title ?? task.id}</span>
        </span>
        <span className="flex min-w-0 items-center gap-3">
          {provider && <WorkerHarness provider={provider} modelId={session?.modelId} />}
          {task.pullRequestUrl && <PullRequestMark url={task.pullRequestUrl} />}
        </span>
      </span>
      <TaskStateBadge state={task.state} />
      <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
        {opens && <ChevronRight className="size-icon-sm text-muted/60" />}
      </span>
    </>
  );
  const row = 'flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-left';
  return (
    <li>
      {opens ? (
        <button
          type="button"
          data-testid="project-worker"
          onClick={() => {
            onOpen(task.id);
          }}
          className={`group ${row} transition-colors duration-150 ease-out hover:bg-elevated`}
        >
          {content}
        </button>
      ) : (
        <div className={row}>{content}</div>
      )}
    </li>
  );
}

function workerSessions(state: AppState, project: ProjectView): Record<string, SessionSummary> {
  const sessions: Partial<AppState['sessions']> = state.sessions;
  const found: Record<string, SessionSummary> = {};
  for (const task of project.tasks) {
    const session = task.workerAppSessionId ? sessions[task.workerAppSessionId] : undefined;
    if (session) found[session.appSessionId] = session;
  }
  return found;
}
