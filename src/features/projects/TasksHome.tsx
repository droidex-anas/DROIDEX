import { useState, type ReactNode } from 'react';
import { Check } from '@droidex/icons';
import type {
  ArtifactRecord,
  ProjectPlan,
  ProjectPlanTask,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
  SessionSummary,
} from '@droidex/protocol';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { LibraryArtifactChip } from '../../components/composer/LibraryArtifactChip';
import { Button } from '../../components/ui/Button';
import { RowCaret } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { useTasksNeedingYou } from './waitingEntries';
import { ProjectAgentAvatar, ProjectAgentStack } from './ProjectAgentAvatar';
import { taskName, workerAgent, type ProjectAgent } from './projectNames';
import { outputsByTask } from './projectOutputs';
import { taskStatus, workerStatus, type Waited } from './statusWords';
import { PullRequestChip, StatusLine, StatusWithHarness, WorkerHarness } from './TaskBadges';
import { groupTasks } from './taskGroups';
import type { ProjectRead } from './useProjectRead';

const OUTPUTS_SHOWN = 6;

type Sessions = Partial<Record<string, SessionSummary>>;

/* The panel's home: the goal, then the tasks by what they need: the user,
   time, or nothing more. It only tells where things stand; what the user
   answers is asked in the lead's chat. */
export function TasksHome({
  project,
  plan,
  artifacts,
  doneOpen,
  onDoneOpen,
  onOpenWorker,
  onOpenArtifact,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  /** What the Project saved to the Library for the user. */
  artifacts: readonly ArtifactRecord[];
  /** Kept by the Project view, so it survives opening a task and coming back. */
  doneOpen: boolean;
  onDoneOpen: (open: boolean) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const needsYou = useTasksNeedingYou(project);
  const sessions = useStoreSelector((state) => workerSessions(state, project), shallowEqual);
  const specs = new Map(plan.value?.tasks.map((task) => [task.id, task]) ?? []);
  const tasks = [...project.tasks].sort(
    (a, b) => (specs.get(a.id)?.order ?? 0) - (specs.get(b.id)?.order ?? 0),
  );
  const { running, checking, paused, upNext, done, held } = groupTasks(tasks, needsYou);
  const byTask = outputsByTask(project, artifacts);
  const pullRequests = [...new Set(project.tasks.flatMap(pullRequestUrls))];

  const row = (task: ProjectTaskView) => (
    <TaskRow
      key={task.id}
      project={project}
      task={task}
      spec={specs.get(task.id)}
      waited={needsYou.get(task.id)}
      sessions={sessions}
      outputs={byTask.get(task.id)}
      onOpenWorker={onOpenWorker}
      onOpenArtifact={onOpenArtifact}
    />
  );

  return (
    <div data-testid="project-tasks" className="flex flex-col gap-4 px-2 pb-4 pt-1">
      <p className="line-clamp-3 break-words px-2 text-body text-secondary" title={project.goal}>
        <span className="text-muted">Goal </span>
        {project.goal}
      </p>
      {plan.error && (
        <div role="alert" className="flex items-center gap-2 px-2 text-caption text-danger">
          <span className="min-w-0 flex-1">Couldn&apos;t read the plan: {plan.error}</span>
          <Button size="sm" onClick={plan.retry}>
            Retry
          </Button>
        </div>
      )}
      {held.length > 0 && (
        <Group title="Needs you" count={held.length} testId="project-needs-you">
          {held.map(row)}
        </Group>
      )}
      {running.length > 0 && (
        <Group title="Running" count={running.length}>
          {running.map(row)}
        </Group>
      )}
      {checking.length > 0 && (
        <Group title="Lead checking" count={checking.length}>
          {checking.map(row)}
        </Group>
      )}
      {paused.length > 0 && (
        <Group title="Paused" count={paused.length}>
          {paused.map(row)}
        </Group>
      )}
      {upNext.length > 0 && (
        <Group title="Up next" count={upNext.length}>
          {upNext.map(row)}
        </Group>
      )}
      {done.length > 0 && (
        <section aria-label="Done" className="flex flex-col">
          <button
            type="button"
            aria-expanded={doneOpen}
            onClick={() => {
              onDoneOpen(!doneOpen);
            }}
            className="flex items-center gap-1 self-start rounded-md px-2 py-1 text-label text-secondary transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Done · {done.length}
            <RowCaret open={doneOpen} />
          </button>
          {doneOpen && <ul className="flex flex-col">{done.map(row)}</ul>}
        </section>
      )}
      {tasks.length === 0 && plan.value !== undefined && (
        <p className="px-2 text-body text-muted">
          No tasks yet. The lead writes the plan once it has read the goal.
        </p>
      )}
      {(artifacts.length > 0 || pullRequests.length > 0) && (
        <section aria-label="Outputs" className="flex flex-col gap-1.5 px-2">
          <h2 className="flex items-center text-label text-secondary">
            <span className="flex-1">Outputs</span>
            {artifacts.length > OUTPUTS_SHOWN && <ViewAll />}
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {artifacts.slice(0, OUTPUTS_SHOWN).map((artifact) => (
              <OutputChip key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
            ))}
            {pullRequests.map((url) => (
              <PullRequestChip key={url} url={url} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Group({
  title,
  count,
  testId,
  children,
}: {
  title: string;
  count: number;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} data-testid={testId} className="flex flex-col">
      <h2 className="px-2 pb-0.5 text-label text-secondary">
        {title} · {count}
      </h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function ViewAll() {
  const dispatch = useStoreDispatch();
  return (
    <button
      type="button"
      onClick={() => {
        dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts' });
      }}
      className="rounded-sm text-label text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      View all
    </button>
  );
}

function OutputChip({
  artifact,
  onOpen,
}: {
  artifact: ArtifactRecord;
  onOpen: (artifact: ArtifactRecord) => void;
}) {
  return (
    <LibraryArtifactChip
      item={{ artifact }}
      openLabel={`Open ${artifact.title}`}
      onOpen={() => {
        onOpen(artifact);
      }}
    />
  );
}

/* A row's frame: the whole row opens what it names, while the actions on it
   stay their own buttons. */
function RowFrame({
  label,
  onOpen,
  expanded,
  className = '',
  children,
}: {
  label: string;
  onOpen: (() => void) | undefined;
  /** Set when the row shows and hides its details rather than opening a view. */
  expanded?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    // The overlay button is the keyboard's way in; a click on the row's text
    // that keeps its own hover, such as the model name, opens the row too.
    <div
      className={`group relative flex min-w-0 flex-col rounded-md px-2 py-1.5 ${
        onOpen ? 'transition-colors duration-150 ease-out hover:bg-elevated' : ''
      } ${className}`}
      onClick={(event) => {
        if (
          onOpen &&
          !(event.target instanceof Element && event.target.closest('button, a, input'))
        )
          onOpen();
      }}
    >
      {onOpen && (
        <button
          type="button"
          aria-label={label}
          aria-expanded={expanded}
          onClick={onOpen}
          className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        />
      )}
      {children}
    </div>
  );
}

/* A task's name, with the faces of the workers it has had. */
function TitleLine({ title, agents }: { title: string; agents: ProjectAgent[] }) {
  return (
    <span className="pointer-events-none flex min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-body text-primary">{title}</span>
      {agents.length > 0 && <ProjectAgentStack agents={agents} />}
    </span>
  );
}

function TaskRow({
  project,
  task,
  spec,
  waited,
  sessions,
  outputs,
  onOpenWorker,
  onOpenArtifact,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  spec: ProjectPlanTask | undefined;
  /** What the task waits on the user for, in the lead's chat. */
  waited: Waited | undefined;
  sessions: Sessions;
  outputs: ArtifactRecord[] | undefined;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const latest = task.workers.findLast((worker) => worker.appSessionId);
  const { title } = task;
  // A task no worker has started opens nothing, so its row shows its details in place.
  const showsDetails = !latest && spec !== undefined;
  let open: (() => void) | undefined;
  if (latest)
    open = () => {
      onOpenWorker(latest.id);
    };
  else if (showsDetails)
    open = () => {
      setDetailsOpen((shown) => !shown);
    };
  const several = task.workers.length > 1;
  const worker = task.workers.at(-1);
  const session = worker?.appSessionId ? sessions[worker.appSessionId] : undefined;
  const provider = session?.provider ?? worker?.harness ?? spec?.harness;
  const pullRequests = new Set(pullRequestUrls(task)).size;
  const agents = task.workers.map((entry) =>
    workerAgent(project, entry, sessionHarness(entry, sessions)),
  );

  const card = (
    <RowFrame
      label={showsDetails ? `Details of ${title}` : `Open ${title}`}
      onOpen={open}
      expanded={showsDetails ? detailsOpen : undefined}
    >
      {task.state === 'done' && !waited ? (
        <span className="pointer-events-none flex min-w-0 items-center gap-2">
          <Check aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
          <TitleLine title={title} agents={agents} />
        </span>
      ) : (
        <>
          <TitleLine title={title} agents={agents} />
          {/* A planned task's group already says it is up next. */}
          {(task.state !== 'planned' || waited) && (
            <span className="pointer-events-none flex min-w-0 text-caption">
              <StatusLine status={taskStatus(project, task, waited)} />
            </span>
          )}
          {provider && !several && (
            <span className="pointer-events-none flex min-w-0 items-center gap-2 text-caption text-muted">
              <WorkerHarness
                provider={provider}
                modelId={session?.modelId ?? worker?.modelId}
                mark={!worker}
              />
              {pullRequests > 0 && (
                <span className="shrink-0">· {countLabel(pullRequests, 'PR')}</span>
              )}
            </span>
          )}
        </>
      )}
    </RowFrame>
  );

  return (
    <li data-testid="project-task" className="flex flex-col">
      {spec ? (
        <>
          {/* Disabled rather than dropped, so the toggle keeps focus as the details open. */}
          <Tooltip
            label={<TaskDetails project={project} task={task} spec={spec} />}
            variant="card"
            placement="left"
            className="block min-w-0"
            disabled={detailsOpen}
          >
            {card}
          </Tooltip>
          {detailsOpen && <TaskDetails project={project} task={task} spec={spec} />}
        </>
      ) : (
        card
      )}
      {several && (
        <ul
          aria-label={`Workers on ${title}`}
          data-testid="project-task-workers"
          className="flex flex-col pl-4"
        >
          {task.workers.map((entry) => (
            <WorkerRow
              key={entry.id}
              project={project}
              worker={entry}
              session={entry.appSessionId ? sessions[entry.appSessionId] : undefined}
              onOpenWorker={onOpenWorker}
            />
          ))}
        </ul>
      )}
      {outputs && task.state !== 'done' && (
        <div className="flex flex-wrap gap-1.5 pb-1 pl-9 pt-0.5">
          {outputs.slice(0, 3).map((artifact) => (
            <OutputChip key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
          ))}
        </div>
      )}
    </li>
  );
}

function WorkerRow({
  project,
  worker,
  session,
  onOpenWorker,
}: {
  project: ProjectView;
  worker: ProjectWorkerView;
  session: SessionSummary | undefined;
  onOpenWorker: (workerId: string) => void;
}) {
  const harness = session?.provider ?? worker.harness;
  return (
    <li data-testid="project-worker">
      <RowFrame
        label={`Open ${worker.title} on ${PROVIDER_LABELS[harness]}`}
        className="py-1"
        onOpen={
          worker.appSessionId
            ? () => {
                onOpenWorker(worker.id);
              }
            : undefined
        }
      >
        <span className="pointer-events-none flex min-w-0 items-center gap-2 text-caption text-muted">
          <ProjectAgentAvatar agent={workerAgent(project, worker, harness)} />
          <StatusWithHarness
            status={workerStatus(worker)}
            provider={harness}
            modelId={session?.modelId ?? worker.modelId}
          />
        </span>
      </RowFrame>
    </li>
  );
}

/** The hover card's extras: what finishes the task, what verified it, and what it assumes. */
function TaskDetails({
  project,
  task,
  spec,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  spec: ProjectPlanTask;
}) {
  const rows: [string, string][] = [
    ['Done when', spec.doneWhen],
    ...(task.resolvedSummary ? [['Verified', task.resolvedSummary] as [string, string]] : []),
    ...spec.assumptions.map((assumption): [string, string] => ['Assumes', assumption]),
    ['Harness', PROVIDER_LABELS[spec.harness]],
    ...(spec.reviews ? [['Reviews', taskName(project, spec.reviews)] as [string, string]] : []),
  ];
  return (
    <dl className="flex flex-col gap-1 px-3 py-2.5 text-left">
      {rows.map(([label, value], index) => (
        <div key={index} className="flex gap-3">
          <dt className="w-16 shrink-0 text-caption text-muted">{label}</dt>
          <dd className="line-clamp-2 min-w-0 break-words text-caption text-primary">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function pullRequestUrls(task: ProjectTaskView): string[] {
  return task.workers.flatMap((worker) => (worker.pullRequestUrl ? [worker.pullRequestUrl] : []));
}

/** The harness a worker runs on now: its chat's, once the chat is known. */
function sessionHarness(worker: ProjectWorkerView, sessions: Sessions) {
  return (
    (worker.appSessionId ? sessions[worker.appSessionId]?.provider : undefined) ?? worker.harness
  );
}

function countLabel(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function workerSessions(state: AppState, project: ProjectView): Sessions {
  const sessions: Sessions = state.sessions;
  const found: Record<string, SessionSummary> = {};
  for (const worker of project.tasks.flatMap((task) => task.workers)) {
    const session = worker.appSessionId ? sessions[worker.appSessionId] : undefined;
    if (session) found[session.appSessionId] = session;
  }
  return found;
}
