import test from 'node:test';
import assert from 'node:assert/strict';
import type { FeedItem } from './chatFeed';
import { projectFinalResponseKeys } from './messageFeedState';
import type { TranscriptEvent } from '@droidex/protocol';

function event(id: string, extra: Partial<TranscriptEvent> = {}): TranscriptEvent {
  return {
    id,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: 1,
    kind: 'text',
    ...extra,
  };
}

function message(id: string, author: 'user' | 'assistant'): FeedItem {
  return { type: 'message', key: id, event: event(id, { author, text: id }) };
}

test('live final-response keys keep their reference while the live key is unchanged', () => {
  const initial = [message('user-1', 'user'), message('answer-1', 'assistant')];
  const first = projectFinalResponseKeys(null, 'm:primary', initial, 'full');

  // A non-message tail append leaves the turn's final response key unchanged,
  // so chunks whose final-response display is unchanged stay memoized.
  const streamed = projectFinalResponseKeys(
    first,
    'm:primary',
    [...initial, { type: 'thinking', key: 'thinking-1', event: event('thinking-1') }],
    'append',
  );
  assert.equal(streamed.liveKeys, first.liveKeys);
  assert.equal(streamed.settledKeys, first.settledKeys);

  const answered = projectFinalResponseKeys(
    streamed,
    'm:primary',
    [...initial, message('answer-2', 'assistant')],
    'append',
  );
  assert.deepEqual([...answered.liveKeys], ['answer-2']);
  assert.notEqual(answered.liveKeys, streamed.liveKeys);
});
