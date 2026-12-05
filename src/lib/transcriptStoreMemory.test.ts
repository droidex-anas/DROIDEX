import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, type AppState } from '../hooks/useStore';
import type { TranscriptEvent } from '@droidex/protocol';
import { appendTranscriptEvent, appendTranscriptEvents } from './transcriptStoreMemory';
import { textEvent } from '../test/textEvent';

const transcriptEvent = (
  id: string,
  appSessionId: string,
  overrides: Partial<TranscriptEvent> = {},
) => textEvent(id, { appSessionId, author: 'assistant', ...overrides });

test('batched transcript appends merge events and publish exact mutations', () => {
  const firstText = transcriptEvent('text-1', 'session-a', { author: undefined, text: 'A' });
  const firstToolCall = transcriptEvent('tool-1', 'session-a', {
    author: undefined,
    kind: 'tool_call',
    toolUseId: 'tool-use-1',
    toolName: 'Read',
    toolArgs: { path: '/first' },
  });
  const state: AppState = {
    ...initialState,
    transcripts: { 'session-a': [firstText, firstToolCall] },
    transcriptRetainedCost: {},
  };
  const events: TranscriptEvent[] = [
    firstText,
    transcriptEvent('tool-part-2', 'session-a', {
      author: undefined,
      kind: 'tool_call',
      toolUseId: 'tool-use-1',
      toolArgs: { line: 12 },
      ts: 2,
    }),
    transcriptEvent('text-2', 'session-a', { author: undefined, text: 'B', ts: 3 }),
    transcriptEvent('session-b-1', 'session-b', { text: 'background', ts: 4 }),
    transcriptEvent('child-1', 'session-a', {
      sourceSessionId: 'child-a',
      role: 'worker',
      text: 'child output',
      ts: 5,
    }),
  ];

  const batched = appendTranscriptEvents(state, events);

  assert.deepEqual(
    batched.transcripts['session-a'].map((event) => event.id),
    ['text-1', 'tool-1', 'text-2', 'child-1'],
  );
  assert.deepEqual(batched.transcripts['session-a'][1]?.toolArgs, {
    path: '/first',
    line: 12,
  });
  assert.deepEqual(
    batched.transcripts['session-b'].map((event) => event.id),
    ['session-b-1'],
  );
  assert.deepEqual(batched.transcriptMutations, {
    'session-a': {
      revision: 1,
      baseRevision: 0,
      kind: 'append',
      previousLength: 2,
      firstChangedIndex: 1,
      primaryTextChangedIndex: 2,
    },
    'session-b': {
      revision: 1,
      baseRevision: 0,
      kind: 'append',
      previousLength: 0,
      firstChangedIndex: 0,
    },
  });
});

test('duplicate transcript events preserve state and mutation revision', () => {
  const retained = transcriptEvent('retained', 'session-a');
  const state = appendTranscriptEvent(initialState, retained);

  assert.equal(appendTranscriptEvent(state, retained), state);
  assert.equal(appendTranscriptEvents(state, [retained, retained]), state);
});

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
