import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useReducedMotion } from 'framer-motion';
import { Bell, GitPullRequest, PanelRight, Project } from '@droidex/icons';
import type { ArtifactRecord, ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { getLocalStorage } from '../../lib/localStorage';
import { autoFixedPrs, type PrWatches } from '../../lib/prWatches';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { EmptyState } from '../../components/ui/EmptyState';
import { Tooltip } from '../../components/ui/Tooltip';
import { ProjectTranscript } from '../../components/transcript/projectTranscript';
import { ToolActionsContext, type ToolActions } from '../../components/transcript/toolActions';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { useProjects } from './client';
import { readProjectPlan } from './projectCommands';
import { LeadChat } from './LeadChat';
import { PANEL_WIDTH, ProjectPanel, type PanelView } from './ProjectPanel';
import { ProjectMenu } from './ProjectMenu';
import { useProjectOutputs } from './projectOutputs';
import { CurrentProject } from './currentProject';
import { projectTranscriptFor, projectTranscriptKey } from './projectTranscript';
import { useProjectRead } from './useProjectRead';
import { useWaitingAnswers, WaitingAnswersContext } from './waitingAnswers';
import { useWaitingEntries } from './waitingEntries';

const CONTENT_EDGE_PX = 16;
const PANEL_WIDTH_KEY = 'droid-project-panel-width';
const PANEL_SHARE = 0.45;

/** The Project view: the lead's conversation, with the Project's tasks docked beside it. */
export function ProjectRoute({ projectId }: { projectId: string }) {
  const { projects, loaded, error } = useProjects();
  const project = projects.find((entry) => entry.id === projectId);
  const leadPx = useStoreSelector(viewRowLeadPx) ?? CONTENT_EDGE_PX;
  const transcriptKey = project && projectTranscriptKey(project);
  const transcript = useMemo(
    () => project && projectTranscriptFor(project),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key holds all the transcript reads of the Project
    [transcriptKey],
  );

  if (project && transcript)
    return (
      <CurrentProject.Provider value={project}>
        <ProjectTranscript.Provider value={transcript}>
          <ProjectWorkspace key={project.id} project={project} leadPx={leadPx} />
        </ProjectTranscript.Provider>
      </CurrentProject.Provider>
    );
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
  const viewRef = useRef<HTMLDivElement>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [views, setViews] = useState<PanelView[]>([]);
  const [panelWidth, setPanelWidth] = useState(storedPanelWidth);
  const [doneOpen, setDoneOpen] = useState(false);
  const room = useWidth(viewRef);
  // The panel never takes more than a share of the view, so the chat keeps room on a small screen.
  const maxWidth =
    room === 0 ? PANEL_WIDTH.max : Math.min(PANEL_WIDTH.max, Math.floor(room * PANEL_SHARE));
  const minWidth = Math.min(PANEL_WIDTH.min, maxWidth);
  const shownWidth = Math.min(Math.max(panelWidth, minWidth), maxWidth);
  const showRef = useRef<HTMLButtonElement>(null);
  const waitingRef = useRef<HTMLElement>(null);
  const needsYouRef = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  // Bumped by the bell; the panel shows its Needs you group once it has drawn.
  const [needsYouAsked, setNeedsYouAsked] = useState(0);
  useEffect(() => {
    if (needsYouAsked === 0) return;
    needsYouRef.current?.focus({ preventScroll: true });
    needsYouRef.current?.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth' });
  }, [needsYouAsked, reduceMotion]);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Where focus goes once the panel has opened or closed at the user's hand.
  const focusNext = useRef<'show' | 'panel' | null>(null);
  useEffect(() => {
    const target = focusNext.current === 'show' ? showRef : headingRef;
    if (focusNext.current) target.current?.focus({ preventScroll: true });
    focusNext.current = null;
  }, [panelOpen]);
  const plan = useProjectRead(project.id, project.updatedAt, readProjectPlan);
  const artifacts = useProjectOutputs(project);
  const archived = project.archivedAt !== undefined;
  const entries = useWaitingEntries(project);
  const waiting = entries.length;
  const answers = useWaitingAnswers(project, reduceMotion ?? false);
  const autoFixed = useStoreSelector((state) => autoFixedWorker(project, state.prWatches));

  const showPanel = () => {
    if (!panelOpen) focusNext.current = 'panel';
    setPanelOpen(true);
  };
  // The opened view takes focus itself, on its way back.
  const open = (view: PanelView) => {
    setViews((stack) => pushView(stack, view));
    setPanelOpen(true);
  };
  const openWorker = (workerId: string) => {
    open({ kind: 'worker', workerId });
  };
  const showNeedsYou = () => {
    // What the lead asks for itself has no task row, so the bell goes to its card.
    const [first] = entries;
    if (first.kind === 'waiting' && !first.item.taskId) {
      answers.reveal(first.key);
      return;
    }
    setViews([]);
    setPanelOpen(true);
    setNeedsYouAsked((count) => count + 1);
  };
  // Stable, so the lead's updates keep their rows while the chat streams.
  const openArtifact = useCallback(({ id }: ArtifactRecord) => {
    setViews((stack) => pushView(stack, { kind: 'artifact', artifactId: id }));
    setPanelOpen(true);
  }, []);
  // A handoff the lead read opens beside its chat, as one opened from its task does.
  const toolActions = useMemo<ToolActions>(
    () => ({
      openHandoff: ({ task, path }) => {
        setViews((stack) => pushView(stack, { kind: 'handoff', taskId: task, path }));
        setPanelOpen(true);
      },
    }),
    [],
  );

  return (
    <WaitingAnswersContext.Provider value={answers}>
      <div
        ref={viewRef}
        data-testid="project-view"
        className="flex h-full min-h-0 flex-1 overflow-hidden"
      >
        {/* Each column holds its height, so the chat and the panel scroll inside it. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            data-electron-drag-region
            className="flex h-9 shrink-0 items-center gap-1.5 pr-2"
            style={{ paddingLeft: leadPx }}
          >
            <h1 className="min-w-0 truncate text-body-strong text-primary">{project.name}</h1>
            {archived && <Badge>Archived</Badge>}
            <span className="flex-1" />
            {!archived && waiting > 0 && (
              <Tooltip label="Needs you">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={Bell}
                  className="text-warning"
                  aria-label={`Needs you: ${String(waiting)}`}
                  onClick={showNeedsYou}
                >
                  {waiting}
                </Button>
              </Tooltip>
            )}
            {autoFixed && (
              <Tooltip label={`Auto-fix watches the pull request of ${autoFixed.title}`}>
                <Chip
                  icon={GitPullRequest}
                  onClick={() => {
                    openWorker(autoFixed.id);
                  }}
                >
                  Auto-fix on
                </Chip>
              </Tooltip>
            )}
            <ProjectMenu project={project} />
            {!panelOpen && (
              <Tooltip label="Show tasks">
                <Button
                  ref={showRef}
                  variant="ghost"
                  size="sm"
                  icon={PanelRight}
                  aria-label="Show tasks"
                  aria-pressed={false}
                  onClick={showPanel}
                />
              </Tooltip>
            )}
          </header>
          <ToolActionsContext.Provider value={toolActions}>
            <LeadChat
              project={project}
              artifacts={artifacts}
              waitingRef={waitingRef}
              onOpenWorker={openWorker}
              onOpenArtifact={openArtifact}
            />
          </ToolActionsContext.Provider>
        </div>
        {panelOpen && (
          <ProjectPanel
            project={project}
            plan={plan}
            artifacts={artifacts}
            views={views}
            width={shownWidth}
            minWidth={minWidth}
            maxWidth={maxWidth}
            headingRef={headingRef}
            needsYouRef={needsYouRef}
            doneOpen={doneOpen}
            onDoneOpen={setDoneOpen}
            onOpen={open}
            onBack={() => {
              setViews((stack) => stack.slice(0, -1));
            }}
            onClose={() => {
              focusNext.current = 'show';
              setPanelOpen(false);
            }}
            onResize={setPanelWidth}
            onResizeEnd={(width) => {
              getLocalStorage()?.setItem(PANEL_WIDTH_KEY, String(width));
            }}
          />
        )}
      </div>
    </WaitingAnswersContext.Provider>
  );
}

/** The worker whose pull request Auto-fix watches, the first when several are. */
function autoFixedWorker(project: ProjectView, watches: PrWatches): ProjectWorkerView | undefined {
  for (const task of project.tasks)
    for (const worker of task.workers)
      if (worker.appSessionId && autoFixedPrs(watches, worker.appSessionId).length > 0)
        return worker;
  return undefined;
}

/** Opening what the panel already shows leaves it as it is, so one Back still leads out. */
function pushView(stack: PanelView[], view: PanelView): PanelView[] {
  const top = stack.at(-1);
  return top && viewKey(top) === viewKey(view) ? stack : [...stack, view];
}

function viewKey(view: PanelView): string {
  if (view.kind === 'worker') return `worker:${view.workerId}`;
  if (view.kind === 'handoff') return `handoff:${view.path}`;
  if (view.kind === 'diff') return `diff:${view.workerId}:${view.path}`;
  if (view.kind === 'outputs') return 'outputs';
  return `artifact:${view.artifactId}`;
}

/** An element's width as laid out, or 0 before its first layout. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => {
      setWidth(Math.round(node.getBoundingClientRect().width));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return width;
}

function storedPanelWidth(): number {
  const stored = Number(getLocalStorage()?.getItem(PANEL_WIDTH_KEY));
  return stored >= PANEL_WIDTH.min && stored <= PANEL_WIDTH.max ? stored : PANEL_WIDTH.initial;
}
