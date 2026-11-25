import { useState, type KeyboardEvent } from 'react';
import { Plus, Spinner } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { SessionActivityStatus } from '../../lib/sidebarActivity';
import { formatRelativeTime } from '../../lib/time';
import { resolveNewChatCwd, workspaceName } from '../../lib/workspaces';
import { PlanMeter } from './ProjectPlan';
import { ProjectsBetaNote } from './ProjectsBetaNote';
import { currentStep, finishedSteps, threadGroups } from './threadBoard';
import { projectTimeline } from './threadGreeting';
import { ThreadMark } from './ThreadRow';
import { useProjectBoard, type ProjectBoardEntry } from './useProjectBoard';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';

/* Projects: every project on one page, each answering what a person asks of
   it before opening it: what it is for, how long it has run, where its plan
   stands, who is working on it, and whether it is waiting on them. A project
   is its conversations, so opening one opens its lead's chat, and each thread
   on a row opens that thread's. */

type ProjectFilter = 'active' | 'done';

const FILTER_LABELS: Record<ProjectFilter, string> = { active: 'Active', done: 'Done' };
const FILTERS: readonly ProjectFilter[] = ['active', 'done'];

// A row names this many threads; the rest are a count, and the project has them all.
const THREADS_SHOWN = 4;

export function ProjectsRoute() {
  const dispatch = useStoreDispatch();
  const { entries, loading, error } = useProjectBoard();
  const [filter, setFilter] = useState<ProjectFilter>('active');
  const now = useRelativeTimeNow();
  // A new project follows the workspace a new chat would, so starting one from
  // the Projects tab lands in the folder the user is already working in. It is
  // drafted in the new-chat composer, whose first message starts its lead.
  const cwd = useStoreSelector((state) =>
    resolveNewChatCwd(
      state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : undefined,
      state.draftChat,
    ),
  );
  const done = entries.filter((entry) => entry.project.done);
  const active = entries.filter((entry) => !entry.project.done);
  // With nothing finished there is nothing to filter, and no tabs to show.
  const shown = filter === 'done' && done.length > 0 ? done : active;

  /* A project conversation opens with its Threads panel beside it: the plan
     and the other threads are what make it a project rather than a chat. */
  function openConversation(appSessionId: string): void {
    dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads' });
  }

  function startProject(): void {
    dispatch({ type: 'START_CHAT', cwd, executionMode: 'local', project: true });
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg text-primary">
      <div data-electron-drag-region className="h-9 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 pb-16 pt-4">
          <div className="flex items-center gap-3">
            <h1 className="flex items-baseline gap-2.5 text-title">
              Projects
              <span className="text-body text-muted">Beta</span>
            </h1>
            {done.length > 0 && (
              <FilterTabs
                filter={shown === done ? 'done' : 'active'}
                counts={{ active: active.length, done: done.length }}
                onChange={setFilter}
              />
            )}
            <Button variant="primary" icon={Plus} className="ml-auto" onClick={startProject}>
              New project
            </Button>
          </div>
          <ProjectsBetaNote className="pb-6 pt-1.5 text-body text-muted" />

          {entries.length === 0 ? (
            <Empty loading={loading} error={error ?? ''} onCreate={startProject} />
          ) : (
            <ul className="flex flex-col gap-2">
              {waitingFirst(shown).map((entry) => (
                <ProjectCard
                  key={entry.project.id}
                  entry={entry}
                  now={now}
                  onOpen={openConversation}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** What waits on the user leads the page; the rest keep the order they came in. */
function waitingFirst(entries: readonly ProjectBoardEntry[]): ProjectBoardEntry[] {
  return [
    ...entries.filter((entry) => entry.pulse.attention > 0),
    ...entries.filter((entry) => entry.pulse.attention === 0),
  ];
}

function FilterTabs({
  filter,
  counts,
  onChange,
}: {
  filter: ProjectFilter;
  counts: Record<ProjectFilter, number>;
  onChange: (filter: ProjectFilter) => void;
}) {
  // The tablist is one tab stop; the arrows switch tabs, as WAI-ARIA tabs do.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = filter === 'active' ? 'done' : 'active';
    onChange(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-filter="${next}"]`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Projects shown"
      onKeyDown={onKeyDown}
      className="flex items-center gap-1"
    >
      {FILTERS.map((option) => {
        const selected = filter === option;
        return (
          <button
            key={option}
            type="button"
            role="tab"
            data-filter={option}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => {
              onChange(option);
            }}
            className={`flex h-control-sm select-none items-center gap-1.5 rounded-md px-2 text-label transition-colors ${
              selected
                ? 'bg-active text-primary'
                : 'text-muted hover:bg-elevated hover:text-primary'
            }`}
          >
            {FILTER_LABELS[option]}
            <span className="text-caption tabular-nums text-muted">{counts[option]}</span>
          </button>
        );
      })}
    </div>
  );
}

function ProjectCard({
  entry,
  now,
  onOpen,
}: {
  entry: ProjectBoardEntry;
  now: number;
  onOpen: (appSessionId: string) => void;
}) {
  const { project, rows, pulse, lead } = entry;
  const everyone = lead ? [lead, ...rows] : rows;
  const asking = threadGroups(everyone).find((group) => group.key === 'attention')?.rows[0];
  const standing = [pulse.summary, projectTimeline(project.startedAt, project.done, undefined, now)]
    .filter(Boolean)
    .join(' · ');
  const where = [
    project.cwd ? workspaceName(project.cwd) : '',
    pulse.updatedAt > 0 ? formatRelativeTime(pulse.updatedAt, now) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li data-testid="project-row" className="rounded-xl bg-surface/40">
      <button
        type="button"
        disabled={!lead}
        onClick={() => {
          if (lead) onOpen(lead.appSessionId);
        }}
        title="Open this project’s chat and its threads"
        className="flex w-full items-start gap-8 rounded-xl px-5 pb-3 pt-4 text-left transition-colors hover:bg-elevated/40"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="flex w-4 shrink-0 justify-center">
              {pulse.live ? (
                <Spinner
                  aria-hidden="true"
                  className="size-icon-sm text-primary motion-safe:animate-spin-slow"
                />
              ) : (
                <ActivityStatusGlyph status={restingStatus(entry)} decorative />
              )}
            </span>
            <span
              className={`truncate text-caption ${pulse.attention > 0 ? 'text-warning' : 'text-muted'}`}
            >
              {standing}
            </span>
          </span>
          <span className="mt-1 block truncate text-subheading text-primary">{project.title}</span>
          {(project.done?.outcome ?? project.brief) && (
            <span className="mt-1 line-clamp-2 text-body text-muted">
              {project.done?.outcome ?? project.brief}
            </span>
          )}
        </span>
        {project.plan.length > 0 && (
          <span className="w-56 shrink-0">
            <span className="flex items-baseline justify-between text-caption text-muted">
              <span>Plan</span>
              <span className="tabular-nums">
                {finishedSteps(project.plan)} of {project.plan.length} steps
              </span>
            </span>
            <PlanMeter plan={project.plan} />
            <span className="mt-2 block truncate text-body text-secondary">
              {currentStep(project.plan)?.title ?? 'Every step is done'}
            </span>
          </span>
        )}
      </button>
      <div className="flex items-center gap-1.5 px-4 pb-3">
        {rows.slice(0, THREADS_SHOWN).map((row) => (
          <button
            key={row.appSessionId}
            type="button"
            disabled={row.status === 'queued'}
            title={row.detail}
            onClick={() => {
              onOpen(row.appSessionId);
            }}
            className="flex h-control-sm min-w-0 max-w-40 items-center gap-1.5 rounded-full bg-surface pl-2 pr-3 text-label text-secondary transition-colors enabled:hover:bg-elevated enabled:hover:text-primary"
          >
            <ThreadMark row={row} />
            <span className="truncate">{row.title}</span>
          </button>
        ))}
        {rows.length > THREADS_SHOWN && (
          <span className="shrink-0 pl-1 text-caption text-muted">
            +{rows.length - THREADS_SHOWN} more
          </span>
        )}
        <span className="ml-auto shrink-0 pl-2 text-caption tabular-nums text-muted">{where}</span>
      </div>
      {asking && (
        <div className="mx-2 mb-2 flex items-center gap-3 rounded-lg bg-surface py-2 pl-4 pr-2">
          <p className="min-w-0 flex-1 truncate text-body text-secondary">
            <span className="text-muted">{asking === lead ? 'Lead' : asking.title} asks </span>
            {asking.detail}
          </p>
          <Button
            size="sm"
            aria-label={`Review ${asking.title}`}
            onClick={() => {
              onOpen(asking.appSessionId);
            }}
          >
            Review
          </Button>
        </div>
      )}
    </li>
  );
}

/** The mark of a project nothing is moving in. */
function restingStatus({ project, pulse }: ProjectBoardEntry): SessionActivityStatus {
  if (pulse.attention > 0) return 'input';
  return project.done ? 'settled' : 'ready';
}

/* Three states, never mixed: the runtime could not answer, it has not answered
   yet, or it answered with nothing. A failure that read as "still loading" left
   the tab spinning with no way to learn why. */
function Empty({
  loading,
  error,
  onCreate,
}: {
  loading: boolean;
  error: string;
  onCreate: () => void;
}) {
  return (
    <div className="rounded-xl bg-surface/40 px-6 py-10 text-center">
      <h2 className="text-subheading text-primary">
        {error ? 'Projects could not be loaded' : loading ? 'Loading projects…' : 'No projects yet'}
      </h2>
      <p className="mx-auto mt-2 max-w-sm text-body text-muted">
        {error ||
          'A project is one conversation that leads the work. Give it a goal and it splits the parts that can run at once into threads, each its own chat, reporting back as it finishes.'}
      </p>
      {!loading && !error && (
        <Button variant="primary" className="mt-5" onClick={onCreate}>
          Start a project
        </Button>
      )}
    </div>
  );
}
