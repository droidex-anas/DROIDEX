import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ExternalLink, PanelRight } from '@droidex/icons';
import type { ArtifactRecord, ProjectPlan, ProjectView } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { PaneResizeHandle } from '../../components/utility/PaneResizeHandle';
import { ArtifactView, HandoffView } from './PanelPreviews';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { handoffPath } from './handoffFile';
import { findWorker, taskName, workerAgent } from './projectNames';
import { TasksHome } from './TasksHome';
import type { ProjectRead } from './useProjectRead';
import { ownCheckout } from './useWorkerCheckout';
import { WorkerFileDiff } from './WorkerChanges';
import { WorkerDetail } from './WorkerDetail';

/** What the panel shows over its Tasks home; each leads back to the one under it. */
export type PanelView =
  | { kind: 'worker'; workerId: string }
  | { kind: 'handoff'; taskId: string; path: string }
  | { kind: 'diff'; workerId: string; path: string }
  | { kind: 'artifact'; artifact: ArtifactRecord };

export const PANEL_WIDTH = { initial: 480, min: 280, max: 560 };

/* The panel beside the lead's chat: the Project's tasks, and one thing opened
   from them at a time, such as a worker's chat, a handoff or an output. */
export function ProjectPanel({
  project,
  plan,
  artifacts,
  views,
  width,
  minWidth,
  maxWidth,
  headingRef,
  needsYouRef,
  doneOpen,
  onDoneOpen,
  onOpen,
  onBack,
  onClose,
  onResize,
  onResizeEnd,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  artifacts: readonly ArtifactRecord[];
  views: readonly PanelView[];
  /** As shown, within the room the window leaves. */
  width: number;
  minWidth: number;
  maxWidth: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
  needsYouRef: RefObject<HTMLElement | null>;
  doneOpen: boolean;
  onDoneOpen: (open: boolean) => void;
  onOpen: (view: PanelView) => void;
  onBack: () => void;
  onClose: () => void;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
}) {
  const dispatch = useStoreDispatch();
  const backRef = useRef<HTMLButtonElement>(null);
  const view = views.at(-1);
  const openWorker = (workerId: string) => {
    onOpen({ kind: 'worker', workerId });
  };
  const depth = views.length;
  const shown = shownWorker(project, view);
  // Its chat as it runs now: the harness the worker view's header names, and its checkout.
  const shownSession = useStoreSelector((state) => {
    const id = shown?.worker.appSessionId;
    return id && id in state.sessions ? state.sessions[id] : undefined;
  });
  const checkout = ownCheckout(shownSession, shown?.worker);
  const openFile = (path: string) => {
    if (shown) onOpen({ kind: 'diff', workerId: shown.worker.id, path });
  };

  // Opening a view puts focus on the way back; coming home puts it on the heading.
  const shownDepth = useRef(depth);
  useEffect(() => {
    if (depth > 0) backRef.current?.focus({ preventScroll: true });
    else if (shownDepth.current > 0) headingRef.current?.focus({ preventScroll: true });
    shownDepth.current = depth;
  }, [depth, headingRef]);

  let title: string;
  let body: ReactNode;
  let action: ReactNode = null;
  let face: ReactNode = null;
  if (!view) {
    title = 'Tasks';
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TasksHome
          project={project}
          plan={plan}
          artifacts={artifacts}
          doneOpen={doneOpen}
          needsYouRef={needsYouRef}
          onDoneOpen={onDoneOpen}
          onOpenWorker={openWorker}
          onOpenArtifact={(artifact) => {
            onOpen({ kind: 'artifact', artifact });
          }}
        />
      </div>
    );
  } else if (view.kind === 'worker') {
    const found = shown;
    title = found?.worker.title ?? 'Worker';
    if (found)
      face = (
        <ProjectAgentAvatar
          agent={workerAgent(found.worker, shownSession?.provider ?? found.worker.harness)}
          size="lg"
        />
      );
    body = found ? (
      <WorkerDetail
        key={found.worker.id}
        project={project}
        taskId={found.task.id}
        worker={found.worker}
        onOpenHandoff={() => {
          onOpen({
            kind: 'handoff',
            taskId: found.task.id,
            path: handoffPath(found.task.id, found.worker.id),
          });
        }}
        onOpenFile={openFile}
      />
    ) : (
      <Gone />
    );
  } else if (view.kind === 'handoff') {
    title = `Handoff for ${taskName(project, view.taskId)}`;
    body = (
      <HandoffView
        key={view.path}
        projectId={project.id}
        version={project.updatedAt}
        path={view.path}
        checkout={checkout}
        onOpenFile={openFile}
      />
    );
  } else if (view.kind === 'diff') {
    title = view.path.slice(view.path.lastIndexOf('/') + 1);
    body = checkout ? (
      <WorkerFileDiff key={view.path} checkout={checkout} path={view.path} />
    ) : (
      <Gone />
    );
  } else {
    const { artifact } = view;
    title = artifact.title;
    body = <ArtifactView key={artifact.id} artifact={artifact} />;
    action = (
      <Tooltip label="Open in Library">
        <Button
          variant="ghost"
          size="sm"
          icon={ExternalLink}
          aria-label="Open in Library"
          onClick={() => {
            dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts', artifactId: artifact.id });
          }}
        />
      </Tooltip>
    );
  }

  return (
    <aside
      aria-label="Tasks"
      data-testid="project-panel"
      className="sidebar-frost relative flex min-h-0 shrink-0 flex-col overflow-hidden"
      style={{ width }}
    >
      <PaneResizeHandle
        label="Resize tasks panel"
        quiet
        width={width}
        min={minWidth}
        max={maxWidth}
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      />
      <header
        data-electron-drag-region
        className={`flex h-9 shrink-0 items-center gap-1 pr-1.5 ${view ? 'pl-2' : 'pl-4'}`}
      >
        {view && (
          <Button
            ref={backRef}
            variant="ghost"
            size="sm"
            icon={ArrowLeft}
            aria-label="Back"
            onClick={onBack}
          />
        )}
        {face}
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate text-body-strong text-primary focus:outline-none"
        >
          {title}
        </h2>
        {action}
        <Tooltip label="Hide tasks">
          <Button
            variant="ghost"
            size="sm"
            icon={PanelRight}
            aria-label="Hide tasks"
            aria-pressed
            onClick={onClose}
          />
        </Tooltip>
      </header>
      {body}
    </aside>
  );
}

/** The worker a view is about: the one opened, or the one whose handoff or file it shows. */
function shownWorker(project: ProjectView, view: PanelView | undefined) {
  if (view?.kind === 'worker' || view?.kind === 'diff') return findWorker(project, view.workerId);
  const workerId = view?.kind === 'handoff' && /\/workers\/(W[1-9][0-9]*)\//.exec(view.path)?.[1];
  return workerId ? findWorker(project, workerId) : undefined;
}

function Gone() {
  return <p className="px-4 pt-3 text-body text-muted">This worker is no longer in the plan.</p>;
}
