import { lazy, Suspense, useState, type MouseEvent } from 'react';
import { Archive, GitPullRequest, Plus, Project } from '@droidex/icons';
import type { ProjectView } from '@droidex/protocol';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';
import { sessionIsUnread } from '../../lib/sessions';
import { opensInNewTab } from '../../lib/shortcuts';
import { CountBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Row, RowCaret } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Spinner } from '../../components/ui/Spinner';
import { Tooltip } from '../../components/ui/Tooltip';
import { useProjects } from './client';
import { projectIsBusy, projectIsWatching, projectSessionIds } from './projectActivity';
import { gatedRequests, workerPermissions } from './workerPermissions';

const NewProjectDialog = lazy(async () => ({
  default: (await import('./NewProjectDialog')).NewProjectDialog,
}));

function selectSidebarState(state: AppState) {
  return {
    sessions: state.sessions,
    pendingPermissions: state.pendingPermissions,
    prAutoFixWatches: state.prAutoFixWatches,
    sessionLastSeen: state.sessionLastSeen,
    projectFeeds: state.projectFeeds,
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
export function SidebarNewProject() {
  const { projects, error } = useProjects();
  const [creating, setCreating] = useState(false);
  if (isEmbedded() || projects.length > 0 || error) return null;
  return (
    <>
      <Row
        icon={<Project className="size-icon-md" />}
        label="New project"
        onClick={() => {
          setCreating(true);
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
export function SidebarProjects() {
  const dispatch = useStoreDispatch();
  const { projects, error } = useProjects();
  const state = useStoreSelector(selectSidebarState, shallowEqual);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  if (isEmbedded() || (projects.length === 0 && !error)) return null;

  const live = projects.filter((project) => project.archivedAt === undefined);
  const archived = projects.filter((project) => project.archivedAt !== undefined);

  const open = (event: MouseEvent, projectId: string) => {
    const newTab = opensInNewTab(event);
    if (event.button !== 0 && !newTab) return;
    if (newTab) dispatch({ type: 'OPEN_TAB', page: { kind: 'project', projectId } });
    dispatch({ type: 'OPEN_PROJECT', projectId });
  };

  const row = (project: ProjectView) => {
    const gated = gatedRequests(project);
    const waiting =
      project.waiting.length +
      Object.values(workerPermissions(state, project)).filter(
        (request) => !gated.has(request.requestId),
      ).length;
    const busy = projectIsBusy(projectSessionIds(project), state.sessions);
    const watching = projectIsWatching(project, state.prAutoFixWatches);
    const leadId = project.lead.appSessionId;
    const lead = leadId ? state.sessions[leadId] : undefined;
    // The lead posted since the user last looked at it.
    const unread =
      lead !== undefined &&
      !state.projectFeeds.includes(lead.appSessionId) &&
      sessionIsUnread(lead, null, state.sessionLastSeen[lead.appSessionId]);
    // What is new for the user: each request, and the lead's unread reply.
    const count = waiting + (unread ? 1 : 0);
    const click = (event: MouseEvent) => {
      open(event, project.id);
    };
    return (
      <Row
        key={project.id}
        data-testid="sidebar-project"
        aria-current={state.activeProjectId === project.id ? 'page' : undefined}
        // Needing the user outranks working, as on a chat's row.
        icon={
          waiting > 0 ? (
            <span className="relative flex" data-testid="sidebar-project-waiting">
              <Project className="size-icon-md" />
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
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
            {watching && <span className="sr-only">, Auto-fix PR watching</span>}
          </>
        }
        labelClassName={unread ? 'font-semibold' : undefined}
        meta={
          watching || count > 0 ? (
            <span className="flex items-center gap-1.5">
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
                <CountBadge size="sm" aria-hidden="true">
                  {count}
                </CountBadge>
              )}
            </span>
          ) : undefined
        }
        active={state.activeProjectId === project.id}
        onClick={click}
        onAuxClick={click}
      />
    );
  };

  return (
    <section aria-label="Projects">
      <SectionHeader
        inset
        title="Projects"
        action={
          <Tooltip label="New project">
            <Button
              variant="ghost"
              size="sm"
              icon={Plus}
              aria-label="New project"
              className="-my-1 -mr-1.5"
              onClick={() => {
                setCreating(true);
              }}
            />
          </Tooltip>
        }
      />
      {error && <p className="px-3 py-1 text-caption text-danger">{error}</p>}
      {live.map(row)}
      {archived.length > 0 && (
        <>
          <Row
            icon={<Archive className="size-icon-md" />}
            label="Archived"
            labelClassName="text-muted"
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
      <NewProject
        open={creating}
        onClose={() => {
          setCreating(false);
        }}
      />
    </section>
  );
}
