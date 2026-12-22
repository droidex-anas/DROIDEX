import type { ReactNode, Ref } from 'react';
import { GitBranch } from '@droidex/icons';
import type {
  ArtifactRecord,
  ProjectPlan,
  ProjectPlanTask,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
} from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Button } from '../../components/ui/Button';
import { HoverCard } from '../../components/ui/HoverCard';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tooltip } from '../../components/ui/Tooltip';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { OutputsShelf } from './OutputsShelf';
import { ProjectAgentAvatar, ProjectAgentStack } from './ProjectAgentAvatar';
import { leadIsRunning, workerIsRunning } from './projectActivity';
import { workerAgent } from './projectNames';
import { SENDING, SENT, taskStatus } from './statusWords';
import {
  FilesChip,
  PullRequestChip,
  StatusLine,
  useModelName,
  useTaskPullRequest,
} from './TaskBadges';
import { groupTasks } from './taskGroups';
import type { ProjectRead } from './useProjectRead';
import { useAnswers } from './waitingAnswers';
import { useTasksNeedingYou, type NeedingYou } from './waitingEntries';

/** How many finished tasks show while Done is folded, the latest first. */
const LATEST_DONE = 5;

/* The panel's home: the goal and the branch the work lands on, then the tasks
   by what they need: the user, time, or nothing more. A row only tells where a
   task stands; what the user answers is asked in the lead's chat, and the rest
   is in its hover card. Everything shares two edges: marks on the panel's
   content edge, words beside them. */
export function TasksHome({
  project,
  plan,
  artifacts,
  doneOpen,
  needsYouRef,
  onDoneOpen,
  onOpenWorker,
  onOpenArtifact,
  onShowOutputs,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  /** What the Project saved to the Library for the user. */
  artifacts: readonly ArtifactRecord[];
  /** Kept by the Project view, so it survives opening a task and coming back. */
  doneOpen: boolean;
  /** The Needs you group, which the header's bell scrolls to. */
  needsYouRef: Ref<HTMLElement>;
  onDoneOpen: (open: boolean) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onShowOutputs: () => void;
}) {
  const needsYou = useTasksNeedingYou(project);
  const leadRunning = useStoreSelector((state) => leadIsRunning(project, state.sessions));
  const specs = new Map(plan.value?.tasks.map((task) => [task.id, task]) ?? []);
  const tasks = [...project.tasks].sort(
    (a, b) => (specs.get(a.id)?.order ?? 0) - (specs.get(b.id)?.order ?? 0),
  );
  const groups = groupTasks(tasks, needsYou);
  const done = groups.done.sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));

  const rows = (list: ProjectTaskView[]) =>
    list.map((task) => (
      <TaskRow
        key={task.id}
        task={task}
        spec={specs.get(task.id)}
        need={needsYou.get(task.id)}
        leadRunning={leadRunning}
        onOpenWorker={onOpenWorker}
      />
    ));

  return (
    <div data-testid="project-tasks" className="flex flex-col px-2 pb-4">
      <Tooltip label={project.goal} className="block min-w-0 px-3 pb-1">
        <p className="line-clamp-2 text-body text-muted">{project.goal}</p>
      </Tooltip>
      {project.integrationBranch && (
        <Tooltip label={project.integrationBranch} className="block min-w-0">
          <Row
            icon={<GitBranch aria-hidden="true" className="size-icon-sm" />}
            label={<span className="text-secondary">{project.integrationBranch}</span>}
          />
        </Tooltip>
      )}
      {plan.error && (
        <div role="alert" className="flex items-center gap-2 px-3 pt-4 text-caption text-danger">
          <span className="min-w-0 flex-1">Couldn&apos;t read the plan: {plan.error}</span>
          <Button size="sm" onClick={plan.retry}>
            Retry
          </Button>
        </div>
      )}
      <Group ref={needsYouRef} title="Needs you" testId="project-needs-you">
        {rows(groups.needsYou)}
      </Group>
      <Group title="In progress">{rows(groups.inProgress)}</Group>
      <Group title="Up next">{rows(groups.upNext)}</Group>
      <Group
        title="Done"
        action={
          done.length > LATEST_DONE && (
            <Button
              variant="ghost"
              size="sm"
              className="-my-1.5 -mr-2.5"
              aria-expanded={doneOpen}
              onClick={() => {
                onDoneOpen(!doneOpen);
              }}
            >
              {doneOpen ? 'Show fewer' : `Show all ${String(done.length)}`}
            </Button>
          )
        }
      >
        {rows(doneOpen ? done : done.slice(0, LATEST_DONE))}
      </Group>
      {tasks.length === 0 && plan.value !== undefined && (
        <p className="px-3 pt-4 text-body text-muted">
          No tasks yet. The lead writes the plan once it has read the goal.
        </p>
      )}
      <OutputsShelf
        project={project}
        artifacts={artifacts}
        onOpenArtifact={onOpenArtifact}
        onShowAll={onShowOutputs}
      />
    </div>
  );
}

/** A group of rows under its heading; a group with nothing in it is not drawn. */
function Group({
  ref,
  title,
  action,
  testId,
  children,
}: {
  ref?: Ref<HTMLElement>;
  title: string;
  action?: ReactNode;
  testId?: string;
  children: ReactNode[];
}) {
  if (children.length === 0) return null;
  return (
    <section
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      aria-label={title}
      data-testid={testId}
      className="flex flex-col focus:outline-none"
    >
      <SectionHeader inset title={title} action={action} />
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/* A task that is under way: its state's mark, its name with its workers'
   faces, then a status sentence with what it made so far. A task that has not
   started or is done says so by its group, so it takes one line. The row shows
   who has the task now, describes the newest of them and opens the newest with
   a chat; each face opens its own worker. Earlier runs open from the lead's
   chat. A task that waits on the user shows its card in the lead's chat
   instead. A task no worker has started opens nothing and only shows its card. */
function TaskRow({
  task,
  spec,
  need,
  leadRunning,
  onOpenWorker,
}: {
  task: ProjectTaskView;
  spec: ProjectPlanTask | undefined;
  /** What the task waits on the user for, asked in the lead's chat. */
  need: NeedingYou | undefined;
  leadRunning: boolean;
  onOpenWorker: (workerId: string) => void;
}) {
  const { shown, current } = rowWorkers(task);
  const reporters = task.workers.filter((worker) => worker.pullRequestUrl);
  // With none reported, the current worker's chat may still link one.
  if (!reporters.length && current) reporters.push(current);
  const { pullRequests, pullRequest, pullRequestOpen } = useTaskPullRequest(reporters);
  const { status, open, opens } = useRowAction({
    task,
    need,
    current,
    leadRunning,
    pullRequestOpen,
    onOpenWorker,
  });
  const done = status.glyph === 'settled';
  const oneLine = done || status.glyph === 'ready';
  const agents = done ? [] : shown.map((worker) => workerAgent(worker));
  const made = (
    <TaskMade
      task={task}
      pullRequests={done || !pullRequest ? pullRequests : [pullRequest]}
      done={done}
      onOpenWorker={onOpenWorker}
    />
  );

  return (
    <li data-testid="project-task">
      <Tooltip
        label={<TaskCard task={task} spec={spec} worker={shown.at(-1)} />}
        variant="card"
        placement="left-start"
        className="block min-w-0"
      >
        {/* A task no worker has started still takes focus, so its card shows from the keyboard. */}
        <div
          tabIndex={open ? undefined : 0}
          role={open ? undefined : 'group'}
          aria-label={open ? undefined : `${task.title}, ${status.text}`}
          className={`group relative flex gap-2.5 rounded-md px-3 ${oneLine ? 'py-1.5' : 'py-2'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            open ? 'transition-colors duration-150 ease-out hover:bg-elevated' : ''
          }`}
        >
          {open && (
            <button
              type="button"
              aria-label={`${opens} ${task.title}, ${status.text}`}
              onClick={open}
              className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
          )}
          <span className="pointer-events-none flex h-5 w-icon-md shrink-0 items-center justify-center">
            <ActivityStatusGlyph status={status.glyph} decorative />
          </span>
          <div className="pointer-events-none flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 gap-2">
              <span
                className={`min-w-24 flex-1 truncate ${oneLine ? 'text-body' : 'text-body-strong'} ${done ? 'text-secondary' : 'text-primary'}`}
              >
                {task.title}
              </span>
              {agents.length > 0 && (
                // Over the chips below, whose hit areas reach up to the faces.
                <span className="pointer-events-auto relative z-10">
                  <ProjectAgentStack
                    agents={agents}
                    onOpen={(agent) => {
                      onOpenWorker(agent.key);
                    }}
                  />
                </span>
              )}
              {oneLine && made}
            </div>
            {!oneLine && (
              <div className="flex h-5 min-w-0 items-center gap-2 text-label">
                <span className="flex min-w-0 flex-1">
                  <StatusLine status={status} />
                </span>
                {made}
              </div>
            )}
          </div>
        </div>
      </Tooltip>
    </li>
  );
}

/* What a task made so far, at the end of its row: its pull requests, else its
   changed files. The words end on the faces' edge; the fill hangs into the
   row's padding. A finished task with many wraps them, so its name stays. */
function TaskMade({
  task,
  pullRequests,
  done,
  onOpenWorker,
}: {
  task: ProjectTaskView;
  pullRequests: ReturnType<typeof useTaskPullRequest>['pullRequests'];
  done: boolean;
  onOpenWorker: (workerId: string) => void;
}) {
  const filesWorker = task.workers.findLast((worker) => worker.changedFiles);
  if (pullRequests.length === 0 && !filesWorker) return null;
  return (
    <span className="pointer-events-auto relative -my-1 -mr-2.5 flex min-w-0 flex-wrap justify-end">
      {pullRequests.map((read) => {
        // That a finished task's pull request is merged goes without saying.
        const merged = done && read.state?.toUpperCase() === 'MERGED';
        return <PullRequestChip key={read.url} url={read.url} read={merged ? undefined : read} />;
      })}
      {pullRequests.length === 0 && filesWorker?.changedFiles && (
        <FilesChip
          count={filesWorker.changedFiles}
          onOpen={() => {
            onOpenWorker(filesWorker.id);
          }}
        />
      )}
    </span>
  );
}

/* Who has the task now: its running workers, else its latest. The row opens
   the newest of them with a chat, else the newest worker that has one. */
function rowWorkers(task: ProjectTaskView) {
  const running = task.workers.filter(
    (worker) =>
      worker.state === 'working' || worker.state === 'queued' || worker.state === 'waiting on you',
  );
  const shown = running.length ? running : task.workers.slice(-1);
  const current =
    shown.findLast((worker) => worker.appSessionId) ??
    task.workers.findLast((worker) => worker.appSessionId);
  return { shown, current };
}

/* What a row says and what it opens. A task that waits on the user shows its
   card in the lead's chat, and says the same as the card while the answer is
   on its way; any other opens the row's current worker. */
function useRowAction({
  task,
  need,
  current,
  leadRunning,
  pullRequestOpen,
  onOpenWorker,
}: {
  task: ProjectTaskView;
  need: NeedingYou | undefined;
  current: ProjectWorkerView | undefined;
  leadRunning: boolean;
  pullRequestOpen: boolean;
  onOpenWorker: (workerId: string) => void;
}) {
  const answers = useAnswers();
  const runner = useStoreSelector((state) =>
    task.workers.findLast((worker) => workerIsRunning(worker, state.sessions)),
  );
  const activity = useStoreSelector((state) => {
    const id = runner?.appSessionId;
    return id && id in state.transcripts
      ? digestTranscriptMemo(state.transcripts[id])?.activity
      : undefined;
  });
  let status = taskStatus(task, need?.waited, { runner, activity, leadRunning, pullRequestOpen });
  if (need) {
    const { busy, sent } = answers.answering(need.key);
    if (busy) status = SENDING;
    else if (sent) status = SENT;
    return {
      status,
      open: () => {
        answers.reveal(need.key);
      },
      opens: sent ? 'Open' : 'Answer',
    };
  }
  return {
    status,
    open: current
      ? () => {
          onOpenWorker(current.id);
        }
      : undefined,
    opens: 'Open',
  };
}

/* What a row leaves out: who works on the task and on what, then what
   finishes it, what verified it, and what it takes for granted. */
function TaskCard({
  task,
  spec,
  worker,
}: {
  task: ProjectTaskView;
  spec: ProjectPlanTask | undefined;
  worker: ProjectWorkerView | undefined;
}) {
  const notes = [
    { label: 'Done when', text: spec?.doneWhen ?? '' },
    { label: 'Verified', text: task.resolvedSummary ?? '' },
    { label: 'Assumes', text: spec?.assumptions.join('; ') ?? '' },
  ].filter((note) => note.text);
  return (
    <HoverCard
      icon={worker && <ProjectAgentAvatar agent={workerAgent(worker)} />}
      context={worker ? <WorkerContext worker={worker} /> : spec && PROVIDER_LABELS[spec.harness]}
      title={task.title}
      notes={notes}
    />
  );
}

/** "Claude Code · Claude Opus 5.5": where the worker runs, by the model's full name. */
function WorkerContext({ worker }: { worker: ProjectWorkerView }) {
  const modelId = useStoreSelector((state) => {
    const id = worker.appSessionId;
    return id && id in state.sessions ? state.sessions[id].modelId : undefined;
  });
  const model = useModelName(worker.harness, modelId ?? worker.modelId);
  const harness = PROVIDER_LABELS[worker.harness];
  return <>{model ? `${harness} · ${model}` : harness}</>;
}
