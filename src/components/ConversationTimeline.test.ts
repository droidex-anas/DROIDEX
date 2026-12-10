import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  activeTimelineAnchorId,
  anchorIndexForPointerY,
  buildTimelineSlots,
  MAX_TIMELINE_SLOTS,
  projectTimelineAnchors,
  slotIndexForAnchor,
} from '../hooks/useConversationTimeline';
import type { FeedItem } from './chatFeed';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';

function message(
  id: string,
  text: string,
  author?: 'user',
): Extract<FeedItem, { type: 'message' }> {
  const event: TranscriptEvent = {
    id,
    appSessionId: 'app-1',
    sourceSessionId: 'app-1',
    role: 'primary',
    ts: Number(id.replace(/\D/g, '')),
    kind: 'text',
    text,
    author,
  };
  return { type: 'message', key: id, event };
}

test('Escape resets card hover truth so the next preview can close after both surfaces are left', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const keydownListeners = new Set<EventListener>();
  const window = {
    document,
    HTMLIFrameElement: class {},
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener(type: string, listener: EventListener) {
      if (type === 'keydown') keydownListeners.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      if (type === 'keydown') keydownListeners.delete(listener);
    },
  };
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  const pressEscape = () => {
    const event = {
      key: 'Escape',
      preventDefault() {},
      stopImmediatePropagation() {},
    } as unknown as Event;
    for (const listener of keydownListeners) listener(event);
  };

  const root = createRoot(container as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
  });
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  const { useTimelinePreview } = await import('./useTimelinePreview');
  const anchors = [
    { id: 'prompt-1', label: 'First question' },
    { id: 'prompt-2', label: 'Second question' },
  ];
  let preview!: ReturnType<typeof useTimelinePreview>;
  function Harness() {
    preview = useTimelinePreview(anchors);
    return null;
  }
  await act(async () => root.render(createElement(Harness)));
  const firstTick = {} as unknown as HTMLElement;
  const secondTick = {} as unknown as HTMLElement;

  await act(async () => preview.showPreview(firstTick, 'prompt-1'));
  await act(async () => preview.keepPreview());
  assert.equal(preview.previewTarget?.id, 'prompt-1');
  await act(async () => pressEscape());
  assert.equal(preview.previewTarget, null);

  await act(async () => preview.showPreview(secondTick, 'prompt-2'));
  await act(async () => preview.hidePreviewSoon());
  await act(async () => t.mock.timers.tick(100));
  assert.equal(
    preview.previewTarget,
    null,
    'the old card hover must not keep the next preview open after both surfaces are left',
  );
  assert.equal(preview.isPreviewOpen, false, 'the rail reveal hold is released');

  await act(async () => preview.showPreview(secondTick, 'prompt-2'));
  await act(async () => preview.keepPreview());
  await act(async () => preview.hidePreviewSoon());
  await act(async () => t.mock.timers.tick(100));
  assert.equal(preview.previewTarget?.id, 'prompt-2', 'a genuinely hovered card remains open');
  await act(async () => preview.leavePreview());
  await act(async () => t.mock.timers.tick(100));
  assert.equal(preview.previewTarget, null);
});

test('incremental assistant output reuses long timeline anchors until a prompt changes', () => {
  const firstPrompt = message('prompt-1', 'First question', 'user');
  const initial = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems: [firstPrompt, message('answer-1', 'Initial answer')],
    projectionMode: 'full',
  });
  const streamed = projectTimelineAnchors(initial, {
    conversationKey: 'app-1:primary',
    feedItems: [firstPrompt, message('answer-1', 'Initial answer plus more')],
    projectionMode: 'incremental',
  });

  assert.strictEqual(streamed.anchors, initial.anchors);

  const secondPrompt = message('prompt-2', 'Second question', 'user');
  const nextTurn = projectTimelineAnchors(streamed, {
    conversationKey: 'app-1:primary',
    feedItems: [firstPrompt, message('answer-1', 'Done'), secondPrompt],
    projectionMode: 'incremental',
  });
  assert.notStrictEqual(nextTurn.anchors, streamed.anchors);
  assert.deepEqual(
    nextTurn.anchors.map((anchor) => anchor.id),
    ['prompt-1', 'prompt-2'],
  );
});

test('timeline anchors preview the first reply under each prompt', () => {
  const projection = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems: [
      message('prompt-1', 'First question', 'user'),
      message('answer-1', 'Use **`npm test`**\n\nthen ship.'),
      message('answer-1b', 'A later note'),
      message('prompt-2', 'Second question', 'user'),
    ],
    projectionMode: 'full',
  });
  assert.deepEqual(
    projection.anchors.map((anchor) => anchor.reply),
    ['Use npm test then ship.', undefined],
  );
});

test('history rebuilds and conversation switches never reuse timeline anchors', () => {
  const currentPrompt = message('prompt-2', 'Current question', 'user');
  const initial = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems: [currentPrompt],
    projectionMode: 'full',
  });
  const prepended = projectTimelineAnchors(initial, {
    conversationKey: 'app-1:primary',
    feedItems: [message('prompt-1', 'Older question', 'user'), currentPrompt],
    projectionMode: 'full',
  });
  assert.deepEqual(
    prepended.anchors.map((anchor) => anchor.id),
    ['prompt-1', 'prompt-2'],
  );

  const switched = projectTimelineAnchors(prepended, {
    conversationKey: 'app-2:primary',
    feedItems: [currentPrompt],
    projectionMode: 'incremental',
  });
  assert.notStrictEqual(switched.anchors, prepended.anchors);
  assert.deepEqual(
    switched.anchors.map((anchor) => anchor.id),
    ['prompt-2'],
  );
});

test('prepended history reuses the anchor objects already on the rail', () => {
  const currentPrompt = message('prompt-2', 'Current question', 'user');
  const initial = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems: [currentPrompt],
    projectionMode: 'full',
  });
  const prepended = projectTimelineAnchors(initial, {
    conversationKey: 'app-1:primary',
    feedItems: [message('prompt-1', 'Older question', 'user'), currentPrompt],
    projectionMode: 'prepend',
  });

  assert.deepEqual(
    prepended.anchors.map((anchor) => anchor.id),
    ['prompt-1', 'prompt-2'],
  );
  assert.strictEqual(prepended.anchors[1], initial.anchors[0]);
});

test('the active timeline anchor resolves through virtual row offsets', () => {
  const anchors = [
    { id: 'prompt-1', label: 'One' },
    { id: 'prompt-2', label: 'Two' },
    { id: 'prompt-3', label: 'Three' },
  ];
  const offsets = new Map([
    ['prompt-1', 0],
    ['prompt-2', 1_000],
    ['prompt-3', 2_000],
  ]);
  const active = (scrollTop: number) =>
    activeTimelineAnchorId({
      anchors,
      scrollTop,
      viewportHeight: 800,
      rowContentOffset: (anchorId) => offsets.get(anchorId),
    });

  assert.equal(active(0), 'prompt-1');
  assert.equal(active(900), 'prompt-2');
  assert.equal(active(1_900), 'prompt-3');
  assert.equal(
    activeTimelineAnchorId({
      anchors,
      scrollTop: 0,
      viewportHeight: 800,
      rowContentOffset: () => undefined,
    }),
    null,
  );
});

test('the active timeline anchor is the earliest prompt in the top reading band', () => {
  const anchors = [
    { id: 'row-0', label: 'First' },
    { id: 'row-1', label: 'Second' },
    { id: 'row-2', label: 'Third' },
  ];
  const offsets = new Map([
    ['row-0', 0],
    ['row-1', 120],
    ['row-2', 240],
  ]);

  assert.equal(
    activeTimelineAnchorId({
      anchors,
      scrollTop: 0,
      viewportHeight: 800,
      rowContentOffset: (anchorId) => offsets.get(anchorId),
    }),
    'row-0',
  );
});

test('incremental timeline reuse inspects only the current turn in a long chat', () => {
  const feedItems: FeedItem[] = [];
  for (let index = 0; index < 5_000; index += 1) {
    feedItems.push(message(`prompt-${index}`, `Question ${index}`, 'user'));
    feedItems.push(message(`answer-${index}`, `Answer ${index}`));
  }
  const initial = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems,
    projectionMode: 'full',
  });
  const streamedItems = feedItems.slice();
  streamedItems[streamedItems.length - 1] = message('answer-4999', 'Answer 4999 continued');
  let itemReads = 0;
  const observedItems = new Proxy(streamedItems, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) itemReads += 1;
      return Reflect.get(target, property, receiver);
    },
  });

  const streamed = projectTimelineAnchors(initial, {
    conversationKey: 'app-1:primary',
    feedItems: observedItems,
    projectionMode: 'incremental',
  });

  assert.strictEqual(streamed.anchors, initial.anchors);
  assert.ok(itemReads <= 2, `expected a tail-only scan, observed ${itemReads} item reads`);
});

test('long timelines partition every prompt across bounded slots and scrub cleanly from start to end', () => {
  const shortSlots = buildTimelineSlots(6, MAX_TIMELINE_SLOTS);
  assert.equal(shortSlots.length, 6);
  assert.deepEqual(
    shortSlots.map((slot) => [slot.startIndex, slot.endIndex]),
    [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ],
  );

  const count = 220;
  const slots = buildTimelineSlots(count, MAX_TIMELINE_SLOTS);
  assert.equal(slots.length, MAX_TIMELINE_SLOTS);
  assert.equal(slots[0].startIndex, 0);
  assert.equal(slots[slots.length - 1].endIndex, count - 1);
  for (let i = 1; i < slots.length; i += 1) {
    assert.equal(slots[i].startIndex, slots[i - 1].endIndex + 1);
  }
  for (let anchorIndex = 0; anchorIndex < count; anchorIndex += 1) {
    const slotIndex = slotIndexForAnchor(anchorIndex, count, slots.length);
    assert.ok(
      anchorIndex >= slots[slotIndex].startIndex && anchorIndex <= slots[slotIndex].endIndex,
    );
  }

  assert.equal(anchorIndexForPointerY(90, 100, 144, count), 0);
  assert.equal(anchorIndexForPointerY(100, 100, 144, count), 0);
  assert.equal(anchorIndexForPointerY(172, 100, 144, count), 110);
  assert.equal(anchorIndexForPointerY(244, 100, 144, count), count - 1);
  assert.equal(anchorIndexForPointerY(300, 100, 144, count), count - 1);
});

test('turnOutline anchors stay reference-stable during hydration, append live prompts, and resolve missing offsets', () => {
  const outline: TranscriptTurnOutline[] = [
    {
      turnIndex: 0,
      promptEventId: 'u-0',
      startSeq: 100,
      endSeq: 199,
      estimatedHeightPx: 200,
      promptLines: 1,
      replyLines: 2,
      label: 'First',
    },
    {
      turnIndex: 1,
      promptEventId: 'u-1',
      startSeq: 200,
      endSeq: 299,
      estimatedHeightPx: 200,
      promptLines: 1,
      replyLines: 2,
      label: 'Second',
    },
    {
      turnIndex: 2,
      promptEventId: 'u-2',
      startSeq: 300,
      endSeq: 399,
      estimatedHeightPx: 200,
      promptLines: 1,
      replyLines: 2,
      label: 'Third',
    },
  ];
  const skeleton0: FeedItem = {
    type: 'turn_skeleton',
    key: 'turn-skeleton:u-0',
    outline: outline[0],
  };
  const skeleton1: FeedItem = {
    type: 'turn_skeleton',
    key: 'turn-skeleton:u-1',
    outline: outline[1],
  };
  const loadedTail = [message('u-2', 'Third', 'user'), message('a-2', 'Reply 2')];

  const initial = projectTimelineAnchors(undefined, {
    conversationKey: 'app-1:primary',
    feedItems: [skeleton0, skeleton1, ...loadedTail],
    projectionMode: 'full',
    turnOutline: outline,
  });
  assert.deepEqual(
    initial.anchors.map((a) => a.id),
    ['u-0', 'u-1', 'u-2'],
  );

  // Hydrating turn 0 in place must reuse the exact anchor array reference so the rail never reloads.
  const hydrated = projectTimelineAnchors(initial, {
    conversationKey: 'app-1:primary',
    feedItems: [
      message('u-0', 'First', 'user'),
      message('a-0', 'Reply 0'),
      skeleton1,
      ...loadedTail,
    ],
    projectionMode: 'full',
    turnOutline: outline,
  });
  assert.strictEqual(hydrated.anchors, initial.anchors);

  // Sending a new live prompt appends beyond the persisted outline.
  const withLive = projectTimelineAnchors(hydrated, {
    conversationKey: 'app-1:primary',
    feedItems: [
      message('u-0', 'First', 'user'),
      message('a-0', 'Reply 0'),
      skeleton1,
      ...loadedTail,
      message('local-live-3', 'Fourth live', 'user'),
    ],
    projectionMode: 'incremental',
    turnOutline: outline,
  });
  assert.deepEqual(
    withLive.anchors.map((a) => a.id),
    ['u-0', 'u-1', 'u-2', 'local-live-3'],
  );

  // Missing intermediate anchor offset falls back to nearest neighbor instead of breaking active tick tracking.
  const offsets = new Map<string, number>([
    ['u-0', 0],
    ['u-2', 800],
    ['local-live-3', 1200],
  ]);
  assert.equal(
    activeTimelineAnchorId({
      anchors: withLive.anchors,
      scrollTop: 850,
      viewportHeight: 400,
      rowContentOffset: (anchorId) => offsets.get(anchorId),
    }),
    'u-2',
  );
});

test('activeTimelineAnchorId locates an in-band anchor even after an unresolved gap', () => {
  const anchors = Array.from({ length: 8 }, (_, index) => ({
    id: `p-${String(index)}`,
    label: `Prompt ${String(index)}`,
  }));
  // Anchors 0..4 are above bandStart, anchor 5 is unresolved, anchor 6 is inside [bandStart, bandEnd].
  const offsets = new Map<string, number>([
    ['p-0', 0],
    ['p-1', 100],
    ['p-2', 200],
    ['p-3', 300],
    ['p-4', 400],
    ['p-6', 1_050],
    ['p-7', 1_500],
  ]);

  assert.equal(
    activeTimelineAnchorId({
      anchors,
      scrollTop: 1_000,
      viewportHeight: 600,
      rowContentOffset: (anchorId) => offsets.get(anchorId),
    }),
    'p-6',
  );
});

test('ConversationTimeline does not force layout reads during render', async () => {
  const { ConversationTimeline } = await import('./ConversationTimeline');
  let layoutReads = 0;
  const scrollEl = {
    get clientWidth() {
      layoutReads += 1;
      return 1_200;
    },
    get clientHeight() {
      layoutReads += 1;
      return 800;
    },
  } as unknown as HTMLDivElement;

  renderToStaticMarkup(
    createElement(ConversationTimeline, {
      scrollRef: { current: scrollEl },
      viewportLayoutRef: { current: null },
      anchors: [
        { id: 'p-1', label: 'One' },
        { id: 'p-2', label: 'Two' },
      ],
      onJumpToAnchor: () => undefined,
      measureRefreshRef: { current: () => undefined },
    }),
  );

  assert.equal(layoutReads, 0, 'initial render must defer viewport measurement to useLayoutEffect');
});
