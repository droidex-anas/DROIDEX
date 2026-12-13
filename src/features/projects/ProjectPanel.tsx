import { useId, useState } from 'react';
import type { ProjectPlan, ProjectView } from '@droidex/protocol';
import { Tabs } from '../../components/ui/SegmentedControl';
import { FilesTab } from './FilesTab';
import { PlanTab } from './PlanTab';
import type { ProjectRead } from './useProjectRead';
import { WorkerDetail } from './WorkerDetail';
import { WorkersTab } from './WorkersTab';

export type ProjectPanelTab = 'plan' | 'workers' | 'files';

const TABS = [
  { value: 'plan', label: 'Plan' },
  { value: 'workers', label: 'Workers' },
  { value: 'files', label: 'Files' },
] as const;

/* The docked panel beside the lead's chat: the plan, the workers, and the
   Project's files. A worker opens in place of the tabs. */
export function ProjectPanel({
  project,
  plan,
  tab,
  onTab,
  workerId,
  onOpenWorker,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  tab: ProjectPanelTab;
  onTab: (tab: ProjectPanelTab) => void;
  workerId: string | null;
  onOpenWorker: (workerId: string | null) => void;
}) {
  const id = useId();
  const [filePath, setFilePath] = useState<string | null>(null);
  const task = project.tasks.find((entry) =>
    entry.workers.some((candidate) => candidate.id === workerId),
  );
  const worker = task?.workers.find((entry) => entry.id === workerId);

  return (
    <aside
      aria-label="Project details"
      data-testid="project-panel"
      // eslint-disable-next-line design-policy/design-tokens -- a docked panel beside the transcript keeps a divider-strong split (rules.md)
      className="flex w-project-panel shrink-0 flex-col border-l border-divider-strong"
    >
      {task && worker ? (
        <WorkerDetail
          key={worker.id}
          task={task}
          worker={worker}
          planTask={plan.value?.tasks.find((entry) => entry.id === task.id)}
          onBack={() => {
            onOpenWorker(null);
          }}
          onOpenFile={(path) => {
            setFilePath(path);
            onTab('files');
            onOpenWorker(null);
          }}
        />
      ) : (
        <>
          <div className="shrink-0 px-3 pb-1">
            <Tabs
              label="Project details"
              options={TABS}
              value={tab}
              onChange={onTab}
              tabId={(value) => `${id}-${value}`}
              panelId={`${id}-panel`}
              fill
            />
          </div>
          <div
            id={`${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-${tab}`}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {tab === 'plan' ? (
              <PlanTab project={project} plan={plan} />
            ) : tab === 'workers' ? (
              <WorkersTab project={project} plan={plan.value} onOpen={onOpenWorker} />
            ) : (
              <FilesTab
                projectId={project.id}
                version={project.updatedAt}
                openPath={filePath}
                onOpenPath={setFilePath}
              />
            )}
          </div>
        </>
      )}
    </aside>
  );
}
