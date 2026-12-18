import { WindowBar } from './ui/WindowBar';
import { lazy, useRef, useEffect, useCallback, useState, Suspense, type ReactNode } from 'react';
import { Button } from './ui/Button';
import { ScrollEdgeFade } from './ui/ScrollEdgeFade';
import { ChatHeader } from './ChatHeader';
import type { ChatTitleActions } from './ChatTitleMenu';
import { copySessionLink } from '../lib/sessionClipboard';
import { useRenameChat } from '../hooks/useSidebarRowActions';
import { useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { LazyDesignColumnHeader } from '../lib/lazySurfaces';
import { offerColumnSlot, useColumnTabs } from '../features/canvas/boardOnScreen';
import { utilityPanelForSession } from '../lib/utilityPanel';
import { openReviewAt, type OpenReviewFileHandler } from '../lib/reviewFocus';
import type { FileChange } from '../lib/diff';
import { useOpenAgent } from './agents/useOpenAgent';
import { lookupRecord } from '../hooks/storeLookup';
import { useSessionLive } from '../hooks/useSessionLive';
import { primaryStreamingTextEvent } from '../lib/transcriptMutation';
import { sessionAttention } from '../lib/sessionAttention';
import { MessageFeed } from './MessageFeed';
import { ChatDraftContext, useEditChatDraft } from '../features/composer-drafts/chatDraft';
import { AppBlockRepairSessionContext } from './appBlockRepairContext';
import { LiveProcessesContext } from './transcript/liveProcessesContext';
import type { AgentProcess } from '@droidex/protocol';
import { ChatSkeleton, EarlierHistorySkeleton, TranscriptSkeleton } from './transcript/primitives';
import { KnownSkills } from './transcript/KnownSkills';
import { UserBubble } from './transcript/UserBubble';
import { PendingSteers } from './transcript/PendingSteers';
import { JumpToLatest } from './transcript/JumpToLatest';
import TurnSteps from './transcript/TurnSteps';
import { usePullRequestTurns } from './pullRequestTurn';
import { loadSessionHistory, organizeChat } from '../lib/commands';
import { chatDisplayTitle, linkedPr } from '../lib/chatMetadata';
import { chatPrUrls } from '../lib/shownPullRequest';
import { useForkChat, useForkPending, useOpenForkSource } from '../hooks/useForkChat';
import { useScrolling } from './ui/useScrolling';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { ConversationTimeline } from './ConversationTimeline';
import { NewChatHeading } from './NewChatHome';
import { isChatWorktreePath } from '../lib/chatWorkspace';
import {
  CONVERSATION_OLDER_HISTORY_PAGE_EVENT_LIMIT,
  useConversationScrollWindow,
} from '../hooks/useConversationScrollWindow';
import type { ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import { useConversationTimeline } from '../hooks/useConversationTimeline';
import { useTurnSliceLoader } from '../hooks/useTurnSliceLoader';
import { isFullOutlineLoaded } from '../lib/transcriptTurnOutline';
import {
  equalVisibleChatState,
  newChatStart,
  selectChatViewState,
  type ChatViewState,
} from './chatViewState';
import { createChatFeedProjector } from './chatFeedProjector';
import { createOutlinedFeedComposer, createOutlinedTailSplitter } from './outlinedFeedComposer';
import { setMountedFeedRows } from '../lib/rendererPerf';
import { firstUserTranscriptEvent } from '../lib/transcriptIngestion';
import { useChatSpec } from './useChatSpec';
import type { ConversationListHandle } from './ConversationList';
import { TranscriptReachHost } from '../features/transcript-reach/TranscriptReachHost';
import { activeProduct, showsTabStrip, viewRowLeadPx } from '../features/tabs/tabStrip';
import type { TileChrome } from '../features/tabs/TileChrome';
import { SESSION_CONTROLS_TRAIL_PX } from '../lib/windowChrome';
import { isTextEntry } from './ui/openingFocus';

const NO_LIVE_PROCESSES: readonly AgentProcess[] = [];

// Shown only once a chat this one started asks the user something, so the list
// and the question and approval cards it reuses stay off the entry.
const NeedsYouList = lazy(() => import('./NeedsYouList'));

// The loaded feed's two boxes: a padded max-w-4xl frame holding max-w-transcript
// rows. Placeholders sit in the same boxes so content lands where they were.
const TRANSCRIPT_FRAME = 'mx-auto min-w-0 max-w-4xl px-10 py-6 phone:px-4 phone:py-4';

function TranscriptColumn({ children }: { children: ReactNode }) {
  return (
    <div className={TRANSCRIPT_FRAME}>
      <div className="mx-auto min-w-0 max-w-transcript">{children}</div>
    </div>
  );
}

// Delayed conversation-shaped placeholder (feel.md): mounts nothing during fast
// <300ms local restores, fades in a shaped skeleton at 300ms, and adds a quiet
// status note only if a restore runs past 2s.
function RestoringState() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);
  if (!visible) return null;
  return (
    <TranscriptColumn>
      <div role="status" aria-label="Restoring conversation" className="cue-enter">
        <TranscriptSkeleton />
        <p className="skeleton-slow-note mt-6 h-5 text-caption text-muted">
          Restoring conversation…
        </p>
      </div>
    </TranscriptColumn>
  );
}

function RestoreFailedState({ message, onRetry }: { message?: string; onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center phone:px-4">
      <span className="text-balance text-prose font-semibold text-primary">
        Couldn&apos;t restore this conversation
      </span>
      {message && <span className="max-w-md text-pretty text-body text-muted">{message}</span>}
      <Button onClick={onRetry}>Retry</Button>
    </div>
  );
}

// Older history loads by itself once the reader settles near the top. While
// more history exists the top edge reserves the skeleton's height, so starting
// or finishing a page never moves the rows underneath it.
export function EarlierHistoryControl({
  hasMore,
  loading,
}: {
  hasMore: boolean;
  loading: boolean;
}) {
  return (
    <div className={hasMore || loading ? 'h-32 overflow-hidden' : 'h-0 overflow-hidden'}>
      <div aria-atomic="true" aria-live="polite" className="sr-only">
        {loading ? 'Loading earlier messages…' : ''}
      </div>
      {loading && (
        <div className="cue-enter">
          <EarlierHistorySkeleton />
        </div>
      )}
    </div>
  );
}

function timelineAnchorProjectionMode(
  updateKind: 'full' | 'append' | 'prepend',
): 'full' | 'incremental' | 'prepend' {
  if (updateKind === 'append') return 'incremental';
  if (updateKind === 'prepend') return 'prepend';
  return 'full';
}

function RestoreFailedBanner({ message, onRetry }: { message?: string; onRetry: () => void }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-center gap-2 rounded-lg bg-surface px-3 py-2 text-center">
      <span className="text-pretty text-body text-secondary">
        {message ? `Couldn't load earlier messages: ${message}` : "Couldn't load earlier messages"}
      </span>
      <Button size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

// The canvas this chat's board is showing, or null when it has no board open.
// Spec §4 makes the chat column's header the place its canvas's chats are
// listed, so the header reads that state rather than being told about it.
function canvasOnBoard(state: AppState, appSessionId: string | null): string | null {
  if (!appSessionId) return null;
  const panel = utilityPanelForSession(state.utilityPanels, appSessionId);
  if (!panel.open) return null;
  const tab = panel.tabs.find((candidate) => candidate.id === panel.activeTabId);
  if (tab?.tool !== 'canvas') return null;
  return tab.canvasId ?? state.canvasAttachments[appSessionId] ?? null;
}

export default function ChatView({
  appSessionId,
  rightInset = false,
  isObscured = false,
  besidePane = false,
  tile,
}: {
  // The chat this view shows; null is the new-chat welcome.
  appSessionId: string | null;
  rightInset?: boolean;
  isObscured?: boolean;
  // The utility pane is open beside the chat, so the chat's scrollbar ends
  // mid-window and shows only while it moves.
  besidePane?: boolean;
  // The tile this view fills, when its tab is split.
  tile?: TileChrome;
}) {
  const dispatch = useStoreDispatch();
  const tileId = tile?.id ?? null;
  const selectState = useCallback(
    (current: AppState) => selectChatViewState(current, appSessionId, tileId),
    [appSessionId, tileId],
  );
  const equalChatState = useCallback(
    (previous: ChatViewState, next: ChatViewState) =>
      isObscured || equalVisibleChatState(previous, next),
    [isObscured],
  );
  const state = useStoreSelector(selectState, equalChatState);
  const rowLeadPx = useStoreSelector(viewRowLeadPx);
  const tabStripShown = useStoreSelector(showsTabStrip);
  const boardCanvasId = useStoreSelector((current) => canvasOnBoard(current, appSessionId));
  // The board beside this chat lays its column tabs here (CanvasColumnTabs).
  const boardSlot = useCallback(
    (slot: HTMLDivElement) =>
      appSessionId === null ? undefined : offerColumnSlot(appSessionId, slot),
    [appSessionId],
  );
  const columnTabs = useColumnTabs(appSessionId);
  const underBoardPanel = columnTabs !== null && columnTabs.shown !== 'chat';
  const inDesign = useStoreSelector((current) => activeProduct(current) === 'design');
  // Tool-activity settings are render-only feed props; select them apart from
  // the obscured-gated chat state so a settings change always applies live.
  const toolActivity = useStoreSelector((s) => s.toolActivity);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef, besidePane);
  const conversationListRef = useRef<ConversationListHandle>(null);
  const viewportLayoutRef = useRef<ConversationViewportLayout | null>(null);
  const timelineMeasureRefreshRef = useRef<() => void>(() => undefined);
  const refreshTimelineMeasurements = useCallback(() => {
    timelineMeasureRefreshRef.current();
  }, []);
  const activeSession = state.activeSession;
  const allTranscript = state.allTranscript;

  const firstUserEvent = firstUserTranscriptEvent(allTranscript);
  const createdWorktreePath =
    activeSession &&
    firstUserEvent &&
    Math.abs(firstUserEvent.ts - activeSession.createdAt) < 60_000 &&
    isChatWorktreePath(activeSession.cwd)
      ? activeSession.cwd
      : undefined;
  const visibleConversationKey = activeSession ? `${activeSession.appSessionId}:primary` : null;

  const activeAppSessionId = activeSession?.appSessionId;
  const editDraft = useEditChatDraft(activeAppSessionId ?? null);
  const openAgent = useOpenAgent();

  const cwd = activeSession?.cwd;
  const openReviewFile = useCallback<OpenReviewFileHandler>(
    (path, change) => {
      // A captured change carries its own diff and opens anywhere; a bare path
      // has to be read from the workspace, so a folderless chat has nothing.
      if (!change && !cwd) return;
      dispatch(openReviewAt(path, change));
    },
    [cwd, dispatch],
  );
  const openDiff = useCallback(
    (change: FileChange) => {
      openReviewFile(change.path, change);
    },
    [openReviewFile],
  );

  const olderCursor = activeAppSessionId
    ? lookupRecord(state.historyCursor, activeAppSessionId)
    : undefined;
  const loadingOlder = activeAppSessionId
    ? (lookupRecord(state.historyLoadingOlder, activeAppSessionId) ?? false)
    : false;
  const restore = activeAppSessionId ? state.sessionRestore[activeAppSessionId] : undefined;
  const retryRestore = useCallback(() => {
    if (!activeAppSessionId) return;
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId: activeAppSessionId });
    loadSessionHistory(activeAppSessionId);
  }, [activeAppSessionId, dispatch]);
  const live = useSessionLive(activeAppSessionId ?? null);
  const draftFolder = state.draftChat?.cwd.split('/').filter(Boolean).pop();

  // Between pressing send on a fresh chat and SESSION_CREATED arriving (the
  // sidecar spawns the session, ~1-2s), there is no active session yet. Show the
  // user's message immediately with a starting cue instead of a blank screen;
  // the real feed (which seeds the same message) takes over once it exists.
  const { startingCompose } = state;

  const specContent = useChatSpec({
    activeAppSessionId,
    isSpecMode: activeSession?.interactionMode === 'spec',
    allTranscript,
    transcriptMutation: state.transcriptMutation,
    capturedPlan:
      activeAppSessionId !== undefined ? state.specPlans[activeAppSessionId] : undefined,
    storedSpec:
      activeAppSessionId !== undefined ? state.sessionSpecs[activeAppSessionId] : undefined,
    dispatch,
  });

  const turnHistory = activeAppSessionId ? state.historyTurnOutline[activeAppSessionId] : undefined;
  const hasTurnOutline = Boolean(turnHistory && turnHistory.outline.length > 0);
  const hasUnloadedOutlineTurns = Boolean(
    turnHistory &&
    turnHistory.outline.length > 0 &&
    !isFullOutlineLoaded(turnHistory.outline.length, turnHistory.loadedRanges),
  );
  // Normal chats only: a Project's lead and workers keep their own card.
  const prChatId =
    activeSession && !activeSession.projectTools ? activeSession.appSessionId : undefined;
  const prLinks = prChatId ? state.chatMetadata[prChatId] : undefined;
  // As text, so a check that finds nothing new does not render the chat again.
  const prUrls = useStoreSelector((current) =>
    prChatId ? chatPrUrls(prLinks, current.prWatches, prChatId).join(' ') : '',
  );
  const pullRequestTurns = usePullRequestTurns(
    visibleConversationKey,
    allTranscript,
    live,
    prUrls,
    linkedPr(prLinks)?.url,
  );
  const feedOptions = {
    childSessionCards: true,
    specContent,
    changes: true,
    groupChildSessions: true,
    foldLiveTurn: toolActivity.density === 'compact',
    pullRequestTurns,
  };

  const tailSplitterRef = useRef<ReturnType<typeof createOutlinedTailSplitter> | null>(null);
  tailSplitterRef.current ??= createOutlinedTailSplitter();
  const { tailTranscript, tailMutation } = hasTurnOutline
    ? tailSplitterRef.current(allTranscript, state.transcriptMutation, turnHistory)
    : { tailTranscript: allTranscript, tailMutation: state.transcriptMutation };

  const feedProjectorRef = useRef<ReturnType<typeof createChatFeedProjector> | null>(null);
  feedProjectorRef.current ??= createChatFeedProjector();
  // The projector owns visibility filtering because transcript mutation indices
  // refer to the interleaved parent array. It reuses completed feed turns for a
  // proven append and falls back to the canonical full builder on uncertainty.
  const projection = feedProjectorRef.current({
    conversationKey: visibleConversationKey ?? 'none:primary',
    allTranscript: tailTranscript,
    transcriptMutation: tailMutation,
    childSessionId: null,
    pending: live,
    retainedCost: activeAppSessionId ? (state.transcriptRetainedCost[activeAppSessionId] ?? 0) : 0,
    options: feedOptions,
  });
  const transcript = projection.visibleTranscript;
  const streamingTextEvent = primaryStreamingTextEvent(
    allTranscript,
    state.transcriptMutation,
    live,
  );
  const outlinedComposerRef = useRef<ReturnType<typeof createOutlinedFeedComposer> | null>(null);
  outlinedComposerRef.current ??= createOutlinedFeedComposer();
  // Always invoke the composer so switching away from an outlined chat clears
  // its turnCache instead of retaining evicted historical payloads.
  const composedFeed = outlinedComposerRef.current({
    conversationKey: visibleConversationKey ?? 'none:primary',
    turnHistory: hasTurnOutline ? turnHistory : undefined,
    visibleTranscript: allTranscript,
    tailFeedItems: projection.feedItems,
    tailUpdateKind: projection.updateKind,
    tailRebuiltFromIndex: projection.rebuiltFromFeedItemIndex,
    options: feedOptions,
  });
  const feedItems = composedFeed.items;
  const feedUpdateKind = composedFeed.updateKind;
  const rebuiltFromFeedItemIndex = composedFeed.rebuiltFromIndex;

  const { timelineAnchors } = useConversationTimeline({
    feedItems,
    projectionMode: timelineAnchorProjectionMode(feedUpdateKind),
    conversationKey: visibleConversationKey,
    ...(turnHistory ? { turnOutline: turnHistory.outline } : {}),
  });
  // A phone has no room beside the reading column for the rail.
  const { phone } = useViewportLayout();
  const showTimelineRail = !phone && Boolean(activeSession && timelineAnchors.length >= 2);
  const syncVisibleSlicesRef = useRef<() => void>(() => undefined);
  const onVisibleViewportChange = useCallback(() => {
    syncVisibleSlicesRef.current();
  }, []);
  const {
    onScroll,
    onListResize,
    jumpToLatest,
    performJump,
    isAwayFromLatest,
    isPinnedRef,
    requestOlderHistory,
    restoredScrollOffset,
    restoredPinned,
  } = useConversationScrollWindow({
    scrollRef,
    visibleConversationKey,
    activeAppSessionId,
    olderCursor,
    isLoadingOlder: loadingOlder,
    hasTurnOutline,
    turnHydrationVersion: turnHistory?.hydrationVersion ?? 0,
    onVisibleViewportChange,
    transcriptLength: allTranscript.length,
    retainedTranscriptLength: allTranscript.length,
    isConversationLive: live,
    dispatch,
    viewportLayoutRef,
  });
  const {
    syncVisibleSlices,
    requestSliceForAnchor,
    requestOlderSlice,
    olderSliceStatus,
    sliceLoadFailed,
    retryFailedSlices,
  } = useTurnSliceLoader({
    appSessionId: activeAppSessionId,
    enabled: hasTurnOutline,
    turnHistory,
    feedItems,
    viewportLayoutRef,
    isPinnedRef,
  });
  syncVisibleSlicesRef.current = syncVisibleSlices;
  const jumpToTimelineAnchor = useCallback(
    (id: string, options?: { scrubbing?: boolean }) => {
      performJump(id, () => {
        conversationListRef.current?.scrollToRow(id);
      });
      requestSliceForAnchor(id, options);
    },
    [performJump, requestSliceForAnchor],
  );
  const loadOlderForReach = useCallback(() => {
    if (hasTurnOutline && hasUnloadedOutlineTurns) {
      requestOlderSlice();
      return;
    }
    requestOlderHistory(CONVERSATION_OLDER_HISTORY_PAGE_EVENT_LIMIT);
  }, [hasTurnOutline, hasUnloadedOutlineTurns, requestOlderHistory, requestOlderSlice]);

  // Mid-turn but stopped on the user is not working, so the header drops its shimmer.
  const blockedOnUser = useStoreSelector(
    (current) =>
      appSessionId !== null &&
      sessionAttention(
        appSessionId,
        current.pendingPermissions,
        current.pendingQuestions,
        current.pendingSecrets,
        live,
      ) !== null,
  );
  const working = live && !blockedOnUser;
  const forkChat = useForkChat();
  const forking = useForkPending(activeAppSessionId);
  const forkable = activeSession && !activeSession.missionId;
  const displayTitle = activeSession
    ? chatDisplayTitle(activeSession, state.chatMetadata[activeSession.appSessionId])
    : '';
  const forkActiveChat = forkable
    ? (forkPointId?: string) => {
        forkChat(activeSession.appSessionId, displayTitle, forkPointId);
      }
    : undefined;
  const renameChat = useRenameChat();
  const providerSessionId =
    activeSession?.provider === 'droid' ? activeSession.providerSessionId : undefined;
  // The title's menu acts on the chat itself, so a crumb or a tile's handle
  // (which the title already is) gets none.
  const titleActions: ChatTitleActions | undefined =
    activeSession && !tile
      ? {
          onRename: (title) => {
            renameChat(activeSession.appSessionId, title);
          },
          ...(forkActiveChat && !live
            ? {
                onFork: () => {
                  forkActiveChat();
                },
              }
            : {}),
          ...(providerSessionId
            ? {
                onCopyLink: () => {
                  copySessionLink(providerSessionId);
                },
              }
            : {}),
          onArchive: () => {
            organizeChat(activeSession.appSessionId, { kind: 'archive' });
          },
        }
      : undefined;
  const openForkSource = useOpenForkSource();
  const forkLineage = activeSession?.lineage?.kind === 'fork' ? activeSession.lineage : undefined;
  const forkedFrom = forkLineage
    ? {
        forkedAt: forkLineage.forkedAt,
        onOpenSource: () => {
          openForkSource(forkLineage.sourceAppSessionId);
        },
      }
    : undefined;
  const unreadMark = useStoreSelector((current) =>
    current.unreadMark?.appSessionId === appSessionId ? current.unreadMark : null,
  );
  const openSpecWiki = activeAppSessionId
    ? () => {
        dispatch({ type: 'SPEC_OPEN_WIKI', appSessionId: activeAppSessionId });
      }
    : undefined;

  // Provided once here so transcript leaf cards (CommandCard/CommandLine) can
  // tell a backgrounded server is still alive without each one touching the store.
  const liveProcesses =
    useStoreSelector((current) =>
      appSessionId ? current.agentProcesses[appSessionId] : undefined,
    ) ?? NO_LIVE_PROCESSES;
  let conversationContent: ReactNode;
  if (activeSession && (transcript.length > 0 || feedItems.length > 0)) {
    conversationContent = (
      <div key={visibleConversationKey} className={TRANSCRIPT_FRAME}>
        {restore?.status === 'failed' && (
          <RestoreFailedBanner
            {...(restore.error !== undefined ? { message: restore.error } : {})}
            onRetry={retryRestore}
          />
        )}
        {hasTurnOutline && sliceLoadFailed && restore?.status !== 'failed' && (
          <RestoreFailedBanner onRetry={retryFailedSlices} />
        )}
        <EarlierHistoryControl
          hasMore={!hasTurnOutline && Boolean(olderCursor)}
          loading={!hasTurnOutline && loadingOlder}
        />
        <LiveProcessesContext.Provider value={liveProcesses}>
          <MessageFeed
            events={transcript}
            items={feedItems}
            conversationKey={visibleConversationKey}
            updateKind={feedUpdateKind}
            rebuiltFromItemIndex={rebuiltFromFeedItemIndex}
            pending={live}
            streamingTextEvent={streamingTextEvent}
            {...(cwd !== undefined ? { cwd } : {})}
            onOpenDiff={openDiff}
            onOpenReviewFile={openReviewFile}
            onOpenChildSession={openAgent}
            groupChildSessions
            {...(forkActiveChat !== undefined ? { onFork: forkActiveChat, forking } : {})}
            {...(forkedFrom !== undefined ? { forkedFrom } : {})}
            {...(unreadMark ? { unreadMark } : {})}
            specContent={specContent}
            density={toolActivity.density}
            inlineDiffs={toolActivity.inlineDiffs}
            {...(openSpecWiki !== undefined ? { onOpenSpecWiki: openSpecWiki } : {})}
            {...(createdWorktreePath !== undefined ? { createdWorktreePath } : {})}
            pendingSteers={<PendingSteers appSessionId={activeSession.appSessionId} />}
            needsYou={
              <Suspense fallback={null}>
                <NeedsYouList parentAppSessionId={activeSession.appSessionId} />
              </Suspense>
            }
            turnSteps={
              <TurnSteps
                key={activeSession.appSessionId}
                appSessionId={activeSession.appSessionId}
                plan={!inDesign}
              />
            }
            onMountedRowsChange={setMountedFeedRows}
            onListResize={onListResize}
            onRowsMeasure={refreshTimelineMeasurements}
            scrollElementRef={scrollRef}
            viewportLayoutRef={viewportLayoutRef}
            listRef={conversationListRef}
            initialPinned={restoredPinned}
            {...(restoredScrollOffset !== undefined
              ? { initialScrollOffset: restoredScrollOffset }
              : {})}
          />
        </LiveProcessesContext.Provider>
      </div>
    );
  } else if (activeSession && restore?.status === 'failed') {
    conversationContent = (
      <RestoreFailedState
        {...(restore.error !== undefined ? { message: restore.error } : {})}
        onRetry={retryRestore}
      />
    );
  } else if (activeSession && restore?.status === 'loading') {
    conversationContent = <RestoringState />;
  } else if (activeSession) {
    conversationContent = null;
  } else if (startingCompose) {
    conversationContent = (
      <TranscriptColumn>
        {/* The feed pads a prompt row by 8px and spaces rows 16px apart. */}
        <div className="prompt-enter pt-2">
          <UserBubble event={startingCompose} />
        </div>
        <div className="skeleton-delayed mt-6">
          <ChatSkeleton />
        </div>
      </TranscriptColumn>
    );
  } else {
    // The composer and the starting points under it belong to the tile.
    conversationContent = (
      <NewChatHeading
        start={newChatStart(state.draftChat)}
        {...(draftFolder !== undefined ? { folder: draftFolder } : {})}
      />
    );
  }

  // Only the top-left tile's header row takes in the window controls.
  const leadPx = rowLeadPx !== null && (!tile || (tile.atTop && tile.atLeft)) ? rowLeadPx : 16;
  // Without a tab strip or a utility pane to hold them, the session controls
  // float at the window's top-right corner, over the header of the view there.
  const trailPx =
    !tabStripShown && !besidePane && (!tile || tile.atTop) ? SESSION_CONTROLS_TRAIL_PX : 16;
  // A lone chat in a tab is named by its tab, so it needs a header only for the
  // canvas on its board, whose chats this column's header owns (spec §4).
  const namedByTab = tabStripShown && !tile;
  let header: ReactNode = null;
  if (phone) {
    // The phone's top bar names the chat; only a crumb back needs a row here,
    // and no window controls float over it.
    if (activeSession && chatHeaderSub) {
      header = (
        <ChatHeader
          key={activeSession.appSessionId}
          title={displayTitle}
          live={working}
          leadPx={16}
          trailPx={16}
          tile={undefined}
          sub={chatHeaderSub}
        />
      );
    }
  } else if (activeSession && inDesign && boardCanvasId !== null && !tile) {
    header = (
      <Suspense fallback={<WindowBar />}>
        <LazyDesignColumnHeader
          appSessionId={activeSession.appSessionId}
          canvasId={boardCanvasId}
          leadPx={leadPx}
        />
      </Suspense>
    );
  } else if (activeSession && (!namedByTab || boardCanvasId !== null)) {
    header = (
      <ChatHeader
        // Keyed by chat, so switching chats swaps the title instead of sweeping it.
        key={activeSession.appSessionId}
        title={displayTitle}
        live={working}
        leadPx={leadPx}
        trailPx={trailPx}
        tile={tile}
        {...(titleActions !== undefined ? { actions: titleActions } : {})}
        {...(boardCanvasId !== null
          ? { canvas: { appSessionId: activeSession.appSessionId, canvasId: boardCanvasId } }
          : {})}
      />
    );
  } else if (!activeSession && tile) {
    header = (
      <ChatHeader title="New chat" live={false} leadPx={leadPx} trailPx={trailPx} tile={tile} />
    );
  } else if (!tabStripShown) {
    // The welcome screen has no header of its own, but the top row still
    // belongs to the window chrome.
    header = <WindowBar />;
  }

  return (
    <div
      data-testid="chat-view"
      className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden"
      onKeyDown={columnTabs?.onKeyDown}
    >
      {header}
      {/* Clips the transcript as it rises with the phone's keyboard, so it
        slides under the header instead of over it. */}
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col phone:overflow-hidden">
        {activeSession && boardCanvasId !== null && !phone && (
          // Opens with the board, so the transcript eases down under it, and
          // stays while another canvas loads or a document takes the board's
          // place; the board lays its tabs in it.
          <div className="row-open">
            <div>
              <div ref={boardSlot} className="h-9" />
            </div>
          </div>
        )}
        {/* Under a board panel the transcript and its find bar are out of reach. */}
        <div inert={underBoardPanel} className="relative flex-1 min-h-0 min-w-0 flex flex-col">
          <TranscriptReachHost
            items={feedItems}
            updateKind={feedUpdateKind}
            rebuiltFromItemIndex={rebuiltFromFeedItemIndex}
            conversationKey={visibleConversationKey}
            hasOlderHistory={hasTurnOutline ? hasUnloadedOutlineTurns : Boolean(olderCursor)}
            isLoadingOlder={
              hasTurnOutline ? olderSliceStatus === 'loading' || loadingOlder : loadingOlder
            }
            olderHistoryError={hasTurnOutline ? olderSliceStatus === 'failed' : false}
            onLoadOlder={loadOlderForReach}
            onScrollToRow={(rowId) => {
              conversationListRef.current?.scrollToRow(rowId);
            }}
            enabled={Boolean(activeSession && (transcript.length > 0 || feedItems.length > 0))}
            takesShortcuts={tile?.focused ?? true}
          >
            <div
              ref={scrollRef}
              onScroll={onScroll}
              // At the latest message, the transcript stays there as the phone's
              // keyboard comes and goes (src/lib/visibleViewport.ts).
              data-keyboard-motion="pin"
              // Touching the transcript, to read or to scroll, puts the phone's
              // keyboard away, as chat apps do.
              onPointerDown={(event) => {
                const active = document.activeElement;
                if (!phone || event.pointerType !== 'touch' || !(active instanceof HTMLElement))
                  return;
                if (!event.currentTarget.contains(active) && isTextEntry(active)) active.blur();
              }}
              // The transcript fades out under the header and above the
              // composer while there is more to scroll to, instead of a hard cut;
              // a phone fades only the top, where the composer sits flush.
              className={`scroll-fade-y flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden can-hover:scrollbar-gutter-both phone:overscroll-y-contain phone:scroll-fade-y-start ${
                besidePane ? 'scrollbar-while-scrolling' : ''
              }`}
              style={{
                paddingRight: rightInset ? 312 : undefined,
                overflowAnchor: 'none',
                contain: 'layout style paint',
              }}
            >
              <AppBlockRepairSessionContext.Provider value={activeAppSessionId ?? null}>
                <ChatDraftContext.Provider value={editDraft}>
                  <KnownSkills session={activeSession}>{conversationContent}</KnownSkills>
                </ChatDraftContext.Provider>
              </AppBlockRepairSessionContext.Provider>
            </div>
            {Boolean(activeSession ?? startingCompose) && (
              <ScrollEdgeFade scrollRef={scrollRef} edges="both" color="var(--bg)" size="3rem" />
            )}
            {showTimelineRail && (
              <ConversationTimeline
                key={visibleConversationKey}
                scrollRef={scrollRef}
                viewportLayoutRef={viewportLayoutRef}
                anchors={timelineAnchors}
                measureRefreshRef={timelineMeasureRefreshRef}
                isPinnedRef={isPinnedRef}
                onJumpToAnchor={jumpToTimelineAnchor}
              />
            )}
            <JumpToLatest
              visible={isAwayFromLatest}
              onJump={() => {
                conversationListRef.current?.cancelScrollToRow();
                jumpToLatest();
              }}
              {...(rightInset ? { rightInsetPx: 312 } : {})}
            />
          </TranscriptReachHost>
        </div>
      </div>
    </div>
  );
}
