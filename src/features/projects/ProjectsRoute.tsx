import { useState, type KeyboardEvent } from 'react';
import { Plus, Spinner } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { formatRelativeTime } from '../../lib/time';
import { resolveNewChatCwd, workspaceName } from '../../lib/workspaces';
import { ProjectAsk } from './ProjectAsk';
import { restingStatus } from './projectBoard';
import { PlanMeter } from './ProjectPlan';
import { ProjectsBetaNote } from './ProjectsBetaNote';
import { ProjectsEmpty } from './ProjectsEmpty';
import { currentStep, finishedSteps, threadGroups } from './threadBoard';
import { projectWorkedMs, workedLabel } from './threadGreeting';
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
  // the Projects tab lands in the folder the user is already working in. A
  // project always works in a folder, so with none at hand it takes the latest
  // workspace. It is drafted in the new-chat composer, whose first message
  // starts its lead.
  const cwd = useStoreSelector(
    (state) =>
      resolveNewChatCwd(
        state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : undefined,
        state.draftChat,
      ) ||
      (state.workspaceCwds[0] ?? ''),
  );
  const done = entries.filter((entry) => entry.project.done);
  const active = entries.filter((entry) => !entry.project.done);
  // With nothing finished there is nothing to filter, and no tabs to show.
  const shown = filter === 'done' && done.length > 0 ? done : active;

  /* A project conversation opens with its Agents panel beside it: the goal
     and the other threads are what make it a project rather than a chat. */
  function openConversation(appSessionId: string): void {
    dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads' });
  }

  // A starting point opens the project's composer with its goal begun.
  function startProject(prompt?: string): void {
    dispatch({ type: 'START_CHAT', cwd, executionMode: 'local', project: true });
    if (prompt) dispatch({ type: 'SEED_COMPOSER', text: prompt, focus: true });
  }
  // Until the first project the welcome's own button is the one primary
  // action; after it, New project stays put in the header across both tabs.
  const welcoming = entries.length === 0 && !loading && !error;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg text-primary">
      <div data-electron-drag-region className="h-9 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-3xl px-6 pb-16 pt-4">
          <header className="flex items-center gap-6 pb-8">
            <div className="min-w-0 flex-1">
              <h1 className="flex items-baseline gap-2.5 text-title">
                Projects
                <span className="text-body text-muted">Beta</span>
              </h1>
              <ProjectsBetaNote className="pt-1.5 text-body text-muted" />
            </div>
            {!welcoming && (
              <Button
                variant="primary"
                icon={Plus}
                className="shrink-0"
                onClick={() => {
                  startProject();
                }}
              >
                New project
              </Button>
            )}
          </header>
          {done.length > 0 && (
            <FilterTabs
              filter={shown === done ? 'done' : 'active'}
              counts={{ active: active.length, done: done.length }}
              onChange={setFilter}
            />
          )}

          {shown.length === 0 ? (
            <ProjectsEmpty
              loading={loading}
              error={error ?? ''}
              offerStart={welcoming}
              onStart={startProject}
            />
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
      className="flex items-center gap-5 pb-3"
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
            className={`flex h-control-sm select-none items-baseline gap-1.5 pt-1.5 text-body-strong transition-colors ${
              selected ? 'text-primary' : 'text-muted hover:text-secondary'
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
  const standing = [pulse.summary, workedLabel(projectWorkedMs(project, now))]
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
                <ActivityStatusGlyph status={restingStatus(project, pulse)} decorative />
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
      <div className="flex items-center gap-1.5 px-5 pb-4">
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
        <ProjectAsk
          asking={asking}
          name={asking === lead ? 'Lead' : asking.title}
          onOpen={onOpen}
        />
      )}
    </li>
  );
}
