import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';

import { transcriptEnding } from './transcriptEnding.js';

test("a stored transcript ends with its last turn's final reply", () => {
  let id = 0;
  const event = (
    kind: TranscriptEvent['kind'],
    text: string,
    extra: Partial<TranscriptEvent> = {},
  ): TranscriptEvent => ({
    id: String((id += 1)),
    appSessionId: 'chat',
    sourceSessionId: 'chat',
    role: 'primary',
    ts: id,
    kind,
    text,
    ...extra,
  });
  const answered = [
    event('text', 'First question', { author: 'user' }),
    event('text', 'An old answer'),
    event('text', 'Second question', { author: 'user' }),
    event('text', 'Let me look'),
    event('tool_call', 'Read'),
    event('text', 'A worker aside', { role: 'worker' }),
    event('text', 'The final answer'),
  ];
  assert.deepEqual(transcriptEnding(answered), { reply: 'The final answer', last: 'reply' });
  const wroteOn = [
    ...answered,
    event('text', 'One more thing', { author: 'user', steered: true }),
    event('text', 'That too'),
  ];
  assert.equal(transcriptEnding(wroteOn).reply, 'The final answer\n\nThat too');
  // A prompt still waiting on its reply shows no reply from an earlier turn.
  assert.deepEqual(
    transcriptEnding([...answered, event('text', 'And then?', { author: 'user' })]),
    {
      reply: '',
      last: 'prompt',
    },
  );
  assert.deepEqual(transcriptEnding([]), { reply: '' });
});
