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

const MAX_CACHED_CONVERSATION_SIZES = 24;
interface ConversationSizeSnapshot {
  width: number;
  sizes: Map<string, number>;
}
const conversationSizeSnapshots = new Map<string, ConversationSizeSnapshot>();
let lastKnownScrollMarginPx: number | null = null;
let lastKnownScrollBottomPaddingPx: number | null = null;

export function readConversationRowSizes(
  conversationKey: string | null | undefined,
  width: number,
): ReadonlyMap<string, number> | undefined {
  if (!conversationKey) return undefined;
  const entry = conversationSizeSnapshots.get(conversationKey);
  if (!entry) return undefined;
  if (width > 0 && entry.width > 0 && Math.abs(entry.width - width) >= 2) return undefined;
  conversationSizeSnapshots.delete(conversationKey);
  conversationSizeSnapshots.set(conversationKey, entry);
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
  conversationSizeSnapshots.delete(conversationKey);
  conversationSizeSnapshots.set(conversationKey, {
    width: width > 0 ? width : (existing?.width ?? 0),
    sizes,
  });
  while (conversationSizeSnapshots.size > MAX_CACHED_CONVERSATION_SIZES) {
    const oldest = conversationSizeSnapshots.keys().next().value;
    if (typeof oldest !== 'string') break;
    conversationSizeSnapshots.delete(oldest);
  }
}

export function clearConversationRowSizeCache(): void {
  conversationSizeSnapshots.clear();
  lastKnownScrollMarginPx = null;
  lastKnownScrollBottomPaddingPx = null;
}

export function rememberScrollMarginPx(marginPx: number): void {
  if (Number.isFinite(marginPx) && marginPx >= 0) {
    lastKnownScrollMarginPx = marginPx;
  }
}

export function initialScrollMarginGuess(scroll: HTMLElement | null): number {
  if (lastKnownScrollMarginPx !== null) return lastKnownScrollMarginPx;
  if (!scroll || scroll.clientHeight <= 0) return 0;
  const frame = scroll.firstElementChild;
  if (frame instanceof HTMLElement && typeof getComputedStyle === 'function') {
    const style = getComputedStyle(frame);
    const paddingTop = parseFloat(style.paddingTop);
    const paddingBottom = parseFloat(style.paddingBottom);
    if (Number.isFinite(paddingBottom) && paddingBottom >= 0) {
      lastKnownScrollBottomPaddingPx = Math.round(paddingBottom);
    }
    if (Number.isFinite(paddingTop) && paddingTop > 0) return Math.round(paddingTop);
  }
  return 0;
}

export function initialScrollBottomPaddingGuess(scroll: HTMLElement | null): number {
  if (lastKnownScrollBottomPaddingPx !== null) return lastKnownScrollBottomPaddingPx;
  if (!scroll || scroll.clientHeight <= 0) return 0;
  const frame = scroll.firstElementChild;
  if (frame instanceof HTMLElement && typeof getComputedStyle === 'function') {
    const paddingBottom = parseFloat(getComputedStyle(frame).paddingBottom);
    if (Number.isFinite(paddingBottom) && paddingBottom >= 0) {
      lastKnownScrollBottomPaddingPx = Math.round(paddingBottom);
      return lastKnownScrollBottomPaddingPx;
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

function estimateMessageHeight(author: string | undefined, text: string): number {
  if (author === 'user') {
    return Math.max(56, Math.min(640, 36 + estimateWrappedLines(text, 68) * 22));
  }
  const fences = text.includes('```') ? Math.floor((text.split('```').length - 1) / 2) : 0;
  return Math.max(44, Math.min(2_400, 20 + estimateWrappedLines(text, 80) * 23 + fences * 32));
}

const FIXED_ITEM_HEIGHT: Partial<Record<FeedItem['type'], number>> = {
  worked: 36,
  thinking: 36,
  status: 36,
  error: 36,
  diff: 44,
  child_session: 44,
  generated_image: 280,
  browser: 160,
  canvas_artifact: 160,
};

export function estimateConversationItemHeight(item: FeedItem): number {
  const fixed = FIXED_ITEM_HEIGHT[item.type];
  if (fixed !== undefined) return fixed;
  switch (item.type) {
    case 'message':
      return estimateMessageHeight(item.event.author, item.event.text ?? '');
    case 'tools':
      return Math.min(220, 12 + item.events.length * 30);
    case 'diffs':
      return Math.min(240, 16 + item.changes.length * 36);
    case 'turnChanges':
      // TurnChangesPanel opens expanded by default: 38px header + 30px per file row.
      return Math.min(1_200, 38 + item.files.length * 30);
    case 'child_sessions':
      return Math.min(220, 48 + item.events.length * 34);
    case 'turn_skeleton':
      return item.outline.estimatedHeightPx;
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
  // Read every dirty row height before writing back to the virtualizer;
  // directDomUpdates mutates transforms inside resizeItem, so interleaving
  // reads and writes forces a full style recalc and layout per row.
  const measurements: [number, number][] = [];
  for (let node = list.firstElementChild; node; node = node.nextElementSibling) {
    const row = node as HTMLElement;
    const index = Number(row.dataset.index);
    if (!Number.isInteger(index) || index < 0) continue;
    if (changedRows) {
      const item = changedRows.items.at(index);
      if (!item || changedRows.measured.get(node) === item) continue;
      changedRows.measured.set(node, item);
    }
    measurements.push([index, Math.round(row.offsetHeight)]);
  }
  for (const [index, size] of measurements) {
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
