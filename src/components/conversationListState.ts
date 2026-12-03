import type { FeedItem } from './chatFeed';
import { feedRowId } from '../hooks/conversationViewportAnchor';

export const CONVERSATION_LIST_OVERSCAN = 8;
export const CONVERSATION_LIST_ESTIMATE_PX = 96;
export const CONVERSATION_LIST_GAP_PX = 16;
export const CONVERSATION_LIST_PIN_THRESHOLD_PX = 80;
// A width change arrives as a stream of resize entries: the context panel
// animates the transcript's right inset for 200ms, and a window drag emits one
// entry per frame. Rows are re-measured once the width has stopped moving.
export const CONVERSATION_LIST_WIDTH_SETTLE_MS = 240;
// Pre-measure guess so the first window exists before the scroller is observed; a wrong size only changes overscan until measure.
export const CONVERSATION_LIST_INITIAL_RECT = { width: 720, height: 900 } as const;

export function sameConversationItemKeys(
  previous: readonly FeedItem[],
  next: readonly FeedItem[],
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  // Iterators instead of indexed lookups: chunked rows back these arrays with
  // proxies, and a proxy get per row dominates the scan on long threads.
  const before = previous[Symbol.iterator]();
  const after = next[Symbol.iterator]();
  for (;;) {
    const left = before.next();
    const right = after.next();
    if (left.done || right.done) return true;
    if (left.value.key !== right.value.key) return false;
  }
}

export interface ConversationRowLookup {
  items: readonly FeedItem[];
  byMountKey: Map<string, number>;
  byViewportId: Map<string, number>;
  // Map values are relative to this offset, so a prepend can shift every
  // retained row by changing one number instead of rewriting both large maps.
  indexOffset: number;
}

function estimatedListSize(count: number): number {
  if (count <= 0) return 0;
  return count * CONVERSATION_LIST_ESTIMATE_PX + Math.max(0, count - 1) * CONVERSATION_LIST_GAP_PX;
}

export function estimatedListEndOffset(
  count: number,
  viewportHeight: number = CONVERSATION_LIST_INITIAL_RECT.height,
): number {
  return Math.max(0, estimatedListSize(count) - viewportHeight);
}

export function isConversationAtLatest(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  thresholdPx: number = CONVERSATION_LIST_PIN_THRESHOLD_PX,
): boolean {
  return scrollHeight - scrollTop - clientHeight < thresholdPx;
}

function deleteLookupRow(lookup: ConversationRowLookup, item: FeedItem): void {
  lookup.byMountKey.delete(item.key);
  lookup.byViewportId.delete(feedRowId(item));
}

function setLookupRow(lookup: ConversationRowLookup, item: FeedItem, index: number): void {
  const relativeIndex = index - lookup.indexOffset;
  lookup.byMountKey.set(item.key, relativeIndex);
  lookup.byViewportId.set(feedRowId(item), relativeIndex);
}

function retainLookupThroughPrepend(
  lookup: ConversationRowLookup,
  items: readonly FeedItem[],
): boolean {
  // The projector retains item object identity from the first safe user-turn
  // boundary. Scan only the new prefix for that boundary; every retained row
  // behind it is then shifted by the single lookup offset.
  for (let newIndex = 0; newIndex < items.length; newIndex += 1) {
    const item = items.at(newIndex);
    if (!item) continue;
    const oldRelativeIndex =
      lookup.byViewportId.get(feedRowId(item)) ?? lookup.byMountKey.get(item.key);
    if (oldRelativeIndex === undefined) continue;
    const oldIndex = oldRelativeIndex + lookup.indexOffset;
    if (lookup.items.at(oldIndex) !== item) continue;

    const shift = newIndex - oldIndex;
    if (shift < 0) return false;
    for (let index = 0; index < oldIndex; index += 1) {
      const obsolete = lookup.items.at(index);
      if (obsolete) deleteLookupRow(lookup, obsolete);
    }
    lookup.indexOffset += shift;
    for (let index = 0; index < newIndex; index += 1) {
      const prepended = items.at(index);
      if (prepended) setLookupRow(lookup, prepended, index);
    }
    lookup.items = items;
    return true;
  }
  return false;
}

function rebuildLookupSuffix(
  lookup: ConversationRowLookup,
  items: readonly FeedItem[],
  rebuiltFromIndex: number,
): void {
  const { byMountKey, byViewportId } = lookup;
  let start = Math.min(rebuiltFromIndex, lookup.items.length, items.length);
  if (lookup.items.at(0) !== items.at(0)) start = 0;
  // Projection can run more than once before a commit. Its rebuilt suffix has
  // new item identities; rewind through any earlier, uncommitted suffix too.
  while (start > 0 && lookup.items.at(start - 1) !== items.at(start - 1)) start -= 1;
  if (start === 0) {
    byMountKey.clear();
    byViewportId.clear();
    lookup.indexOffset = 0;
  } else {
    for (let index = start; index < lookup.items.length; index += 1) {
      const item = lookup.items.at(index);
      if (!item) continue;
      deleteLookupRow(lookup, item);
    }
  }
  for (let index = start; index < items.length; index += 1) {
    const item = items.at(index);
    if (!item) continue;
    setLookupRow(lookup, item, index);
  }
  lookup.items = items;
}

// Mutate only during commit: interrupted renders must not change find or anchor targets.
export function updateConversationRowLookup(
  previous: ConversationRowLookup | null,
  items: readonly FeedItem[],
  rebuiltFromIndex = 0,
  updateKind: 'full' | 'append' | 'prepend' = 'full',
): ConversationRowLookup {
  if (previous?.items === items) return previous;
  const lookup = previous ?? {
    items: [],
    byMountKey: new Map(),
    byViewportId: new Map(),
    indexOffset: 0,
  };
  if (previous && updateKind === 'prepend' && retainLookupThroughPrepend(lookup, items)) {
    return lookup;
  }
  rebuildLookupSuffix(lookup, items, rebuiltFromIndex);
  return lookup;
}

export function findConversationRowIndex(
  lookup: ConversationRowLookup,
  rowId: string,
): number | undefined {
  const relativeIndex = lookup.byViewportId.get(rowId) ?? lookup.byMountKey.get(rowId);
  return relativeIndex === undefined ? undefined : relativeIndex + lookup.indexOffset;
}

export function scrollMarginBetween(list: HTMLElement, scroll: HTMLElement): number {
  return list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
}

export interface ConversationRowSizeChange {
  start: number;
  size: number;
  key: string | number | bigint;
}

export interface ConversationRowSizeChangeHost {
  isScrolling: boolean;
  scrollDirection: 'forward' | 'backward' | null;
  scrollAdjustments: number;
  itemSizeCache: { has: (key: string | number | bigint) => boolean };
  scrollOffset: number | null;
}

// Mirrors TanStack's default, except user-driven scroll: estimate→actual must
// not write scrollTop while the wheel already owns it.
export function shouldAdjustConversationRowOnSizeChange(
  item: ConversationRowSizeChange,
  _delta: number,
  instance: ConversationRowSizeChangeHost,
): boolean {
  if (instance.isScrolling) return false;
  const scrollOffsetWithAdj = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
  const isFirstMeasure = !instance.itemSizeCache.has(item.key);
  if (isFirstMeasure) return item.start < scrollOffsetWithAdj;
  return item.start + item.size <= scrollOffsetWithAdj && instance.scrollDirection !== 'backward';
}

export function syncMeasureConversationList(
  list: HTMLElement,
  resizeItem: (index: number, size: number) => void,
  changedRows?: { items: readonly FeedItem[]; measured: WeakMap<Element, FeedItem> },
): void {
  for (let node = list.firstElementChild; node; node = node.nextElementSibling) {
    const row = node as HTMLElement;
    const index = Number(row.dataset.index);
    if (!Number.isInteger(index) || index < 0) continue;
    if (changedRows) {
      const item = changedRows.items.at(index);
      if (!item || changedRows.measured.get(node) === item) continue;
      changedRows.measured.set(node, item);
    }
    const size = Math.round(row.offsetHeight);
    resizeItem(index, size);
  }
}

export function nearestOverflowParent(start: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = start.parentElement;
  while (node) {
    const overflowY =
      node.style.overflowY ||
      (typeof getComputedStyle === 'function' ? getComputedStyle(node).overflowY : '');
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

// This window's echo of a prompt sent moments ago always enters with motion,
// whatever the projection reported: its row can be rebuilt (a tail regroup) in
// the same tick it appears, which the append detection cannot see. A new chat's
// seed and a persisted twin take over a bubble already on screen, so they hold
// still instead of entering twice.
const JUST_SENT_MS = 2_000;

export function shouldAnimateFeedRow(
  item: { key: string; type: string; event?: { id: string; author?: string; ts: number } },
  animateKeys: ReadonlySet<string>,
  enteredKeys: ReadonlySet<string>,
  now = Date.now(),
): boolean {
  if (enteredKeys.has(item.key)) return false;
  if (animateKeys.has(item.key)) return true;
  if (item.type !== 'message' || item.event?.author !== 'user') return false;
  if (!item.event.id.startsWith('local-')) return false;
  const age = now - item.event.ts;
  return age >= 0 && age < JUST_SENT_MS;
}
