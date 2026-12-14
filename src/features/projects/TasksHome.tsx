import { useContext, useState, type ReactNode } from 'react';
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
import { outputsByTask } from './projectOutputs';
import { ProjectTaskTitles } from './projectTaskTitles';
import { PullRequestChip, StateWord, WorkerHarness } from './TaskBadges';
import { groupTasks, shownTaskState, type ShownTaskState } from './taskGroups';
import type { ProjectRead } from './useProjectRead';
import {
  AnswerError,
  ArchivedNote,
  ReplyChoices,
  SHORT_TEXT,
  takesReply,
  useAnswer,
  useWaitingEntries,
  waitingKind,
  waitingText,
  WaitingButtons,
  type WaitingEntry,
} from './WaitingStrip';

const OUTPUTS_SHOWN = 6;

type Sessions = Partial<Record<string, SessionSummary>>;

/* The panel's home: the goal, then the tasks by what they need: the user,
   time, or nothing more. Anything the user must act on sits on its row. */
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
  const entries = useWaitingEntries(project);
  const sessions = useStoreSelector((state) => workerSessions(state, project), shallowEqual);
  const specs = new Map(plan.value?.tasks.map((task) => [task.id, task]) ?? []);
  const tasks = [...project.tasks].sort(
    (a, b) => (specs.get(a.id)?.order ?? 0) - (specs.get(b.id)?.order ?? 0),
  );
  const { running, checking, paused, upNext, done, held } = groupTasks(
    tasks,
    new Set(entries.flatMap((entry) => entryTask(entry) ?? [])),
  );
  const byTask = outputsByTask(project, artifacts);
  // Workers a request opens. A task listed only in Needs you keeps its other
  // workers and its outputs in reach under its first request.
  const opened = new Set(
    entries.flatMap((entry) => {
      const worker = workerOf(project, entry);
      return worker?.appSessionId ? worker.id : [];
    }),
  );
  const heldUnder = (entry: WaitingEntry) => {
    const task = held.find((candidate) => candidate.id === entryTask(entry));
    if (!task || entries.find((other) => entryTask(other) === task.id) !== entry) return undefined;
    return {
      taskId: task.id,
      workers: task.workers.filter((worker) => !opened.has(worker.id)),
      outputs: byTask.get(task.id) ?? [],
    };
  };
  const pullRequests = [...new Set(project.tasks.flatMap(pullRequestUrls))];

  const row = (task: ProjectTaskView) => (
    <TaskRow
      key={task.id}
      task={task}
      spec={specs.get(task.id)}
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
      {entries.length > 0 && (
        <Group title="Needs you" count={entries.length} testId="project-needs-you">
          {entries.map((entry) => (
            <NeedsYouRow
              key={entry.key}
              projectId={project.id}
              archived={project.archivedAt !== undefined}
              entry={entry}
              worker={workerOf(project, entry)}
              heldTask={heldUnder(entry)}
              sessions={sessions}
              onOpenWorker={onOpenWorker}
              onOpenArtifact={onOpenArtifact}
            />
          ))}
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

function TitleLine({ id, title }: { id: string; title: string }) {
  return (
    <span className="pointer-events-none flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 text-body-strong tabular-nums text-muted">{id}</span>
      <span className="min-w-0 truncate text-body text-primary">{title}</span>
    </span>
  );
}

function NeedsYouRow({
  projectId,
  archived,
  entry,
  worker,
  heldTask,
  sessions,
  onOpenWorker,
  onOpenArtifact,
}: {
  projectId: string;
  archived: boolean;
  entry: WaitingEntry;
  worker: ProjectWorkerView | undefined;
  /** For a task listed only in Needs you: its workers no request opens, and its outputs. */
  heldTask: { taskId: string; workers: ProjectWorkerView[]; outputs: ArtifactRecord[] } | undefined;
  sessions: Sessions;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const titles = useContext(ProjectTaskTitles);
  const answer = useAnswer(projectId, entry.key);
  const reply = takesReply(entry);
  const [answering, setAnswering] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const taskId = entryTask(entry);
  const word = waitingKind(entry);
  const text = waitingText(entry);
  const long = text.length > SHORT_TEXT || text.includes('\n');
  const clipped = long && !expanded;
  const openable = worker?.appSessionId ? worker.id : undefined;
  let actions: ReactNode;
  if (archived) actions = <ArchivedNote />;
  else if (!reply)
    actions = (
      <WaitingButtons
        entry={entry}
        answer={answer}
        onOpenWorker={onOpenWorker}
        textClipped={clipped}
      />
    );
  else if (!answering)
    actions = (
      <Button
        variant="primary"
        size="sm"
        onClick={() => {
          setAnswering(true);
        }}
      >
        Answer
      </Button>
    );
  return (
    <li data-testid="project-needs-you-row">
      <RowFrame
        label={`Open ${worker?.id ?? 'worker'}`}
        onOpen={
          openable
            ? () => {
                onOpenWorker(openable);
              }
            : undefined
        }
      >
        <TitleLine
          id={taskId ?? 'Lead'}
          title={(taskId && titles.get(taskId)) ?? (taskId ? '' : 'The lead asks you')}
        />
        <p
          className={`pointer-events-none whitespace-pre-wrap break-words text-caption text-secondary ${
            clipped ? 'line-clamp-3' : ''
          }`}
        >
          <span className={word.className}>{word.label}: </span>
          {text}
        </p>
        {long && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((shown) => !shown);
            }}
            className="relative self-start rounded-sm text-caption text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {expanded ? 'Show less' : 'Show all'}
          </button>
        )}
        <span className="flex min-w-0 items-center gap-2 pt-1">
          <span className="pointer-events-none min-w-0 flex-1">
            {worker && <WorkerHarness provider={worker.harness} modelId={worker.modelId} />}
          </span>
          <span className="relative flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {actions}
          </span>
        </span>
        {reply && answering && !archived && (
          <div className="relative flex flex-wrap items-center gap-1.5 pt-1.5">
            <ReplyChoices item={entry.item} answer={answer} replyOpen focusField />
          </div>
        )}
        <AnswerError error={answer.error} />
      </RowFrame>
      {heldTask && heldTask.workers.length > 0 && (
        <ul aria-label={`${heldTask.taskId} workers`} className="flex flex-col pl-4">
          {heldTask.workers.map((entry) => (
            <WorkerRow
              key={entry.id}
              worker={entry}
              session={entry.appSessionId ? sessions[entry.appSessionId] : undefined}
              onOpenWorker={onOpenWorker}
            />
          ))}
        </ul>
      )}
      {heldTask && heldTask.outputs.length > 0 && (
        <div
          aria-label={`${heldTask.taskId} outputs`}
          role="group"
          className="flex flex-wrap gap-1.5 pb-1 pl-9 pt-0.5"
        >
          {heldTask.outputs.slice(0, 3).map((artifact) => (
            <OutputChip key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
          ))}
        </div>
      )}
    </li>
  );
}

function TaskRow({
  task,
  spec,
  sessions,
  outputs,
  onOpenWorker,
  onOpenArtifact,
}: {
  task: ProjectTaskView;
  spec: ProjectPlanTask | undefined;
  sessions: Sessions;
  outputs: ArtifactRecord[] | undefined;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const latest = task.workers.findLast((worker) => worker.appSessionId);
  const title = spec?.title ?? task.id;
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
  const state = shownTaskState(task);

  const card = (
    <RowFrame
      label={showsDetails ? `Details of ${task.id}, ${title}` : `Open ${task.id}, ${title}`}
      onOpen={open}
      expanded={showsDetails ? detailsOpen : undefined}
    >
      {task.state === 'done' ? (
        <span className="pointer-events-none flex min-w-0 items-center gap-2">
          <Check aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
          <TitleLine id={task.id} title={title} />
        </span>
      ) : (
        <>
          <TitleLine id={task.id} title={title} />
          {/* A planned task's group already says it is up next. */}
          {task.state !== 'planned' && (
            <span className="pointer-events-none flex min-w-0 gap-1 text-caption text-muted">
              <StateWord state={state} />
              {statusDetail(task, state) && (
                <span className="min-w-0 truncate">· {statusDetail(task, state)}</span>
              )}
            </span>
          )}
          {provider && !several && (
            <span className="pointer-events-none flex min-w-0 items-center gap-2 text-caption text-muted">
              <WorkerHarness provider={provider} modelId={session?.modelId ?? worker?.modelId} />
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
            label={<TaskDetails task={task} spec={spec} />}
            variant="card"
            placement="left"
            className="block min-w-0"
            disabled={detailsOpen}
          >
            {card}
          </Tooltip>
          {detailsOpen && <TaskDetails task={task} spec={spec} />}
        </>
      ) : (
        card
      )}
      {several && (
        <ul
          aria-label={`${task.id} workers`}
          data-testid="project-task-workers"
          className="flex flex-col pl-4"
        >
          {task.workers.map((entry) => (
            <WorkerRow
              key={entry.id}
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
  worker,
  session,
  onOpenWorker,
}: {
  worker: ProjectWorkerView;
  session: SessionSummary | undefined;
  onOpenWorker: (workerId: string) => void;
}) {
  return (
    <li data-testid="project-worker">
      <RowFrame
        label={`Open ${worker.id}, ${worker.label}`}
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
          <span className="shrink-0 text-label tabular-nums text-secondary">{worker.id}</span>
          <span className="shrink-0 text-secondary">{worker.label}</span>
          <StateWord state={worker.state} />
          <WorkerHarness
            provider={session?.provider ?? worker.harness}
            modelId={session?.modelId ?? worker.modelId}
          />
        </span>
      </RowFrame>
    </li>
  );
}

/** The hover card's extras: what finishes the task, what verified it, and what it assumes. */
function TaskDetails({ task, spec }: { task: ProjectTaskView; spec: ProjectPlanTask }) {
  const rows: [string, string][] = [
    ['Done when', spec.doneWhen],
    ...(task.resolvedSummary ? [['Verified', task.resolvedSummary] as [string, string]] : []),
    ...spec.assumptions.map((assumption): [string, string] => ['Assumes', assumption]),
    ['Owner', `${spec.owner} · ${PROVIDER_LABELS[spec.harness]}`],
    ...(spec.reviews ? [['Reviews', spec.reviews] as [string, string]] : []),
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

// The latest thing a worker said about the task, else what its state means.
function statusDetail(task: ProjectTaskView, state: ShownTaskState): string | undefined {
  let latest: ProjectWorkerView | undefined;
  for (const worker of task.workers)
    if (worker.lastReport && (worker.reportedAt ?? 0) >= (latest?.reportedAt ?? 0)) latest = worker;
  if (latest?.lastReport) return latest.lastReport;
  if (state === 'queued') return 'waiting for a free slot';
  return undefined;
}

function pullRequestUrls(task: ProjectTaskView): string[] {
  return task.workers.flatMap((worker) => (worker.pullRequestUrl ? [worker.pullRequestUrl] : []));
}

function countLabel(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function entryTask(entry: WaitingEntry): string | undefined {
  return entry.kind === 'permission' ? entry.taskId : entry.item.taskId;
}

function workerOf(project: ProjectView, entry: WaitingEntry): ProjectWorkerView | undefined {
  const workerId = entry.kind === 'permission' ? entry.workerId : entry.item.workerId;
  if (!workerId) return undefined;
  return project.tasks.flatMap((task) => task.workers).find((worker) => worker.id === workerId);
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
