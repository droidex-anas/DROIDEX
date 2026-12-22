import assert from 'node:assert/strict';
import test from 'node:test';
import {
  firstRowNotAboveViewport,
  restoreViewportAnchor,
  rowIntersectsViewport,
  shouldCancelViewportRestore,
  shouldCaptureViewportAnchorAfterScroll,
} from './conversationViewportAnchor';
import {
  applyConversationContentResize,
  captureDisclosureAnchor,
  disclosureAnchorDelta,
  touchDisclosureAnchor,
  didCommitRequestedHistoryPrepend,
  isAwayFromLatest,
  CONTINUOUS_SCROLL_SETTLE_MS,
  isProgrammaticViewportRestoreScroll,
  nextPinnedState,
  olderHistorySettleMs,
  SCROLL_SETTLE_MS,
  deferredViewportRestoreAction,
  shouldBindConversationContentResize,
  shouldCompensateConversationContentResize,
  shouldLoadOlderHistoryAtTop,
  shouldReleaseConversationTranscript,
  scrollConversationToTail,
} from './conversationScrollWindow';

const settledPinned = {
  isConversationLive: false,
  isLoadingOlder: false,
  isPinned: true,
};

test('disclosure anchoring captures, holds, adjusts both directions, and releases', () => {
  let top = 150;
  let connected = true;
  const button = {
    get isConnected() {
      return connected;
    },
    getBoundingClientRect: () => ({ top }),
    getAttribute: () => null,
  } as unknown as HTMLElement;
  const container = {
    contains: (element: HTMLElement) => element === button,
    getBoundingClientRect: () => ({ top: 100 }),
  } as unknown as HTMLElement;
  assert.equal(captureDisclosureAnchor(container, null, 0), null);
  assert.equal(captureDisclosureAnchor(container, {} as HTMLElement, 0), null);
  const anchor = captureDisclosureAnchor(container, button, 0);
  assert.ok(anchor);
  assert.deepEqual(disclosureAnchorDelta(container, anchor, 10), { mode: 'hold' });
  top = 190;
  assert.deepEqual(disclosureAnchorDelta(container, anchor, 10), { mode: 'adjust', delta: 40 });
  top = 120;
  assert.deepEqual(disclosureAnchorDelta(container, anchor, 10), { mode: 'adjust', delta: -30 });
  touchDisclosureAnchor(anchor, 850);
  assert.equal(anchor.expiresAt, 1250);
  assert.equal(disclosureAnchorDelta(container, anchor, 1000).mode, 'adjust');
  assert.equal(disclosureAnchorDelta(container, anchor, 1251).mode, 'release');
  connected = false;
  assert.equal(disclosureAnchorDelta(container, anchor, 1000).mode, 'release');
});

test('a conversation releases its transcript only when settled, bottom-pinned, and not paging', () => {
  assert.equal(shouldReleaseConversationTranscript(settledPinned), true);
  for (const blocker of [
    { isLoadingOlder: true },
    { isPinned: false },
    // Live primary and child conversations stay pinned in memory.
    { isConversationLive: true },
  ]) {
    assert.equal(
      shouldReleaseConversationTranscript({ ...settledPinned, ...blocker }),
      false,
      JSON.stringify(blocker),
    );
  }
});

test('user movement selects a fresh prepend anchor while older history is loading', () => {
  assert.equal(
    shouldCaptureViewportAnchorAfterScroll({
      isPinned: false,
      isLoadingOlder: true,
      isRestoringViewport: false,
    }),
    true,
  );
  assert.equal(
    shouldCaptureViewportAnchorAfterScroll({
      isPinned: false,
      isLoadingOlder: true,
      isRestoringViewport: true,
    }),
    false,
  );
});

test('active user movement cancels multi-frame viewport restoration', () => {
  assert.equal(shouldCancelViewportRestore(1_840, 1_840.4), false);
  assert.equal(shouldCancelViewportRestore(1_840, 1_920), true);
  assert.equal(shouldCancelViewportRestore(null, 1_920), false);
});

test('older history loads only near the top with a cursor and no page in flight', () => {
  const nearTop = { scrollTop: 0, hasOlderCursor: true, isLoadingOlder: false };
  assert.equal(shouldLoadOlderHistoryAtTop(nearTop), true);
  assert.equal(shouldLoadOlderHistoryAtTop({ ...nearTop, scrollTop: 479 }), true);
  assert.equal(shouldLoadOlderHistoryAtTop({ ...nearTop, scrollTop: 480 }), false);
  assert.equal(shouldLoadOlderHistoryAtTop({ ...nearTop, hasOlderCursor: false }), false);
  assert.equal(shouldLoadOlderHistoryAtTop({ ...nearTop, isLoadingOlder: true }), false);
});

test('continuous backward paging and resting at the hard top shorten the older-history settle delay', () => {
  assert.equal(
    olderHistorySettleMs({ scrollTop: 180, nowMs: 10_000, lastPrependCommitAtMs: 0 }),
    SCROLL_SETTLE_MS,
    'first near-top flick waits the full settle window',
  );
  assert.equal(
    olderHistorySettleMs({ scrollTop: 0, nowMs: 10_000, lastPrependCommitAtMs: 0 }),
    CONTINUOUS_SCROLL_SETTLE_MS,
    'resting at the hard top loads promptly',
  );
  assert.equal(
    olderHistorySettleMs({ scrollTop: 220, nowMs: 10_800, lastPrependCommitAtMs: 10_000 }),
    CONTINUOUS_SCROLL_SETTLE_MS,
    'subsequent pages during continuous scroll-back shorten the settle delay',
  );
  assert.equal(
    olderHistorySettleMs({ scrollTop: 220, nowMs: 12_000, lastPrependCommitAtMs: 10_000 }),
    SCROLL_SETTLE_MS,
    'a paused reader reverts to the standard settle delay',
  );
});

test('ordinary live appends do not start prepend restoration', () => {
  assert.equal(
    didCommitRequestedHistoryPrepend({
      requestedCursor: 'cursor-2',
      currentCursor: 'cursor-2',
      previousTranscriptLength: 240,
      transcriptLength: 241,
    }),
    false,
  );
  assert.equal(
    didCommitRequestedHistoryPrepend({
      requestedCursor: 'cursor-2',
      currentCursor: 'cursor-1',
      previousTranscriptLength: 240,
      transcriptLength: 289,
    }),
    true,
  );
});

test('anchor fallback ignores feed rows entirely below non-feed viewport content', () => {
  assert.equal(
    rowIntersectsViewport({
      viewportTop: 100,
      viewportBottom: 700,
      rowTop: 760,
      rowBottom: 920,
    }),
    false,
  );
  assert.equal(
    rowIntersectsViewport({
      viewportTop: 100,
      viewportBottom: 700,
      rowTop: 620,
      rowBottom: 780,
    }),
    true,
  );
});

test('anchor fallback locates a deep viewport row logarithmically', () => {
  let geometryReads = 0;
  const index = firstRowNotAboveViewport(
    10_000,
    (rowIndex) => {
      geometryReads += 1;
      return (rowIndex + 1) * 100;
    },
    543_210,
  );

  assert.equal(index, 5_432);
  assert.ok(geometryReads <= 14, `expected logarithmic reads, observed ${geometryReads}`);
});

test('tail following writes only when the bottom is beyond the pixel tolerance', () => {
  let scrollTop = 1_699.5;
  let writes = 0;
  const element = {
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      writes += 1;
      scrollTop = value;
    },
    scrollHeight: 2_400,
    clientHeight: 700,
  } as HTMLDivElement;

  scrollConversationToTail(element);
  assert.equal(writes, 0);
  scrollTop = 1_698.9;
  scrollConversationToTail(element);
  assert.equal(scrollTop, 1_700);
  assert.equal(writes, 1);
  scrollConversationToTail(element);
  assert.equal(writes, 1);
});

test('tail following does not rewrite a short transcript clamped at zero', () => {
  let writes = 0;
  const element = {
    get scrollTop() {
      return 0;
    },
    set scrollTop(_value: number) {
      writes += 1;
    },
    scrollHeight: 320,
    clientHeight: 700,
  } as HTMLDivElement;

  scrollConversationToTail(element);
  scrollConversationToTail(element);
  assert.equal(writes, 0);
});

test('content resize follows a pinned tail and preserves an unpinned row anchor', () => {
  const pinnedElement = {
    scrollTop: 100,
    scrollHeight: 2_400,
    clientHeight: 700,
  } as HTMLDivElement;
  const pinned = applyConversationContentResize(pinnedElement, null, true, false);
  assert.equal(pinned.mode, 'follow-tail');
  assert.equal(pinnedElement.scrollTop, 1_700);

  const unpinnedElement = { scrollTop: 1_000, scrollHeight: 2_500 } as HTMLDivElement;
  const unpinned = applyConversationContentResize(
    unpinnedElement,
    {
      rowId: 'message-42',
      rowOffsetTop: 50,
      scrollTop: 1_000,
      scrollHeight: 2_000,
    },
    false,
    true,
    { rowContentOffset: (rowId) => (rowId === 'message-42' ? 1_200 : undefined) },
  );

  assert.equal(unpinned.mode, 'preserve-anchor');
  assert.equal(unpinned.didFindRow, true);
  assert.equal(unpinnedElement.scrollTop, 1_150);
});

test('restore without a layout offset uses height fallback, not a mounted DOM row', () => {
  const row = {
    dataset: { feedRowId: 'message-42' },
    getBoundingClientRect: () => ({ top: 300 }),
  } as HTMLElement;
  const element = {
    scrollTop: 1_000,
    scrollHeight: 2_500,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelector: () => row,
    querySelectorAll: () => [row],
  } as unknown as HTMLDivElement;

  const restored = restoreViewportAnchor(
    element,
    {
      rowId: 'message-42',
      rowOffsetTop: 50,
      scrollTop: 1_000,
      scrollHeight: 2_000,
    },
    true,
  );

  assert.equal(restored.didFindRow, false);
  assert.equal(element.scrollTop, 1_500);
});

test('restore falls back to height delta when the layout misses the captured row', () => {
  const element = { scrollTop: 1_000, scrollHeight: 2_500 } as HTMLDivElement;
  const restored = restoreViewportAnchor(
    element,
    {
      rowId: 'message:gone',
      rowOffsetTop: 50,
      scrollTop: 1_000,
      scrollHeight: 2_000,
    },
    true,
    { rowContentOffset: () => undefined },
  );

  assert.equal(restored.didFindRow, false);
  assert.equal(element.scrollTop, 1_500);
});

test('virtual layout restore preserves an unpinned row when it is not mounted', () => {
  const element = { scrollTop: 400, scrollHeight: 12_000 } as HTMLDivElement;
  const restored = restoreViewportAnchor(
    element,
    {
      rowId: 'message:anchor',
      rowOffsetTop: 40,
      scrollTop: 400,
      scrollHeight: 8_000,
    },
    true,
    { rowContentOffset: (rowId) => (rowId === 'message:anchor' ? 3_200 : undefined) },
  );

  assert.equal(restored.didFindRow, true);
  assert.equal(element.scrollTop, 3_160);
  assert.equal(restored.anchor.rowId, 'message:anchor');
});

test('virtual layout restore keeps the captured row stable as measurements refine', () => {
  const element = { scrollTop: 1_000, scrollHeight: 5_000 } as HTMLDivElement;
  let contentOffset = 1_640;
  const layout = {
    rowContentOffset: (rowId: string) => (rowId === 'message:anchor' ? contentOffset : undefined),
  };
  const captured = {
    rowId: 'message:anchor',
    rowOffsetTop: 180,
    scrollTop: 1_000,
    scrollHeight: 4_200,
  };

  const prepended = restoreViewportAnchor(element, captured, true, layout);
  assert.equal(element.scrollTop, 1_460);
  assert.equal(prepended.anchor.rowOffsetTop, 180);

  // Variable-height rows above the anchor measure taller than their estimates.
  contentOffset = 2_120;
  const remeasured = restoreViewportAnchor(element, prepended.anchor, true, layout);
  assert.equal(element.scrollTop, 1_940);
  assert.equal(remeasured.anchor.rowOffsetTop, 180);

  const settled = restoreViewportAnchor(element, remeasured.anchor, true, layout);
  assert.equal(element.scrollTop, 1_940);
  assert.equal(settled.anchor.rowOffsetTop, 180);
});

test('restore synchronizes a collapsed top band before reading row offsets', () => {
  // Browser scroll anchoring has already followed the collapsing 128px band,
  // so the live scroll position no longer equals the captured logical position.
  const element = { scrollTop: 72, scrollHeight: 5_000 } as HTMLDivElement;
  let scrollMargin = 128;
  let syncCalls = 0;
  const restored = restoreViewportAnchor(
    element,
    {
      rowId: 'message:anchor',
      rowOffsetTop: -72,
      scrollTop: 200,
      scrollHeight: 4_000,
    },
    true,
    {
      syncScrollMargin: () => {
        syncCalls += 1;
        scrollMargin = 0;
      },
      rowContentOffset: (rowId) => (rowId === 'message:anchor' ? 4_480 + scrollMargin : undefined),
    },
  );

  assert.equal(syncCalls, 1);
  assert.equal(restored.didFindRow, true);
  assert.equal(element.scrollTop, 4_552);
});

test('restoration scrolls stay programmatic until genuine input takes ownership', () => {
  const base = {
    scrollTop: 1_500,
    ownsPrependAnchor: false,
    restoreWriteScrollTop: null,
    isRestoringViewport: false,
    expectedRestoredScrollTop: null,
  };

  assert.equal(isProgrammaticViewportRestoreScroll(base), false);
  assert.equal(
    isProgrammaticViewportRestoreScroll({ ...base, restoreWriteScrollTop: 1_500.4 }),
    true,
  );
  assert.equal(
    isProgrammaticViewportRestoreScroll({ ...base, ownsPrependAnchor: true, scrollTop: 1_920 }),
    true,
  );
  assert.equal(
    isProgrammaticViewportRestoreScroll({
      ...base,
      isRestoringViewport: true,
      expectedRestoredScrollTop: 1_500.5,
    }),
    true,
  );
  assert.equal(
    isProgrammaticViewportRestoreScroll({
      ...base,
      isRestoringViewport: true,
      expectedRestoredScrollTop: 1_420,
    }),
    false,
  );
});

test('content resize binding follows the live first child even with an empty transcript', () => {
  const container = {} as HTMLDivElement;
  const welcome = {} as Element;
  const composeSkeleton = {} as Element;
  const binding = { element: container, content: welcome, conversationKey: 'session-a' };
  const shouldBind = (
    current: typeof binding | null,
    content: Element | null,
    conversationKey: string,
    element: HTMLDivElement | null = container,
  ) => shouldBindConversationContentResize({ binding: current, element, content, conversationKey });

  // First bind while the transcript is still empty.
  assert.equal(shouldBind(null, welcome, 'session-a'), true);
  // Same child and conversation: nothing to rebind.
  assert.equal(shouldBind(binding, welcome, 'session-a'), false);
  // The conversation content element is swapped with the transcript still at
  // zero events; the observer must follow the replacement child.
  assert.equal(shouldBind(binding, composeSkeleton, 'session-a'), true);
  // A conversation switch rebinds even when the container keeps its child.
  assert.equal(shouldBind(binding, welcome, 'session-b'), true);
  // No container or child means nothing can be observed.
  assert.equal(shouldBind(null, null, 'session-a', null), false);
});

test('content resize compensation stays off during an unpinned user scroll', () => {
  const compensate = (isPinned: boolean, isUserScrolling: boolean) =>
    shouldCompensateConversationContentResize({ isPinned, isUserScrolling });
  assert.equal(compensate(false, true), false);
  assert.equal(compensate(true, true), true);
  assert.equal(compensate(false, false), true);
});

test('deferred content-resize restore skips when a newer owner took the generation', () => {
  assert.equal(deferredViewportRestoreAction(4, 3, true), 'skip');
  assert.equal(deferredViewportRestoreAction(3, 3, true), 'retry');
  assert.equal(deferredViewportRestoreAction(3, 3, false), 'release');
});

test('the feed follows the tail until the reader scrolls up, and rejoins at the end', () => {
  const at = (scrollTop: number, distanceFromEnd: number, wasPinned: boolean) =>
    nextPinnedState({ wasPinned, previousScrollTop: 500, scrollTop, distanceFromEnd });
  assert.equal(at(500, 240, true), true, 'output grew under a pinned reader');
  assert.equal(at(480, 240, true), false, 'the reader scrolled up');
  assert.equal(at(520, 200, false), false, 'scrolling down short of the end stays put');
  assert.equal(at(740, 4, false), true, 'reaching the end rejoins the tail');
});

test('the way back to the tail is offered only a full screen above it', () => {
  const away = (pinned: boolean, distanceFromEnd: number) =>
    isAwayFromLatest({ pinned, distanceFromEnd, viewportHeight: 700 });
  assert.equal(away(false, 300), false, 'a nudge up while reading the latest reply');
  assert.equal(away(false, 700), true, 'a screen above the tail');
  assert.equal(away(true, 900), false, 'output landed before the follow write');
});

test('a Show more holds the content it controls unless it closes content scrolled away', () => {
  let contentTop = 160;
  const content = { getBoundingClientRect: () => ({ top: contentTop }) } as HTMLElement;
  const toggle = (expanded: string) =>
    ({
      getBoundingClientRect: () => ({ top: 300 }),
      getAttribute: (name: string) => (name === 'aria-controls' ? 'preview' : expanded),
      ownerDocument: { getElementById: () => content },
    }) as unknown as HTMLElement;
  const container = {
    contains: () => true,
    getBoundingClientRect: () => ({ top: 100 }),
  } as unknown as HTMLElement;
  assert.equal(captureDisclosureAnchor(container, toggle('false'), 0)?.element, content);
  assert.equal(captureDisclosureAnchor(container, toggle('true'), 0)?.element, content);
  // A key press holds the focused toggle.
  assert.equal(captureDisclosureAnchor(container, toggle('false'), 0, true)?.viewportTop, 200);
  contentTop = 40;
  // Holds the toggle: its top 300 sits 200 below the container's 100.
  assert.equal(captureDisclosureAnchor(container, toggle('true'), 0)?.viewportTop, 200);
});
