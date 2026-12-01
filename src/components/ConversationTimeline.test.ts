import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeTimelineAnchorId,
  projectTimelineAnchors,
  rememberTimelineCapacityBlock,
  restoreStatusForConversationTimeline,
  shouldPrimeConversationTimeline,
} from '../hooks/useConversationTimeline';
import type { FeedItem } from './chatFeed';
import type { TranscriptEvent } from '@droidex/protocol';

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

test('timeline capacity blocks survive conversation switches', () => {
  let blocked = rememberTimelineCapacityBlock(new Set(), 'app-1:primary', true);
  blocked = rememberTimelineCapacityBlock(blocked, 'app-2:primary', false);

  assert.equal(blocked.has('app-1:primary'), true);
  assert.equal(blocked.has('app-2:primary'), false);
});

test('desktop timelines prime until initial restore settles', () => {
  const base = {
    isViewingChildSession: false,
    anchorCount: 5,
    targetAnchorCount: 12,
  };

  assert.equal(shouldPrimeConversationTimeline({ ...base, restoreStatus: undefined }), true);
  assert.equal(shouldPrimeConversationTimeline({ ...base, restoreStatus: 'loading' }), true);
  assert.equal(shouldPrimeConversationTimeline({ ...base, restoreStatus: 'paged' }), true);
  assert.equal(shouldPrimeConversationTimeline({ ...base, restoreStatus: 'loaded' }), false);
  assert.equal(shouldPrimeConversationTimeline({ ...base, restoreStatus: 'failed' }), false);
  assert.equal(
    shouldPrimeConversationTimeline({
      ...base,
      restoreStatus: 'paged',
      isTranscriptWindowAtCapacity: true,
    }),
    false,
  );
  assert.equal(
    shouldPrimeConversationTimeline({
      ...base,
      isViewingChildSession: true,
      restoreStatus: 'loading',
    }),
    false,
  );
});

test('embedded timelines treat their intentionally skipped restore as loaded', () => {
  assert.equal(restoreStatusForConversationTimeline(undefined, false), 'loaded');
  assert.equal(restoreStatusForConversationTimeline(undefined, true), 'loading');
  assert.equal(restoreStatusForConversationTimeline('paged', false), 'paged');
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
