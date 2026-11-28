import { useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { LayoutGroup, useReducedMotion } from 'framer-motion';
import { ChevronRight } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { useMeasuredHeight } from '../../hooks/useMeasuredHeight';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { resumeProject } from './client';
import { ThreadRow } from './ThreadRow';
import { threadAtRest, type ThreadRow as ThreadRowModel } from './threadBoard';
import { projectWorkedMs, workedLabel } from './threadGreeting';
import { entryForSession, useProjectBoard, type ProjectBoardEntry } from './useProjectBoard';

/* The project beside its conversation: what it is working on, and every agent
   the lead started, the ones at work first and the rest under Recent. It is
   the one place that lists them all; a row opens that agent's conversation as
   a tab of the project's bar, where the lead's own tab always stays.

   Nothing here starts a thread. The lead does that, with the settings it
   chooses, so this stays somewhere to read and steer from. */

export function ProjectAgentsPanel() {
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

// Past this many agents the panel offers search.
const SEARCH_FROM = 20;

type GroupKey = 'working' | 'recent';
const GROUP_LABELS: Record<GroupKey, string> = { working: 'Working', recent: 'Recent' };

type PanelItem =
  | { kind: 'group'; group: GroupKey; count: number }
  | { kind: 'agent'; row: ThreadRowModel };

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
  const [closed, setClosed] = useState<readonly GroupKey[]>([]);
  const { project, rows } = entry;
  // A group holds agents from anywhere in the tree, so its rows sit level.
  const agents = rows.map((row) => ({ ...row, depth: 0 }));
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? agents.filter((row) => `${row.title} ${row.detail}`.toLowerCase().includes(needle))
    : agents;

  const items: PanelItem[] = [];
  for (const group of ['working', 'recent'] as const) {
    const members = shown.filter((row) => threadAtRest(row) === (group === 'recent'));
    if (members.length === 0) continue;
    items.push({ kind: 'group', group, count: members.length });
    if (!closed.includes(group))
      items.push(...members.map((row) => ({ kind: 'agent' as const, row })));
  }

  // Only the agents, the one list that grows without bound, mount by what is
  // near the viewport; the heading above them stays in the page's own flow.
  const scrollRef = useRef<HTMLDivElement>(null);
  const aboveListRef = useRef<HTMLDivElement>(null);
  const scrollMargin = useMeasuredHeight(aboveListRef);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => {
      const item = items[index];
      return item.kind === 'group' ? `group:${item.group}` : item.row.appSessionId;
    },
    estimateSize: () => 32,
    overscan: 8,
    scrollMargin,
  });

  return (
    <div data-testid="project-agents-panel" className="flex h-full min-h-0 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pb-3">
        <div ref={aboveListRef} className="pb-2">
          <Heading entry={entry} now={now} />
          {agents.length > SEARCH_FROM && (
            <div className="px-3 pt-3">
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                placeholder="Search agents"
                aria-label="Search agents"
                className="w-full rounded-md bg-field px-2 py-1.5 text-body text-primary outline-none placeholder:text-muted"
              />
            </div>
          )}
        </div>
        {agents.length === 0 && <p className="px-5 pt-2 text-body text-muted">No agents yet.</p>}
        <LayoutGroup>
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const item = items[virtual.index];
              return (
                <div
                  key={virtual.key}
                  ref={virtualizer.measureElement}
                  data-index={virtual.index}
                  className="absolute inset-x-0 top-0 px-3"
                  style={{ transform: `translateY(${String(virtual.start - scrollMargin)}px)` }}
                >
                  {item.kind === 'group' ? (
                    <GroupToggle
                      label={GROUP_LABELS[item.group]}
                      count={item.count}
                      open={!closed.includes(item.group)}
                      onToggle={() => {
                        setClosed((current) =>
                          current.includes(item.group)
                            ? current.filter((group) => group !== item.group)
                            : [...current, item.group],
                        );
                      }}
                    />
                  ) : (
                    <ThreadRow
                      row={item.row}
                      label={item.row.title}
                      now={now}
                      active={item.row.appSessionId === activeAppSessionId}
                      reduceMotion={reduceMotion}
                      onOpen={onOpen}
                    />
                  )}
                </div>
              );
            })}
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

/* What the project is working on, in the name the lead gave it. */
function Heading({ entry, now }: { entry: ProjectBoardEntry; now: number }) {
  const { project } = entry;
  const worked = workedLabel(projectWorkedMs(project, now));
  return (
    <div className="px-5 pt-4">
      <h3 className="line-clamp-2 text-subheading text-primary">{project.title}</h3>
      {worked && <p className="mt-0.5 text-caption tabular-nums text-muted">{worked}</p>}
      <ProjectNotice entry={entry} />
    </div>
  );
}

function GroupToggle({
  label,
  count,
  open,
  onToggle,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="pt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-control-sm w-full items-center gap-2.5 rounded-md px-2 text-left text-label text-secondary transition-colors hover:bg-elevated/50 hover:text-primary"
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center">
          <ChevronRight
            aria-hidden="true"
            className={`size-icon-sm text-muted transition-transform duration-quick ease-smooth-out motion-reduce:transition-none ${
              open ? 'rotate-90' : ''
            }`}
          />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-caption tabular-nums text-muted">{count}</span>
      </button>
    </div>
  );
}

function ProjectNotice({ entry: { project } }: { entry: ProjectBoardEntry }) {
  if (project.paused)
    return (
      <div className="mt-3 flex items-center gap-3">
        <p className="min-w-0 flex-1 text-body text-secondary">
          {project.uncertain > 0
            ? 'A message may already have reached its agent before DROIDEX stopped. Resuming does not send it again.'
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
