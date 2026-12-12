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

export const LAZY_SURFACE_LOADERS = {
  settings: () => import('../components/SettingsPanel'),
  commandPalette: () => import('../components/CommandPalette'),
  sidebarSearch: () => import('../components/SidebarSearch'),
  specWiki: () => import('../components/SpecWikiModal'),
  onboarding: () => import('../components/onboarding/OnboardingWizard'),
  missionControl: () => import('../components/MissionControl'),
  pullRequests: async () => {
    const module = await import('../features/pull-requests/PullRequestsView');
    return { default: module.PullRequestsView };
  },
  pullRequestPane: async () => {
    const module = await import('../features/pull-requests/PullRequestPane');
    return { default: module.PullRequestPane };
  },
  automations: async () => {
    const module = await import('../features/automations/AutomationsRoute');
    return { default: module.AutomationsRoute };
  },
  projects: async () => ({
    default: (await import('../features/projects/ProjectsRoute')).ProjectsRoute,
  }),
  review: async () => {
    const module = await import('../components/environment/ReviewPanel');
    return { default: module.ReviewPanel };
  },
  rightPanel: () => import('../components/RightPanel'),
  browser: async () => {
    const module = await import('../components/browser/BrowserFocusWorkspace');
    return { default: module.BrowserFocusWorkspace };
  },
  terminal: async () => {
    const module = await import('../components/terminal/TerminalWorkspace');
    return { default: module.TerminalWorkspace };
  },
  files: async () => {
    const module = await import('../components/files/FilesWorkspace');
    return { default: module.FilesWorkspace };
  },
  agents: async () => {
    const module = await import('../components/agents/AgentsWorkspace');
    return { default: module.AgentsWorkspace };
  },
  canvas: async () => {
    const module = await import('../features/canvas/CanvasWorkspace');
    return { default: module.CanvasWorkspace };
  },
  recentCanvases: async () => {
    const module = await import('../features/canvas/DesignHome');
    return { default: module.RecentCanvases };
  },
  librarySeedChip: async () => {
    const module = await import('../features/canvas/DesignHome');
    return { default: module.LibrarySeedChip };
  },
  canvasHeader: async () => {
    const module = await import('../features/canvas/CanvasHeader');
    return { default: module.CanvasHeader };
  },
  attachedChatsMenu: async () => {
    const module = await import('../features/canvas/AttachedChatsMenu');
    return { default: module.AttachedChatsMenu };
  },
  designColumnHeader: async () => {
    const module = await import('../features/canvas/DesignColumnHeader');
    return { default: module.DesignColumnHeader };
  },
  canvasColumnTabs: async () => {
    const module = await import('../features/canvas/CanvasColumnTabs');
    return { default: module.CanvasColumnTabs };
  },
  canvasTabName: async () => {
    const module = await import('../features/canvas/CanvasTabName');
    return { default: module.CanvasTabName };
  },
  canvasChatBootstrap: async () => {
    const module = await import('../features/canvas/CanvasChatBootstrap');
    return { default: module.CanvasChatBootstrap };
  },
  projectChatBar: async () => {
    const module = await import('../features/projects/ProjectChatBar');
    return { default: module.ProjectChatBar };
  },
  threads: async () => {
    const module = await import('../features/projects/ProjectAgentsPanel');
    return { default: module.ProjectAgentsPanel };
  },
  background: async () => {
    const module = await import('../features/background/BackgroundWorkspace');
    return { default: module.BackgroundWorkspace };
  },
  threadNotifier: async () => {
    const module = await import('../features/projects/ThreadAttentionNotifier');
    return { default: module.ThreadAttentionNotifier };
  },
  sideChats: async () => {
    const module = await import('../components/sidechats/SideChatsWorkspace');
    return { default: module.SideChatsWorkspace };
  },
  sideChatWindow: async () => {
    const module = await import('../components/sidechats/SideChatWindow');
    return { default: module.SideChatWindow };
  },
};

export type LazySurface = keyof typeof LAZY_SURFACE_LOADERS;

export const LazySettingsPanel = lazy(LAZY_SURFACE_LOADERS.settings);
export const LazyCommandPalette = lazy(LAZY_SURFACE_LOADERS.commandPalette);
export const LazyOnboardingWizard = lazy(LAZY_SURFACE_LOADERS.onboarding);
export const LazyMissionControl = lazy(LAZY_SURFACE_LOADERS.missionControl);
export const LazyPullRequestsView = lazy(LAZY_SURFACE_LOADERS.pullRequests);
export const LazyPullRequestPane = lazy(LAZY_SURFACE_LOADERS.pullRequestPane);
export const LazyAutomationsRoute = lazy(LAZY_SURFACE_LOADERS.automations);
export const LazyProjectsRoute = lazy(LAZY_SURFACE_LOADERS.projects);
export const LazyReviewPanel = lazy(LAZY_SURFACE_LOADERS.review);
const LazyRightPanel = lazy(LAZY_SURFACE_LOADERS.rightPanel);

// Declared once at module scope: Chromium caches a rejected dynamic-import URL
// for the document's lifetime, so a recreated lazy component would replay the
// cached rejection, and a memoized one can be discarded mid-suspension.
const LazySidebarSearch = lazy(LAZY_SURFACE_LOADERS.sidebarSearch);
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
export const LazyCanvasColumnTabs = lazy(LAZY_SURFACE_LOADERS.canvasColumnTabs);
export const LazyCanvasChatBootstrap = lazy(LAZY_SURFACE_LOADERS.canvasChatBootstrap);
export const LazyCanvasTabName = lazy(LAZY_SURFACE_LOADERS.canvasTabName);
export const LazyProjectChatBar = lazy(LAZY_SURFACE_LOADERS.projectChatBar);
export const LazyProjectAgentsPanel = lazy(LAZY_SURFACE_LOADERS.threads);
export const LazyBackgroundWorkspace = lazy(LAZY_SURFACE_LOADERS.background);
export const LazyThreadAttentionNotifier = lazy(LAZY_SURFACE_LOADERS.threadNotifier);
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

function SidebarSearchLoading({ onClose }: { onClose: () => void }) {
  useEffect(() => pushEscapeLayer(onClose), [onClose]);
  return <CommandPaletteSkeleton label="Loading search" onBackdropClick={onClose} />;
}

export function SidebarSearchLazySurface({
  onClose,
  onError,
}: {
  onClose: () => void;
  onError: () => void;
}) {
  // A failed chunk can only be retried by reloading the window; the boundary
  // contains the failure inside this surface instead of unmounting the app.
  return (
    <LazyBoundary onError={onError} loading={<SidebarSearchLoading onClose={onClose} />}>
      <LazySidebarSearch />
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
    case 'threads':
    case 'background':
    case 'side':
    case 'pull-request':
      return <UtilityPaneSkeleton />;
  }
}
