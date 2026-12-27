import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTimelineAnchors } from '../hooks/useConversationTimeline';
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

test('incremental timeline reuse inspects only the current turn in a long chat, until a new prompt', () => {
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

  const nextTurn = projectTimelineAnchors(streamed, {
    conversationKey: 'app-1:primary',
    feedItems: [...streamedItems, message('prompt-5000', 'Next question', 'user')],
    projectionMode: 'incremental',
  });
  assert.equal(nextTurn.anchors.length, 5_001);
  assert.equal(nextTurn.anchors.at(-1)?.id, 'prompt-5000');
});
