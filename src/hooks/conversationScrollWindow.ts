import {
  captureViewportAnchor,
  restoreViewportAnchor,
  shouldCancelViewportRestore,
  type ConversationViewportLayout,
  type ViewportAnchor,
} from './conversationViewportAnchor';

export const TOP_AUTO_LOAD_PX = 480;
const MAX_SCROLL_SNAPSHOTS = 100;

export type ScrollDispatch = (
  action:
    | { type: 'TRANSCRIPT_VIEWPORT'; appSessionId: string; pinned: boolean }
    | { type: 'TRANSCRIPT_RELEASE_VIEWPORT'; appSessionId: string }
    | { type: 'SESSION_HISTORY_LOADING_OLDER'; appSessionId: string }
    | {
        type: 'CHILD_HISTORY_LOADING_OLDER';
        parentAppSessionId: string;
        childSessionId: string;
      }
    | {
        type: 'CHILD_TRANSCRIPT_VIEWPORT';
        parentAppSessionId: string;
        childSessionId: string;
        pinned: boolean;
      }
    | {
        type: 'CHILD_TRANSCRIPT_RELEASE_VIEWPORT';
        parentAppSessionId: string;
        childSessionId: string;
      },
) => void;

export interface PendingHistoryPrepend {
  conversationKey: string;
  requestedCursor: string;
  transcriptLength: number;
}

export interface ScrollSnapshot {
  top: number;
  pinned: boolean;
  anchor: ViewportAnchor | null;
}

export function rememberScrollSnapshot(
  snapshots: Map<string, ScrollSnapshot>,
  conversationKey: string | null,
  snapshot: ScrollSnapshot,
): void {
  if (!conversationKey) return;
  snapshots.delete(conversationKey);
  snapshots.set(conversationKey, snapshot);
  while (snapshots.size > MAX_SCROLL_SNAPSHOTS) {
    const oldest = snapshots.keys().next().value;
    if (typeof oldest !== 'string') return;
    snapshots.delete(oldest);
  }
}

// Close enough to the end to count as reading the tail; absorbs sub-pixel
// scroll offsets and a trackpad's last few pixels of momentum.
const TAIL_SLACK_PX = 8;

// Reaching the end rejoins the tail and moving up leaves it. Distance alone
// cannot decide: output landing before the follow write also fires scroll
// events with the reader far from the end.
export function nextPinnedState(options: {
  wasPinned: boolean;
  previousScrollTop: number;
  scrollTop: number;
  distanceFromEnd: number;
}): boolean {
  if (options.distanceFromEnd <= TAIL_SLACK_PX) return true;
  if (options.scrollTop < options.previousScrollTop) return false;
  return options.wasPinned;
}

// A wheel over command output or a diff scrolls that box first; only once it
// reaches its own top does the gesture move the transcript.
export function nestedScrollerCanScrollUp(target: EventTarget | null, root: Element): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== root; ) {
    if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) {
      const { overflowY } = getComputedStyle(node);
      if (overflowY === 'auto' || overflowY === 'scroll') return true;
    }
    node = node.parentElement;
  }
  return false;
}

// The way back to the tail is offered only once the reader is a full screen
// above it; a nudge up while reading the latest reply is not "away".
export function isAwayFromLatest(options: {
  pinned: boolean;
  distanceFromEnd: number;
  viewportHeight: number;
}): boolean {
  return !options.pinned && options.distanceFromEnd >= options.viewportHeight;
}

// Bottom-follow writes invalidate layout; tolerate a 1px tail gap without writing.
export function scrollConversationToTail(element: HTMLDivElement): void {
  const endScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  if (Math.abs(endScrollTop - element.scrollTop) > 1) element.scrollTop = endScrollTop;
}

export function restoreConversationScrollSnapshot(
  element: HTMLDivElement,
  snapshot: ScrollSnapshot | undefined,
  layout?: ConversationViewportLayout | null,
): { pinned: boolean; anchor: ViewportAnchor | null } {
  const pinned = snapshot?.pinned ?? true;
  if (pinned || !snapshot) scrollConversationToTail(element);
  else element.scrollTop = snapshot.top;
  if (pinned) return { pinned, anchor: null };
  const anchor = snapshot?.anchor
    ? restoreViewportAnchor(element, snapshot.anchor, true, layout).anchor
    : captureViewportAnchor(element, true, layout);
  return { pinned, anchor };
}

export function shouldReportPinnedViewport(
  reported: { conversationKey: string; pinned: boolean } | null,
  conversationKey: string,
  pinned: boolean,
): boolean {
  if (!reported) return true;
  return reported.conversationKey !== conversationKey || reported.pinned !== pinned;
}

export function pinnedViewportAction({
  appSessionId,
  childSessionId,
  pinned,
}: {
  appSessionId: string;
  childSessionId?: string;
  pinned: boolean;
}): Parameters<ScrollDispatch>[0] {
  if (childSessionId) {
    return {
      type: 'CHILD_TRANSCRIPT_VIEWPORT',
      parentAppSessionId: appSessionId,
      childSessionId,
      pinned,
    };
  }
  return {
    type: 'TRANSCRIPT_VIEWPORT',
    appSessionId,
    pinned,
  };
}

export function shouldReleaseConversationTranscript(options: {
  isConversationLive: boolean;
  isLoadingOlder: boolean;
  isPinned: boolean;
}): boolean {
  return !options.isConversationLive && !options.isLoadingOlder && options.isPinned;
}

// Programmatic restoration writes are not reader input. The prepend owner covers
// measurement-driven correction writes; exact targets cover deferred browser
// delivery after the reader has taken control again.
export function isProgrammaticViewportRestoreScroll(options: {
  scrollTop: number;
  ownsPrependAnchor: boolean;
  restoreWriteScrollTop: number | null;
  isRestoringViewport: boolean;
  expectedRestoredScrollTop: number | null;
}): boolean {
  if (options.ownsPrependAnchor) return true;
  if (
    options.restoreWriteScrollTop !== null &&
    Math.abs(options.scrollTop - options.restoreWriteScrollTop) <= 0.75
  )
    return true;
  return (
    options.isRestoringViewport &&
    !shouldCancelViewportRestore(options.expectedRestoredScrollTop, options.scrollTop)
  );
}

// Wait briefly for a first trackpad flick to settle, then shorten the settle
// delay while the reader is actively paging backward or resting at the top.
export const SCROLL_SETTLE_MS = 120;
export const CONTINUOUS_SCROLL_SETTLE_MS = 30;
const CONTINUOUS_PAGING_WINDOW_MS = 1_500;
const AT_TOP_SCROLL_PX = 2;

// Older history loads only once the reader has settled near the top: close
// enough to want more, with no page already on the way.
export function shouldLoadOlderHistoryAtTop(options: {
  scrollTop: number;
  hasOlderCursor: boolean;
  isLoadingOlder: boolean;
}): boolean {
  return options.hasOlderCursor && !options.isLoadingOlder && options.scrollTop < TOP_AUTO_LOAD_PX;
}

export function olderHistorySettleMs(options: {
  scrollTop: number;
  nowMs: number;
  lastPrependCommitAtMs: number;
}): number {
  const inContinuousPaging =
    options.lastPrependCommitAtMs > 0 &&
    options.nowMs - options.lastPrependCommitAtMs < CONTINUOUS_PAGING_WINDOW_MS;
  return options.scrollTop <= AT_TOP_SCROLL_PX || inContinuousPaging
    ? CONTINUOUS_SCROLL_SETTLE_MS
    : SCROLL_SETTLE_MS;
}

export function didCommitRequestedHistoryPrepend({
  requestedCursor,
  currentCursor,
  previousTranscriptLength,
  transcriptLength,
}: {
  requestedCursor: string;
  currentCursor: string | undefined;
  previousTranscriptLength: number;
  transcriptLength: number;
}): boolean {
  return requestedCursor !== currentCursor && transcriptLength > previousTranscriptLength;
}

export function applyConversationContentResize(
  element: HTMLDivElement,
  anchor: ViewportAnchor | null,
  isPinned: boolean,
  allowHeightFallback: boolean,
  layout?: ConversationViewportLayout | null,
):
  | { mode: 'follow-tail' | 'ignore'; anchor: ViewportAnchor | null; didFindRow: false }
  | { mode: 'preserve-anchor'; anchor: ViewportAnchor; didFindRow: boolean } {
  if (isPinned) {
    scrollConversationToTail(element);
    return { mode: 'follow-tail', anchor, didFindRow: false };
  }
  if (anchor === null) return { mode: 'ignore', anchor, didFindRow: false };
  const restored = restoreViewportAnchor(element, anchor, allowHeightFallback, layout);
  return { mode: 'preserve-anchor', ...restored };
}

export interface ConversationContentResizeBinding {
  element: HTMLDivElement;
  content: Element;
  conversationKey: string | null;
}

/**
 * The observer must follow the scroll container's live first child. That child
 * is swapped for empty-transcript states (welcome, restore, compose skeleton)
 * and keyed transcript swaps, so content identity decides rebinding even while
 * the transcript length stays zero.
 */
export function shouldBindConversationContentResize(options: {
  binding: ConversationContentResizeBinding | null;
  element: HTMLDivElement | null;
  content: Element | null;
  conversationKey: string | null;
}): boolean {
  if (!options.element || !options.content) return false;
  return (
    options.binding?.element !== options.element ||
    options.binding.content !== options.content ||
    options.binding.conversationKey !== options.conversationKey
  );
}

export interface DisclosureAnchor {
  element: HTMLElement;
  viewportTop: number;
  expiresAt: number;
}

// Long enough to cover the 240 ms expand transition plus a few frames of
// chunked body mounts; refreshed while resizes keep arriving.
const DISCLOSURE_ANCHOR_MS = 900;
const DISCLOSURE_SETTLE_MS = 400;

/**
 * A disclosure the reader just clicked owns the viewport while it opens or
 * closes: what they aimed at stays put instead of the feed snapping to the
 * tail or restoring a prose anchor behind their back. Captured during the
 * click's capture phase, before React applies the toggle.
 * A toggle under what it opens (a Show more) names that content with
 * `aria-controls`, and the content's top holds, so it grows and shrinks below
 * what the reader is looking at. Closing content whose top is scrolled away
 * holds the toggle instead, so the reader stays where they were. A keyboard
 * press also holds the toggle, which has focus, so focus never leaves the screen.
 */
export function captureDisclosureAnchor(
  container: HTMLElement,
  button: HTMLElement | null,
  now: number,
  byKeyboard = false,
): DisclosureAnchor | null {
  if (!button || !container.contains(button)) return null;
  const element = (byKeyboard ? null : heldContent(container, button)) ?? button;
  return {
    element,
    viewportTop: topWithin(container, element),
    expiresAt: now + DISCLOSURE_ANCHOR_MS,
  };
}

function heldContent(container: HTMLElement, button: HTMLElement): HTMLElement | null {
  const id = button.getAttribute('aria-controls');
  const content = id ? button.ownerDocument.getElementById(id) : null;
  if (!content || !container.contains(content)) return null;
  const closingScrolledAway =
    button.getAttribute('aria-expanded') === 'true' && topWithin(container, content) < 0;
  return closingScrolledAway ? null : content;
}

function topWithin(container: HTMLElement, element: HTMLElement): number {
  return element.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

export type DisclosureAnchorAction =
  | { mode: 'release' }
  | { mode: 'hold' }
  | { mode: 'adjust'; delta: number };

// Chunked body mounts keep resizing after the first adjustment; each applied
// adjustment extends the anchor's life until the panel settles.
export function touchDisclosureAnchor(anchor: DisclosureAnchor, now: number): void {
  anchor.expiresAt = now + DISCLOSURE_SETTLE_MS;
}

/**
 * The scrollTop adjustment that keeps the held element at its captured
 * viewport position. `hold` when it did not move (growth landed below it), `release` when the anchor expired or its element left the
 * DOM, `adjust` with the pixel delta otherwise.
 */
export function disclosureAnchorDelta(
  container: HTMLElement,
  anchor: DisclosureAnchor,
  now: number,
): DisclosureAnchorAction {
  if (now > anchor.expiresAt || !anchor.element.isConnected) return { mode: 'release' };
  const delta = topWithin(container, anchor.element) - anchor.viewportTop;
  return Math.abs(delta) <= 0.5 ? { mode: 'hold' } : { mode: 'adjust', delta };
}

export function shouldCompensateConversationContentResize(options: {
  isPinned: boolean;
  isUserScrolling: boolean;
}): boolean {
  return options.isPinned || !options.isUserScrolling;
}

export function deferredViewportRestoreAction(
  currentGeneration: number,
  restoreGeneration: number,
  shouldRetryAnchor: boolean,
): 'skip' | 'retry' | 'release' {
  if (currentGeneration !== restoreGeneration) return 'skip';
  return shouldRetryAnchor ? 'retry' : 'release';
}
