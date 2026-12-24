import type { Virtualizer } from '@tanstack/react-virtual';
import type { FeedItem } from './chatFeed';
import { setRecent } from '../lib/recentValues';
import { feedRowId } from '../hooks/conversationViewportAnchor';

export const CONVERSATION_LIST_OVERSCAN = 5;
export const CONVERSATION_LIST_ESTIMATE_PX = 96;
export const CONVERSATION_LIST_GAP_PX = 16;
export const CONVERSATION_LIST_PIN_THRESHOLD_PX = 80;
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

const MAX_CACHED_CONVERSATION_SIZES = 24;
interface ConversationSizeSnapshot {
  width: number;
  sizes: Map<string, number>;
}
const conversationSizeSnapshots = new Map<string, ConversationSizeSnapshot>();
let scrollMarginByElement = new WeakMap<HTMLElement, number>();
let scrollBottomPaddingByElement = new WeakMap<HTMLElement, number>();

export function readConversationRowSizes(
  conversationKey: string | null | undefined,
  width: number,
): ReadonlyMap<string, number> | undefined {
  if (!conversationKey) return undefined;
  const entry = conversationSizeSnapshots.get(conversationKey);
  if (!entry) return undefined;
  if (width > 0 && entry.width > 0 && Math.abs(entry.width - width) >= 2) return undefined;
  setRecent(conversationSizeSnapshots, conversationKey, entry, MAX_CACHED_CONVERSATION_SIZES);
  return entry.sizes;
}

export function rememberConversationRowSizes(
  conversationKey: string | null | undefined,
  width: number,
  itemSizeCache: ReadonlyMap<string | number | bigint, number>,
): void {
  if (!conversationKey || itemSizeCache.size === 0) return;
  const existing = conversationSizeSnapshots.get(conversationKey);
  const sizes =
    existing && (width <= 0 || existing.width <= 0 || Math.abs(existing.width - width) < 2)
      ? existing.sizes
      : new Map<string, number>();
  for (const [key, value] of itemSizeCache) {
    if (typeof key === 'string' && value > 0) sizes.set(key, value);
  }
  setRecent(
    conversationSizeSnapshots,
    conversationKey,
    { width: width > 0 ? width : (existing?.width ?? 0), sizes },
    MAX_CACHED_CONVERSATION_SIZES,
  );
}

export function clearConversationRowSizeCache(): void {
  conversationSizeSnapshots.clear();
  scrollMarginByElement = new WeakMap();
  scrollBottomPaddingByElement = new WeakMap();
}

export function rememberScrollMarginPx(scroll: HTMLElement, marginPx: number): void {
  if (Number.isFinite(marginPx) && marginPx >= 0) {
    scrollMarginByElement.set(scroll, marginPx);
  }
}

export function initialScrollMarginGuess(scroll: HTMLElement | null): number {
  if (!scroll) return 0;
  const cached = scrollMarginByElement.get(scroll);
  if (cached !== undefined) return cached;
  if (scroll.clientHeight <= 0) return 0;
  const frame = scroll.firstElementChild;
  if (frame instanceof HTMLElement && typeof getComputedStyle === 'function') {
    const style = getComputedStyle(frame);
    const paddingTop = parseFloat(style.paddingTop);
    const paddingBottom = parseFloat(style.paddingBottom);
    if (Number.isFinite(paddingBottom) && paddingBottom >= 0) {
      scrollBottomPaddingByElement.set(scroll, Math.round(paddingBottom));
    }
    if (Number.isFinite(paddingTop) && paddingTop > 0) {
      const rounded = Math.round(paddingTop);
      scrollMarginByElement.set(scroll, rounded);
      return rounded;
    }
  }
  return 0;
}

export function initialScrollBottomPaddingGuess(scroll: HTMLElement | null): number {
  if (!scroll) return 0;
  const cached = scrollBottomPaddingByElement.get(scroll);
  if (cached !== undefined) return cached;
  if (scroll.clientHeight <= 0) return 0;
  const frame = scroll.firstElementChild;
  if (frame instanceof HTMLElement && typeof getComputedStyle === 'function') {
    const paddingBottom = parseFloat(getComputedStyle(frame).paddingBottom);
    if (Number.isFinite(paddingBottom) && paddingBottom >= 0) {
      const rounded = Math.round(paddingBottom);
      scrollBottomPaddingByElement.set(scroll, rounded);
      return rounded;
    }
  }
  return 0;
}

export function estimatedListEndOffset(
  source: number | readonly FeedItem[],
  viewportHeight: number = CONVERSATION_LIST_INITIAL_RECT.height,
  cachedSizes?: ReadonlyMap<string, number>,
): number {
  if (typeof source === 'number') {
    return Math.max(0, estimatedListSize(source) - viewportHeight);
  }
  if (source.length === 0) return 0;
  let total = Math.max(0, source.length - 1) * CONVERSATION_LIST_GAP_PX;
  for (const item of source) {
    total += cachedSizes?.get(item.key) ?? estimateConversationItemHeight(item);
  }
  return Math.max(0, total - viewportHeight);
}

// Estimate a row's rendered height from its item shape and text length before
// mount so virtual offsets, initial bottom scroll, prepends, and piano-rail
// jumps stay close to real layout instead of snapping from a flat 96px guess.
const MAX_ESTIMATE_SCAN_CHARS = 4_000;

function estimateWrappedLines(text: string, charsPerLine: number): number {
  const scanLen = Math.min(text.length, MAX_ESTIMATE_SCAN_CHARS);
  let lines = 1;
  let col = 0;
  for (let i = 0; i < scanLen; i += 1) {
    if (text.charCodeAt(i) === 10 || ++col >= charsPerLine) {
      lines += 1;
      col = 0;
    }
  }
  return text.length > scanLen ? lines + Math.ceil((text.length - scanLen) / charsPerLine) : lines;
}

// A prompt's bubble plus the air FeedRow gives a row that opens a turn.
function estimateMessageHeight(author: string | undefined, text: string): number {
  if (author === 'user') {
    return Math.max(90, Math.min(674, 70 + estimateWrappedLines(text, 68) * 22));
  }
  const scanText =
    text.length > MAX_ESTIMATE_SCAN_CHARS ? text.slice(0, MAX_ESTIMATE_SCAN_CHARS) : text;
  const fences = scanText.includes('```') ? Math.floor((scanText.split('```').length - 1) / 2) : 0;
  return Math.max(44, Math.min(2_400, 20 + estimateWrappedLines(text, 80) * 23 + fences * 32));
}

// A clamped report's five-line preview and its Show more (ReportClamp).
const CLAMPED_REPORT_HEIGHT = 160;

// The outline's estimate allows a turn 8px of air above it; a turn that follows
// another gets 40 (FeedRow).
const TURN_GAP_PX = 32;

const FIXED_ITEM_HEIGHT: Partial<Record<FeedItem['type'], number>> = {
  worked: 36,
  turnChanges: 28,
  pullRequest: 128,
  thinking: 36,
  status: 36,
  error: 36,
  diff: 44,
  child_session: 36,
  screen: 68,
  canvas_artifact: 160,
};

export function estimateConversationItemHeight(item: FeedItem): number {
  const fixed = FIXED_ITEM_HEIGHT[item.type];
  if (fixed !== undefined) return fixed;
  switch (item.type) {
    case 'message': {
      const height = estimateMessageHeight(item.event.author, item.event.text ?? '');
      return item.clamped ? Math.min(height, CLAMPED_REPORT_HEIGHT) : height;
    }
    case 'tools':
    case 'child_sessions':
      return Math.min(220, 12 + item.events.length * 30);
    case 'diffs':
      return Math.min(240, 16 + item.changes.length * 36);
    case 'generated_images':
      return item.images.length > 1 ? 172 : 280;
    case 'turn_skeleton':
      return item.outline.estimatedHeightPx + TURN_GAP_PX;
    default:
      return 44;
  }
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
  if (item.type === 'turn_skeleton') lookup.byMountKey.delete(item.outline.promptEventId);
  lookup.byViewportId.delete(feedRowId(item));
}

function setLookupRow(lookup: ConversationRowLookup, item: FeedItem, index: number): void {
  const relativeIndex = index - lookup.indexOffset;
  lookup.byMountKey.set(item.key, relativeIndex);
  if (item.type === 'turn_skeleton') {
    lookup.byMountKey.set(item.outline.promptEventId, relativeIndex);
  }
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
  index: number;
  start: number;
  size: number;
  key: string | number | bigint;
}

export interface ConversationRowSizeChangeHost {
  scrollAdjustments: number;
  itemSizeCache: { has: (key: string | number | bigint) => boolean };
  measurementsCache: readonly { start: number; key: string | number | bigint }[];
  scrollOffset: number | null;
  scrollRect: { height: number } | null;
  scrollDirection: 'forward' | 'backward' | null;
}

// Whether something the reader already saw is still in view under a row. A row
// that comes back at its remembered height never reaches the virtualizer's cache.
function isSeenRowBelow(
  index: number,
  { itemSizeCache, measurementsCache, scrollOffset, scrollRect }: ConversationRowSizeChangeHost,
  remembered: ReadonlyMap<unknown, number> | undefined,
): boolean {
  const viewportEnd = (scrollOffset ?? 0) + (scrollRect?.height ?? 0);
  for (let next = index + 1; next < measurementsCache.length; next += 1) {
    const { key, start } = measurementsCache[next];
    if (start >= viewportEnd) return false;
    if (itemSizeCache.has(key) || remembered?.has(key)) return true;
  }
  return false;
}

// A row above the fold takes its real height in the frame it mounts, so the
// scroll offset takes the difference in that same frame and what the reader sees
// stays put. That holds mid-scroll too: a wheel moves the view by its own
// distance, and nothing else may move it.
//
// A measured row that spans the fold grows below the reader and never shifts the
// view, except on the way up: the reader has seen what lies under it, so a
// picture or App settling there grows upward, and so does a row a fast wheel
// reached before it was measured. The last row still grows down, as it streams,
// and so do the rows of a place the reader jumped to, where nothing was seen yet.
export function shouldAdjustConversationRowOnSizeChange(
  item: ConversationRowSizeChange,
  _delta: number,
  instance: ConversationRowSizeChangeHost,
  remembered?: ReadonlyMap<unknown, number>,
): boolean {
  const scrollOffset = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
  const startsAbove = item.start < scrollOffset;
  const isGoingUp = instance.scrollDirection === 'backward';
  if (!instance.itemSizeCache.has(item.key))
    return startsAbove || (isGoingUp && isSeenRowBelow(item.index, instance, remembered));
  const isLast = item.index === instance.measurementsCache.length - 1;
  return startsAbove && (item.start + item.size <= scrollOffset || (isGoingUp && !isLast));
}

// Ref attachment must not force a row-by-row layout pass. The initial
// ResizeObserver entry arrives with the real border-box measurement.
export function measureConversationRow(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, Element>,
): number {
  if (entry) {
    return Math.round(entry.borderBoxSize[0].blockSize);
  }
  const index = instance.indexFromElement(element);
  const key = instance.options.getItemKey(index);
  return instance.itemSizeCache.get(key) ?? instance.options.estimateSize(index);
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
