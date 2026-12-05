import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';

import type { FeedItem } from './chatFeed';
import type { ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import { jumpSettlementAction } from './conversationJumpSettlement';
import {
  updateConversationRowLookup,
  type ConversationRowLookup,
  CONVERSATION_LIST_ESTIMATE_PX,
  CONVERSATION_LIST_GAP_PX,
  CONVERSATION_LIST_INITIAL_RECT,
  CONVERSATION_LIST_OVERSCAN,
  CONVERSATION_LIST_PIN_THRESHOLD_PX,
  estimatedListEndOffset,
  findConversationRowIndex,
  measureConversationRow,
  nearestOverflowParent,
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
  updateKind?: 'full' | 'append' | 'prepend';
  rebuiltFromItemIndex?: number;
  children: (item: FeedItem, index: number) => ReactNode;
  scrollElementRef?: RefObject<HTMLElement | null>;
  viewportLayoutRef?: RefObject<ConversationViewportLayout | null>;
  listRef?: RefObject<ConversationListHandle | null>;
  initialScrollOffset?: number;
  onMountedRowsChange?: (count: number) => void;
  /** The list's height changed, either during measurement or a commit-time size report. */
  onResize?: () => void;
  /** Mounted row measurements changed, including offset-only re-measurement. */
  onMeasure?: () => void;
}

export function ConversationList({
  items,
  updateKind = 'full',
  rebuiltFromItemIndex = 0,
  children,
  scrollElementRef,
  viewportLayoutRef,
  listRef,
  initialScrollOffset,
  onMountedRowsChange,
  onResize,
  onMeasure,
}: ConversationListProps) {
  const listElRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const lookupRef = useRef<ConversationRowLookup | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const onMountedRowsChangeRef = useRef(onMountedRowsChange);
  onMountedRowsChangeRef.current = onMountedRowsChange;
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const onMeasureRef = useRef(onMeasure);
  onMeasureRef.current = onMeasure;
  const totalSizeRef = useRef<number | null>(null);
  const measurementFingerprintRef = useRef('');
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
    estimateSize: () => CONVERSATION_LIST_ESTIMATE_PX,
    overscan: CONVERSATION_LIST_OVERSCAN,
    gap: CONVERSATION_LIST_GAP_PX,
    getItemKey: getVirtualItemKey,
    measureElement: measureConversationRow,
    scrollMargin,
    initialRect: CONVERSATION_LIST_INITIAL_RECT,
    initialOffset: initialScrollOffset ?? estimatedListEndOffset(items.length),
    scrollEndThreshold: CONVERSATION_LIST_PIN_THRESHOLD_PX,
    useFlushSync: false,
    directDomUpdates: true,
    onChange: (instance) => {
      const visibleRows = instance.getVirtualItems();
      onMountedRowsChangeRef.current?.(instance.getVirtualIndexes().length);
      settleJumpRef.current();
      const measurementFingerprint = visibleRows
        .map((row) => `${String(row.key)}:${String(row.size)}`)
        .join('|');
      if (measurementFingerprint !== measurementFingerprintRef.current) {
        measurementFingerprintRef.current = measurementFingerprint;
        onMeasureRef.current?.();
      }
      reportTotalSize(instance);
    },
  });

  virtualizerInstanceRef.current = virtualizer;
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = shouldAdjustConversationRowOnSizeChange;

  const syncScrollMargin = useConversationListLayout(listElRef, virtualizer, setScrollMargin);

  const setListNode = useCallback(
    (node: HTMLDivElement | null) => {
      listElRef.current = node;
      virtualizer.containerRef(node);
    },
    [virtualizer],
  );

  const virtualItems = virtualizer.getVirtualItems();

  // Count appends do not emit virtualizer onChange by themselves; their size
  // report must still reach tail following before paint.
  useLayoutEffect(() => {
    reportTotalSize(virtualizer);
  });

  useLayoutEffect(() => {
    onMountedRowsChangeRef.current?.(virtualItems.length);
  }, [virtualItems.length]);

  useLayoutEffect(
    () => () => {
      onMountedRowsChangeRef.current?.(0);
    },
    [],
  );

  const rowContentOffset = useCallback(
    (rowId: string): number | undefined => {
      const index = lookupRef.current && findConversationRowIndex(lookupRef.current, rowId);
      if (index == null) return undefined;
      virtualizer.getTotalSize();
      return virtualizer.measurementsCache[index]?.start;
    },
    [virtualizer],
  );
  useLayoutEffect(() => {
    if (!viewportLayoutRef) return;
    viewportLayoutRef.current = { rowContentOffset, syncScrollMargin };
    return () => {
      viewportLayoutRef.current = null;
    };
  }, [rowContentOffset, syncScrollMargin, viewportLayoutRef]);

  useImperativeHandle(
    listRef,
    (): ConversationListHandle => ({
      scrollToRow(rowId: string) {
        const index = lookupRef.current && findConversationRowIndex(lookupRef.current, rowId);
        if (index == null) return;
        jumpTargetKeyRef.current = rowId;
        virtualizer.scrollToIndex(index, { align: 'start' });
      },
      cancelScrollToRow() {
        jumpTargetKeyRef.current = null;
      },
    }),
    [virtualizer],
  );

  return (
    <div ref={hostRef}>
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
                top: 0,
                left: 0,
                width: '100%',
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
