import { lazy, useCallback, useEffect, useState } from 'react';
import { useStoreDispatch } from '../hooks/useStore';
import { toast } from './toast';
import type { UtilityTool } from './utilityPanel';
import {
  CommandPaletteSkeleton,
  ContextPanelSkeleton,
  PanelSkeleton,
  UtilityPaneSkeleton,
} from '../components/skeletons/WorkspaceSkeletons';
import { LazyBoundary } from '../components/ui/LazyBoundary';
import { pushEscapeLayer } from '../components/ui/escapeStack';

// A promise settles a step late, so React would show the fallback, and hold it,
// for code that is already here. One that answers at once skips the fallback.
function settled<T>(value: T): Promise<T> {
  const promise = Promise.resolve(value);
  promise.then = ((onValue?: (value: T) => unknown) =>
    onValue ? Promise.resolve(onValue(value)) : promise) as typeof promise.then;
  return promise;
}

const named = <M, K extends keyof M>(load: () => Promise<M>, key: K) => {
  let loaded: { default: M[K] } | undefined;
  return () =>
    loaded
      ? settled(loaded)
      : load().then((module) => {
          loaded = { default: module[key] };
          return loaded;
        });
};

/** The plush faces. Their pictures stay out of what the app loads first. */
export const LazyBotAvatar = lazy(named(() => import('../components/bots/BotAvatar'), 'BotAvatar'));

export const LAZY_SURFACE_LOADERS = {
  settings: () => import('../components/SettingsPanel'),
  commandPalette: () => import('../components/CommandPalette'),
  importSession: () => import('../components/ImportSessionPalette'),
  specWiki: () => import('../components/SpecWikiModal'),
  onboarding: () => import('../components/onboarding/OnboardingWizard'),
  pullRequests: named(
    () => import('../features/pull-requests/PullRequestsView'),
    'PullRequestsView',
  ),
  pullRequestPane: named(
    () => import('../features/pull-requests/PullRequestPane'),
    'PullRequestPane',
  ),
  document: named(() => import('../features/library/LibraryDocPane'), 'LibraryDocPane'),
  file: named(() => import('../components/files/FilePane'), 'FilePane'),
  automations: named(() => import('../features/automations/AutomationsRoute'), 'AutomationsRoute'),
  project: named(() => import('../features/projects/ProjectRoute'), 'ProjectRoute'),
  library: async () => {
    const mod = await import('../features/library/LibraryRoute');
    mod.prewarmLibrarySnapshot();
    return { default: mod.LibraryRoute };
  },
  teammates: named(() => import('../features/teammates/TeammatesPage'), 'TeammatesPage'),
  teammatesList: named(() => import('../features/teammates/TeammatesPage'), 'TeammatesList'),
  profile: named(() => import('../features/profile/ProfilePage'), 'ProfilePage'),
  botChat: () => import('../components/bots/chat/BotChat'),
  review: named(() => import('../components/environment/ReviewPanel'), 'ReviewPanel'),
  rightPanel: () => import('../components/RightPanel'),
  browser: named(
    () => import('../components/browser/BrowserFocusWorkspace'),
    'BrowserFocusWorkspace',
  ),
  // A prompt takes the shown simulator's picture along, which the composer has to be able to say.
  simulator: named(
    () =>
      import('../components/composer/SimulatorPictureChip').then(
        () => import('../components/simulator/SimulatorWorkspace'),
      ),
    'SimulatorWorkspace',
  ),
  terminal: named(() => import('../components/terminal/TerminalWorkspace'), 'TerminalWorkspace'),
  files: named(() => import('../components/files/FilesWorkspace'), 'FilesWorkspace'),
  agents: named(() => import('../components/agents/AgentsWorkspace'), 'AgentsWorkspace'),
  canvas: named(() => import('../features/canvas/CanvasWorkspace'), 'CanvasWorkspace'),
  designStart: named(() => import('../features/canvas/DesignHome'), 'DesignStart'),
  librarySeedChip: named(() => import('../features/canvas/DesignHome'), 'LibrarySeedChip'),
  canvasHeader: named(() => import('../features/canvas/CanvasHeader'), 'CanvasHeader'),
  attachedChatsMenu: named(
    () => import('../features/canvas/AttachedChatsMenu'),
    'AttachedChatsMenu',
  ),
  designColumnHeader: named(
    () => import('../features/canvas/DesignColumnHeader'),
    'DesignColumnHeader',
  ),
  canvasTabName: named(() => import('../features/canvas/CanvasTabName'), 'CanvasTabName'),
  canvasChatBootstrap: named(
    () => import('../features/canvas/CanvasChatBootstrap'),
    'CanvasChatBootstrap',
  ),
  background: named(
    () => import('../features/background/BackgroundWorkspace'),
    'BackgroundWorkspace',
  ),
  sideChats: named(
    () => import('../components/sidechats/SideChatsWorkspace'),
    'SideChatsWorkspace',
  ),
  sideChatWindow: named(() => import('../components/sidechats/SideChatWindow'), 'SideChatWindow'),
};

export type LazySurface = keyof typeof LAZY_SURFACE_LOADERS;

export const LazySettingsPanel = lazy(LAZY_SURFACE_LOADERS.settings);
export const LazyOnboardingWizard = lazy(LAZY_SURFACE_LOADERS.onboarding);
export const LazyPullRequestsView = lazy(LAZY_SURFACE_LOADERS.pullRequests);
export const LazyPullRequestPane = lazy(LAZY_SURFACE_LOADERS.pullRequestPane);
export const LazyLibraryDocPane = lazy(LAZY_SURFACE_LOADERS.document);
export const LazyFilePane = lazy(LAZY_SURFACE_LOADERS.file);
export const LazyAutomationsRoute = lazy(LAZY_SURFACE_LOADERS.automations);
export const LazyProjectRoute = lazy(LAZY_SURFACE_LOADERS.project);
export const LazyLibraryRoute = lazy(LAZY_SURFACE_LOADERS.library);
export const LazyTeammatesPage = lazy(LAZY_SURFACE_LOADERS.teammates);
export const LazyTeammatesList = lazy(LAZY_SURFACE_LOADERS.teammatesList);
export const LazyProfilePage = lazy(LAZY_SURFACE_LOADERS.profile);
export const LazyBotChat = lazy(LAZY_SURFACE_LOADERS.botChat);
export const LazyReviewPanel = lazy(LAZY_SURFACE_LOADERS.review);
const LazyRightPanel = lazy(LAZY_SURFACE_LOADERS.rightPanel);

// Declared once at module scope: Chromium caches a rejected dynamic-import URL
// for the document's lifetime, so a recreated lazy component would replay the
// cached rejection, and a memoized one can be discarded mid-suspension.
const CommandPalette = lazy(LAZY_SURFACE_LOADERS.commandPalette);
const LazyImportSessionPalette = lazy(LAZY_SURFACE_LOADERS.importSession);
const LazySpecWikiModal = lazy(LAZY_SURFACE_LOADERS.specWiki);
export const LazySimulatorWorkspace = lazy(LAZY_SURFACE_LOADERS.simulator);
export const LazyBrowserFocusWorkspace = lazy(LAZY_SURFACE_LOADERS.browser);
export const LazyBrowserHost = lazy(
  named(() => import('../components/browser/BrowserHost'), 'BrowserHost'),
);
export const LazyTerminalWorkspace = lazy(LAZY_SURFACE_LOADERS.terminal);
export const LazyFilesWorkspace = lazy(LAZY_SURFACE_LOADERS.files);
export const LazyAgentsWorkspace = lazy(LAZY_SURFACE_LOADERS.agents);
export const LazyCanvasWorkspace = lazy(LAZY_SURFACE_LOADERS.canvas);
export const LazyDesignStart = lazy(LAZY_SURFACE_LOADERS.designStart);
export const LazyLibrarySeedChip = lazy(LAZY_SURFACE_LOADERS.librarySeedChip);
export const LazyCanvasHeader = lazy(LAZY_SURFACE_LOADERS.canvasHeader);
export const LazyAttachedChatsMenu = lazy(LAZY_SURFACE_LOADERS.attachedChatsMenu);
export const LazyDesignColumnHeader = lazy(LAZY_SURFACE_LOADERS.designColumnHeader);
export const LazyCanvasChatBootstrap = lazy(LAZY_SURFACE_LOADERS.canvasChatBootstrap);
export const LazyCanvasTabName = lazy(LAZY_SURFACE_LOADERS.canvasTabName);
export const LazyBackgroundWorkspace = lazy(LAZY_SURFACE_LOADERS.background);
export const LazySideChatsWorkspace = lazy(LAZY_SURFACE_LOADERS.sideChats);
export const LazySideChatWindow = lazy(LAZY_SURFACE_LOADERS.sideChatWindow);

export function RightPanelLazySurface({
  onError,
  inSheet = false,
}: {
  onError: () => void;
  /** Loads into a phone's Context sheet rather than the floating card. */
  inSheet?: boolean;
}) {
  return (
    <LazyBoundary onError={onError} loading={<ContextPanelSkeleton inSheet={inSheet} />}>
      <LazyRightPanel />
    </LazyBoundary>
  );
}

function PaletteModalLoading({ onClose, ...skeleton }: { label: string; onClose: () => void }) {
  useEffect(() => pushEscapeLayer(onClose), [onClose]);
  return <CommandPaletteSkeleton {...skeleton} onBackdropClick={onClose} />;
}

export function LazyCommandPalette({ onOpenTool }: { onOpenTool: (tool: UtilityTool) => void }) {
  const dispatch = useStoreDispatch();
  const close = useCallback(() => {
    dispatch({ type: 'CLOSE_COMMAND_PALETTE' });
  }, [dispatch]);
  return (
    <LazyBoundary
      onError={() => {
        close();
        toast.error('Search could not be loaded. Reload the window to retry.');
      }}
      loading={<PaletteModalLoading label="Loading command palette" onClose={close} />}
    >
      <CommandPalette onOpenTool={onOpenTool} />
    </LazyBoundary>
  );
}

export function ImportSessionLazySurface({
  onClose,
  onError,
}: {
  onClose: () => void;
  onError: () => void;
}) {
  return (
    <LazyBoundary
      onError={onError}
      loading={<PaletteModalLoading label="Loading session importer" onClose={onClose} />}
    >
      <LazyImportSessionPalette />
    </LazyBoundary>
  );
}

export function SpecWikiLazySurface({ open, onError }: { open: boolean; onError: () => void }) {
  // Latched so the modal stays mounted through its exit animation after close.
  const [hasOpened, setHasOpened] = useState(open);

  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);

  if (!hasOpened) return null;
  return (
    <LazyBoundary
      onError={() => {
        setHasOpened(false);
        onError();
      }}
    >
      <LazySpecWikiModal />
    </LazyBoundary>
  );
}

export function utilityToolFallback(tool: UtilityTool) {
  switch (tool) {
    case 'review':
      return <PanelSkeleton title="review" />;
    case 'browser':
      return <PanelSkeleton title="browser" />;
    case 'terminal':
    case 'simulator':
      return <UtilityPaneSkeleton />;
    case 'files':
      return <PanelSkeleton title="files" />;
    case 'canvas':
      return <PanelSkeleton title="canvas" />;
    case 'agents':
    case 'background':
    case 'side':
    case 'pull-request':
    case 'document':
    case 'file':
      return <UtilityPaneSkeleton />;
  }
}
