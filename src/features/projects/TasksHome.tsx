import { useLayoutEffect, type ReactNode, type Ref } from 'react';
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
import { RowCaret } from '../../components/ui/Row';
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

/* The panel's home: the goal, then the tasks by what they need: the user,
   time, or nothing more. A row only tells where a task stands; what the user
   answers is asked in the lead's chat, and the rest is in its hover card. */
export function TasksHome({
  project,
  plan,
  artifacts,
  doneOpen,
  needsYouRef,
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
  /** The Needs you group, which the header's bell scrolls to. */
  needsYouRef: Ref<HTMLElement>;
  onDoneOpen: (open: boolean) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const needsYou = useTasksNeedingYou(project);
  const leadRunning = useStoreSelector((state) => leadIsRunning(project, state.sessions));
  const specs = new Map(plan.value?.tasks.map((task) => [task.id, task]) ?? []);
  const tasks = [...project.tasks].sort(
    (a, b) => (specs.get(a.id)?.order ?? 0) - (specs.get(b.id)?.order ?? 0),
  );
  const groups = groupTasks(tasks, needsYou);
  // With nothing else left, Done is the whole story, so it opens by itself,
  // before the closed list is ever painted.
  const allDone = tasks.length > 0 && groups.done.length === tasks.length;
  useLayoutEffect(() => {
    if (allDone) onDoneOpen(true);
  }, [allDone, onDoneOpen]);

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
      <Tooltip label={project.goal} className="block min-w-0 px-3">
        <p className="truncate text-body text-muted">{project.goal}</p>
      </Tooltip>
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
      {groups.done.length > 0 && (
        <section aria-label="Done" className="flex flex-col">
          <SectionHeader
            inset
            title={
              <button
                type="button"
                aria-expanded={doneOpen}
                onClick={() => {
                  onDoneOpen(!doneOpen);
                }}
                className="flex items-center gap-1.5 rounded-sm transition-colors hover:text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Done <span className="tabular-nums">{groups.done.length}</span>
                <RowCaret open={doneOpen} />
              </button>
            }
          />
          {doneOpen && <ul className="flex flex-col">{rows(groups.done)}</ul>}
        </section>
      )}
      {tasks.length === 0 && plan.value !== undefined && (
        <p className="px-3 pt-4 text-body text-muted">
          No tasks yet. The lead writes the plan once it has read the goal.
        </p>
      )}
      <OutputsShelf project={project} artifacts={artifacts} onOpenArtifact={onOpenArtifact} />
    </div>
  );
}

/** A group of rows under its heading; a group with nothing in it is not drawn. */
function Group({
  ref,
  title,
  testId,
  children,
}: {
  ref?: Ref<HTMLElement>;
  title: string;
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
      <SectionHeader inset title={title} />
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/* A task in three lines at most: its state's mark and its name with its
   workers' faces, one status sentence, then its pull request and changed
   files when there are any. The row shows who has the task now, describes the
   newest of them and opens the newest with a chat; each face opens its own
   worker. Earlier runs open from the lead's chat. A task that waits on the user
   shows its card in the lead's chat instead. A task no worker has started opens
   nothing and only shows its card. */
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
  const { pullRequest, pullRequestOpen } = useTaskPullRequest(reporters);
  const { status, open, opens } = useRowAction({
    task,
    need,
    current,
    leadRunning,
    pullRequestOpen,
    onOpenWorker,
  });
  const filesWorker = task.workers.findLast((worker) => worker.changedFiles !== undefined);
  const files = filesWorker?.changedFiles ?? 0;
  const showFiles = filesWorker && files > 0;
  const agents = shown.map((worker) => workerAgent(worker));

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
          className={`group relative flex gap-2.5 rounded-md px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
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
          <span className="pointer-events-none flex h-5 w-4 shrink-0 items-center justify-center">
            <ActivityStatusGlyph status={status.glyph} decorative />
          </span>
          <div className="pointer-events-none flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex h-5 min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
                {task.title}
              </span>
              {agents.length > 0 && (
                <span className="pointer-events-auto relative">
                  <ProjectAgentStack
                    agents={agents}
                    onOpen={(agent) => {
                      onOpenWorker(agent.key);
                    }}
                  />
                </span>
              )}
            </div>
            <span className="flex min-w-0 text-label">
              <StatusLine status={status} />
            </span>
            {(pullRequest !== undefined || showFiles) && (
              // The chips' text sits on the title's edge; their fills hang into the row's padding.
              <div className="pointer-events-auto relative -ml-2.5 flex items-center gap-1 pt-1">
                {pullRequest && <PullRequestChip url={pullRequest.url} read={pullRequest} />}
                {showFiles && (
                  <FilesChip
                    count={files}
                    onOpen={() => {
                      onOpenWorker(filesWorker.id);
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </Tooltip>
    </li>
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
