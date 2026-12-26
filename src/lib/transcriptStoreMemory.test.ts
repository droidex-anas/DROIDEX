import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from '../hooks/useStore';
import type { TranscriptEvent } from '@droidex/protocol';
import { appendTranscriptEvents } from './transcriptStoreMemory';
import { textEvent } from '../test/textEvent';

const transcriptEvent = (
  id: string,
  appSessionId: string,
  overrides: Partial<TranscriptEvent> = {},
) => textEvent(id, { appSessionId, author: 'assistant', ...overrides });

test('a multi-session batch preserves published maps and untouched windows', () => {
  const state = appendTranscriptEvents(initialState, [
    transcriptEvent('a', 'session-a'),
    transcriptEvent('b', 'session-b'),
    transcriptEvent('c', 'session-c'),
  ]);
  const published = structuredClone(state.transcriptMutations);
  Object.freeze(state.transcripts);
  Object.freeze(state.transcriptMutations);
  Object.freeze(state.transcriptRetainedCost);
  const next = appendTranscriptEvents(state, [
    transcriptEvent('a2', 'session-a'),
    transcriptEvent('b2', 'session-b'),
  ]);
  assert.equal(state.transcripts['session-a'].length, 1);
  assert.deepEqual(state.transcriptMutations, published);
  assert.equal(next.transcripts['session-a'].length, 2);
  assert.equal(next.transcripts['session-b'].length, 2);
  assert.equal(next.transcripts['session-c'], state.transcripts['session-c']);
  assert.equal(next.transcriptMutations['session-c'], state.transcriptMutations['session-c']);
});
