import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { loadSessionHistory } from '../lib/commands';
import {
  captureViewportAnchor,
  restoreViewportAnchor,
  shouldCancelViewportRestore,
  viewportAnchorAfterScroll,
  type ConversationViewportLayout,
  type ViewportAnchor,
} from './conversationViewportAnchor';
import {
  captureDisclosureAnchor,
  isProgrammaticViewportRestoreScroll,
  didCommitRequestedHistoryPrepend,
  disclosureAnchorDelta,
  touchDisclosureAnchor,
  type DisclosureAnchor,
  rememberScrollSnapshot,
  restoreConversationScrollSnapshot,
  shouldBindConversationContentResize,
  shouldCompensateConversationContentResize,
  shouldLoadOlderHistoryAtTop,
  shouldReleaseConversationTranscript,
  shouldReportPinnedViewport,
  deferredViewportRestoreAction,
  isAwayFromLatest,
  nestedScrollerCanScrollUp,
  nextPinnedState,
  olderHistorySettleMs,
  TOP_AUTO_LOAD_PX,
  type ConversationContentResizeBinding,
  type PendingHistoryPrepend,
  type ScrollDispatch,
  type ScrollSnapshot,
} from './conversationScrollWindow';

// Reading near the thread's top pulls a full older page on demand while
// initial open stays lean at 120 events.
export const CONVERSATION_OLDER_HISTORY_PAGE_EVENT_LIMIT = 320;
// Keep content-resize compensation paused through slow trackpad momentum.
const USER_SCROLL_IDLE_MS = 200;
// A finger drifts a little during a tap; past this it is a scroll, so the
// browser is about to move the transcript.
const TOUCH_SCROLL_SLOP_PX = 10;

interface ConversationScrollWindowOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  visibleConversationKey: string | null;
  activeAppSessionId: string | undefined;
  olderCursor: string | undefined;
  isLoadingOlder: boolean;
  hasTurnOutline?: boolean;
  turnHydrationVersion?: number;
  onVisibleViewportChange?: () => void;
  transcriptLength: number;
  retainedTranscriptLength: number;
  isConversationLive: boolean;
  dispatch: ScrollDispatch;
  viewportLayoutRef?: RefObject<ConversationViewportLayout | null>;
}

interface ActiveConversationContentResizeBinding extends ConversationContentResizeBinding {
  observer: ResizeObserver;
  releaseFrame: number;
  ownedRestoreGeneration: number | null;
}

export function useConversationScrollWindow({
  scrollRef,
  visibleConversationKey,
  activeAppSessionId,
  olderCursor,
  isLoadingOlder,
  hasTurnOutline = false,
  turnHydrationVersion = 0,
  onVisibleViewportChange,
  transcriptLength,
  retainedTranscriptLength,
  isConversationLive,
  dispatch,
  viewportLayoutRef,
}: ConversationScrollWindowOptions): {
  onScroll: () => void;
  onListResize: () => void;
  jumpToLatest: () => void;
  performJump: (anchorId: string, scrollAction: () => void) => void;
  isAwayFromLatest: boolean;
  isPinnedRef: RefObject<boolean>;
  requestOlderHistory: (limit?: number) => void;
  restoredScrollOffset: number | undefined;
  restoredPinned: boolean;
} {
  const viewportAnchor = useRef<ViewportAnchor | null>(null);
  const disclosureAnchor = useRef<DisclosureAnchor | null>(null);
  const isRestoringViewport = useRef(false);
  const expectedRestoredScrollTop = useRef<number | null>(null);
  const viewportRestoreGeneration = useRef(0);
  const pendingHistoryPrepend = useRef<PendingHistoryPrepend | null>(null);
  const isPinned = useRef(true);
  // The offset the last scroll event settled at, so the next one knows which
  // way the reader moved.
  const lastScrollTop = useRef(0);
  const reportedPinned = useRef<{ conversationKey: string; pinned: boolean } | null>(null);
  const isOlderRequestPending = useRef(false);
  const isUserScrolling = useRef(false);
  const isScrollbarHeld = useRef(false);
  const ownsPrependAnchor = useRef(false);
  const programmaticRestoreScrollTop = useRef<number | null>(null);
  const programmaticTailScrollTop = useRef<number | null>(null);
  const userScrollIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settledTopLoadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPrependCommitAt = useRef(0);
  const lastHydrationVersion = useRef(turnHydrationVersion);
  const lastTranscriptLength = useRef(0);
  const [scrollSnapshots] = useState(() => new Map<string, ScrollSnapshot>());
  // The conversation whose reader is a screen or more above the latest output.
  const [awayKey, setAwayKey] = useState<string | null>(null);

  const updateAway = useCallback(
    (element: HTMLDivElement) => {
      const away = isAwayFromLatest({
        pinned: isPinned.current,
        distanceFromEnd: element.scrollHeight - element.scrollTop - element.clientHeight,
        viewportHeight: element.clientHeight,
      });
      setAwayKey(away ? visibleConversationKey : null);
    },
    [visibleConversationKey],
  );

  const cancelSettledTopLoad = useCallback(() => {
    if (settledTopLoadTimer.current === null) return;
    clearTimeout(settledTopLoadTimer.current);
    settledTopLoadTimer.current = null;
  }, []);

  const markUserScrolling = useCallback(() => {
    isUserScrolling.current = true;
    if (userScrollIdleTimer.current !== null) clearTimeout(userScrollIdleTimer.current);
    userScrollIdleTimer.current = setTimeout(() => {
      userScrollIdleTimer.current = null;
      isUserScrolling.current = false;
    }, USER_SCROLL_IDLE_MS);
  }, []);

  // Tag programmatic tail writes so the resulting scroll event skips layout
  // reads and user-scroll detection during streaming.
  const followTail = useCallback((element: HTMLDivElement) => {
    const previousScrollTop = element.scrollTop;
    const endScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    if (Math.abs(endScrollTop - previousScrollTop) > 1) {
      element.scrollTop = endScrollTop;
      lastScrollTop.current = endScrollTop;
      programmaticTailScrollTop.current = endScrollTop;
      return;
    }
    lastScrollTop.current = previousScrollTop;
  }, []);

  // Restore the logical row captured when the page was requested. The scroll
  // write is tagged so the resulting scroll event cannot masquerade as user
  // input or replace that logical row with a not-yet-measured DOM row.
  const restoreRetainedAnchor = useCallback(() => {
    const element = scrollRef.current;
    const anchor = viewportAnchor.current;
    if (!element || anchor === null) return;
    const previousScrollTop = element.scrollTop;
    const restored = restoreViewportAnchor(element, anchor, true, viewportLayoutRef?.current);
    viewportAnchor.current = restored.anchor;
    programmaticRestoreScrollTop.current =
      Math.abs(element.scrollTop - previousScrollTop) > 0.5 ? element.scrollTop : null;
  }, [scrollRef, viewportLayoutRef]);

  // History can arrive mid-gesture, ahead of the event for the reader's last
  // bit of scrolling. That distance is theirs: putting the anchor back where it
  // was captured would undo it.
  const restoreAnchorUnderReader = useCallback(() => {
    const element = scrollRef.current;
    const anchor = viewportAnchor.current;
    if (!element || anchor === null) return;
    const seenScrollTop =
      programmaticRestoreScrollTop.current ??
      viewportLayoutRef?.current?.scrollOffset?.() ??
      element.scrollTop;
    // Rows that turned out shorter can leave the old place past the new end.
    // The browser's pull back from there is not the reader's either.
    const maxScrollTop = element.scrollHeight - element.clientHeight;
    const scrolled = element.scrollTop - Math.min(seenScrollTop, maxScrollTop);
    viewportAnchor.current = { ...anchor, rowOffsetTop: anchor.rowOffsetTop - scrolled };
    viewportRestoreGeneration.current++;
    isRestoringViewport.current = false;
    expectedRestoredScrollTop.current = null;
    // A gesture under way has already released ownership and will not do it
    // again, so it must not be taken back.
    ownsPrependAnchor.current ||= !isUserScrolling.current && !isScrollbarHeld.current;
    restoreRetainedAnchor();
  }, [restoreRetainedAnchor, scrollRef, viewportLayoutRef]);

  useEffect(
    () => () => {
      cancelSettledTopLoad();
      if (userScrollIdleTimer.current !== null) {
        clearTimeout(userScrollIdleTimer.current);
        userScrollIdleTimer.current = null;
      }
    },
    [cancelSettledTopLoad, visibleConversationKey],
  );

  useEffect(() => {
    if (isLoadingOlder) return;
    isOlderRequestPending.current = false;
    pendingHistoryPrepend.current = null;
  }, [activeAppSessionId, isLoadingOlder, olderCursor]);

  // Scroll snapshots are current before a keyed transcript swap because every
  // user and programmatic scroll passes through onScroll.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !visibleConversationKey) return;
    const snapshot = scrollSnapshots.get(visibleConversationKey);
    pendingHistoryPrepend.current = null;
    viewportRestoreGeneration.current++;
    isRestoringViewport.current = false;
    expectedRestoredScrollTop.current = null;
    viewportAnchor.current = null;
    disclosureAnchor.current = null;
    ownsPrependAnchor.current = false;
    programmaticRestoreScrollTop.current = null;
    programmaticTailScrollTop.current = null;
    lastPrependCommitAt.current = 0;
    lastHydrationVersion.current = turnHydrationVersion;
    lastTranscriptLength.current = 0;
    const restored = restoreConversationScrollSnapshot(
      element,
      snapshot,
      viewportLayoutRef?.current,
    );
    isPinned.current = restored.pinned;
    lastScrollTop.current = element.scrollTop;
    programmaticRestoreScrollTop.current = element.scrollTop;
    viewportAnchor.current = restored.anchor;
    // A warm restore positions the anchor row by estimated heights; keep the
    // anchor owned so each refined measurement re-aligns it exactly, exactly
    // like a prepend settle. Genuine input releases ownership as usual.
    ownsPrependAnchor.current = !restored.pinned && restored.anchor !== null;
    if (activeAppSessionId) {
      reportedPinned.current = {
        conversationKey: visibleConversationKey,
        pinned: isPinned.current,
      };
      dispatch({
        type: 'TRANSCRIPT_VIEWPORT',
        appSessionId: activeAppSessionId,
        pinned: isPinned.current,
      });
    }
  }, [
    activeAppSessionId,
    dispatch,
    scrollRef,
    scrollSnapshots,
    viewportLayoutRef,
    visibleConversationKey,
  ]);

  const requestOlderHistory = useCallback(
    (limit: number = CONVERSATION_OLDER_HISTORY_PAGE_EVENT_LIMIT) => {
      if (!activeAppSessionId || !olderCursor || isLoadingOlder || isOlderRequestPending.current)
        return;
      isOlderRequestPending.current = true;
      const element = scrollRef.current;
      if (element && visibleConversationKey) {
        if (!isPinned.current)
          viewportAnchor.current = captureViewportAnchor(element, true, viewportLayoutRef?.current);
        pendingHistoryPrepend.current = {
          conversationKey: visibleConversationKey,
          requestedCursor: olderCursor,
          transcriptLength,
        };
      } else {
        pendingHistoryPrepend.current = null;
      }
      dispatch({ type: 'SESSION_HISTORY_LOADING_OLDER', appSessionId: activeAppSessionId });
      loadSessionHistory(activeAppSessionId, olderCursor, limit);
    },
    [
      dispatch,
      activeAppSessionId,
      isLoadingOlder,
      olderCursor,
      scrollRef,
      transcriptLength,
      visibleConversationKey,
    ],
  );

  const setPinned = useCallback(
    (pinned: boolean) => {
      isPinned.current = pinned;
      if (!activeAppSessionId || !visibleConversationKey) return;
      if (!shouldReportPinnedViewport(reportedPinned.current, visibleConversationKey, pinned)) {
        return;
      }
      reportedPinned.current = { conversationKey: visibleConversationKey, pinned };
      dispatch({ type: 'TRANSCRIPT_VIEWPORT', appSessionId: activeAppSessionId, pinned });
    },
    [activeAppSessionId, dispatch, visibleConversationKey],
  );

  // Capture-phase click: before React applies a disclosure toggle, remember
  // the clicked header's viewport position so the content-resize observer can
  // keep it under the cursor. Clicking a disclosure while pinned hands scroll
  // control to the reader: the feed stops following the tail until they
  // scroll back to the bottom. Wheel, touch, or any keydown releases the
  // anchor immediately.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const captureDisclosure = (event: MouseEvent) => {
      const button =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('button[aria-expanded]')
          : null;
      const byKeyboard = event.detail === 0;
      const anchor = captureDisclosureAnchor(element, button, Date.now(), byKeyboard);
      if (!anchor) return;
      disclosureAnchor.current = anchor;
      if (!isPinned.current) return;
      viewportAnchor.current = captureViewportAnchor(element, true, viewportLayoutRef?.current);
      setPinned(false);
    };
    const releaseDisclosure = () => {
      disclosureAnchor.current = null;
    };
    const yieldPrependAnchor = () => {
      ownsPrependAnchor.current = false;
    };
    const yieldPrependAnchorFromPointer = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-timeline-rail]')) return;
      ownsPrependAnchor.current = false;
    };
    const noteUserInput = () => {
      yieldPrependAnchor();
      releaseDisclosure();
      programmaticTailScrollTop.current = null;
    };
    const readScrollbarPointerDown = (event: PointerEvent) => {
      if (event.target !== element) return;
      noteUserInput();
      markUserScrolling();
      isScrollbarHeld.current = true;
    };
    const releaseScrollbar = () => {
      isScrollbarHeld.current = false;
    };
    // An upward wheel, or a finger dragging the transcript down, is the
    // earliest sign the reader wants to look back. Leave the tail before the
    // scroll lands, or streamed output can snap the view back down between the
    // gesture and its scroll event.
    const leaveTailToLookBack = (target: EventTarget | null) => {
      if (element.scrollTop <= 0 || !isPinned.current) return;
      if (nestedScrollerCanScrollUp(target, element)) return;
      viewportAnchor.current = captureViewportAnchor(element, true, viewportLayoutRef?.current);
      setPinned(false);
    };
    const readWheel = (event: WheelEvent) => {
      noteUserInput();
      if (event.deltaY < 0) leaveTailToLookBack(event.target);
    };
    let touchStartY: number | null = null;
    const readTouchStart = (event: TouchEvent) => {
      noteUserInput();
      touchStartY = event.touches.length === 1 ? event.touches[0].clientY : null;
    };
    const readTouchMove = (event: TouchEvent) => {
      if (touchStartY === null || event.touches.length !== 1) return;
      if (event.touches[0].clientY - touchStartY < TOUCH_SCROLL_SLOP_PX) return;
      touchStartY = null;
      leaveTailToLookBack(event.target);
    };
    element.addEventListener('click', captureDisclosure, true);
    element.addEventListener('pointerdown', readScrollbarPointerDown, { passive: true });
    element.addEventListener('wheel', readWheel, { passive: true });
    element.addEventListener('touchstart', readTouchStart, { passive: true });
    element.addEventListener('touchmove', readTouchMove, { passive: true });
    element.addEventListener('keydown', noteUserInput);
    const inputWindow = element.ownerDocument.defaultView;
    inputWindow?.addEventListener('pointerdown', yieldPrependAnchorFromPointer, true);
    inputWindow?.addEventListener('pointerup', releaseScrollbar, true);
    inputWindow?.addEventListener('pointercancel', releaseScrollbar, true);
    inputWindow?.addEventListener('wheel', yieldPrependAnchor, { capture: true, passive: true });
    inputWindow?.addEventListener('touchstart', yieldPrependAnchor, {
      capture: true,
      passive: true,
    });
    inputWindow?.addEventListener('keydown', yieldPrependAnchor, true);
    return () => {
      element.removeEventListener('click', captureDisclosure, true);
      element.removeEventListener('pointerdown', readScrollbarPointerDown);
      element.removeEventListener('wheel', readWheel);
      element.removeEventListener('touchstart', readTouchStart);
      element.removeEventListener('touchmove', readTouchMove);
      element.removeEventListener('keydown', noteUserInput);
      inputWindow?.removeEventListener('pointerdown', yieldPrependAnchorFromPointer, true);
      inputWindow?.removeEventListener('pointerup', releaseScrollbar, true);
      inputWindow?.removeEventListener('pointercancel', releaseScrollbar, true);
      inputWindow?.removeEventListener('wheel', yieldPrependAnchor, true);
      inputWindow?.removeEventListener('touchstart', yieldPrependAnchor, true);
      inputWindow?.removeEventListener('keydown', yieldPrependAnchor, true);
    };
  }, [markUserScrolling, scrollRef, setPinned, viewportLayoutRef]);

  const jumpToLatest = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    disclosureAnchor.current = null;
    viewportAnchor.current = null;
    ownsPrependAnchor.current = false;
    programmaticRestoreScrollTop.current = null;
    programmaticTailScrollTop.current = null;
    lastPrependCommitAt.current = 0;
    setPinned(true);
    setAwayKey(null);
    followTail(element);
  }, [followTail, scrollRef, setPinned]);

  // Execute a direct rail jump synchronously, leave the tail immediately, and
  // record the landed row's relative viewport offset (`targetOffset - actualTop`,
  // normally ~0) so slice hydration locks the jumped prompt in place instead of
  // snapping back to the bottom or top.
  const performJump = useCallback(
    (anchorId: string, scrollAction: () => void) => {
      const element = scrollRef.current;
      disclosureAnchor.current = null;
      setPinned(false);
      scrollAction();
      const rowId = `message:${anchorId}`;
      const actualTop = element?.scrollTop ?? 0;
      const targetOffset = viewportLayoutRef?.current?.rowContentOffset(rowId) ?? actualTop;
      ownsPrependAnchor.current = true;
      programmaticRestoreScrollTop.current = actualTop;
      lastScrollTop.current = actualTop;
      viewportAnchor.current = {
        rowId,
        rowOffsetTop: targetOffset - actualTop,
        scrollTop: actualTop,
        scrollHeight: element?.scrollHeight ?? 0,
      };
      if (element) {
        updateAway(element);
        rememberScrollSnapshot(scrollSnapshots, visibleConversationKey, {
          top: actualTop,
          pinned: false,
          anchor: viewportAnchor.current,
        });
      }
    },
    [scrollRef, scrollSnapshots, setPinned, updateAway, viewportLayoutRef, visibleConversationKey],
  );

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const scrollTop = element.scrollTop;
    const expectedTailTop = programmaticTailScrollTop.current;
    programmaticTailScrollTop.current = null;
    if (
      isPinned.current &&
      expectedTailTop !== null &&
      Math.abs(scrollTop - expectedTailTop) <= 2
    ) {
      programmaticRestoreScrollTop.current = null;
      lastScrollTop.current = scrollTop;
      rememberScrollSnapshot(scrollSnapshots, visibleConversationKey, {
        top: scrollTop,
        pinned: true,
        anchor: null,
      });
      return;
    }
    const scrollHeight = element.scrollHeight;
    const clientHeight = element.clientHeight;
    const distanceFromEnd = scrollHeight - scrollTop - clientHeight;
    const pinned = nextPinnedState({
      wasPinned: isPinned.current,
      previousScrollTop: lastScrollTop.current,
      scrollTop,
      distanceFromEnd,
    });
    lastScrollTop.current = scrollTop;
    setPinned(pinned);
    const away = isAwayFromLatest({ pinned, distanceFromEnd, viewportHeight: clientHeight });
    setAwayKey(away ? visibleConversationKey : null);
    const programmaticTop = programmaticRestoreScrollTop.current;
    programmaticRestoreScrollTop.current = null;
    const isProgrammaticRestore = isProgrammaticViewportRestoreScroll({
      scrollTop,
      ownsPrependAnchor: ownsPrependAnchor.current,
      restoreWriteScrollTop: programmaticTop,
      isRestoringViewport: isRestoringViewport.current,
      expectedRestoredScrollTop: expectedRestoredScrollTop.current,
    });
    if (isProgrammaticRestore) {
      // Restoration owns this write; keep the logical row captured before the prepend.
    } else if (
      isRestoringViewport.current &&
      shouldCancelViewportRestore(expectedRestoredScrollTop.current, scrollTop)
    ) {
      viewportRestoreGeneration.current++;
      isRestoringViewport.current = false;
      expectedRestoredScrollTop.current = null;
      viewportAnchor.current = isPinned.current
        ? null
        : captureViewportAnchor(element, true, viewportLayoutRef?.current);
    } else {
      viewportAnchor.current = viewportAnchorAfterScroll({
        element,
        anchor: viewportAnchor.current,
        isPinned: isPinned.current,
        isLoadingOlder,
        isRestoringViewport: isRestoringViewport.current,
        layout: viewportLayoutRef?.current,
      });
    }
    rememberScrollSnapshot(scrollSnapshots, visibleConversationKey, {
      top: scrollTop,
      pinned: isPinned.current,
      anchor: viewportAnchor.current,
    });

    // Every scroll event pushes the load out until the viewport settles, so a
    // page never prepends mid-flick.
    cancelSettledTopLoad();
    if (!isProgrammaticRestore) markUserScrolling();
    if (hasTurnOutline) {
      if (!isProgrammaticRestore) onVisibleViewportChange?.();
    } else if (
      activeAppSessionId &&
      shouldLoadOlderHistoryAtTop({
        scrollTop,
        hasOlderCursor: Boolean(olderCursor),
        isLoadingOlder,
      })
    ) {
      const settleMs = olderHistorySettleMs({
        scrollTop,
        nowMs: Date.now(),
        lastPrependCommitAtMs: lastPrependCommitAt.current,
      });
      settledTopLoadTimer.current = setTimeout(() => {
        settledTopLoadTimer.current = null;
        const settled = scrollRef.current;
        if (!settled || settled.scrollTop >= TOP_AUTO_LOAD_PX) return;
        requestOlderHistory(CONVERSATION_OLDER_HISTORY_PAGE_EVENT_LIMIT);
      }, settleMs);
    }
  }, [
    cancelSettledTopLoad,
    hasTurnOutline,
    markUserScrolling,
    activeAppSessionId,
    isLoadingOlder,
    olderCursor,
    onVisibleViewportChange,
    requestOlderHistory,
    scrollRef,
    scrollSnapshots,
    setPinned,
    viewportLayoutRef,
    visibleConversationKey,
  ]);

  // Prepending old history keeps the exact rendered row under the user's eyes
  // fixed in the same layout commit. The virtualizer supplies that row's offset
  // even when the row is outside the mounted window, so no multi-frame loop has
  // to fight the reader's momentum while estimates refine.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const pending = pendingHistoryPrepend.current;
    if (!element || pending?.conversationKey !== visibleConversationKey) return;
    const committedPrepend = didCommitRequestedHistoryPrepend({
      requestedCursor: pending.requestedCursor,
      currentCursor: olderCursor,
      previousTranscriptLength: pending.transcriptLength,
      transcriptLength,
    });
    if (!committedPrepend) return;
    lastPrependCommitAt.current = Date.now();
    pendingHistoryPrepend.current = null;
    if (isLoadingOlder || viewportAnchor.current === null || isPinned.current) return;
    restoreAnchorUnderReader();
  }, [
    isLoadingOlder,
    olderCursor,
    restoreAnchorUnderReader,
    scrollRef,
    transcriptLength,
    viewportLayoutRef,
    visibleConversationKey,
  ]);

  // Keep compensating after the prepend commit while dynamic chat content
  // settles. This applies equally to today's markdown/tool cards and future
  // interactive app blocks whose height changes after data or animation work.
  const contentResizeBindingRef = useRef<ActiveConversationContentResizeBinding | null>(null);
  const disposeContentResizeBinding = useCallback(() => {
    const binding = contentResizeBindingRef.current;
    if (!binding) return;
    contentResizeBindingRef.current = null;
    binding.observer.disconnect();
    if (binding.releaseFrame) cancelAnimationFrame(binding.releaseFrame);
    if (
      binding.ownedRestoreGeneration !== null &&
      viewportRestoreGeneration.current === binding.ownedRestoreGeneration
    ) {
      isRestoringViewport.current = false;
      expectedRestoredScrollTop.current = null;
    }
  }, []);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const content = element?.firstElementChild ?? null;
    if (typeof ResizeObserver === 'undefined' || !element || !content) {
      disposeContentResizeBinding();
      return;
    }
    if (
      !shouldBindConversationContentResize({
        binding: contentResizeBindingRef.current,
        element,
        content,
        conversationKey: visibleConversationKey,
      })
    )
      return;
    disposeContentResizeBinding();
    const binding: ActiveConversationContentResizeBinding = {
      element,
      content,
      conversationKey: visibleConversationKey,
      observer: new ResizeObserver(() => {
        const disclosure = disclosureAnchor.current;
        if (disclosure) {
          const action = disclosureAnchorDelta(element, disclosure, Date.now());
          if (action.mode === 'release') {
            disclosureAnchor.current = null;
          } else {
            if (action.mode === 'adjust') {
              element.scrollTop += action.delta;
              touchDisclosureAnchor(disclosure, Date.now());
            }
            // What it opened moved the rows after it, so the reader's place is new.
            if (!isPinned.current) {
              viewportAnchor.current = captureViewportAnchor(
                element,
                true,
                viewportLayoutRef?.current,
              );
            }
            return;
          }
        }
        if (
          !shouldCompensateConversationContentResize({
            isPinned: isPinned.current,
            isUserScrolling: isUserScrolling.current,
          })
        ) {
          return;
        }
        if (isPinned.current) {
          // ResizeObserver already runs once per frame after layout and before
          // paint; following the tail here avoids pushing scroll alignment into
          // a second animation frame and second paint/raster pass.
          followTail(element);
          return;
        }
        updateAway(element);
        if (viewportAnchor.current === null) return;
        const ownsRestore = !isRestoringViewport.current;
        const restoreGeneration = ownsRestore
          ? ++viewportRestoreGeneration.current
          : viewportRestoreGeneration.current;
        isRestoringViewport.current = true;
        const restored = restoreViewportAnchor(
          element,
          viewportAnchor.current,
          false,
          viewportLayoutRef?.current,
        );
        viewportAnchor.current = restored.anchor;
        expectedRestoredScrollTop.current = element.scrollTop;
        if (ownsRestore) {
          binding.ownedRestoreGeneration = restoreGeneration;
          if (binding.releaseFrame) cancelAnimationFrame(binding.releaseFrame);
          binding.releaseFrame = requestAnimationFrame(() => {
            binding.ownedRestoreGeneration = null;
            const action = deferredViewportRestoreAction(
              viewportRestoreGeneration.current,
              restoreGeneration,
              viewportAnchor.current !== null && !restored.didFindRow,
            );
            if (action === 'skip') return;
            if (action === 'retry' && viewportAnchor.current !== null) {
              const retried = restoreViewportAnchor(
                element,
                viewportAnchor.current,
                false,
                viewportLayoutRef?.current,
              );
              viewportAnchor.current = retried.didFindRow
                ? retried.anchor
                : captureViewportAnchor(element, true, viewportLayoutRef?.current);
              expectedRestoredScrollTop.current = element.scrollTop;
            }
            isRestoringViewport.current = false;
            expectedRestoredScrollTop.current = null;
          });
        }
      }),
      releaseFrame: 0,
      ownedRestoreGeneration: null,
    };
    contentResizeBindingRef.current = binding;
    binding.observer.observe(content);
    // The composer growing takes room from the viewport, which must not leave the tail either.
    binding.observer.observe(element);
  });
  useEffect(() => disposeContentResizeBinding, [disposeContentResizeBinding]);

  // Keep a pinned viewport aligned with virtualizer height growth in the same
  // frame before paint. The content ResizeObserver cannot do it: rows measure
  // inside it, and a resize it hears of from its own descendants' observers
  // arrives one painted frame late.
  const onListResize = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (ownsPrependAnchor.current && !isPinned.current && viewportAnchor.current !== null) {
      restoreRetainedAnchor();
      return;
    }
    if (!isPinned.current) {
      updateAway(element);
      return;
    }
    if (disclosureAnchor.current) return;
    followTail(element);
  }, [followTail, restoreRetainedAnchor, scrollRef, updateAway]);

  // When a random-access turn slice hydrates into real rows (replacing
  // height-estimated skeletons above or within the viewport), lock the current
  // viewport row in the exact same commit before paint so nothing jumps.
  useLayoutEffect(() => {
    if (turnHydrationVersion === lastHydrationVersion.current) return;
    lastHydrationVersion.current = turnHydrationVersion;
    const element = scrollRef.current;
    if (!element) return;
    if (isPinned.current && !isUserScrolling.current) {
      followTail(element);
      programmaticRestoreScrollTop.current = element.scrollTop;
      return;
    }
    restoreAnchorUnderReader();
  }, [followTail, restoreAnchorUnderReader, scrollRef, turnHydrationVersion]);

  // Pin cold history restores straight to the tail before paint; once the
  // content ResizeObserver is bound, live row growth follows the tail inside
  // that pre-paint callback without forcing a synchronous layout here.
  useLayoutEffect(() => {
    const previousLength = lastTranscriptLength.current;
    lastTranscriptLength.current = transcriptLength;
    const element = scrollRef.current;
    if (!element) return;
    if (isPinned.current && !isUserScrolling.current) {
      if (
        (previousLength === 0 && transcriptLength > 0) ||
        contentResizeBindingRef.current === null
      ) {
        followTail(element);
        if (previousLength === 0 && transcriptLength > 0) {
          programmaticRestoreScrollTop.current = element.scrollTop;
        }
      }
    } else if (!isPinned.current) {
      // Output landing below a reader who is not scrolling can carry them a
      // screen away from the tail.
      updateAway(element);
    }
  }, [followTail, scrollRef, transcriptLength, turnHydrationVersion, updateAway]);

  useEffect(() => {
    if (
      !activeAppSessionId ||
      !shouldReleaseConversationTranscript({
        isConversationLive,
        isLoadingOlder,
        isPinned: isPinned.current,
      })
    )
      return;
    dispatch({ type: 'TRANSCRIPT_RELEASE_VIEWPORT', appSessionId: activeAppSessionId });
  }, [activeAppSessionId, dispatch, isConversationLive, isLoadingOlder, retainedTranscriptLength]);

  const restoredSnapshot = visibleConversationKey
    ? scrollSnapshots.get(visibleConversationKey)
    : undefined;
  return {
    onScroll,
    onListResize,
    jumpToLatest,
    performJump,
    isAwayFromLatest: awayKey !== null && awayKey === visibleConversationKey,
    isPinnedRef: isPinned,
    requestOlderHistory,
    restoredScrollOffset: restoredSnapshot?.top,
    restoredPinned: restoredSnapshot?.pinned ?? true,
  };
}
