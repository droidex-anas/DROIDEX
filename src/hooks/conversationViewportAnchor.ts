import type { FeedItem } from '../components/chatFeed';

export interface ViewportAnchor {
  rowId: string;
  rowOffsetTop: number;
  scrollTop: number;
  scrollHeight: number;
}

export interface ViewportAnchorRestore {
  anchor: ViewportAnchor;
  didFindRow: boolean;
}

export interface ConversationViewportLayout {
  rowContentOffset(rowId: string): number | undefined;
  viewportTopRow?(scrollTop: number): { rowId: string; contentOffset: number } | undefined;
  visibleItemRange?(): { startIndex: number; endIndex: number } | null;
  syncScrollMargin?(): void;
  /** Where the list last knew the scroller to be, its own corrections included. */
  scrollOffset?(): number | null;
}

export function feedItemTailId(item: FeedItem): string {
  if (item.type === 'worked') {
    // A labelled fold grows at its tail while its key stays put.
    if (item.label) return item.key;
    const tail = item.items.at(-1);
    return tail ? feedItemTailId(tail) : item.key;
  }
  if (item.type === 'tools' || item.type === 'child_sessions' || item.type === 'screen') {
    return item.events.at(-1)?.id ?? item.key;
  }
  if (item.type === 'diffs') {
    return item.changes.at(-1)?.event.id ?? item.key;
  }
  if (item.type === 'generated_images') return item.images.at(-1)?.event.id ?? item.key;
  if (item.type === 'turnChanges' || item.type === 'pullRequest') return item.tailEventId;
  if (item.type === 'turn_skeleton') return item.outline.promptEventId;
  return item.event.id;
}

// React keys preserve a group's component instance while live work appends, so
// composite keys intentionally start at the group's first event. Viewport
// anchoring has the opposite requirement during history prepend: an older page
// can extend that group backward, while its tail event remains unchanged.
export function feedRowId(item: FeedItem): string {
  const rowType =
    item.type === 'diffs' ? 'diff' : item.type === 'turn_skeleton' ? 'message' : item.type;
  return `${rowType}:${feedItemTailId(item)}`;
}

function anchorAt(element: HTMLDivElement, rowId: string, rowOffsetTop: number): ViewportAnchor {
  return {
    rowId,
    rowOffsetTop,
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
  };
}

export function rowIntersectsViewport({
  viewportTop,
  viewportBottom,
  rowTop,
  rowBottom,
}: {
  viewportTop: number;
  viewportBottom: number;
  rowTop: number;
  rowBottom: number;
}): boolean {
  return rowBottom > viewportTop + 1 && rowTop < viewportBottom - 1;
}

export function firstRowNotAboveViewport(
  rowCount: number,
  rowBottomAt: (index: number) => number,
  viewportTop: number,
): number {
  let low = 0;
  let high = rowCount;
  const cutoff = viewportTop + 1;

  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (rowBottomAt(middle) <= cutoff) low = middle + 1;
    else high = middle;
  }

  return low;
}

function feedRows(element: HTMLDivElement): NodeListOf<HTMLElement> {
  return element.querySelectorAll<HTMLElement>('[data-feed-row-id]');
}

function rowNearViewportTop(element: HTMLDivElement): HTMLElement | null {
  const root = element.getBoundingClientRect();
  const x = root.left + root.width / 2;
  for (const offset of [1, 8, 24, 48, 96]) {
    const y = Math.min(root.bottom - 1, root.top + offset);
    for (const candidate of document.elementsFromPoint(x, y)) {
      const row = candidate.closest<HTMLElement>('[data-feed-row-id]');
      if (row && element.contains(row)) return row;
    }
  }
  return null;
}

function measureRowOffsetTop(element: HTMLDivElement, row: HTMLElement): number {
  return row.getBoundingClientRect().top - element.getBoundingClientRect().top;
}

export function captureViewportAnchor(
  element: HTMLDivElement,
  allowFullScan = false,
  layout?: ConversationViewportLayout | null,
): ViewportAnchor | null {
  const layoutTop = layout?.viewportTopRow?.(element.scrollTop);
  if (layoutTop) {
    return anchorAt(element, layoutTop.rowId, layoutTop.contentOffset - element.scrollTop);
  }
  if (!allowFullScan) {
    const visibleRow = rowNearViewportTop(element);
    const visibleRowId = visibleRow?.dataset.feedRowId;
    return visibleRow && visibleRowId
      ? anchorAt(element, visibleRowId, measureRowOffsetTop(element, visibleRow))
      : null;
  }

  const rows = feedRows(element);
  const root = element.getBoundingClientRect();
  const visibleIndex = firstRowNotAboveViewport(
    rows.length,
    (index) => rows[index].getBoundingClientRect().bottom,
    root.top,
  );
  if (visibleIndex < rows.length) {
    const row = rows[visibleIndex];
    const rect = row.getBoundingClientRect();
    if (
      rowIntersectsViewport({
        viewportTop: root.top,
        viewportBottom: root.bottom,
        rowTop: rect.top,
        rowBottom: rect.bottom,
      })
    ) {
      const rowId = row.dataset.feedRowId;
      return rowId ? anchorAt(element, rowId, rect.top - root.top) : null;
    }
    return null;
  }

  if (rows.length === 0) return null;
  const fallback = rows[rows.length - 1];
  const rowId = fallback.dataset.feedRowId;
  return rowId ? anchorAt(element, rowId, fallback.getBoundingClientRect().top - root.top) : null;
}

export function restoreViewportAnchor(
  element: HTMLDivElement,
  anchor: ViewportAnchor,
  allowHeightFallback = true,
  layout?: ConversationViewportLayout | null,
): ViewportAnchorRestore {
  layout?.syncScrollMargin?.();
  const contentOffset = layout?.rowContentOffset(anchor.rowId);
  if (contentOffset !== undefined) {
    const nextScrollTop = Math.max(0, contentOffset - anchor.rowOffsetTop);
    if (Math.abs(element.scrollTop - nextScrollTop) > 0.5) element.scrollTop = nextScrollTop;
    return {
      anchor: anchorAt(element, anchor.rowId, contentOffset - element.scrollTop),
      didFindRow: true,
    };
  }

  if (allowHeightFallback) {
    const heightDelta = element.scrollHeight - anchor.scrollHeight;
    if (heightDelta !== 0) element.scrollTop = Math.max(0, anchor.scrollTop + heightDelta);
  }
  // Grouping can briefly replace the old row between React's commit and the
  // next layout frame. Keep its identity and desired viewport offset so a
  // follow-up frame can correct the coarse scrollHeight fallback precisely.
  return { anchor, didFindRow: false };
}

export function viewportAnchorAfterScroll({
  element,
  anchor,
  isPinned,
  isRestoringViewport,
  layout,
}: {
  element: HTMLDivElement;
  anchor: ViewportAnchor | null;
  isPinned: boolean;
  isRestoringViewport: boolean;
  layout?: ConversationViewportLayout | null;
}): ViewportAnchor | null {
  if (isPinned) return null;
  // A pending history request does not own the scroll position. Only active
  // restoration does, so genuine user movement selects a fresh row anchor.
  return isRestoringViewport ? anchor : captureViewportAnchor(element, false, layout);
}

export function shouldCancelViewportRestore(
  expectedScrollTop: number | null,
  currentScrollTop: number,
): boolean {
  return expectedScrollTop !== null && Math.abs(currentScrollTop - expectedScrollTop) > 0.75;
}
