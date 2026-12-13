import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanStepsSelector } from './TurnSteps';
import { initialState, reducer } from '../../hooks/useStore';
import { withUpdatedTranscript } from '../../lib/transcriptStoreMemory';
import { textEvent } from '../../test/textEvent';

test('plan selection retains steps across text deltas, other sources and partial updates', () => {
  for (const childSessionId of [null, 'child']) {
    const todo = textEvent('todo', {
      appSessionId: 's1',
      sourceSessionId: childSessionId ?? 's1',
      role: childSessionId ? 'worker' : 'primary',
      kind: 'tool_call',
      toolName: 'TodoWrite',
      toolArgs: { todos: '1. [in_progress] Ship it' },
    });
    const select = createPlanStepsSelector('s1', childSessionId);
    let state = reducer(initialState, { type: 'SESSION_TRANSCRIPT', event: todo });
    const initial = select(state);
    assert.deepEqual(initial, [{ status: 'in_progress', text: 'Ship it' }]);
    const irrelevantEvents = [
      { ...todo, id: 'text', kind: 'text' as const, text: 'streaming' },
      { ...todo, id: 'delta', kind: 'text' as const, text: ' more' },
      { ...todo, id: 'other-session', appSessionId: 's2' },
      { ...todo, id: 'other-source', sourceSessionId: 'other', role: 'worker' as const },
      { ...todo, id: 'partial', toolArgs: {} },
    ];
    for (const event of irrelevantEvents) {
      state = reducer(state, { type: 'SESSION_TRANSCRIPT', event });
      assert.equal(select(state), initial);
    }
  }
});

test('plans follow prepends, earlier streamed tool corrections, explicit clears and resets', () => {
  for (const childSessionId of [null, 'child']) {
    const todo = textEvent('todo', {
      appSessionId: 's1',
      sourceSessionId: childSessionId ?? 's1',
      role: childSessionId ? 'worker' : 'primary',
      kind: 'tool_call',
      toolName: 'TodoWrite',
      toolUseId: 'todo-1',
      toolArgs: { todos: '1. [pending] Older plan' },
    });
    const select = createPlanStepsSelector('s1', childSessionId);
    let state = reducer(initialState, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...todo, id: 'partial', toolArgs: {} },
    });
    assert.deepEqual(select(state), []);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...todo, id: 'text', kind: 'text', text: 'streaming' },
    });
    const recent = state.transcripts.s1;
    state = withUpdatedTranscript(state, 's1', [{ ...todo, toolUseId: 'older' }, ...recent], 0, {
      mutation: {
        kind: 'prepend',
        previousLength: recent.length,
        firstChangedIndex: 0,
        insertedCount: 1,
      },
    });
    assert.deepEqual(select(state), [{ status: 'pending', text: 'Older plan' }]);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...todo, id: 'correction', toolArgs: { todos: '1. [completed] Current plan' } },
    });
    assert.deepEqual(select(state), [{ status: 'completed', text: 'Current plan' }]);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...todo, id: 'clear', toolArgs: { todos: '' } },
    });
    assert.deepEqual(select(state), []);
    state = withUpdatedTranscript(state, 's1', [todo], 0);
    assert.deepEqual(select(state), [{ status: 'pending', text: 'Older plan' }]);
    state = withUpdatedTranscript(state, 's1', [], 0);
    assert.deepEqual(select(state), []);
  }
});
