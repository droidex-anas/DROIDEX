import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Maximize, PanelRight } from '@droidex/icons';
import type { ArtifactRecord, ProjectPlan, ProjectView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { PaneResizeHandle } from '../../components/utility/PaneResizeHandle';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { openArtifact } from '../library/openedArtifact';
import { OutputsPage } from './OutputsShelf';
import { ArtifactView, HandoffView } from './PanelPreviews';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { handoffPath } from './handoffFile';
import { findWorker, taskName, workerAgent } from './projectNames';
import { outputSource } from './projectOutputs';
import { TasksHome } from './TasksHome';
import type { ProjectRead } from './useProjectRead';
import { ownCheckout } from './useWorkerCheckout';
import { WorkerFileDiff } from './WorkerChanges';
import { WorkerDetail } from './WorkerDetail';
import { BackButton } from '../../components/ui/BackButton';

/** What the panel shows over its Tasks home; each leads back to the one under it. */
export type PanelView =
  | { kind: 'worker'; workerId: string }
  | { kind: 'handoff'; taskId: string; path: string }
  | { kind: 'diff'; workerId: string; path: string }
  | { kind: 'outputs' }
  | { kind: 'artifact'; artifactId: string };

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
  const { phone } = useViewportLayout();
  const backRef = useRef<HTMLButtonElement>(null);
  const view = views.at(-1);
  const openWorker = (workerId: string) => {
    onOpen({ kind: 'worker', workerId });
  };
  const previewArtifact = ({ id }: ArtifactRecord) => {
    onOpen({ kind: 'artifact', artifactId: id });
  };
  const depth = views.length;
  // Pull requests are on their tasks.
  const outputs = artifacts.filter(({ kind }) => kind !== 'change');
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
          artifacts={outputs}
          doneOpen={doneOpen}
          needsYouRef={needsYouRef}
          onDoneOpen={onDoneOpen}
          onOpenWorker={openWorker}
          onOpenArtifact={previewArtifact}
          onShowOutputs={() => {
            onOpen({ kind: 'outputs' });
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
          size="lg"
          agent={workerAgent(found.worker, shownSession?.provider ?? found.worker.harness)}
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
      <Gone>This worker is no longer in the plan.</Gone>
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
      <Gone>This worker is no longer in the plan.</Gone>
    );
  } else if (view.kind === 'outputs') {
    title = 'Outputs';
    body = <OutputsPage project={project} artifacts={outputs} onOpenArtifact={previewArtifact} />;
  } else {
    const artifact = artifacts.find(({ id }) => id === view.artifactId);
    title = artifact?.title ?? 'Output';
    body = artifact ? (
      <ArtifactView
        key={artifact.id}
        artifact={artifact}
        source={outputSource(project, artifact)}
      />
    ) : (
      <Gone>This output was archived or deleted.</Gone>
    );
    action = artifact && (
      <Tooltip label="Open full size">
        <Button
          variant="ghost"
          size="md"
          icon={Maximize}
          aria-label="Open full size"
          onClick={() => {
            openArtifact({
              artifact,
              draftKey: composerDraftKey(project.lead.appSessionId ?? null, null),
            });
          }}
        />
      </Tooltip>
    );
  }

  return (
    <aside
      aria-label="Tasks"
      data-testid="project-panel"
      className={`relative isolate flex min-h-0 flex-col overflow-hidden ${phone ? 'flex-1' : 'shrink-0 bg-sidebar'}`}
      // The phone's Tasks pane is the whole column; only the desktop panel resizes.
      style={phone ? { width: '100%' } : { width }}
    >
      {!phone && (
        <PaneResizeHandle
          label="Resize tasks panel"
          quiet
          width={width}
          min={minWidth}
          max={maxWidth}
          onResize={onResize}
          onResizeEnd={onResizeEnd}
        />
      )}
      <header
        data-electron-drag-region
        className={`window-strip flex items-center gap-1 pr-2 ${view ? 'pl-2' : 'pl-5'}`}
      >
        {view && <BackButton ref={backRef} onClick={onBack} />}
        {face}
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate text-body-strong text-primary focus:outline-none"
        >
          {title}
        </h2>
        {action}
        {!phone && (
          <Tooltip label="Hide tasks">
            <Button
              variant="ghost"
              size="md"
              icon={PanelRight}
              aria-label="Hide tasks"
              aria-pressed
              onClick={onClose}
            />
          </Tooltip>
        )}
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

function Gone({ children }: { children: string }) {
  return <p className="px-5 pt-1 text-body text-muted">{children}</p>;
}
