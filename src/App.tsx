import {
  lazy,
  Suspense,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  shallowEqualExcept,
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from './hooks/useStore';
import { AnimatePresence, motion, useTransform } from 'framer-motion';
import { PanelLeft, PanelRight } from '@droidex/icons';
import { hasActiveSessionWork, sameSessionExceptTelemetry } from './lib/sessions';
import { bridge } from './lib/bridge';
import {
  connect,
  listFactoryDefaults,
  listModels,
  importChatOrganization,
  openChild,
  newChildOpenRequestId,
  updateCli,
} from './lib/commands';
import { isEmbedded } from './lib/embed';
import { archiveLegacyProjectThreads } from './lib/legacyProjectThreads';
import { isRemoteClient, terminalHasChildren } from './lib/desktop';
import { hasNativeBrowser } from './lib/nativeBrowser';
import { chatOrganization } from './lib/chatMetadata';
import { shouldOpenSelectedChild } from './lib/childSessions';
import type { ChildAccess } from './hooks/storeChildSession';
import Sidebar from './components/Sidebar';
import EditorOpenMenu from './components/EditorOpenMenu';
import { ContextListIcon } from './components/ContextListIcon';

import { LazySheet, loadSheet } from './components/ui/LazySheet';
import { LazyBoundary } from './components/ui/LazyBoundary';
import { PHONE_QUERY, useViewportLayout } from './hooks/useViewportLayout';
import Toaster from './components/ui/Toaster';
import { OpenedFilesHost } from './components/files/OpenedFilesHost';
import { ArtifactViewer } from './features/library/ArtifactViewer';
import { OutsideSecrets } from './components/secrets/OutsideSecrets';
import { Button } from './components/ui/Button';
import { Tooltip } from './components/ui/Tooltip';
import { useRepoStatus } from './hooks/useRepoStatus';
import { useChatPullRequests } from './hooks/useChatPullRequests';
import { useDocumentVisible } from './hooks/useDocumentVisible';
import { useUtilityPaneWidth } from './hooks/useUtilityPaneWidth';
import { useAppKeyboardShortcuts } from './hooks/useAppKeyboardShortcuts';
import { LinkActionsProvider } from './components/linkActions';
import { useThemeSync } from './hooks/useThemeSync';
import { useOnboarding, shouldShowOnboarding, hasSetupBlocker } from './hooks/useOnboarding';
import { useHarnessCliAutoUpdate } from './hooks/useHarnessClis';
import SetupBanner from './components/onboarding/SetupBanner';
import { useMeasuredHeight } from './hooks/useMeasuredHeight';
import { WINDOW_CONTROLS_INSET_PX } from './lib/windowChrome';
import { HeaderTabs } from './features/tabs/HeaderTabs';
import { SnowToggle } from './features/new-chat/winter/SnowToggle';
import { ChatTiles } from './features/tabs/ChatTiles';
import { DesignDropTarget } from './features/tabs/DesignDropTarget';
import { activeGrid, activeProduct, mainRowLeadPx, showsTabStrip } from './features/tabs/tabStrip';
import RuntimeStatusBanner from './components/RuntimeStatusBanner';
import { checkForAppUpdateAutomatically, startAutomaticAppUpdateChecks } from './lib/appUpdate';
import { toast } from './lib/toast';
import type { WorkspaceScope } from './lib/workspaces';
import { PaneResizeHandle } from './components/utility/PaneResizeHandle';
import { ResizableSidebar } from './components/ResizableSidebar';
import { MainPanel } from './components/MainPanel';
import { toolAvailable } from './components/utility/utilityToolOptions';
import { terminalInstances, releaseTerminalInstancesExcept } from './lib/terminalInstanceRegistry';
import {
  isExpandableTool,
  utilityPanelForSession,
  terminalTabIds,
  type UtilityTab,
  type UtilityTool,
} from './lib/utilityPanel';
import { formatChord } from './lib/shortcuts';
import { useSessionWorkingDirectory } from './hooks/useSessionWorkingDirectory';
import { useRuntimeHealth } from './hooks/useRuntimeHealth';
import { useDiagnosticsContext } from './hooks/useDiagnosticsContext';
import { restoreBrowsersCommand } from './lib/commands';
import { useFinishNotifications } from './hooks/useFinishNotifications';
import { useAutomaticWorktreeCleanup } from './hooks/useAutomaticWorktreeCleanup';
import { useBoardShare, useDesignChatColumn } from './features/canvas/designChatColumn';
import { useFirstArtifactPane } from './features/canvas/useFirstArtifactPane';
import { useSharedStorage } from './hooks/useSharedStorage';
import { useWorkspaceScopes } from './hooks/useWorkspaceScopes';
import { useCanvasDocumentExpansion } from './hooks/useCanvasDocumentExpansion';
import { useWorkspaceSessionList } from './hooks/useWorkspaceSessionList';
import { useHistoryIndexingIdle } from './hooks/useHistoryIndexingIdle';
import { useBackgroundWorkTier } from './hooks/useBackgroundWorkTier';
import { useSessionHistory } from './hooks/useSessionHistory';
import { sideChatPanel } from './lib/sideChats';
import { useCloseSideChat } from './components/sidechats/useCloseSideChat';
import {
  bindLazySurfaceIntent,
  scheduleIdleLazyWarmup,
  cancelIdleLazyWarmup,
  preloadLazySurface,
} from './lib/chunkPreloader';
import { Announcements } from './features/announcements/Announcements';
import { OnboardingLazyHost } from './components/onboarding/OnboardingLazyHost';
import { PhoneNavControls, PhoneNavProvider, usePhoneNav } from './components/PhoneNavControls';
import { SettingsLazyHost } from './components/SettingsLazyHost';
import {
  MissionControlSkeleton,
  PanelSkeleton,
  PullRequestsSkeleton,
  SidebarShellSkeleton,
  UtilityPaneSkeleton,
  WorkspaceShellSkeleton,
} from './components/skeletons/WorkspaceSkeletons';
import {
  LazyAutomationsRoute,
  LazyProjectRoute,
  LazyLibraryRoute,
  LazyProfilePage,
  LazyBrowserFocusWorkspace,
  LazyCanvasChatBootstrap,
  LazyCanvasHeader,
  LazyCanvasWorkspace,
  LazyCommandPalette,
  ImportSessionLazySurface,
  LazyAgentsWorkspace,
  LazyBackgroundWorkspace,
  LazyBotChat,
  LazyFilesWorkspace,
  LazyMissionControl,
  LazyPullRequestsView,
  LazyFilePane,
  LazyLibraryDocPane,
  LazyPullRequestPane,
  LazyReviewPanel,
  RightPanelLazySurface,
  LazySideChatsWorkspace,
  LazySideChatWindow,
  SpecWikiLazySurface,
  LazyTerminalWorkspace,
  LazyBrowserHost,
  utilityToolFallback,
} from './lib/lazySurfaces';
import { noteComposerNotApplicable, noteFirstMeaningfulShellPaint } from './lib/rendererPerf';
import { useBotChatRoute } from './components/bots/useBotChatRoute';

const LazyRemoteApprovalPanel = lazy(() =>
  import('./components/RemoteApprovalPanel').then((module) => ({
    default: module.RemoteApprovalPanel,
  })),
);
const LazyBotHost = lazy(() => import('./components/bots/BotHost'));
const LazyUtilityPane = lazy(async () => ({
  default: (await import('./components/utility/UtilityPane')).UtilityPane,
}));
const LazyPhoneTopBar = lazy(() => import('./components/PhoneTopBar'));
// Phones get their sheet chunk with the first paint, so the first tap never
// waits on it; the drawer and top bar render with that paint and load with it.
// A window that narrows into the phone arrangement never grows an on-screen
// keyboard, so only startup phones preload.
if (window.matchMedia(PHONE_QUERY).matches) {
  void loadSheet();
  void import('./lib/visibleViewport').then((module) => {
    module.trackVisibleViewport();
  });
}
const LazyPhoneNavDrawer = lazy(() => import('./components/PhoneNavDrawer'));
const LazyPublicProfileKeeper = lazy(() =>
  import('./features/profile/PublicProfileKeeper').then((module) => ({
    default: module.PublicProfileKeeper,
  })),
);

// Design's chat column is a side panel a tone off the board; scoping `--bg`
// carries that tone to everything in it that paints the page background.
const DESIGN_CHAT_TONE = {
  backgroundColor: 'var(--sidebar-solid)',
  '--bg': 'var(--sidebar-solid)',
} as CSSProperties;

/** How wide an expanded pane is: the whole row, or the row beside the board's
 * chat column. */
function expandedPaneWidth(contentRowWidth: number, chatColumnWidth: number | null): number {
  if (chatColumnWidth === null) return contentRowWidth;
  return Math.max(contentRowWidth - chatColumnWidth, Math.round(contentRowWidth / 2));
}

// selectedChild can outlive its childAccess entry after failed/closed cleanup
// (withoutChildAccess deletes the parent key). Record indexing types that as
// always present; this runtime-safe lookup returns undefined instead of throwing.
function childAccessForSelection(
  childAccess: Record<string, Record<string, ChildAccess>>,
  parentAppSessionId: string,
  childSessionId: string,
): ChildAccess | undefined {
  if (!Object.hasOwn(childAccess, parentAppSessionId)) return undefined;
  return childAccess[parentAppSessionId][childSessionId];
}

function selectShellState(current: AppState) {
  const activeSession = current.activeAppSessionId
    ? current.sessions[current.activeAppSessionId]
    : null;
  return {
    activeSession,
    activeTabSplit: activeGrid(current.tabStrip) !== null,
    childAccess: current.childAccess,
    commandPaletteOpen: current.commandPaletteOpen,
    hasSessionContent: Boolean(
      activeSession && (current.transcripts[activeSession.appSessionId] ?? []).length > 0,
    ),
    mainView: current.mainView,
    activeProjectId: current.activeProjectId,
    rightPanelOpen: current.rightPanelOpen,
    selectedChild: current.selectedChild,
    settingsOpen: current.settingsOpen,
    importSessionOpen: current.importSessionOpen,
    specWikiOpen: current.specWikiAppSessionId !== null,
    sideChatPlacement: activeSession
      ? sideChatPanel(current.sideChats, activeSession.appSessionId).placement
      : 'docked',
    shortcutBindings: current.shortcutBindings,
    sidebarCollapsed: current.sidebarCollapsed,
    productMode: activeProduct(current),
    // A design draft's canvas lands only once its chat exists.
    canvasChatRequests: current.canvasChatRequests,
    connection: current.connection,
    hasCachedWorkspace:
      current.draftChat !== null ||
      Object.keys(current.sessions).length > 0 ||
      Object.keys(current.transcripts).length > 0,
    tabStripShown: showsTabStrip(current),
    utilityPanels: current.utilityPanels,
    expandedUtilityPaneAppSessionId: current.expandedUtilityPaneAppSessionId,
    workspaceCwds: current.workspaceCwds,
  };
}

const shellSkeletonExit = { opacity: 0, transition: { duration: 0.2, ease: 'easeOut' as const } };

type ShellState = ReturnType<typeof selectShellState>;

const equalShellState = shallowEqualExcept<ShellState, 'activeSession'>(
  'activeSession',
  sameSessionExceptTelemetry,
);

// Whether the phone's drawer is open lives above the app, so its opening and
// closing re-render only what shows it.
export default function App() {
  return (
    <PhoneNavProvider>
      <AppShell />
    </PhoneNavProvider>
  );
}

/**
 * The phone's navigation drawer. It reads its open state itself, so the app
 * around it does not re-render as it opens and closes.
 */
function PhoneNavigation({ workspaceScopes }: { workspaceScopes: WorkspaceScope[] }) {
  const { open, setOpen, fail } = usePhoneNav();
  const close = useCallback(() => {
    setOpen(false);
  }, [setOpen]);
  // Leaving the phone layout unmounts the drawer closed, so coming back never reopens it.
  useEffect(() => close, [close]);
  // The same element each time, so opening and closing leave the sidebar's
  // long list unrendered.
  const sidebar = useMemo(
    () => <Sidebar workspaceScopes={workspaceScopes} onNavigate={close} />,
    [workspaceScopes, close],
  );
  return (
    <LazyBoundary
      error={null}
      loading={null}
      onError={() => {
        // A failed drawer must not strand the app behind the inert panel an
        // open drawer would leave: close it and stop offering the button that
        // opens it.
        fail();
        toast.error('The navigation drawer could not be loaded. Reload the window to retry.');
      }}
    >
      <LazyPhoneNavDrawer
        open={open}
        onOpen={() => {
          setOpen(true);
        }}
        onClose={close}
      >
        {sidebar}
      </LazyPhoneNavDrawer>
    </LazyBoundary>
  );
}

function AppShell() {
  useChatPullRequests();
  // A phone arranges the same shell differently: a drawer for the sidebar, a
  // top bar for the tab strip and window controls, full-screen layers for panes.
  const { phone } = useViewportLayout();
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const state = useStoreSelector(selectShellState, equalShellState);
  const botChatOpen = useBotChatRoute();
  const closeImportSession = useCallback(() => {
    dispatch({ type: 'CLOSE_IMPORT_SESSION' });
  }, [dispatch]);
  const recoverImportSession = useCallback(() => {
    closeImportSession();
    toast.error('Session importer could not be loaded. Reload the window to retry.');
  }, [closeImportSession]);
  const recoverSpecWiki = useCallback(() => {
    dispatch({ type: 'SPEC_CLOSE_WIKI' });
    toast.error('The specification could not be loaded. Reload the window to retry.');
  }, [dispatch]);
  const recoverRightPanel = useCallback(() => {
    // On a phone the sheet's visibility is local state; clearing the desktop's
    // persisted panel preference would both leave the broken sheet open and
    // close the desktop panel the next time the window widens.
    if (phone) setPhoneContextOpen(false);
    else dispatch({ type: 'SET_RIGHT_PANEL', open: false });
    toast.error('The context panel could not be loaded. Reload the window to retry.');
  }, [dispatch, phone]);

  const embedded = isEmbedded();
  // The drawer (PhoneNavigation) and the Context sheet belong to one phone
  // session: neither reads or writes the desktop's saved sidebar and context
  // panel state, and leaving the phone layout closes both, so coming back never
  // reopens them. The tools sheet is different: it shares the session's utility
  // panel state, so tools opened on a phone stay open on the desktop.
  const [phoneContextOpen, setPhoneContextOpen] = useState(false);
  const [layoutWasPhone, setLayoutWasPhone] = useState(phone);
  if (layoutWasPhone !== phone) {
    setLayoutWasPhone(phone);
    setPhoneContextOpen(false);
  }
  const tabStripShown = state.tabStripShown && !phone;
  useEffect(() => {
    if (!embedded) return;
    if (state.mainView === 'automations') {
      dispatch({ type: 'CLOSE_AUTOMATIONS' });
    } else if (state.mainView === 'pull-requests') {
      dispatch({ type: 'CLOSE_PULL_REQUESTS' });
    } else if (state.mainView === 'project') {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: state.activeSession?.appSessionId ?? null });
    } else if (state.mainView === 'library') {
      dispatch({ type: 'CLOSE_LIBRARY' });
    } else if (state.mainView === 'profile') {
      dispatch({ type: 'CLOSE_PROFILE' });
    }
  }, [dispatch, embedded, state.mainView, state.activeSession?.appSessionId]);
  const onboard = useOnboarding();
  useDiagnosticsContext();
  useHistoryIndexingIdle();
  useBackgroundWorkTier();
  const [forceWizard, setForceWizard] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const expandedPaneAppSessionId = state.expandedUtilityPaneAppSessionId;
  const setExpandedPaneAppSessionId = useCallback(
    (appSessionId: string | null) => {
      dispatch({ type: 'SET_UTILITY_PANE_EXPANDED', appSessionId });
    },
    [dispatch],
  );
  const cliLaunchHandled = useRef(false);
  const appUpdateLaunchCheckHandled = useRef(false);
  const showWizard =
    !embedded && onboard.ready && (forceWizard || shouldShowOnboarding(onboard.onboarding));
  // A failed startup must never keep a blocking skeleton over the recovery
  // controls: the store connection stays 'idle' when the bridge cannot even
  // open, so the runtime/transport health is the failure authority.
  const runtimeHealth = useRuntimeHealth();
  const startupFailed =
    runtimeHealth.lifecycle === 'recovery-required' ||
    runtimeHealth.lifecycle === 'stopped' ||
    runtimeHealth.transport === 'disconnected';
  const showShellSkeleton =
    !embedded &&
    !showWizard &&
    !state.hasCachedWorkspace &&
    !startupFailed &&
    (state.connection === 'idle' || state.connection === 'connecting');
  // Desktop-only: toast when a model turn finishes (snippet + optional sound).
  useFinishNotifications(!embedded && !showWizard);
  useAutomaticWorktreeCleanup(!embedded && !isRemoteClient() && !showWizard);
  useFirstArtifactPane(!embedded);
  const activeSession = state.activeSession;
  const canvasAttachment = useStoreSelector((current) =>
    activeSession ? (current.canvasAttachments[activeSession.appSessionId] ?? null) : null,
  );
  const workingDirectory = useSessionWorkingDirectory(activeSession);
  const repoStatus = useRepoStatus(workingDirectory);
  const documentVisible = useDocumentVisible();
  useSharedStorage(dispatch, !embedded);
  const setCanonicalWorkspaceCwds = useCallback(
    (cwds: string[]) => {
      dispatch({ type: 'SET_WORKSPACE_CWDS', cwds });
    },
    [dispatch],
  );
  const { scopes: workspaceScopes, ready: workspaceScopesReady } = useWorkspaceScopes(
    state.workspaceCwds,
    !embedded && documentVisible,
    setCanonicalWorkspaceCwds,
  );
  useWorkspaceSessionList(workspaceScopes, !embedded && workspaceScopesReady);
  // Mission Control is active only for a session explicitly created for it,
  // not merely because the compose preview is open.
  const isMissionControlView = activeSession?.sessionPurpose === 'mission-control';
  const utilityPanel = utilityPanelForSession(state.utilityPanels, activeSession?.appSessionId);
  const activeUtilityTab =
    utilityPanel.tabs.find((tab) => tab.id === utilityPanel.activeTabId) ?? null;
  // A document opened in an ordinary chat's docked canvas pane expands it
  // (spec §4); Back to board leaves the size as it is.
  const shownDocument = useMemo(
    () => ({
      appSessionId: activeSession?.appSessionId ?? null,
      designSystemId:
        activeUtilityTab?.tool === 'canvas' ? (activeUtilityTab.designSystemId ?? null) : null,
    }),
    [activeSession?.appSessionId, activeUtilityTab?.tool, activeUtilityTab?.designSystemId],
  );
  useCanvasDocumentExpansion(shownDocument, state.productMode, setExpandedPaneAppSessionId);
  // The pull request, Automations and Project workspaces own the whole content area and
  // the top-right corner of their own toolbar, so the session-scoped panes and
  // overlays (utility pane, Context panel) and floating window buttons stay out
  // of them instead of covering their header. The pane's open state survives
  // the visit and it comes back with the chat.
  const fullContentRoute =
    !embedded &&
    (botChatOpen ||
      state.mainView === 'pull-requests' ||
      state.mainView === 'automations' ||
      state.mainView === 'project' ||
      state.mainView === 'library' ||
      state.mainView === 'profile');
  const showUtilityPane =
    !embedded && !!activeSession && utilityPanel.open && !showWizard && !fullContentRoute;
  // An expanded browser or agent covers the full content row; the utility pane
  // already stays out of the full-content routes, so the expansion follows it.
  const paneExpanded =
    !phone &&
    !!activeSession &&
    showUtilityPane &&
    isExpandableTool(activeUtilityTab?.tool) &&
    expandedPaneAppSessionId === activeSession.appSessionId;
  // The expanded board is the canvas workspace, not a full-content takeover:
  // the chat column stays beside it at its docked width so the transcript and
  // composer never move (spec §4). Every other expandable tool still covers
  // the row and leaves the chat behind it inert.
  // Design has no docked pane: an open canvas tab is the board beside the chat
  // column, filling the rest of the row.
  const designCanvasTab =
    !phone &&
    state.productMode === 'design' &&
    showUtilityPane &&
    activeUtilityTab?.tool === 'canvas'
      ? activeUtilityTab
      : null;
  const canvasExpanded =
    designCanvasTab !== null || (paneExpanded && activeUtilityTab?.tool === 'canvas');
  const chatObscured = paneExpanded && !canvasExpanded;
  // Only a request whose create has replied has a canvas pane to open.
  const canvasRequests = Object.entries(state.canvasChatRequests).filter(
    (entry): entry is [string, { appSessionId: string }] => entry[1].appSessionId !== null,
  );
  // An expanded browser keeps the chat's one composer: the chat column becomes
  // an overlay layer so the same composer moves under the page instead of a
  // second one mounting there (which lost the draft on every switch). Mission
  // Control owns its own composer and keeps the browser's for now.
  const browserExpanded =
    paneExpanded && activeUtilityTab?.tool === 'browser' && !isMissionControlView;
  const focused = isMissionControlView;
  // A normal/spec session only has something worth showing once a message has
  // been sent (the first transcript is seeded from the opening prompt).
  const hasSessionContent = state.hasSessionContent;
  // The context toggle is meaningful in Mission Control (always) and in a normal
  // chat only after it has content; otherwise there is nothing to open.
  const canToggleContext = isMissionControlView || hasSessionContent;
  // The context panel floats *over* the chat as an overlay (it does not shrink
  // the main scroll area), so the page scrollbar stays pinned to the window's
  // right edge instead of sliding inward and looking like a divider.
  // A design's chat opens its board instead, so the panel never shows there
  // in the moment before the board arrives.
  const rightPanelVisible =
    !focused &&
    !fullContentRoute &&
    !showUtilityPane &&
    state.productMode === 'chat' &&
    (phone ? phoneContextOpen : state.rightPanelOpen) &&
    hasSessionContent;
  const closeRequestRef = useRef(0);
  const [closeConfirmation, setCloseConfirmation] = useState<{
    tabId: string;
    request: number;
  } | null>(null);
  // The side tab leaving the pane must not hand its expansion to the next tab.
  const sideChatClose = useCloseSideChat(() => {
    setExpandedPaneAppSessionId(null);
  });
  // A late busy-check must not restore a dialog in a hidden or replaced pane.
  const visibleUtilityPanelRef = useRef(showUtilityPane ? utilityPanel : null);
  visibleUtilityPanelRef.current = showUtilityPane ? utilityPanel : null;
  const confirmingTab =
    utilityPanel.tabs.find((tab) => tab.id === closeConfirmation?.tabId) ?? null;
  const contentRowRef = useRef<HTMLDivElement>(null);
  const {
    width: utilityPaneWidth,
    minWidth: utilityPaneMin,
    maxWidth: utilityPaneMax,
    contentRowWidth,
    setWidth: setUtilityPaneWidth,
    persistWidth: persistUtilityPaneWidth,
  } = useUtilityPaneWidth(contentRowRef);
  const chatBesideBoard = useDesignChatColumn(contentRowWidth);
  // Design's board takes the row beside its chat column, and the column keeps
  // the rest; the board's share eases that in as it opens.
  const boardShare = useBoardShare(designCanvasTab !== null);
  const boardWidth = useTransform(
    boardShare,
    (share) => `calc((100% - ${String(chatBesideBoard.width)}px) * ${String(share)})`,
  );
  let chatColumnStyle: CSSProperties | undefined;
  if (designCanvasTab) chatColumnStyle = DESIGN_CHAT_TONE;
  else if (canvasExpanded) chatColumnStyle = { flex: `0 0 ${String(chatBesideBoard.width)}px` };
  // The toggle moves between the tab row and the chat header, so its preload
  // listeners follow the button itself.
  const bindUtilityToggleIntent = useCallback((toggle: HTMLButtonElement) => {
    const cleanups = [
      bindLazySurfaceIntent('browser', toggle),
      bindLazySurfaceIntent('files', toggle),
      bindLazySurfaceIntent('terminal', toggle),
      bindLazySurfaceIntent('review', toggle),
    ];
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, []);
  // Stable so the Canvas pane's attachment read does not re-run every render.
  const setCanvasAttachment = useCallback(
    (appSessionId: string, canvasId: string | null) => {
      dispatch({ type: 'SET_CANVAS_ATTACHMENT', appSessionId, canvasId });
    },
    [dispatch],
  );
  const renderCanvasWorkspace = (appSessionId: string, tab: UtilityTab, expanded: boolean) => (
    <LazyCanvasWorkspace
      appSessionId={appSessionId}
      canvasId={canvasAttachment}
      namedCanvasId={tab.canvasId ?? undefined}
      frameId={tab.frameId ?? undefined}
      designSystemId={tab.designSystemId ?? undefined}
      designSystemVersion={tab.designSystemVersion ?? undefined}
      isExpanded={expanded}
      onToggleExpanded={() => {
        setExpandedPaneAppSessionId(expanded ? null : appSessionId);
      }}
      onAttachmentChange={setCanvasAttachment}
    />
  );
  const shellPaintMarked = useRef(false);
  const composerStartupResolved = useRef(false);

  // The busy-shell confirmation popover is only meaningful for the tab that
  // raised it, in the active session's still-open panel. Switching sessions
  // (utilityPanel now points at a different panel), closing the panel
  // (UtilityPane unmounts), or activating a different tab must not leave a
  // stale id armed for a tab no longer on screen. Arming a prompt brings its
  // TerminalWorkspace on screen, so this only clears when the active tab
  // changes to something other than the one currently confirming.
  useEffect(() => {
    setCloseConfirmation((current) =>
      utilityPanel.open && current?.tabId === utilityPanel.activeTabId ? current : null,
    );
  }, [activeSession?.appSessionId, utilityPanel.open, utilityPanel.activeTabId]);

  useEffect(() => {
    const panel = visibleUtilityPanelRef.current;
    if (!closeConfirmation || !panel || closeConfirmation.tabId === panel.activeTabId) return;
    // Only the active tab's TerminalWorkspace can render its confirmation.
    setExpandedPaneAppSessionId(null);
    dispatch({ type: 'ACTIVATE_UTILITY_TAB', tabId: closeConfirmation.tabId });
  }, [closeConfirmation, dispatch, setExpandedPaneAppSessionId]);

  // A chat that is deleted or archived drops its utility panel from the store
  // (see the useStore reducer — a closing session keeps its panel, because the
  // sidecar retires idle runtimes while the chat and its PTYs stay live), which removes
  // any terminal tabs it held. Release the matching xterm/pty instances so
  // they don't keep running in the background with nothing to reopen them.
  const hasActiveWork = useStoreSelector(hasActiveSessionWork);
  const liveTerminalTabIds = useMemo(
    () => terminalTabIds(state.utilityPanels),
    [state.utilityPanels],
  );
  useEffect(() => {
    void releaseTerminalInstancesExcept(
      new Set(liveTerminalTabIds.split('\n').filter(Boolean)),
    ).catch((error: unknown) => {
      console.warn('Terminal cleanup failed', error);
      toast.error('Could not close a terminal.');
    });
  }, [liveTerminalTabIds]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!shellPaintMarked.current) {
        shellPaintMarked.current = true;
        noteFirstMeaningfulShellPaint();
      }
      if (!hasActiveWork) {
        scheduleIdleLazyWarmup(() => hasActiveSessionWork(store.getState()));
        if (!embedded && state.connection === 'connected') preloadLazySurface('library');
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelIdleLazyWarmup();
    };
  }, [embedded, hasActiveWork, state.connection, store]);

  useEffect(() => {
    if (composerStartupResolved.current) return;
    if (!isMissionControlView && !fullContentRoute) return;
    composerStartupResolved.current = true;
    noteComposerNotApplicable();
  }, [isMissionControlView, fullContentRoute]);

  useEffect(() => {
    if (rightPanelVisible) preloadLazySurface('rightPanel');
  }, [rightPanelVisible]);

  const closePhoneContext = useCallback(() => {
    setPhoneContextOpen(false);
  }, []);

  const toggleRightPanel = useCallback(() => {
    const open = !state.rightPanelOpen;
    if (open) preloadLazySurface('rightPanel');
    dispatch({ type: 'SET_RIGHT_PANEL', open });
  }, [dispatch, state.rightPanelOpen]);

  const closeUtilityPane = useCallback(() => {
    setExpandedPaneAppSessionId(null);
    dispatch({ type: 'SET_UTILITY_PANEL_OPEN', open: false });
  }, [dispatch, setExpandedPaneAppSessionId]);

  const toggleUtilityPane = useCallback(() => {
    // Closing the pane also ends a full-width browser expansion, so reopening
    // it later brings the pane back at its normal width beside the chat.
    if (utilityPanel.open) setExpandedPaneAppSessionId(null);
    dispatch({ type: 'SET_UTILITY_PANEL_OPEN', open: !utilityPanel.open });
  }, [dispatch, setExpandedPaneAppSessionId, utilityPanel.open]);

  const openUtilityTool = useCallback(
    (tool: UtilityTool) => {
      // Shortcuts and the palette ask too; a phone has no terminal or Canvas.
      if (!toolAvailable(tool, { phone, remote: isRemoteClient() })) return;
      // A side chat lives in one place at a time, so opening its tab docks it.
      const sourceAppSessionId = activeSession?.appSessionId;
      if (tool === 'side' && sourceAppSessionId) {
        dispatch({
          type: 'PLACE_SIDE_CHATS',
          sourceAppSessionId,
          placement: 'docked',
        });
        return;
      }
      if (tool === 'document' && sourceAppSessionId) {
        void import('./features/library/openNewDoc').then(({ openNewDoc }) =>
          openNewDoc(dispatch, sourceAppSessionId, workingDirectory),
        );
        return;
      }
      dispatch({
        type: 'OPEN_UTILITY_TOOL',
        tool,
        tabId: tool === 'terminal' ? crypto.randomUUID() : undefined,
        cwd: tool === 'terminal' ? workingDirectory : undefined,
      });
    },
    [dispatch, workingDirectory, activeSession?.appSessionId, phone],
  );

  const closeTerminalTab = useCallback(
    (tab: UtilityTab) => {
      setCloseConfirmation((current) => (current?.tabId === tab.id ? null : current));
      dispatch({
        type: 'CLOSE_UTILITY_TAB',
        tabId: tab.id,
        appSessionId: activeSession?.appSessionId ?? '',
      });
    },
    [dispatch, activeSession?.appSessionId],
  );

  useThemeSync(embedded);

  useEffect(() => {
    const root = document.documentElement;
    if (documentVisible) root.removeAttribute('data-window-hidden');
    else root.setAttribute('data-window-hidden', 'true');
    return () => {
      root.removeAttribute('data-window-hidden');
    };
  }, [documentVisible]);

  useEffect(() => {
    if (embedded) return;
    // A sidecar that just started has none of the browsers the app kept, so
    // every pane action would fail until the agent opened a page again. Each
    // new connection hands them over before any queued pane command.
    bridge.sendFirstOnOpen(() => restoreBrowsersCommand(store.getState().browsers));
    // These reads initialize the shell, and a replacement sidecar has none of
    // their answers. Sessions use the same onReconnected owner pattern.
    const refreshStartupData = () => {
      listFactoryDefaults();
      // The session panel and composer badge name the model from this catalog;
      // without it a custom model shows as its raw id until the selector opens.
      listModels({ passive: true });
    };
    const stopReconnectRefresh = bridge.onReconnected(() => {
      connect();
      refreshStartupData();
    });
    void (async () => {
      await bridge.start();
      connect();
      refreshStartupData();
    })();
    return stopReconnectRefresh;
  }, [embedded, store]);

  // App update discovery must never wait on CLI/env probing: that work can be
  // slow or unavailable, while the verified appcast is independent.
  useEffect(() => {
    if (embedded) return;
    if (!onboard.ready || !onboard.onboarding?.completed) return;
    if (onboard.onboarding.appAutoUpdate === false) return;
    return startAutomaticAppUpdateChecks(() => {
      const resumeDeferred = !appUpdateLaunchCheckHandled.current;
      appUpdateLaunchCheckHandled.current = true;
      void checkForAppUpdateAutomatically(resumeDeferred);
    });
  }, [embedded, onboard.ready, onboard.onboarding?.completed, onboard.onboarding?.appAutoUpdate]);

  // Optional CLI maintenance still waits for environment detection, but it no
  // longer gates app update discovery or the sidebar update button.
  useEffect(() => {
    if (embedded || cliLaunchHandled.current) return;
    if (!onboard.ready || !onboard.onboarding?.completed) return;
    // Defer until env detection lands so the CLI auto-update isn't skipped by a
    // race where this runs before `env` arrives.
    const wantsCliAutoUpdate = onboard.onboarding.cliAutoUpdate !== false;
    if (wantsCliAutoUpdate && !onboard.env) return;
    cliLaunchHandled.current = true;
    if (wantsCliAutoUpdate && onboard.env?.cli.present) {
      updateCli(onboard.onboarding.installChannel);
    }
  }, [embedded, onboard.ready, onboard.onboarding, onboard.env]);

  useHarnessCliAutoUpdate(
    !embedded &&
      onboard.ready &&
      onboard.onboarding?.completed === true &&
      onboard.onboarding.harnessCliAutoUpdate !== false,
  );

  // Surface the result of a background CLI update.
  useEffect(() => {
    if (onboard.lastResult?.phase !== 'update') return;
    if (onboard.lastResult.ok) toast.success('Droid CLI is up to date.');
  }, [onboard.lastResult]);

  // "Run setup again" from Settings re-opens the tour.
  useEffect(() => {
    const onOpen = () => {
      setBannerDismissed(false);
      setForceWizard(true);
    };
    window.addEventListener('droid:open-onboarding', onOpen);
    return () => {
      window.removeEventListener('droid:open-onboarding', onOpen);
    };
  }, []);

  useEffect(() => {
    if (embedded) return;
    const unsub = bridge.subscribe((event) => {
      // Here rather than in the Sidebar, which unmounts when collapsed. The
      // sidecar takes in one window's older saved organization, once, and
      // its broadcast means the bridge is open for the beta's archive too.
      if (event.type !== 'chats.organization') return;
      archiveLegacyProjectThreads();
      if (!event.imported) importChatOrganization(chatOrganization(store.getState().chatMetadata));
    });
    return () => {
      unsub();
    };
  }, [embedded, store]);

  useSessionHistory(embedded ? null : (activeSession?.appSessionId ?? null));

  useEffect(() => {
    if (embedded || !activeSession) return;
    const selection = state.selectedChild;
    if (!selection) return;
    if (selection.parentAppSessionId !== activeSession.appSessionId) return;
    const access = childAccessForSelection(
      state.childAccess,
      selection.parentAppSessionId,
      selection.childSessionId,
    );
    if (!shouldOpenSelectedChild(access)) return;
    const requestId = newChildOpenRequestId();
    dispatch({ type: 'SELECT_CHILD', selection, requestId });
    openChild(selection.parentAppSessionId, selection.childSessionId, requestId);
  }, [activeSession, embedded, state.selectedChild, state.childAccess, dispatch]);

  useAppKeyboardShortcuts({
    enabled: !showWizard,
    embedded,
    phone,
    shortcutBindings: state.shortcutBindings,
    openUtilityTool,
    toggleUtilityPane,
  });

  const setupBlocker =
    !showWizard &&
    !embedded &&
    onboard.ready &&
    onboard.onboarding?.completed === true &&
    hasSetupBlocker(onboard.env);
  const showBanner = !bannerDismissed && setupBlocker;
  // Banners stack above the title row; the floating window controls sit just
  // below whatever is showing.
  const bannerStackRef = useRef<HTMLDivElement>(null);
  const bannerStackHeight = useMeasuredHeight(bannerStackRef);

  // One pane for both layouts: a column beside the chat, or a phone's tools sheet.
  const utilityPane = showUtilityPane ? (
    <LazyBoundary
      loading={<UtilityPaneSkeleton />}
      onError={() => {
        closeUtilityPane();
        toast.error('The utility pane could not be loaded. Reload the window to retry.');
      }}
    >
      <LazyUtilityPane
        panel={utilityPanel}
        expanded={paneExpanded}
        {...(paneExpanded && activeUtilityTab?.tool === 'canvas'
          ? {
              header: (
                <Suspense fallback={<div className="min-w-0 flex-1" />}>
                  <LazyCanvasHeader
                    appSessionId={activeSession.appSessionId}
                    canvasId={activeUtilityTab.canvasId ?? canvasAttachment}
                    onDock={() => {
                      setExpandedPaneAppSessionId(null);
                    }}
                  />
                </Suspense>
              ),
            }
          : {})}
        width={utilityPaneWidth}
        minWidth={utilityPaneMin}
        maxWidth={utilityPaneMax}
        onResize={setUtilityPaneWidth}
        onResizeEnd={persistUtilityPaneWidth}
        onOpenTool={openUtilityTool}
        onActivateTab={(tabId) => {
          const nextTab = utilityPanel.tabs.find((tab) => tab.id === tabId);
          if (!isExpandableTool(nextTab?.tool)) setExpandedPaneAppSessionId(null);
          dispatch({ type: 'ACTIVATE_UTILITY_TAB', tabId });
        }}
        onCloseTab={(tab) => {
          const request = ++closeRequestRef.current;
          if (tab.tool === 'terminal') {
            const status = terminalInstances.get(tab.id)?.getState().status;
            if (!tab.terminalId || status !== 'running') {
              closeTerminalTab(tab);
              return;
            }
            const armCloseConfirm = () => {
              // The check may resolve after the user switched
              // sessions or closed the pane; only arm the
              // confirmation if this tab is still on screen.
              const panel = visibleUtilityPanelRef.current;
              if (!panel?.tabs.some((current) => current.id === tab.id)) {
                return;
              }
              setCloseConfirmation((current) =>
                current && current.request > request ? current : { tabId: tab.id, request },
              );
            };
            void terminalHasChildren(tab.terminalId)
              .then((busy) => {
                if (!busy) {
                  closeTerminalTab(tab);
                  return;
                }
                armCloseConfirm();
              })
              .catch(() => {
                // Unverifiable shell state: fall back to asking
                // rather than silently doing nothing.
                armCloseConfirm();
              });
            return;
          }
          // The tab's Close is the side chat's own Close; hiding
          // the tab alone would bring the same chat back on the
          // next `/btw`. Minimize is the way to put it away.
          if (tab.tool === 'side') {
            sideChatClose.requestClose(activeSession.appSessionId);
            return;
          }
          if (isExpandableTool(tab.tool)) setExpandedPaneAppSessionId(null);
          dispatch({ type: 'CLOSE_UTILITY_TAB', tabId: tab.id });
          const { artifactId } = tab;
          if (tab.tool === 'document' && artifactId)
            void import('./features/library/removeUnusedArtifact').then(
              ({ removeUnusedArtifact }) => removeUnusedArtifact(artifactId, store.getState),
            );
        }}
        onClosePane={closeUtilityPane}
        renderTab={(tab) => {
          if (tab.tool === 'side') {
            return (
              <Suspense fallback={utilityToolFallback('side')}>
                <LazySideChatsWorkspace
                  sourceAppSessionId={activeSession.appSessionId}
                  expanded={paneExpanded}
                  onToggleExpanded={() => {
                    setExpandedPaneAppSessionId(paneExpanded ? null : activeSession.appSessionId);
                  }}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'agents') {
            return (
              <Suspense fallback={utilityToolFallback('agents')}>
                <LazyAgentsWorkspace
                  tab={tab}
                  expanded={paneExpanded}
                  onToggleExpanded={() => {
                    setExpandedPaneAppSessionId(paneExpanded ? null : activeSession.appSessionId);
                  }}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'background') {
            return (
              <Suspense fallback={utilityToolFallback('background')}>
                <LazyBackgroundWorkspace appSessionId={activeSession.appSessionId} />
              </Suspense>
            );
          }
          if (tab.tool === 'canvas') {
            return (
              <Suspense fallback={utilityToolFallback('canvas')}>
                {renderCanvasWorkspace(activeSession.appSessionId, tab, paneExpanded)}
              </Suspense>
            );
          }
          if (tab.tool === 'review') {
            return (
              <Suspense fallback={utilityToolFallback('review')}>
                <LazyReviewPanel cwd={workingDirectory} />
              </Suspense>
            );
          }
          if (tab.tool === 'browser') {
            return (
              <Suspense fallback={utilityToolFallback('browser')}>
                <LazyBrowserFocusWorkspace
                  expanded={paneExpanded}
                  ownComposer={paneExpanded && isMissionControlView}
                  onToggleExpanded={() => {
                    setExpandedPaneAppSessionId(paneExpanded ? null : activeSession.appSessionId);
                  }}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'pull-request') {
            if (!tab.cwd || tab.prNumber === undefined) return null;
            return (
              <Suspense fallback={utilityToolFallback('pull-request')}>
                <LazyPullRequestPane
                  appSessionId={activeSession.appSessionId}
                  cwd={tab.cwd}
                  number={tab.prNumber}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'document') {
            if (!tab.artifactId) return null;
            return (
              <Suspense fallback={utilityToolFallback('document')}>
                <LazyLibraryDocPane
                  artifactId={tab.artifactId}
                  appSessionId={activeSession.appSessionId}
                  title={tab.label}
                  expanded={paneExpanded}
                  onToggleExpanded={() => {
                    setExpandedPaneAppSessionId(paneExpanded ? null : activeSession.appSessionId);
                  }}
                  onRename={(label) => {
                    dispatch({
                      type: 'UPDATE_UTILITY_TAB',
                      tabId: tab.id,
                      appSessionId: activeSession.appSessionId,
                      label,
                    });
                  }}
                  onClose={() => {
                    setExpandedPaneAppSessionId(null);
                    dispatch({
                      type: 'CLOSE_UTILITY_TAB',
                      tabId: tab.id,
                      appSessionId: activeSession.appSessionId,
                    });
                  }}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'file') {
            if (!tab.opened) return null;
            return (
              <Suspense fallback={utilityToolFallback('file')}>
                <LazyFilePane
                  opened={tab.opened}
                  expanded={paneExpanded}
                  onToggleExpanded={() => {
                    setExpandedPaneAppSessionId(paneExpanded ? null : activeSession.appSessionId);
                  }}
                  onRename={(label) => {
                    dispatch({
                      type: 'UPDATE_UTILITY_TAB',
                      tabId: tab.id,
                      appSessionId: activeSession.appSessionId,
                      label,
                    });
                  }}
                />
              </Suspense>
            );
          }
          if (tab.tool === 'terminal') {
            return (
              <Suspense fallback={utilityToolFallback('terminal')}>
                <LazyTerminalWorkspace
                  tabId={tab.id}
                  terminalId={tab.terminalId}
                  appSessionId={activeSession.appSessionId}
                  cwd={tab.cwd ?? workingDirectory}
                  confirmClose={tab.id === confirmingTab?.id}
                  onKeepOpen={() => {
                    setCloseConfirmation(null);
                  }}
                  onStopAndClose={() => {
                    closeTerminalTab(tab);
                  }}
                  onCreated={(terminalId, label) => {
                    dispatch({
                      type: 'UPDATE_UTILITY_TAB',
                      tabId: tab.id,
                      appSessionId: activeSession.appSessionId,
                      terminalId,
                      // It stays there when the chat's folder changes.
                      cwd: tab.cwd ?? workingDirectory,
                      label,
                    });
                  }}
                />
              </Suspense>
            );
          }
          return (
            <Suspense fallback={utilityToolFallback('files')}>
              <LazyFilesWorkspace
                root={workingDirectory}
                selectedPath={tab.filePath}
                onSelectPath={(filePath) => {
                  dispatch({
                    type: 'UPDATE_UTILITY_TAB',
                    tabId: tab.id,
                    appSessionId: activeSession.appSessionId,
                    filePath,
                  });
                }}
              />
            </Suspense>
          );
        }}
      />
    </LazyBoundary>
  ) : null;

  const sessionControls = fullContentRoute ? null : (
    <>
      <SnowToggle />
      {!showUtilityPane && (
        <>
          {workingDirectory && !isRemoteClient() && (
            <EditorOpenMenu cwd={workingDirectory} hasRepo={!!repoStatus} variant="toolbar" />
          )}
          {canToggleContext && (
            <Tooltip label="Toggle context" placement="bottom">
              <Button
                variant="ghost"
                size="md"
                icon={ContextListIcon}
                onPointerEnter={() => {
                  preloadLazySurface('rightPanel');
                }}
                onPointerDown={() => {
                  preloadLazySurface('rightPanel');
                }}
                onFocus={() => {
                  preloadLazySurface('rightPanel');
                }}
                onClick={toggleRightPanel}
                aria-label="Toggle context panel"
                aria-pressed={state.rightPanelOpen}
              />
            </Tooltip>
          )}
          {!!activeSession && (
            <Tooltip
              label={`Toggle utility pane (${formatChord(state.shortcutBindings.toggleUtilityPane)})`}
              placement="bottom"
            >
              <Button
                ref={bindUtilityToggleIntent}
                variant="ghost"
                size="md"
                icon={PanelRight}
                onClick={toggleUtilityPane}
                aria-label="Toggle utility pane"
              />
            </Tooltip>
          )}
        </>
      )}
    </>
  );

  return (
    <LinkActionsProvider>
      <div
        id="app-root"
        inert={showWizard}
        className="h-full w-full flex flex-col bg-bg text-primary overflow-hidden relative phone:pl-safe phone:pr-safe"
      >
        <div ref={bannerStackRef} className="shrink-0">
          {showBanner && (
            <SetupBanner
              kind="blocker"
              message="Finish setting up Droid to start running agents."
              actionLabel="Finish setup"
              onAction={() => {
                setForceWizard(true);
              }}
              onDismiss={() => {
                setBannerDismissed(true);
              }}
            />
          )}
          <RuntimeStatusBanner />
        </div>
        <div className="flex-1 flex min-h-0 relative">
          {!phone && (
            <ResizableSidebar>
              <div className="relative h-full">
                {/* Unseen under the skeleton, whose fill is see-through when the
                  sidebar is translucent, but still there to click: the account
                  menu opens before the app has connected. */}
                <div className={showShellSkeleton ? 'h-full opacity-0' : 'h-full'}>
                  <Sidebar workspaceScopes={workspaceScopes} />
                </div>
                <AnimatePresence initial={false}>
                  {showShellSkeleton && (
                    <motion.div
                      key="sidebar-shell-skeleton"
                      className="pointer-events-none absolute inset-0 z-10"
                      initial={false}
                      animate={{ opacity: 1 }}
                      exit={shellSkeletonExit}
                    >
                      <SidebarShellSkeleton />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </ResizableSidebar>
          )}

          {/* Every view under `main` owns a drag row as its top row, so a view
            never shifts when the sidebar collapses. Collapsing only moves the
            window controls and the floating sidebar toggle into that row; the
            chat header reads the collapsed state and leaves them room. With a
            second tab open, the tab strip is that row instead, level with the
            side panel's own tabs. */}
          <MainPanel besideSidebar={!phone && !state.sidebarCollapsed}>
            {/* The Bot's chat draws its own top row and takes these controls into it. */}
            {phone && !botChatOpen ? (
              <LazyBoundary
                error={
                  <header className="flex shrink-0 items-center pt-safe">
                    <div className="window-strip" />
                  </header>
                }
                loading={
                  <header className="flex shrink-0 items-center pt-safe">
                    <div className="window-strip" />
                  </header>
                }
                onError={() => {
                  toast.error('The top bar could not be loaded. Reload the window to retry.');
                }}
              >
                <LazyPhoneTopBar
                  {...(canToggleContext &&
                  !focused &&
                  !fullContentRoute &&
                  state.productMode === 'chat'
                    ? {
                        onOpenContext: () => {
                          preloadLazySurface('rightPanel');
                          setPhoneContextOpen(true);
                        },
                      }
                    : {})}
                  {...(activeSession && !fullContentRoute && !showWizard
                    ? {
                        onOpenUtility: () => {
                          dispatch({ type: 'SET_UTILITY_PANEL_OPEN', open: true });
                        },
                      }
                    : {})}
                />
              </LazyBoundary>
            ) : null}
            <div
              ref={contentRowRef}
              className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              {/* An expanded browser floats the section over the row; its column
                stays, so the pane keeps its place. */}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden" style={chatColumnStyle}>
                {tabStripShown && (
                  <div inert={chatObscured}>
                    <HeaderTabs leadPx={mainRowLeadPx(state) ?? 16} controls={sessionControls} />
                  </div>
                )}
                <section
                  aria-hidden={chatObscured && !browserExpanded}
                  // Behind an expanded side chat or agent the column is hidden, and
                  // a few composer controls turn pointer events back on; inert
                  // keeps the whole column out of reach.
                  inert={chatObscured && !browserExpanded}
                  data-pause-animations={(chatObscured && !browserExpanded) || undefined}
                  className={`flex min-w-0 flex-col overflow-hidden ${
                    browserExpanded
                      ? 'pointer-events-none absolute inset-0 z-20'
                      : `relative min-h-0 flex-1 ${chatObscured ? 'pointer-events-none' : ''}`
                  }`}
                >
                  {!embedded && botChatOpen ? (
                    <Suspense fallback={null}>
                      <LazyBotChat phoneNav={phone ? <PhoneNavControls /> : null} />
                    </Suspense>
                  ) : !embedded && state.mainView === 'pull-requests' ? (
                    <Suspense fallback={<PullRequestsSkeleton />}>
                      <LazyPullRequestsView />
                    </Suspense>
                  ) : !embedded && state.mainView === 'automations' ? (
                    <Suspense fallback={<PanelSkeleton title="automations" />}>
                      <LazyAutomationsRoute
                        workspaceScopes={workspaceScopes}
                        workspaceScopesReady={workspaceScopesReady}
                      />
                    </Suspense>
                  ) : !embedded && state.mainView === 'project' && state.activeProjectId ? (
                    <Suspense fallback={<PanelSkeleton title="project" />}>
                      <LazyProjectRoute
                        key={state.activeProjectId}
                        projectId={state.activeProjectId}
                      />
                    </Suspense>
                  ) : !embedded && state.mainView === 'library' ? (
                    <Suspense fallback={<PanelSkeleton title="library" />}>
                      <LazyLibraryRoute workspaceScopes={workspaceScopes} />
                    </Suspense>
                  ) : !embedded && state.mainView === 'profile' ? (
                    <Suspense fallback={null}>
                      <LazyProfilePage />
                    </Suspense>
                  ) : isMissionControlView ? (
                    <motion.div
                      key="mission-control"
                      className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden"
                      // A phone skips the wipe: clip-path repaints the whole column each frame.
                      initial={phone ? false : { clipPath: 'inset(0 100% 0 0)', opacity: 0.4 }}
                      animate={{ clipPath: 'inset(0 0% 0 0)', opacity: 1 }}
                      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <Suspense fallback={<MissionControlSkeleton />}>
                        <LazyMissionControl />
                      </Suspense>
                    </motion.div>
                  ) : (
                    <>
                      <ChatTiles
                        rightInset={rightPanelVisible && !phone}
                        isObscured={chatObscured}
                        besidePane={showUtilityPane && !phone}
                        underBrowser={browserExpanded}
                        composerHost={contentRowRef}
                      />
                      {activeSession && state.sideChatPlacement === 'floating' ? (
                        <div
                          aria-hidden={browserExpanded || undefined}
                          data-pause-animations={browserExpanded || undefined}
                          className={browserExpanded ? 'invisible' : 'contents'}
                        >
                          <Suspense fallback={null}>
                            <LazySideChatWindow sourceAppSessionId={activeSession.appSessionId} />
                          </Suspense>
                        </div>
                      ) : null}
                    </>
                  )}
                  {canvasExpanded && (
                    <PaneResizeHandle
                      label="Resize chat"
                      edge="right"
                      width={chatBesideBoard.width}
                      min={chatBesideBoard.min}
                      max={chatBesideBoard.max}
                      onResize={chatBesideBoard.resize}
                      onResizeEnd={chatBesideBoard.commit}
                    />
                  )}
                  <AnimatePresence initial={false}>
                    {showShellSkeleton && (
                      <motion.div
                        key="workspace-shell-skeleton"
                        className="pointer-events-none absolute inset-0 z-30 bg-bg"
                        initial={false}
                        animate={{ opacity: 1 }}
                        exit={shellSkeletonExit}
                      >
                        <WorkspaceShellSkeleton />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </section>
              </div>
              {sideChatClose.dialog}

              {/* Keyed once, so switching chats swaps the board in place instead
                of replaying its entrance. It slides in from the row's edge at
                its full width, so it never reflows on the way, and it leaves at
                once: a fading board would squeeze whatever takes its place. */}
              <AnimatePresence initial={false}>
                {designCanvasTab && activeSession && (
                  <motion.div
                    key="design-canvas"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, transition: { duration: 0 } }}
                    transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                    style={{ width: boardWidth }}
                    className="flex h-full shrink-0 justify-end overflow-hidden"
                  >
                    <div
                      className="relative h-full shrink-0"
                      style={{
                        width: Math.max(0, contentRowWidth - chatBesideBoard.width),
                        minWidth: '100%',
                      }}
                    >
                      {/* Blank until the board is ready, which then fades in. */}
                      <Suspense fallback={null}>
                        {renderCanvasWorkspace(activeSession.appSessionId, designCanvasTab, true)}
                      </Suspense>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <AnimatePresence initial={false}>
                {!phone && utilityPane && !designCanvasTab && (
                  <motion.div
                    key="utility-pane"
                    initial={{ width: 0, opacity: 0 }}
                    animate={{
                      width:
                        paneExpanded && contentRowWidth > 0
                          ? expandedPaneWidth(
                              contentRowWidth,
                              canvasExpanded ? chatBesideBoard.width : null,
                            )
                          : utilityPaneWidth,
                      opacity: 1,
                    }}
                    exit={{ width: 0, opacity: 0 }}
                    transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
                    className="h-full min-w-0 shrink-0 overflow-hidden"
                  >
                    {utilityPane}
                  </motion.div>
                )}
              </AnimatePresence>
              {state.productMode === 'design' && !embedded && !phone && <DesignDropTarget />}
            </div>
          </MainPanel>

          {/* Floating overlay — does not take flex space, so `main` keeps full
            width and its scrollbar stays at the window's right edge. */}
          <AnimatePresence initial={false}>
            {rightPanelVisible && !phone && (
              <motion.div
                key="right-panel"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 12 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="pointer-events-none absolute inset-y-0 right-0 z-30 w-context-panel"
              >
                <RightPanelLazySurface onError={recoverRightPanel} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Floating window controls — rendered LAST so their `no-drag` regions are
          accumulated after the full-width header drag regions (sidebar/chat/
          session headers). Earlier in the DOM, those overlapping drag regions
          would re-assert `drag` over these buttons and swallow their clicks
          (Electron #27149). They stay absolutely positioned, so paint order and
          layout are unchanged. */}
        {!phone && (
          <div
            data-electron-drag-region
            className="window-strip absolute z-40 flex items-center"
            style={{ top: bannerStackHeight, left: WINDOW_CONTROLS_INSET_PX }}
          >
            <Tooltip
              label={`Toggle sidebar (${formatChord(state.shortcutBindings.toggleSidebar)})`}
              placement="bottom"
            >
              <Button
                variant="ghost"
                size="md"
                icon={PanelLeft}
                onClick={() => {
                  dispatch({ type: 'TOGGLE_SIDEBAR' });
                }}
                aria-label="Toggle sidebar"
              />
            </Tooltip>
          </div>
        )}

        {/* Without tabs, the session's controls float at the end of the view's own top row. */}
        {!phone && !tabStripShown && !showUtilityPane && !fullContentRoute && (
          <div
            data-electron-drag-region
            className="window-strip absolute right-0 z-40 flex items-center gap-1 pr-2"
            style={{ top: bannerStackHeight }}
          >
            {sessionControls}
          </div>
        )}

        {phone && (
          <>
            <PhoneNavigation workspaceScopes={workspaceScopes} />
            {/* The tools sit in reach of a thumb, with the chat in view above them. */}
            <LazySheet
              open={utilityPane !== null}
              onClose={closeUtilityPane}
              // A tool holds its height as tabs change; the bare tool list fits its rows.
              size={
                utilityPanel.tabs.some((tab) =>
                  toolAvailable(tab.tool, { phone: true, remote: isRemoteClient() }),
                )
                  ? 'tall'
                  : 'fit'
              }
              aria-label="Tools"
              className="overflow-hidden"
            >
              {utilityPane}
            </LazySheet>
            <LazySheet open={rightPanelVisible} onClose={closePhoneContext} title="Context">
              <RightPanelLazySurface onError={recoverRightPanel} inSheet />
            </LazySheet>
          </>
        )}

        {state.commandPaletteOpen && <LazyCommandPalette onOpenTool={openUtilityTool} />}
        {/* Here rather than in the sidebar, so its shortcut works while the sidebar is collapsed. */}
        <AnimatePresence>
          {state.importSessionOpen && (
            <ImportSessionLazySurface onClose={closeImportSession} onError={recoverImportSession} />
          )}
        </AnimatePresence>
        <SpecWikiLazySurface open={state.specWikiOpen} onError={recoverSpecWiki} />
        {/* Each design draft whose chat now exists: the canvas it was started
          for is already committed and the board opens beside it (spec §4). Two drafts
          sent in a row each keep their own canvas. */}
        {!embedded &&
          canvasRequests.map(([clientRef, request]) => (
            <Suspense key={clientRef} fallback={null}>
              <LazyCanvasChatBootstrap clientRef={clientRef} appSessionId={request.appSessionId} />
            </Suspense>
          ))}
        {!embedded && <OutsideSecrets />}
        <ArtifactViewer />
        <OpenedFilesHost />

        <AnimatePresence>{state.settingsOpen && <SettingsLazyHost />}</AnimatePresence>

        {!embedded && (
          <Suspense fallback={null}>
            <LazyBotHost welcome={onboard.ready && !showWizard && !isRemoteClient()} />
          </Suspense>
        )}

        {/* Every chat's browser page. Last, so the pane's slot is laid out before
          the pages anchored to it. */}
        {!embedded && hasNativeBrowser() && (
          <Suspense fallback={null}>
            <LazyBrowserHost />
          </Suspense>
        )}
      </div>
      {/* Setup makes the app behind it inert, so it and what can show over it
          stand beside the app rather than in it. */}
      <Toaster />
      <Suspense fallback={null}>
        <LazyRemoteApprovalPanel />
      </Suspense>
      {!isRemoteClient() && !embedded && (
        <Suspense fallback={null}>
          <LazyPublicProfileKeeper />
        </Suspense>
      )}
      {!embedded && !isRemoteClient() && onboard.ready && <Announcements afterSetup={showWizard} />}
      <AnimatePresence>
        {showWizard && (
          <OnboardingLazyHost
            controller={onboard}
            onComplete={() => {
              setForceWizard(false);
              setBannerDismissed(false);
            }}
          />
        )}
      </AnimatePresence>
    </LinkActionsProvider>
  );
}
