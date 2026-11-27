import { useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { LayoutGroup, useReducedMotion } from 'framer-motion';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Button } from '../../components/ui/Button';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { resumeProject } from './client';
import { ProjectPlan } from './ProjectPlan';
import { ThreadRow } from './ThreadRow';
import { finishedSteps, type ThreadRow as ThreadRowModel } from './threadBoard';
import { projectWorkedMs, workedLabel } from './threadGreeting';
import { entryForSession, useProjectBoard, type ProjectBoardEntry } from './useProjectBoard';

/* The project beside its conversation: the goal, how long it has worked, each
   step of the plan, and every conversation in it, the lead first and each
   thread under the one that started it. It is the one place that lists them
   all; a row opens that conversation as a tab of the project's bar.

   Nothing here starts a thread. The lead does that, with the settings it
   chooses, so this stays somewhere to read and steer from. */

export function PlanPanel() {
  const dispatch = useStoreDispatch();
  const { entries } = useProjectBoard();
  const now = useRelativeTimeNow();
  const appSessionId = useStoreSelector((state) => state.activeAppSessionId);
  const entry = entryForSession(entries, appSessionId);
  // The panel belongs to each chat, so it comes along to the one opened.
  const openConversation = (id: string) => {
    dispatch({ type: 'SET_ACTIVE_SESSION', id });
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads', appSessionId: id });
  };
  if (!entry)
    return (
      <p className="px-5 py-4 text-body text-muted">This chat does not belong to a project.</p>
    );
  return (
    <ProjectPanel
      entry={entry}
      now={now}
      activeAppSessionId={appSessionId}
      onOpen={openConversation}
    />
  );
}

// Past this many conversations the panel offers search.
const SEARCH_FROM = 20;

function ProjectPanel({
  entry,
  now,
  activeAppSessionId,
  onOpen,
}: {
  entry: ProjectBoardEntry;
  now: number;
  activeAppSessionId: string | null | undefined;
  onOpen: (appSessionId: string) => void;
}) {
  const reduceMotion = useReducedMotion() === true;
  const [query, setQuery] = useState('');
  const { project, rows, lead } = entry;
  // Threads nest under the lead, one step deeper than threadRows counts them.
  const agents = [
    ...(lead ? [lead] : []),
    ...rows.map((row) => ({ ...row, depth: row.depth + 1 })),
  ];
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? agents.filter((row) => `${row.title} ${row.detail}`.toLowerCase().includes(needle))
    : agents;
  const working = agents.filter((row) => row.status === 'working').length;

  // One flat list, so a single virtualizer mounts only what is near the viewport.
  const items: { key: string; node: ReactNode }[] = [
    { key: 'summary', node: <Summary entry={entry} now={now} /> },
    {
      key: 'steps',
      node: (
        <Section
          label="Steps"
          trailing={`${String(finishedSteps(project.plan))} of ${String(project.plan.length)}`}
        >
          {project.plan.length > 0 ? (
            <ProjectPlan plan={project.plan} rows={agents} onOpenThread={onOpen} />
          ) : (
            <p className="px-5 py-1.5 text-body text-muted">
              The lead writes the plan once it has a goal.
            </p>
          )}
        </Section>
      ),
    },
    {
      key: 'agents',
      node: (
        <Section
          label="Conversations"
          trailing={`${String(working)} of ${String(agents.length)} working`}
        >
          {agents.length > SEARCH_FROM && (
            <div className="px-3 pb-1">
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                placeholder="Search conversations"
                aria-label="Search conversations"
                className="w-full rounded-md bg-field px-2 py-1.5 text-body text-primary outline-none placeholder:text-muted"
              />
            </div>
          )}
        </Section>
      ),
    },
    ...shown.map((row: ThreadRowModel) => ({
      key: row.appSessionId,
      node: (
        <div className="px-3">
          <ThreadRow
            row={row}
            label={row === lead ? 'Lead' : row.title}
            now={now}
            active={row.appSessionId === activeAppSessionId}
            reduceMotion={reduceMotion}
            onOpen={onOpen}
          />
        </div>
      ),
    })),
  ];

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => items[index]?.key ?? index,
    estimateSize: () => 52,
    overscan: 8,
  });

  return (
    <div data-testid="plan-panel" className="flex h-full min-h-0 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pb-3">
        <LayoutGroup>
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className="absolute inset-x-0 top-0"
                style={{ transform: `translateY(${String(item.start)}px)` }}
              >
                {items[item.index]?.node}
              </div>
            ))}
          </div>
        </LayoutGroup>
      </div>
      {project.error && (
        <p role="alert" className="shrink-0 bg-danger-soft px-5 py-3 text-body text-danger">
          {project.error}
        </p>
      )}
    </div>
  );
}

function Section({
  label,
  trailing,
  children,
}: {
  label: string;
  trailing: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="pt-4">
      <h3 className="flex items-baseline justify-between px-5 pb-1.5 text-label text-secondary">
        {label}
        <span className="text-caption tabular-nums text-muted">{trailing}</span>
      </h3>
      {children}
    </section>
  );
}

function Summary({ entry, now }: { entry: ProjectBoardEntry; now: number }) {
  const { project } = entry;
  const worked = workedLabel(projectWorkedMs(project, now));
  return (
    <div className="px-5 pt-4">
      <p className="text-body text-secondary">
        {project.brief ?? 'No goal yet. Tell the lead what this project should get done.'}
      </p>
      {worked && <p className="mt-1 text-caption tabular-nums text-muted">{worked}</p>}
      <ProjectNotice entry={entry} />
    </div>
  );
}

function ProjectNotice({ entry: { project } }: { entry: ProjectBoardEntry }) {
  if (project.done)
    return (
      // Pulled into the row gutter so its mark sits on the panel's 20px edge.
      <div className="-mx-2 mt-3 flex items-start gap-2.5 rounded-lg bg-surface px-2 py-2.5">
        <span className="mt-0.5 shrink-0">
          <ActivityStatusGlyph status="settled" />
        </span>
        <p className="min-w-0 text-body text-secondary">{project.done.outcome}</p>
      </div>
    );
  if (project.paused)
    return (
      <div className="mt-3 flex items-center gap-3">
        <p className="min-w-0 flex-1 text-body text-secondary">
          {project.uncertain > 0
            ? 'A message may already have reached its thread before DROIDEX stopped. Resuming does not send it again.'
            : 'On hold. Work and queued messages are kept.'}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            resumeProject(project.id).catch((error: unknown) => {
              toast.error(error instanceof Error ? error.message : String(error));
            });
          }}
        >
          Resume
        </Button>
      </div>
    );
  if (project.leadStopped)
    return (
      <p className="mt-3 text-body text-secondary">
        Lead stopped. The team keeps working; reports wait until you message it.
      </p>
    );
  return null;
}
