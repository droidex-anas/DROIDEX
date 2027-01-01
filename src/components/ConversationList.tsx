import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { observeElementOffset, useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';

import type { FeedItem } from './chatFeed';
import { feedRowId, type ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import { jumpSettlementAction } from './conversationJumpSettlement';
import {
  updateConversationRowLookup,
  type ConversationRowLookup,
  CONVERSATION_LIST_ESTIMATE_PX,
  CONVERSATION_LIST_GAP_PX,
  CONVERSATION_LIST_INITIAL_RECT,
  CONVERSATION_LIST_OVERSCAN,
  CONVERSATION_LIST_PIN_THRESHOLD_PX,
  estimateConversationItemHeight,
  estimatedListEndOffset,
  findConversationRowIndex,
  initialScrollBottomPaddingGuess,
  initialScrollMarginGuess,
  measureConversationRow,
  nearestOverflowParent,
  readConversationRowSizes,
  rememberConversationRowSizes,
  shouldAdjustConversationRowOnSizeChange,
} from './conversationListState';
import { useConversationDragSelection } from './useConversationDragSelection';
import { useConversationListLayout } from './useConversationListLayout';
import { useConversationVirtualItemKey } from './useConversationVirtualItemKey';

export interface ConversationListHandle {
  scrollToRow: (rowId: string) => void;
  /** Yields jump settlement synchronously; jumping to the latest output must
      not race a re-scroll back to the jump target while it leaves the feed. */
  cancelScrollToRow: () => void;
}

interface ConversationListProps {
  items: readonly FeedItem[];
  conversationKey?: string | null;
  updateKind?: 'full' | 'append' | 'prepend';
  rebuiltFromItemIndex?: number;
  children: (item: FeedItem, index: number) => ReactNode;
  scrollElementRef?: RefObject<HTMLElement | null>;
  viewportLayoutRef?: RefObject<ConversationViewportLayout | null>;
  listRef?: RefObject<ConversationListHandle | null>;
  initialScrollOffset?: number;
  initialPinned?: boolean;
  onMountedRowsChange?: (count: number) => void;
  /** The list's height changed, either during measurement or a commit-time size report. */
  onResize?: () => void;
  /** Mounted row measurements changed, including offset-only re-measurement. */
  onMeasure?: () => void;
}

export function ConversationList({
  items,
  conversationKey,
  updateKind = 'full',
  rebuiltFromItemIndex = 0,
  children,
  scrollElementRef,
  viewportLayoutRef,
  listRef,
  initialScrollOffset,
  initialPinned = true,
  onMountedRowsChange,
  onResize,
  onMeasure,
}: ConversationListProps) {
  const listElRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const conversationKeyRef = useRef(conversationKey);
  conversationKeyRef.current = conversationKey;
  const lookupRef = useRef<ConversationRowLookup | null>(null);
  const [initialRect] = useState(() => {
    const el = scrollElementRef?.current;
    return el && el.clientWidth > 0 && el.clientHeight > 0
      ? { width: el.clientWidth, height: el.clientHeight }
      : CONVERSATION_LIST_INITIAL_RECT;
  });
  const [scrollMargin, setScrollMargin] = useState(() =>
    initialScrollMarginGuess(scrollElementRef?.current ?? null),
  );
  const didPositionInitialScrollRef = useRef(false);
  const onMountedRowsChangeRef = useRef(onMountedRowsChange);
  onMountedRowsChangeRef.current = onMountedRowsChange;
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const onMeasureRef = useRef(onMeasure);
  onMeasureRef.current = onMeasure;
  const totalSizeRef = useRef<number | null>(null);
  const mountedRowsCountRef = useRef<number | null>(null);
  const measurementsRef = useRef<unknown>(null);
  // The row a piano-rail jump is settling onto, keyed so a prepend cannot
  // re-point it at the wrong row. Cleared by genuine user input, by jumping to
  // the latest output, or when the conversation no longer holds the row.
  const jumpTargetKeyRef = useRef<string | null>(null);

  const getScrollElement = useCallback((): HTMLElement | null => {
    if (scrollElementRef?.current) return scrollElementRef.current;
    const host = hostRef.current;
    return host ? nearestOverflowParent(host) : null;
  }, [scrollElementRef]);

  const virtualizerInstanceRef = useRef<{
    scrollToIndex: (index: number, options: { align: 'start' }) => void;
  } | null>(null);
  // Re-align the jump target while row measurements refine. Correcting writes
  // the scroller directly, so the resulting scroll event re-enters the
  // virtualizer and the next check measures the row's real position again.
  const settleJump = useCallback(() => {
    const key = jumpTargetKeyRef.current;
    if (key === null) return;
    const scroll = getScrollElement();
    const list = listElRef.current;
    if (!scroll || !list) return;
    const index = lookupRef.current && findConversationRowIndex(lookupRef.current, key);
    const row =
      index != null ? list.querySelector<HTMLElement>(`[data-index="${String(index)}"]`) : null;
    const action = jumpSettlementAction({
      targetIndex: index ?? null,
      targetMounted: row !== null,
      rowViewportDeltaPx: row
        ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top
        : null,
      distanceFromEndPx: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight,
      pinThresholdPx: CONVERSATION_LIST_PIN_THRESHOLD_PX,
    });
    if (action.type === 'yield') {
      jumpTargetKeyRef.current = null;
    } else if (action.type === 'rescroll' && index != null) {
      virtualizerInstanceRef.current?.scrollToIndex(index, { align: 'start' });
    } else if (action.type === 'correct') {
      scroll.scrollTop += action.deltaPx;
    }
  }, [getScrollElement]);
  const settleJumpRef = useRef(settleJump);
  settleJumpRef.current = settleJump;

  // Any genuine input scrolling the feed yields jump ownership at once, so
  // the settlement never fights the reader.
  useLayoutEffect(() => {
    const scroll = getScrollElement();
    if (!scroll) return undefined;
    const yieldJump = () => {
      jumpTargetKeyRef.current = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
        yieldJump();
      }
    };
    scroll.addEventListener('wheel', yieldJump, { passive: true });
    scroll.addEventListener('pointerdown', yieldJump);
    scroll.addEventListener('touchstart', yieldJump, { passive: true });
    scroll.addEventListener('keydown', onKeyDown);
    return () => {
      scroll.removeEventListener('wheel', yieldJump);
      scroll.removeEventListener('pointerdown', yieldJump);
      scroll.removeEventListener('touchstart', yieldJump);
      scroll.removeEventListener('keydown', onKeyDown);
    };
  }, [getScrollElement]);

  useLayoutEffect(() => {
    lookupRef.current = updateConversationRowLookup(
      lookupRef.current,
      items,
      updateKind === 'append' ? rebuiltFromItemIndex : 0,
      updateKind,
    );
  }, [items, updateKind, rebuiltFromItemIndex]);

  const getItemKey = useCallback((index: number) => {
    return itemsRef.current[index]?.key ?? index;
  }, []);
  const getVirtualItemKey = useConversationVirtualItemKey(items);

  const rangeExtractor = useConversationDragSelection(
    listElRef,
    getScrollElement,
    items,
    getItemKey,
  );

  const cachedRowSizes = useMemo(
    () => readConversationRowSizes(conversationKey, initialRect.width),
    [conversationKey, initialRect.width],
  );
  const cachedRowSizesRef = useRef(cachedRowSizes);
  cachedRowSizesRef.current = cachedRowSizes;

  const estimateRowSize = useCallback((index: number) => {
    const item = itemsRef.current.at(index);
    if (!item) return CONVERSATION_LIST_ESTIMATE_PX;
    return cachedRowSizesRef.current?.get(item.key) ?? estimateConversationItemHeight(item);
  }, []);

  const [initialOffset] = useState(() => {
    if (!initialPinned && initialScrollOffset !== undefined) return initialScrollOffset;
    const end = estimatedListEndOffset(items, initialRect.height, cachedRowSizes);
    if (end <= 0) return 0;
    const bottomPadding = initialScrollBottomPaddingGuess(scrollElementRef?.current ?? null);
    return end + scrollMargin + bottomPadding;
  });

  const reportTotalSize = (instance: Virtualizer<HTMLElement, Element>) => {
    const totalSize = instance.getTotalSize();
    if (totalSize === totalSizeRef.current) return;
    totalSizeRef.current = totalSize;
    onResizeRef.current?.();
  };

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    rangeExtractor,
    estimateSize: estimateRowSize,
    overscan: CONVERSATION_LIST_OVERSCAN,
    gap: CONVERSATION_LIST_GAP_PX,
    getItemKey: getVirtualItemKey,
    measureElement: measureConversationRow,
    // The virtualizer keeps its last direction when a scroll event only echoes
    // its own correction. The reader did not move, so they are not going up: a
    // reply growing across the fold would otherwise correct itself upward forever.
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, isScrolling) => {
        const knownOffset = instance.scrollOffset;
        report(offset, isScrolling);
        if (instance.scrollOffset === knownOffset) instance.scrollDirection = null;
      }),
    scrollMargin,
    initialRect,
    initialOffset,
    scrollEndThreshold: CONVERSATION_LIST_PIN_THRESHOLD_PX,
    useFlushSync: false,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
    onChange: (instance) => {
      const mountedCount = instance.getVirtualIndexes().length;
      if (mountedCount !== mountedRowsCountRef.current) {
        mountedRowsCountRef.current = mountedCount;
        onMountedRowsChangeRef.current?.(mountedCount);
      }
      settleJumpRef.current();
      const measurements = instance.measurementsCache;
      if (measurements !== measurementsRef.current) {
        measurementsRef.current = measurements;
        onMeasureRef.current?.();
      }
      reportTotalSize(instance);
    },
  });

  virtualizerInstanceRef.current = virtualizer;
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, instance) =>
    shouldAdjustConversationRowOnSizeChange(item, delta, instance, cachedRowSizesRef.current);

  const syncScrollMargin = useConversationListLayout(listElRef, virtualizer, setScrollMargin);

  // Position the shared scroll container BEFORE TanStack Virtual's mount
  // layout effect (_willUpdate) reads scrollElement.scrollTop. Without this,
  // _willUpdate sees 0 or the previous chat's scrollTop, discards initialOffset,
  // mounts top rows for a frame, and causes a visible blank flash + recalc.
  const setListNode = useCallback(
    (node: HTMLDivElement | null) => {
      listElRef.current = node;
      virtualizer.containerRef(node);
      if (node && !didPositionInitialScrollRef.current) {
        didPositionInitialScrollRef.current = true;
        const scroll = getScrollElement();
        if (scroll) {
          scroll.scrollTop = initialPinned
            ? Math.max(0, scroll.scrollHeight - scroll.clientHeight)
            : Math.max(0, initialOffset);
        }
      }
    },
    [getScrollElement, initialOffset, initialPinned, virtualizer],
  );

  const virtualItems = virtualizer.getVirtualItems();

  // Count appends do not emit virtualizer onChange by themselves; their size
  // report must still reach tail following before paint.
  useLayoutEffect(() => {
    reportTotalSize(virtualizer);
  });

  useLayoutEffect(() => {
    mountedRowsCountRef.current = virtualItems.length;
    onMountedRowsChangeRef.current?.(virtualItems.length);
  }, [virtualItems.length]);

  useLayoutEffect(
    () => () => {
      const scrollWidth = getScrollElement()?.clientWidth ?? 0;
      rememberConversationRowSizes(
        conversationKeyRef.current,
        scrollWidth > 0 ? scrollWidth : initialRect.width,
        virtualizer.itemSizeCache,
      );
      mountedRowsCountRef.current = 0;
      onMountedRowsChangeRef.current?.(0);
    },
    [getScrollElement, initialRect.width, virtualizer],
  );

  const rowContentOffset = useCallback(
    (rowId: string): number | undefined => {
      const index = lookupRef.current && findConversationRowIndex(lookupRef.current, rowId);
      if (index == null) return undefined;
      // getTotalSize runs virtual-core's memoized getMeasurements(), staying O(1)
      // while clean and refreshing measurementsCache after resizes or margin syncs.
      virtualizer.getTotalSize();
      return virtualizer.measurementsCache.at(index)?.start;
    },
    [virtualizer],
  );
  const viewportTopRow = useCallback(
    (scrollTop: number): { rowId: string; contentOffset: number } | undefined => {
      const currentItems = itemsRef.current;
      if (currentItems.length === 0) return undefined;
      const candidate = virtualizer.getVirtualItemForOffset(scrollTop + 1);
      if (!candidate) return undefined;
      const measurements = virtualizer.measurementsCache;
      const viewportHeight = virtualizer.scrollRect?.height ?? 0;
      const nextStartsWithin = (index: number, height: number) =>
        (measurements.at(index + 1)?.start ?? Infinity) < scrollTop + height;
      let index = candidate.index;
      // The reader's place is the row they are reading. One that is almost
      // scrolled away gives it to the next, as it can still change height, and a
      // placeholder always does.
      if (candidate.start < scrollTop && nextStartsWithin(index, viewportHeight / 4)) index += 1;
      while (
        currentItems.at(index)?.type === 'turn_skeleton' &&
        nextStartsWithin(index, viewportHeight)
      )
        index += 1;
      const item = currentItems.at(index);
      const measurement = measurements.at(index);
      if (!item || !measurement) return undefined;
      return { rowId: feedRowId(item), contentOffset: measurement.start };
    },
    [virtualizer],
  );
  const visibleItemRange = useCallback(() => virtualizer.range, [virtualizer]);
  useLayoutEffect(() => {
    if (!viewportLayoutRef) return;
    viewportLayoutRef.current = {
      rowContentOffset,
      viewportTopRow,
      visibleItemRange,
      syncScrollMargin,
      scrollOffset: () => virtualizer.scrollOffset,
    };
    return () => {
      viewportLayoutRef.current = null;
    };
  }, [
    rowContentOffset,
    syncScrollMargin,
    viewportLayoutRef,
    viewportTopRow,
    virtualizer,
    visibleItemRange,
  ]);

  useImperativeHandle(
    listRef,
    (): ConversationListHandle => ({
      scrollToRow(rowId: string) {
        const index = lookupRef.current && findConversationRowIndex(lookupRef.current, rowId);
        if (index == null) return;
        jumpTargetKeyRef.current = rowId;
        virtualizer.scrollToIndex(index, { align: 'start' });
        // Notify TanStack Virtual's scroll listener synchronously instead of
        // waiting for the browser's async scroll event, so the jumped-to rows
        // mount before the very first paint instead of flashing a blank frame.
        getScrollElement()?.dispatchEvent(new Event('scroll'));
      },
      cancelScrollToRow() {
        jumpTargetKeyRef.current = null;
      },
    }),
    [getScrollElement, virtualizer],
  );

  return (
    // Its own layer, so a raised row does not cover what stands over the chat.
    <div ref={hostRef} className="isolate">
      <div ref={setListNode} style={{ width: '100%', position: 'relative' }}>
        {virtualItems.map((virtualRow) => {
          const item = items.at(virtualRow.index);
          if (!item) return null;
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              // Rows are positioned siblings, so a later row paints over the
              // one before it. A message's copy control floats in the row gap
              // and would sit under the next row; the hovered row rises above,
              // and stays raised for the control's 300ms hide delay so it
              // fades instead of dropping behind the next row.
              className="z-0 [transition:z-index_0s_300ms] hover:z-10 hover:[transition-delay:0s] focus-within:z-10 focus-within:[transition-delay:0s]"
              style={{
                position: 'absolute',
                left: 0,
                width: '100%',
                contain: 'layout style',
              }}
            >
              {children(item, virtualRow.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
