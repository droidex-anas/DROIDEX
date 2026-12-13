import { useMemo, useState } from 'react';
import { PanelRight, Project, Settings } from '@droidex/icons';
import type { ProjectView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Tooltip } from '../../components/ui/Tooltip';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { readProjectPlan, useProjects } from './client';
import { LeadChat } from './LeadChat';
import { ProjectPanel, type ProjectPanelTab } from './ProjectPanel';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { ProjectTaskTitles } from './projectTaskTitles';
import { useProjectRead } from './useProjectRead';

const CONTENT_EDGE_PX = 16;

/** The Project view: the lead's chat, with the plan, workers and files docked beside it. */
export function ProjectRoute({ projectId }: { projectId: string }) {
  const { projects, loaded, error } = useProjects();
  const project = projects.find((entry) => entry.id === projectId);
  const leadPx = useStoreSelector(viewRowLeadPx) ?? CONTENT_EDGE_PX;

  if (project) return <ProjectWorkspace project={project} leadPx={leadPx} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div data-electron-drag-region className="h-9 shrink-0" />
      <div className="flex min-h-0 flex-1 items-center justify-center px-10">
        {error ? (
          <EmptyState icon={Project} title="Couldn't load projects" description={error} />
        ) : loaded ? (
          <EmptyState
            icon={Project}
            title="This project no longer exists"
            description="It was deleted. Pick another project in the sidebar."
          />
        ) : (
          <p className="text-body text-muted">Loading project…</p>
        )}
      </div>
    </div>
  );
}

function ProjectWorkspace({ project, leadPx }: { project: ProjectView; leadPx: number }) {
  const [panelOpen, setPanelOpen] = useState(true);
  const [tab, setTab] = useState<ProjectPanelTab>('plan');
  const [workerTaskId, setWorkerTaskId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const plan = useProjectRead(project.id, project.updatedAt, readProjectPlan);
  const titles = useMemo(
    () => new Map(plan.value?.tasks.map((task) => [task.id, task.title]) ?? []),
    [plan.value],
  );

  const openWorker = (taskId: string | null) => {
    setWorkerTaskId(taskId);
    if (taskId === null) return;
    setTab('workers');
    setPanelOpen(true);
  };

  return (
    <ProjectTaskTitles.Provider value={titles}>
      <div data-testid="project-view" className="flex h-full min-h-0 flex-col">
        <header
          data-electron-drag-region
          className="flex h-9 shrink-0 items-center gap-2 pr-2"
          style={{ paddingLeft: leadPx }}
        >
          <Project aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
          <h1 className="min-w-0 truncate text-body-strong text-primary">{project.name}</h1>
          {project.archivedAt !== undefined && <Badge>Archived</Badge>}
          <span className="flex-1" />
          <Tooltip label="Project settings">
            <Button
              variant="ghost"
              size="sm"
              icon={Settings}
              aria-label="Project settings"
              onClick={() => {
                setSettingsOpen(true);
              }}
            />
          </Tooltip>
          <Tooltip
            label={panelOpen ? 'Hide plan, workers and files' : 'Show plan, workers and files'}
          >
            <Button
              variant="ghost"
              size="sm"
              icon={PanelRight}
              aria-label="Plan, workers and files"
              aria-pressed={panelOpen}
              onClick={() => {
                setPanelOpen((open) => !open);
              }}
            />
          </Tooltip>
        </header>
        <div className="flex min-h-0 flex-1">
          <LeadChat project={project} onOpenWorker={openWorker} />
          {panelOpen && (
            <ProjectPanel
              project={project}
              plan={plan}
              tab={tab}
              onTab={setTab}
              workerTaskId={workerTaskId}
              onOpenWorker={openWorker}
            />
          )}
        </div>
        {settingsOpen && (
          <ProjectSettingsDialog
            project={project}
            onClose={() => {
              setSettingsOpen(false);
            }}
          />
        )}
      </div>
    </ProjectTaskTitles.Provider>
  );
}
