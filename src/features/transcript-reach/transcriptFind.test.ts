import assert from 'node:assert/strict';
import test from 'node:test';

import type { FeedItem } from '../../components/chatFeed';
import type { TranscriptEvent } from '@droidex/protocol';
import { projectTranscriptSearchIndex } from './transcriptFind';

let seq = 0;
function ev(extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id: extra.id ?? `e${String(++seq)}`,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: seq,
    kind: 'text',
    ...extra,
  };
}

function message(id: string, text: string, author: 'user' | 'assistant' = 'assistant'): FeedItem {
  return { type: 'message', key: id, event: ev({ id, text, author }) };
}

test('append projection reuses unchanged haystacks instead of scanning on each keystroke', () => {
  const initial = [message('a', 'alpha'), message('b', 'beta')];
  const first = projectTranscriptSearchIndex(null, 'chat:primary', initial, 'full', 0);
  const nextItems = [...initial, message('c', 'gamma')];
  const second = projectTranscriptSearchIndex(first, 'chat:primary', nextItems, 'append', 2);
  assert.equal(second.rows[0], first.rows[0]);
  assert.equal(second.rows[1], first.rows[1]);
  assert.equal(second.rows[2]?.itemKey, 'c');
});
