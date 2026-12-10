import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CirclePause,
  Hierarchy,
  Play,
  Plus,
  Project,
  Spinner,
  X,
} from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { utilityToolShown } from '../../lib/utilityPanel';
import { pauseProject, resumeProject } from './client';
import { closeThreadTab, openThreadTab, useOpenThreadTabs } from './projectTabs';
import type { ThreadRow as ThreadRowModel } from './threadBoard';
import { restingStatus } from './projectBoard';
import { liveWorkTime, projectWorkedMs, workedLabel } from './threadGreeting';
import { ThreadMark } from './ThreadRow';
import { entryForSession, useProjectBoard, type ProjectBoardEntry } from './useProjectBoard';

/* The header of every chat that belongs to a project: the way back to Projects,
   the project and where it stands, and the conversations open in it as tabs.
   The lead's tab always stays; a thread joins when it is opened and leaves when
   its tab is closed. The Agents panel lists every thread, so the strip only
   ever holds what the user chose to keep at hand. */

export function ProjectChatBar({
  appSessionId,
  leadPx,
  trailPx,
}: {
  appSessionId: string;
  // Room at the top row's start for the window controls, and at its end for
  // the session controls floating over it.
  leadPx: number;
  trailPx: number;
}) {
  const dispatch = useStoreDispatch();
  const { entries } = useProjectBoard();
  const entry = entryForSession(entries, appSessionId);
  const projectId = entry?.project.id ?? '';
  const leadId = entry?.lead?.appSessionId;
  const openIds = useOpenThreadTabs(projectId);
  const agentsOpen = useStoreSelector((state) =>
    utilityToolShown(state.utilityPanels, appSessionId, 'threads'),
  );
  // A thread reached from anywhere else, such as a spawn card, takes a tab too.
  const isThread = entry !== undefined && appSessionId !== leadId;
  useEffect(() => {
    if (isThread) openThreadTab(projectId, appSessionId);
  }, [isThread, projectId, appSessionId]);

  // The selected tab stays in sight when the strip overflows, and a tab chosen
  // with the arrow keys takes the focus its neighbour held.
  const tabsRef = useRef<HTMLDivElement>(null);
  const focusSelected = useRef(false);
  useEffect(() => {
    const selected = tabsRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focusSelected.current) selected?.focus();
    focusSelected.current = false;
  }, [appSessionId]);
  // Holds both rows' height, so the conversation does not drop when they arrive.
  if (!entry?.lead) return <div data-electron-drag-region className="mb-10 h-9 shrink-0" />;
  const { project, rows, lead } = entry;
  // In the order they were opened: rows sort by activity, and a tab must not
  // move under the pointer when its agent starts working.
  const tabIds = openIds.includes(appSessionId) ? openIds : [...openIds, appSessionId];
  const tabs = tabIds.flatMap((id) => rows.find((row) => row.appSessionId === id) ?? []);
  const closed = rows.filter((row) => !tabs.includes(row) && row.status !== 'queued');

  // The Agents panel belongs to each chat, so it follows the user across tabs.
  const openConversation = (id: string) => {
    dispatch({ type: 'SET_ACTIVE_SESSION', id });
    if (agentsOpen) dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads', appSessionId: id });
  };
  const closeTab = (id: string) => {
    closeThreadTab(project.id, id);
    if (id === appSessionId) openConversation(lead.appSessionId);
  };
  const stepTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const ids = [lead.appSessionId, ...tabs.map((row) => row.appSessionId)];
    const step = event.key === 'ArrowRight' ? 1 : ids.length - 1;
    focusSelected.current = true;
    openConversation(ids[(ids.indexOf(appSessionId) + step) % ids.length]);
  };

  return (
    <div data-testid="project-chat-bar" className="shrink-0">
      <div
        data-electron-drag-region
        className="flex h-9 items-center gap-1"
        style={{ paddingLeft: leadPx, paddingRight: trailPx }}
      >
        <Button
          variant="ghost"
          size="sm"
          icon={ArrowLeft}
          className="-ml-2"
          onClick={() => {
            dispatch({ type: 'OPEN_PROJECTS' });
          }}
        >
          Projects
        </Button>
        <ChevronRight className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
        <ProjectSwitcher
          entries={entries}
          current={entry}
          onOpen={(other) => {
            if (other.lead) openConversation(other.lead.appSessionId);
          }}
        />
        <ProjectStanding entry={entry} />
        {!project.done && <HoldButton projectId={project.id} paused={project.paused} />}
      </div>
      <div className="flex h-10 items-center gap-1 px-3">
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={`Open conversations in ${project.title}`}
          onKeyDown={stepTab}
          className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          <ConversationTab
            row={lead}
            label="Lead"
            selected={appSessionId === lead.appSessionId}
            onOpen={openConversation}
          />
          {tabs.map((row) => (
            <ConversationTab
              key={row.appSessionId}
              row={row}
              label={row.title}
              selected={row.appSessionId === appSessionId}
              onOpen={openConversation}
              onClose={closeTab}
            />
          ))}
        </div>
        <AddConversation rows={closed} onOpen={openConversation} />
        <Button
          variant="ghost"
          size="sm"
          icon={Hierarchy}
          aria-pressed={agentsOpen}
          className="ml-auto"
          onClick={() => {
            if (agentsOpen) dispatch({ type: 'SET_UTILITY_PANEL_OPEN', open: false });
            else dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads' });
          }}
        >
          Agents
        </Button>
      </div>
    </div>
  );
}

/** Where the project stands, and the time its conversations have spent working. */
function ProjectStanding({ entry: { project, pulse } }: { entry: ProjectBoardEntry }) {
  const working = project.workingSince !== undefined;
  const now = useWorkClockNow(working);
  const workedMs = projectWorkedMs(project, now);
  const time = working ? liveWorkTime(workedMs) : workedLabel(workedMs);
  return (
    <span
      title="Time the lead and its agents have spent working. Idle time never counts."
      className="ml-2 flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-surface pl-2 pr-2.5"
    >
      {pulse.live ? (
        <Spinner
          aria-hidden="true"
          className="size-icon-sm shrink-0 text-primary motion-safe:animate-spin-slow"
        />
      ) : (
        <ActivityStatusGlyph status={restingStatus(project, pulse)} decorative />
      )}
      <span
        className={`truncate text-label ${pulse.attention > 0 ? 'text-warning' : 'text-secondary'}`}
      >
        {pulse.summary}
      </span>
      {time && <span className="shrink-0 text-caption tabular-nums text-muted">{time}</span>}
    </span>
  );
}

// Ticks each second while the project works, so its clock visibly runs. At
// rest the time cannot change, so nothing ticks.
function useWorkClockNow(working: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [working]);
  return now;
}

/** Holds the whole project, or lets it go on. */
function HoldButton({ projectId, paused }: { projectId: string; paused: boolean }) {
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    setBusy(true);
    (paused ? resumeProject(projectId) : pauseProject(projectId))
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Button
      size="sm"
      variant={paused ? 'secondary' : 'ghost'}
      icon={paused ? Play : CirclePause}
      className="ml-auto"
      disabled={busy}
      title={paused ? undefined : 'Stop every turn in this project until you resume it'}
      onClick={toggle}
    >
      {paused ? 'Resume' : 'Hold'}
    </Button>
  );
}

function ConversationTab({
  row,
  label,
  selected,
  onOpen,
  onClose,
}: {
  row: ThreadRowModel;
  label: string;
  selected: boolean;
  onOpen: (appSessionId: string) => void;
  /** Left out for the lead, whose tab never closes. */
  onClose?: (appSessionId: string) => void;
}) {
  return (
    <div
      className={`group relative flex h-control-sm shrink-0 items-center rounded-md transition-colors ${
        selected ? 'bg-active text-primary' : 'text-muted hover:bg-elevated hover:text-primary'
      }`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        title={row.detail}
        onClick={() => {
          onOpen(row.appSessionId);
        }}
        className={`flex h-full max-w-48 items-center gap-1.5 rounded-md pl-2 text-label ${
          onClose ? 'pr-7' : 'pr-2.5'
        }`}
      >
        <ThreadMark row={row} />
        <span className="truncate">{label}</span>
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={`Close ${label}`}
          tabIndex={selected ? 0 : -1}
          onClick={() => {
            onClose(row.appSessionId);
          }}
          className={`absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition hover:bg-active hover:text-primary focus-visible:opacity-100 ${
            selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

/** The project's name, opening the other projects to switch to. */
function ProjectSwitcher({
  entries,
  current,
  onOpen,
}: {
  entries: readonly ProjectBoardEntry[];
  current: ProjectBoardEntry;
  onOpen: (entry: ProjectBoardEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="flex h-control-sm min-w-0 items-center gap-2 rounded-md px-2 text-subheading text-primary transition-colors hover:bg-elevated"
      >
        <Project className="size-icon-md shrink-0 text-accent" aria-hidden="true" />
        <span className="max-w-64 truncate">{current.project.title}</span>
        <ChevronDown className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      </button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        label="Switch project"
        width={288}
      >
        {entries.map((entry) => (
          <Menu.Item
            key={entry.project.id}
            role="menuitemradio"
            aria-checked={entry === current}
            disabled={!entry.lead}
            onSelect={() => {
              onOpen(entry);
            }}
          >
            <span className="min-w-0">
              <span className="block truncate">{entry.project.title}</span>
              <span className="block truncate text-caption text-muted">{entry.pulse.summary}</span>
            </span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

/** Opens one more of the project's threads as a tab. */
function AddConversation({
  rows,
  onOpen,
}: {
  rows: readonly ThreadRowModel[];
  onOpen: (appSessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        icon={Plus}
        aria-label="Open another agent"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={rows.length === 0}
        onClick={() => {
          setOpen((value) => !value);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        label="Open an agent"
        width={288}
      >
        {rows.map((row) => (
          <Menu.Item
            key={row.appSessionId}
            onSelect={() => {
              onOpen(row.appSessionId);
            }}
          >
            <ThreadMark row={row} />
            <span className="min-w-0">
              <span className="block truncate">{row.title}</span>
              <span className="block truncate text-caption text-muted">{row.detail}</span>
            </span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}
