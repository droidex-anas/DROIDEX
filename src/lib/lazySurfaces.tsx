import { lazy, useEffect, useState } from 'react';
import type { UtilityTool } from './utilityPanel';
import {
  CommandPaletteSkeleton,
  ContextPanelSkeleton,
  PanelSkeleton,
  UtilityPaneSkeleton,
} from '../components/skeletons/WorkspaceSkeletons';
import { LazyBoundary } from '../components/ui/LazyBoundary';
import { pushEscapeLayer } from '../components/ui/escapeStack';

const named =
  <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  async () => ({ default: (await load())[key] });

export const LAZY_SURFACE_LOADERS = {
  settings: () => import('../components/SettingsPanel'),
  commandPalette: () => import('../components/CommandPalette'),
  sidebarSearch: () => import('../components/SidebarSearch'),
  importSession: () => import('../components/ImportSessionPalette'),
  specWiki: () => import('../components/SpecWikiModal'),
  onboarding: () => import('../components/onboarding/OnboardingWizard'),
  missionControl: () => import('../components/MissionControl'),
  pullRequests: named(
    () => import('../features/pull-requests/PullRequestsView'),
    'PullRequestsView',
  ),
  pullRequestPane: named(
    () => import('../features/pull-requests/PullRequestPane'),
    'PullRequestPane',
  ),
  automations: named(() => import('../features/automations/AutomationsRoute'), 'AutomationsRoute'),
  project: named(() => import('../features/projects/ProjectRoute'), 'ProjectRoute'),
  library: async () => {
    const mod = await import('../features/library/LibraryRoute');
    mod.prewarmLibrarySnapshot();
    return { default: mod.LibraryRoute };
  },
  botChat: () => import('../components/bots/chat/BotChat'),
  review: named(() => import('../components/environment/ReviewPanel'), 'ReviewPanel'),
  rightPanel: () => import('../components/RightPanel'),
  browser: named(
    () => import('../components/browser/BrowserFocusWorkspace'),
    'BrowserFocusWorkspace',
  ),
  terminal: named(() => import('../components/terminal/TerminalWorkspace'), 'TerminalWorkspace'),
  files: named(() => import('../components/files/FilesWorkspace'), 'FilesWorkspace'),
  agents: named(() => import('../components/agents/AgentsWorkspace'), 'AgentsWorkspace'),
  canvas: named(() => import('../features/canvas/CanvasWorkspace'), 'CanvasWorkspace'),
  recentCanvases: named(() => import('../features/canvas/DesignHome'), 'RecentCanvases'),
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
export const LazyCommandPalette = lazy(LAZY_SURFACE_LOADERS.commandPalette);
export const LazyOnboardingWizard = lazy(LAZY_SURFACE_LOADERS.onboarding);
export const LazyMissionControl = lazy(LAZY_SURFACE_LOADERS.missionControl);
export const LazyPullRequestsView = lazy(LAZY_SURFACE_LOADERS.pullRequests);
export const LazyPullRequestPane = lazy(LAZY_SURFACE_LOADERS.pullRequestPane);
export const LazyAutomationsRoute = lazy(LAZY_SURFACE_LOADERS.automations);
export const LazyProjectRoute = lazy(LAZY_SURFACE_LOADERS.project);
export const LazyLibraryRoute = lazy(LAZY_SURFACE_LOADERS.library);
export const LazyBotChat = lazy(LAZY_SURFACE_LOADERS.botChat);
export const LazyReviewPanel = lazy(LAZY_SURFACE_LOADERS.review);
const LazyRightPanel = lazy(LAZY_SURFACE_LOADERS.rightPanel);

// Declared once at module scope: Chromium caches a rejected dynamic-import URL
// for the document's lifetime, so a recreated lazy component would replay the
// cached rejection, and a memoized one can be discarded mid-suspension.
const LazySidebarSearch = lazy(LAZY_SURFACE_LOADERS.sidebarSearch);
const LazyImportSessionPalette = lazy(LAZY_SURFACE_LOADERS.importSession);
const LazySpecWikiModal = lazy(LAZY_SURFACE_LOADERS.specWiki);
export const LazyBrowserFocusWorkspace = lazy(LAZY_SURFACE_LOADERS.browser);
export const LazyTerminalWorkspace = lazy(LAZY_SURFACE_LOADERS.terminal);
export const LazyFilesWorkspace = lazy(LAZY_SURFACE_LOADERS.files);
export const LazyAgentsWorkspace = lazy(LAZY_SURFACE_LOADERS.agents);
export const LazyCanvasWorkspace = lazy(LAZY_SURFACE_LOADERS.canvas);
export const LazyRecentCanvases = lazy(LAZY_SURFACE_LOADERS.recentCanvases);
export const LazyLibrarySeedChip = lazy(LAZY_SURFACE_LOADERS.librarySeedChip);
export const LazyCanvasHeader = lazy(LAZY_SURFACE_LOADERS.canvasHeader);
export const LazyAttachedChatsMenu = lazy(LAZY_SURFACE_LOADERS.attachedChatsMenu);
export const LazyDesignColumnHeader = lazy(LAZY_SURFACE_LOADERS.designColumnHeader);
export const LazyCanvasChatBootstrap = lazy(LAZY_SURFACE_LOADERS.canvasChatBootstrap);
export const LazyCanvasTabName = lazy(LAZY_SURFACE_LOADERS.canvasTabName);
export const LazyBackgroundWorkspace = lazy(LAZY_SURFACE_LOADERS.background);
export const LazySideChatsWorkspace = lazy(LAZY_SURFACE_LOADERS.sideChats);
export const LazySideChatWindow = lazy(LAZY_SURFACE_LOADERS.sideChatWindow);

export function RightPanelLazySurface({ onError }: { onError: () => void }) {
  return (
    <LazyBoundary onError={onError} loading={<ContextPanelSkeleton />}>
      <LazyRightPanel />
    </LazyBoundary>
  );
}

function PaletteModalLoading({ label, onClose }: { label: string; onClose: () => void }) {
  useEffect(() => pushEscapeLayer(onClose), [onClose]);
  return <CommandPaletteSkeleton label={label} onBackdropClick={onClose} />;
}

export function ModalPaletteLazySurface({
  kind,
  onClose,
  onError,
}: {
  kind: 'sidebarSearch' | 'importSession';
  onClose: () => void;
  onError: () => void;
}) {
  return (
    <LazyBoundary
      onError={onError}
      loading={
        <PaletteModalLoading
          label={`Loading ${kind === 'sidebarSearch' ? 'search' : 'session importer'}`}
          onClose={onClose}
        />
      }
    >
      {kind === 'sidebarSearch' ? <LazySidebarSearch /> : <LazyImportSessionPalette />}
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
      return <UtilityPaneSkeleton />;
    case 'files':
      return <PanelSkeleton title="files" />;
    case 'canvas':
      return <PanelSkeleton title="canvas" />;
    case 'agents':
    case 'background':
    case 'side':
    case 'pull-request':
      return <UtilityPaneSkeleton />;
  }
}
