import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Archive, Ellipsis, GitPullRequest, Plus, Project } from '@droidex/icons';
import type { ProjectView } from '@droidex/protocol';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import type { RowMenuAnchor } from '../../hooks/useSidebarRowActions';
import { isEmbedded } from '../../lib/embed';
import { sessionIsUnread } from '../../lib/sessions';
import { opensInNewTab } from '../../lib/shortcuts';
import { toast } from '../../lib/toast';
import {
  HIDE_ON_HOVER,
  HOVER_ACTION,
  HOVER_SLOT,
  hoverInset,
} from '../../components/SidebarSessionRow';
import { closeBotChat, useBotChatOpen } from '../../components/bots/botChatOpen';
import { SidebarSectionHeading } from '../../components/SidebarSectionHeading';
import { Expand } from '../../components/SidebarWorkspaceList';
import { CountBadge } from '../../components/ui/Badge';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { Row, RowCaret } from '../../components/ui/Row';
import { Spinner } from '../../components/ui/Spinner';
import { Tooltip } from '../../components/ui/Tooltip';
import type { AnchorPoint } from '../../components/ui/usePopoverPosition';
import { lastSidebarProjectRows, useProjects } from './client';
import type { ProjectDialogKind } from './ProjectMenu';
import { projectIsBusy, projectIsWatching, projectSessionIds } from './projectActivity';
import { gatedRequests, workerPermissions } from './workerPermissions';

const NewProjectDialog = lazy(async () => ({
  default: (await import('./NewProjectDialog')).NewProjectDialog,
}));
// The menu loads on the first approach to the Projects, off the first paint.
const loadProjectMenu = () => import('./ProjectMenu');
const ProjectActionsMenu = lazy(async () => ({
  default: (await loadProjectMenu()).ProjectActionsMenu,
}));
const ProjectDialog = lazy(async () => ({ default: (await loadProjectMenu()).ProjectDialog }));

interface RowMenu extends RowMenuAnchor {
  projectId: string;
  open: boolean;
}

interface RowDialog {
  project: ProjectView;
  kind: ProjectDialogKind;
}

function focusAfterRemoval(projectIds: string[]) {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-project-id]'));
  const next = projectIds
    .map((projectId) => rows.find((row) => row.dataset.projectId === projectId))
    .find((row) => row !== undefined);
  (next ?? document.querySelector<HTMLElement>('[data-new-project]'))?.focus();
}

function selectSidebarState(state: AppState) {
  return {
    sessions: state.sessions,
    pendingPermissions: state.pendingPermissions,
    prWatches: state.prWatches,
    sessionLastSeen: state.sessionLastSeen,
    projectFeeds: state.projectFeeds,
    collapsed: state.sidebarProjectsCollapsed,
    activeProjectId: state.mainView === 'project' ? state.activeProjectId : null,
  };
}

function NewProject({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Suspense
      fallback={
        <span role="status" className="sr-only">
          Loading new project dialog
        </span>
      }
    >
      <NewProjectDialog onClose={onClose} />
    </Suspense>
  );
}

// With no Projects yet, starting one is a row among the sidebar's own
// destinations; a heading over nothing would hold a band of empty space.
export function SidebarNewProject({ onNavigate }: { onNavigate?: () => void }) {
  const { projects, loaded, error } = useProjects();
  const [creating, setCreating] = useState(false);
  const [expected] = useState(lastSidebarProjectRows);
  if (isEmbedded() || projects.length > 0 || error || (!loaded && expected > 0)) return null;
  return (
    <>
      <Row
        data-new-project
        icon={<Project className="size-icon-md" />}
        label="New project"
        onClick={() => {
          setCreating(true);
          // The dialog opens over the page; a phone's drawer does not wait behind it.
          onNavigate?.();
        }}
      />
      <NewProject
        open={creating}
        onClose={() => {
          setCreating(false);
        }}
      />
    </>
  );
}

// The sidebar's Projects: the live ones, then the archived ones folded away.
export function SidebarProjects({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const { projects, loaded, error } = useProjects();
  const [lastRows] = useState(lastSidebarProjectRows);
  const expected = loaded || error ? 0 : lastRows;
  const state = useStoreSelector(selectSidebarState, shallowEqual);
  const activeProjectId = useBotChatOpen() ? null : state.activeProjectId;
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  // Where focus goes once the Project leaves its row: the next row, else the
  // previous one, else New project.
  const focusAfter = useRef<string[] | null>(null);

  // Runs once the dialog is gone. It gives focus back to what opened it, so
  // focus is on nothing only when the Project has left its row.
  useEffect(() => {
    if (dialog || !focusAfter.current) return;
    if (document.activeElement === document.body) focusAfterRemoval(focusAfter.current);
    focusAfter.current = null;
  }, [dialog]);

  const open = !state.collapsed;
  const hidden = isEmbedded() || (projects.length === 0 && !error && expected === 0);
  const live = projects.filter((project) => project.archivedAt === undefined);
  const archived = projects.filter((project) => project.archivedAt !== undefined);
  const listed = showArchived ? [...live, ...archived] : live;
  const menuProject = menu && listed.find((project) => project.id === menu.projectId);
  // Archived or deleted meanwhile, maybe in another window: the menu goes with its row.
  if (menu && !menuProject) setMenu(null);

  const openProject = (event: MouseEvent, projectId: string) => {
    const newTab = opensInNewTab(event);
    if (event.button !== 0 && !newTab) return;
    if (newTab) dispatch({ type: 'OPEN_TAB', page: { kind: 'project', projectId } });
    dispatch({ type: 'OPEN_PROJECT', projectId });
    closeBotChat();
    onNavigate?.();
  };

  const toggleMenu = (projectId: string, anchor: HTMLElement, anchorPoint?: AnchorPoint) => {
    setMenu((current) =>
      current?.open && current.projectId === projectId && !anchorPoint
        ? { ...current, open: false }
        : { projectId, anchorRef: { current: anchor }, anchorPoint, open: true },
    );
  };

  const choose = (project: ProjectView, kind: ProjectDialogKind) => {
    const index = listed.findIndex((candidate) => candidate.id === project.id);
    const next = listed.at(index + 1);
    const previous = index > 0 ? listed.at(index - 1) : undefined;
    focusAfter.current = [next, previous].flatMap((neighbour) => (neighbour ? [neighbour.id] : []));
    setDialog({ project, kind });
  };

  const standing = (project: ProjectView) => {
    const gated = gatedRequests(project);
    const waiting =
      project.waiting.length +
      Object.values(workerPermissions(state, project)).filter(
        (request) => !gated.has(request.requestId),
      ).length;
    const leadId = project.lead.appSessionId;
    const lead = leadId ? state.sessions[leadId] : undefined;
    // The lead posted since the user last looked at it.
    const unread =
      lead !== undefined &&
      !state.projectFeeds.includes(lead.appSessionId) &&
      sessionIsUnread(lead, null, state.sessionLastSeen[lead.appSessionId]);
    return {
      waiting,
      unread,
      busy: projectIsBusy(projectSessionIds(project), state.sessions),
      watching: projectIsWatching(project, state.prWatches),
    };
  };

  const row = (project: ProjectView) => {
    const { waiting, unread, busy, watching } = standing(project);
    // What is new for the user: each request, and the lead's unread reply.
    const count = waiting + (unread ? 1 : 0);
    const click = (event: MouseEvent) => {
      openProject(event, project.id);
    };
    return (
      <div key={project.id} className="group relative">
        <Row
          data-testid="sidebar-project"
          data-project-id={project.id}
          aria-current={activeProjectId === project.id ? 'page' : undefined}
          // Needing the user outranks working, as on a chat's row.
          icon={
            waiting > 0 ? (
              <span className="relative flex" data-testid="sidebar-project-waiting">
                <Project className="size-icon-md" />
                <span
                  aria-hidden
                  className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-asking"
                />
              </span>
            ) : busy ? (
              <Spinner
                size={14}
                aria-label="Working"
                className="text-muted motion-safe:animate-spin-slow"
              />
            ) : (
              <Project className="size-icon-md" />
            )
          }
          label={
            <>
              {unread && <span className="sr-only">Unread: </span>}
              {project.name}
              {waiting > 0 && <span className="sr-only">, {waiting} waiting on you</span>}
              {watching && <span className="sr-only">, Auto-fix on</span>}
            </>
          }
          labelClassName={unread ? 'font-semibold' : undefined}
          // The "..." button takes this slot on hover, so it is always kept.
          meta={
            <span className={`flex min-w-icon-md items-center justify-end gap-2 ${HIDE_ON_HOVER}`}>
              {watching && (
                <Tooltip label="Auto-fix is watching this pull request" className="flex">
                  <GitPullRequest
                    data-testid="sidebar-project-watching"
                    aria-hidden="true"
                    className="size-icon-sm"
                  />
                </Tooltip>
              )}
              {count > 0 && (
                <CountBadge size="sm" tone="new" aria-hidden="true">
                  {count}
                </CountBadge>
              )}
            </span>
          }
          active={activeProjectId === project.id}
          onClick={click}
          onAuxClick={click}
          onContextMenu={(event) => {
            event.preventDefault();
            toggleMenu(project.id, event.currentTarget, { x: event.clientX, y: event.clientY });
          }}
        />
        <Tooltip
          label="Project options"
          placement="right"
          className={HOVER_SLOT}
          style={{ right: hoverInset }}
        >
          <button
            type="button"
            aria-label={`Options for ${project.name}`}
            aria-haspopup="menu"
            aria-expanded={menu?.open === true && menu.projectId === project.id}
            onClick={(event) => {
              toggleMenu(project.id, event.currentTarget);
            }}
            className={HOVER_ACTION}
          >
            <Ellipsis className="size-icon-md" />
          </button>
        </Tooltip>
      </div>
    );
  };

  // What the folded heading still says for the rows it hides.
  const folded = open ? [] : live.map(standing);

  const preloadMenu = () => {
    void loadProjectMenu().catch(() => undefined);
  };

  return (
    <>
      {!hidden && (
        <section aria-label="Projects" onPointerEnter={preloadMenu} onFocus={preloadMenu}>
          <SidebarSectionHeading
            label="Projects"
            open={open}
            onToggle={() => {
              dispatch({ type: 'TOGGLE_SIDEBAR_PROJECTS' });
            }}
            working={folded.some(({ busy }) => busy)}
            unread={folded.some(({ waiting, unread }) => waiting > 0 || unread)}
            action={
              <Tooltip label="New project">
                <button
                  type="button"
                  data-new-project
                  aria-label="New project"
                  onClick={() => {
                    setCreating(true);
                    onNavigate?.();
                  }}
                  className="touch-target -m-1.5 flex size-control-sm shrink-0 cursor-pointer items-center justify-center rounded-md text-muted -outline-offset-2 transition-colors hover:text-primary"
                >
                  <Plus className="size-icon-md" />
                </button>
              </Tooltip>
            }
          />
          {error && <p className="px-3 py-1 text-caption text-danger">{error}</p>}
          <Expand open={open}>
            {/* Each row scans its workers, so none is built while folded. */}
            {open &&
              Array.from({ length: expected }, (_, index) => (
                <Row
                  key={index}
                  aria-hidden
                  icon={<Project className="size-icon-md" />}
                  label={<span className="skeleton-block inline-block h-3 w-28" />}
                />
              ))}
            {open && live.map(row)}
            {open && archived.length > 0 && (
              <>
                <Row
                  icon={<Archive className="size-icon-md" />}
                  label={<span className="text-muted">Archived</span>}
                  aria-expanded={showArchived}
                  meta={archived.length}
                  trailing={<RowCaret open={showArchived} />}
                  onClick={() => {
                    setShowArchived((shown) => !shown);
                  }}
                />
                {showArchived && archived.map(row)}
              </>
            )}
          </Expand>
          {menu && menuProject && (
            <LazyBoundary
              onError={() => {
                setMenu(null);
                toast.error('Project actions could not load. Reload the window to try again.');
              }}
            >
              <ProjectActionsMenu
                // A fresh menu per row, so one reopened on another row keeps no
                // placement from the first.
                key={menuProject.id}
                project={menuProject}
                open={menu.open}
                anchorRef={menu.anchorRef}
                anchorPoint={menu.anchorPoint}
                onClose={() => {
                  setMenu((current) => current && { ...current, open: false });
                }}
                onChoose={(kind) => {
                  choose(menuProject, kind);
                }}
              />
            </LazyBoundary>
          )}
          <NewProject
            open={creating}
            onClose={() => {
              setCreating(false);
            }}
          />
        </section>
      )}
      {/* Outside the section, and up even with no Projects left: the snapshot
          takes the row away before the reply to its archive or delete arrives. */}
      {dialog && (
        <Suspense fallback={null}>
          <ProjectDialog
            project={dialog.project}
            kind={dialog.kind}
            onClose={() => {
              setDialog(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
