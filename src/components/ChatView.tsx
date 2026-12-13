import { useRef, useEffect, useMemo, useCallback, useState, Suspense, type ReactNode } from 'react';
import { Button } from './ui/Button';
import { ChatHeader } from './ChatHeader';
import type { ChatTitleActions } from './ChatTitleMenu';
import { copySessionLink } from './SessionContextMenu';
import { useRenameChat } from '../hooks/useSidebarRowActions';
import { useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { projectForSession, threadOrigin, type ThreadOrigin } from '../lib/projectThreads';
import { LazyDesignColumnHeader, LazyProjectChatBar } from '../lib/lazySurfaces';
import { offerColumnSlot, useColumnTabs } from '../features/canvas/boardOnScreen';
import { utilityPanelForSession } from '../lib/utilityPanel';
import { openReviewAt, type OpenReviewFileHandler } from '../lib/reviewFocus';
import type { FileChange } from '../lib/diff';
import type { SessionRestore } from '../hooks/storeChildSession';
import { useSessionLive } from '../hooks/useSessionLive';
import { primaryStreamingTextEvent } from '../lib/transcriptMutation';
import { sessionAttention } from '../lib/sessionAttention';
import { MessageFeed } from './MessageFeed';
import { AppBlockRepairSessionContext } from './appBlockRepairContext';
import { LiveProcessesContext } from './transcript/liveProcessesContext';
import type { AgentProcess } from '@droidex/protocol';
import {
  ChatSkeleton,
  EarlierHistorySkeleton,
  TranscriptSkeleton,
  WorkingIndicator,
} from './transcript/primitives';
import { UserBubble } from './transcript/UserBubble';
import { PendingSteers } from './transcript/PendingSteers';
import { JumpToLatest } from './transcript/JumpToLatest';
import TurnSteps from './transcript/TurnSteps';
import { interruptChild, loadChildHistory, loadSessionHistory } from '../lib/commands';
import { chatDisplayTitle } from '../lib/chatMetadata';
import {
  childSessionActivityForTarget,
  childSessionLabel,
  childSessionMeta,
  findChildSessionForTarget,
  orderedChildSessions,
  shouldRequestReleasedChildHistory,
  visibleSessionTarget,
} from '../lib/childSessions';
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
import { transcriptRehydrationLimit } from '../lib/transcriptStoreMemory';
import {
  equalVisibleChatState,
  newChatStart,
  selectChatViewState,
  type ChatViewState,
} from './chatViewState';
import { createChatFeedProjector } from './chatFeedProjector';
import { createOutlinedFeedComposer, createOutlinedTailSplitter } from './outlinedFeedComposer';
import { foldApprovalRuns } from '../features/projects/approvalFold';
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

function equalOrigin(left: ThreadOrigin | undefined, right: ThreadOrigin | undefined): boolean {
  if (!left || !right) return left === right;
  return (
    left.ownerAppSessionId === right.ownerAppSessionId &&
    left.ownerTitle === right.ownerTitle &&
    left.threadTitle === right.threadTitle
  );
}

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
      <span className="text-balance text-subheading text-primary">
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

  const visibleTarget = visibleSessionTarget(
    activeSession?.appSessionId,
    state.selectedChild,
    state.childSessions,
    state.childAccess,
  );
  const selectedChildSessionId =
    visibleTarget.kind === 'child' ? visibleTarget.childSessionId : undefined;
  const viewingChildSession = Boolean(selectedChildSessionId);
  const firstUserEvent = firstUserTranscriptEvent(allTranscript);
  const createdWorktreePath =
    activeSession &&
    firstUserEvent &&
    Math.abs(firstUserEvent.ts - activeSession.createdAt) < 60_000 &&
    isChatWorktreePath(activeSession.cwd)
      ? activeSession.cwd
      : undefined;
  const visibleConversationKey = activeSession
    ? `${activeSession.appSessionId}:${selectedChildSessionId ?? 'primary'}`
    : null;

  // Memoized so the subagents dock (and everything derived from it) keeps a
  // stable identity across transcript-token renders; the store's childSessions
  // record only changes when a child session actually updates.
  const activeAppSessionId = activeSession?.appSessionId;
  const childSessions = useMemo(
    () =>
      activeAppSessionId
        ? orderedChildSessions(Object.values(state.childSessions[activeAppSessionId] ?? {}))
        : [],
    [activeAppSessionId, state.childSessions],
  );
  const childSessionIndex = childSessions.findIndex(
    (childSession) => childSession.childSessionId === selectedChildSessionId,
  );
  const selectedChildSession = visibleTarget.kind === 'child' ? visibleTarget.child : undefined;
  const selectedChildLabel = selectedChildSession
    ? childSessionLabel(selectedChildSession, childSessionIndex)
    : 'Child session';
  const selectedChildModel = selectedChildSession?.modelId
    ? (state.models.find((model) => model.id === selectedChildSession.modelId)?.displayName ??
      selectedChildSession.modelId)
    : undefined;
  const selectedChildMeta = selectedChildSession
    ? childSessionMeta(selectedChildSession, selectedChildModel)
    : undefined;
  // childAccess is typed Record-of-Records but keys can be absent at runtime;
  // guard each lookup so a missing entry simply reads as not-opening.
  const selectedParentChildAccess = activeSession
    ? state.childAccess[activeSession.appSessionId]
    : undefined;
  const selectedChildOpening = Boolean(
    selectedChildSessionId &&
    selectedParentChildAccess?.[selectedChildSessionId]?.state === 'opening',
  );

  // Click a spawn name to switch the main chat view to that exact child transcript.
  const openChildSession = useCallback(
    (target: { toolUseId?: string; label?: string }) => {
      const childSession = findChildSessionForTarget(childSessions, target);
      if (childSession)
        dispatch({
          type: 'SELECT_CHILD',
          selection: {
            parentAppSessionId: childSession.parentAppSessionId,
            childSessionId: childSession.childSessionId,
          },
        });
    },
    [childSessions, dispatch],
  );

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

  // Latest activity for a spawn line's inline disclosure: the child's status,
  // start time (for the timer), and its newest meaningful transcript event.
  const childSessionActivity = useCallback(
    (target: { toolUseId?: string; label?: string }) => {
      return childSessionActivityForTarget(childSessions, allTranscript, target);
    },
    [childSessions, allTranscript],
  );

  // Primary and logical-child transcripts each own their persisted cursor even
  // though live child events share the parent's in-memory event array.
  const historyAppSessionId = activeSession?.appSessionId;
  const historyChildSessionId = selectedChildSessionId;
  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- sparse keyed renderer maps */
  const childHistory =
    historyAppSessionId && historyChildSessionId
      ? state.childHistory[historyAppSessionId]?.[historyChildSessionId]
      : undefined;
  let olderCursor: string | undefined;
  let loadingOlder = false;
  let restore: SessionRestore | undefined = childHistory;
  if (historyChildSessionId) {
    olderCursor = childHistory?.olderCursor;
    loadingOlder = childHistory?.isLoadingOlder ?? false;
  } else if (historyAppSessionId) {
    olderCursor = state.historyCursor[historyAppSessionId];
    loadingOlder = state.historyLoadingOlder[historyAppSessionId] ?? false;
    restore = state.sessionRestore[historyAppSessionId];
  }
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
  const retryRestore = useCallback(() => {
    if (!historyAppSessionId) return;
    if (historyChildSessionId) {
      dispatch({
        type: 'CHILD_HISTORY_LOADING',
        parentAppSessionId: historyAppSessionId,
        childSessionId: historyChildSessionId,
      });
      loadChildHistory(historyAppSessionId, historyChildSessionId);
      return;
    }
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId: historyAppSessionId });
    loadSessionHistory(historyAppSessionId);
  }, [dispatch, historyAppSessionId, historyChildSessionId]);
  const primaryLive = useSessionLive(activeSession?.appSessionId ?? null);
  const live = visibleTarget.kind === 'child' ? visibleTarget.canInterrupt : primaryLive;
  const draftFolder = state.draftChat?.cwd.split('/').filter(Boolean).pop();

  // A released child tail keeps enough rows for instant switching, then repairs
  // its recent persisted page before that child can page further back.
  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- sparse keyed renderer maps */
  useEffect(() => {
    if (
      !historyAppSessionId ||
      !historyChildSessionId ||
      childHistory?.isLoaded !== false ||
      childHistory.status !== 'paged'
    ) {
      return;
    }
    const access = state.childAccess[historyAppSessionId]?.[historyChildSessionId];
    if (!shouldRequestReleasedChildHistory(access)) return;
    dispatch({
      type: 'CHILD_HISTORY_LOADING',
      parentAppSessionId: historyAppSessionId,
      childSessionId: historyChildSessionId,
    });
    loadChildHistory(
      historyAppSessionId,
      historyChildSessionId,
      undefined,
      transcriptRehydrationLimit(childHistory),
    );
  }, [childHistory, dispatch, historyAppSessionId, historyChildSessionId, state.childAccess]);
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */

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

  const turnHistory =
    activeAppSessionId && !viewingChildSession
      ? state.historyTurnOutline[activeAppSessionId]
      : undefined;
  const hasTurnOutline = Boolean(turnHistory && turnHistory.outline.length > 0);
  const hasUnloadedOutlineTurns = Boolean(
    turnHistory &&
    turnHistory.outline.length > 0 &&
    !isFullOutlineLoaded(turnHistory.outline.length, turnHistory.loadedRanges),
  );
  const feedOptions = {
    childSessionCards: true,
    specContent,
    changes: true,
    groupChildSessions: !viewingChildSession,
    foldLiveTurn: toolActivity.density === 'compact',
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
    childSessionId: selectedChildSessionId ?? null,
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
  const approvalFolds = useMemo(
    () => foldApprovalRuns(projection.feedItems, projection.rebuiltFromFeedItemIndex),
    [projection.feedItems, projection.rebuiltFromFeedItemIndex],
  );
  // Older history prepended ahead of a fold can regroup it, so that reads as a rebuild.
  const tailUpdateKind =
    projection.updateKind === 'prepend' && approvalFolds.items !== projection.feedItems
      ? 'full'
      : projection.updateKind;

  const outlinedComposerRef = useRef<ReturnType<typeof createOutlinedFeedComposer> | null>(null);
  outlinedComposerRef.current ??= createOutlinedFeedComposer();
  // Always invoke the composer so switching away from an outlined chat clears
  // its turnCache instead of retaining evicted historical payloads.
  const composedFeed = outlinedComposerRef.current({
    conversationKey: visibleConversationKey ?? 'none:primary',
    turnHistory: hasTurnOutline ? turnHistory : undefined,
    visibleTranscript: allTranscript,
    tailFeedItems: approvalFolds.items,
    tailUpdateKind,
    tailRebuiltFromIndex: approvalFolds.rebuiltFromIndex,
    options: feedOptions,
  });
  const feedItems = composedFeed.items;
  const feedUpdateKind = composedFeed.updateKind;
  const rebuiltFromFeedItemIndex = composedFeed.rebuiltFromIndex;

  const tailLen = transcript.at(-1)?.text?.length ?? 0;
  const { timelineAnchors } = useConversationTimeline({
    feedItems,
    projectionMode: timelineAnchorProjectionMode(feedUpdateKind),
    isViewingChildSession: viewingChildSession,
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
    isViewingChildSession: viewingChildSession,
    activeAppSessionId,
    historyAppSessionId,
    historyChildSessionId,
    olderCursor,
    isLoadingOlder: loadingOlder,
    hasTurnOutline,
    turnHydrationVersion: turnHistory?.hydrationVersion ?? 0,
    onVisibleViewportChange,
    transcriptLength: allTranscript.length,
    transcriptTailLength: tailLen,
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

  const stopSelectedChild =
    visibleTarget.kind === 'child' && visibleTarget.canInterrupt
      ? () => {
          interruptChild(visibleTarget.parentAppSessionId, visibleTarget.childSessionId);
        }
      : undefined;
  // A thread opened as a full chat is not in the chat list, so its own header
  // carries the way back to the conversation that started it. It is selected
  // apart from the chat state so a project snapshot never re-renders the feed.
  const origin = useStoreSelector(
    (current) => threadOrigin(current.projects, appSessionId ?? undefined),
    equalOrigin,
  );
  const inProject = useStoreSelector(
    (current) => projectForSession(current.projects, appSessionId) !== undefined,
  );
  // Mid-turn but stopped on the user is not working, so the header drops its shimmer.
  const blockedOnUser = useStoreSelector(
    (current) =>
      appSessionId !== null &&
      sessionAttention(
        appSessionId,
        current.pendingPermissions,
        current.pendingQuestions,
        current.pendingSecrets,
      ) !== null,
  );
  const working = live && !blockedOnUser;
  const chatHeaderSub = viewingChildSession
    ? {
        label: selectedChildLabel,
        ...(selectedChildMeta !== undefined ? { meta: selectedChildMeta } : {}),
        running: live,
        onBack: () => {
          dispatch({ type: 'SELECT_CHILD', selection: null });
        },
        ...(stopSelectedChild !== undefined ? { onStop: stopSelectedChild } : {}),
      }
    : origin
      ? {
          label: origin.threadTitle,
          running: working,
          backTitle: 'Back to the chat that started this agent',
          onBack: () => {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: origin.ownerAppSessionId });
          },
        }
      : undefined;
  const forkChat = useForkChat();
  const forking = useForkPending(activeAppSessionId);
  const forkable = activeSession && !viewingChildSession && !activeSession.missionId;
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
    activeSession && !viewingChildSession && !origin && !tile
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
            dispatch({ type: 'ARCHIVE_CHAT', appSessionId: activeSession.appSessionId });
          },
        }
      : undefined;
  const openForkSource = useOpenForkSource();
  const forkLineage =
    activeSession?.lineage?.kind === 'fork' && !viewingChildSession
      ? activeSession.lineage
      : undefined;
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

  let emptyChildActivity: ReactNode;
  if (visibleTarget.kind === 'child' && visibleTarget.canInterrupt) {
    emptyChildActivity = (
      <WorkingIndicator
        label={`${selectedChildLabel} is working`}
        {...(visibleTarget.child.startedAt !== undefined
          ? { startTs: visibleTarget.child.startedAt }
          : {})}
      />
    );
  } else if (selectedChildOpening) {
    emptyChildActivity = <WorkingIndicator label={`Loading ${selectedChildLabel} activity`} />;
  } else {
    emptyChildActivity = (
      <span className="text-body text-muted">No activity captured for {selectedChildLabel}.</span>
    );
  }

  // Provided once here so transcript leaf cards (CommandCard/CommandLine) can
  // tell a backgrounded server is still alive without each one touching the store.
  const liveProcesses =
    useStoreSelector((current) =>
      appSessionId ? current.agentProcesses[appSessionId] : undefined,
    ) ?? NO_LIVE_PROCESSES;
  let conversationContent: ReactNode;
  if (activeSession && (transcript.length > 0 || feedItems.length > 0)) {
    conversationContent = (
      <div
        key={`${activeAppSessionId ?? 'none'}:${viewingChildSession ? String(selectedChildSessionId) : 'primary'}`}
        className={TRANSCRIPT_FRAME}
      >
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
            onOpenChildSession={openChildSession}
            childSessionActivity={childSessionActivity}
            groupChildSessions={!viewingChildSession}
            {...(forkActiveChat !== undefined ? { onFork: forkActiveChat, forking } : {})}
            {...(forkedFrom !== undefined ? { forkedFrom } : {})}
            {...(unreadMark && !viewingChildSession ? { unreadMark } : {})}
            specContent={specContent}
            density={toolActivity.density}
            inlineDiffs={toolActivity.inlineDiffs}
            {...(openSpecWiki !== undefined ? { onOpenSpecWiki: openSpecWiki } : {})}
            {...(!viewingChildSession && createdWorktreePath !== undefined
              ? { createdWorktreePath }
              : {})}
            {...(!viewingChildSession
              ? { pendingSteers: <PendingSteers appSessionId={activeSession.appSessionId} /> }
              : {})}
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
  } else if (activeSession && viewingChildSession && restore?.status === 'loading') {
    conversationContent = <RestoringState />;
  } else if (activeSession && viewingChildSession) {
    conversationContent = (
      <div className="mx-auto flex h-full max-w-transcript flex-col items-center justify-center gap-4 px-8 text-center phone:px-4">
        {selectedChildSession?.prompt && (
          <div className="max-w-lg rounded-lg bg-surface px-4 py-3 text-left">
            <div className="mb-1 text-label text-muted">Task</div>
            <div className="text-body text-secondary whitespace-pre-wrap break-words">
              {selectedChildSession.prompt}
            </div>
          </div>
        )}
        {emptyChildActivity}
      </div>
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
  // A lone chat in a tab is named by its tab, so it needs a header only for a
  // crumb back — or for the canvas on its board, whose chats this column's
  // header owns (spec §4).
  const namedByTab = tabStripShown && !tile;
  let header: ReactNode = null;
  if (phone) {
    // The phone's top bar names the chat; only a crumb back needs a row here,
    // and no window controls float over it.
    if (activeSession && chatHeaderSub) {
      header = (
        <ChatHeader
          key={activeSession.appSessionId}
          title={(viewingChildSession ? undefined : origin?.ownerTitle) ?? displayTitle}
          live={working}
          leadPx={16}
          trailPx={16}
          tile={undefined}
          sub={chatHeaderSub}
        />
      );
    }
  } else if (activeSession && inDesign && boardCanvasId !== null && !chatHeaderSub && !tile) {
    header = (
      <Suspense fallback={<div data-electron-drag-region className="h-9 shrink-0" />}>
        <LazyDesignColumnHeader
          appSessionId={activeSession.appSessionId}
          canvasId={boardCanvasId}
          leadPx={leadPx}
        />
      </Suspense>
    );
  } else if (activeSession && inProject && !viewingChildSession && !tile) {
    // A project's chats share one header: the project, and its open conversations
    // as tabs. Loading holds both rows' height, so the conversation does not drop.
    header = (
      <Suspense fallback={<div data-electron-drag-region className="mb-10 h-9 shrink-0" />}>
        <LazyProjectChatBar
          appSessionId={activeSession.appSessionId}
          leadPx={leadPx}
          trailPx={trailPx}
        />
      </Suspense>
    );
  } else if (activeSession && (!namedByTab || chatHeaderSub || boardCanvasId !== null)) {
    header = (
      <ChatHeader
        // Keyed by chat, so switching chats swaps the title instead of sweeping it.
        key={activeSession.appSessionId}
        title={
          // A thread's crumb names the chat that started it; a child session's
          // crumb walks back to this chat instead, so it keeps its own title.
          (viewingChildSession ? undefined : origin?.ownerTitle) ?? displayTitle
        }
        live={working}
        leadPx={leadPx}
        trailPx={trailPx}
        tile={tile}
        {...(titleActions !== undefined ? { actions: titleActions } : {})}
        {...(chatHeaderSub !== undefined ? { sub: chatHeaderSub } : {})}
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
    header = <div data-electron-drag-region className="h-9 shrink-0" />;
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
              }}
            >
              <AppBlockRepairSessionContext.Provider
                value={viewingChildSession ? null : (activeAppSessionId ?? null)}
              >
                {conversationContent}
              </AppBlockRepairSessionContext.Provider>
            </div>
            {showTimelineRail && (
              <ConversationTimeline
                key={visibleConversationKey}
                scrollRef={scrollRef}
                viewportLayoutRef={viewportLayoutRef}
                anchors={timelineAnchors}
                measureRefreshRef={timelineMeasureRefreshRef}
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
