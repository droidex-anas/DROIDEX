import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanStepsSelector } from './TurnSteps';
import { initialState, reducer } from '../../hooks/useStore';
import { textEvent } from '../../test/textEvent';

test('plan selection retains steps across text deltas, other sources and partial updates, then follows the completed call and a clear', () => {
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
      { ...todo, id: 'partial', toolUseId: 'next', toolArgs: {} },
      { ...todo, id: 'text', kind: 'text' as const, text: 'streaming' },
      { ...todo, id: 'delta', kind: 'text' as const, text: ' more' },
      { ...todo, id: 'other-session', appSessionId: 's2' },
      { ...todo, id: 'other-source', sourceSessionId: 'other', role: 'worker' as const },
    ];
    for (const event of irrelevantEvents) {
      state = reducer(state, { type: 'SESSION_TRANSCRIPT', event });
      assert.equal(select(state), initial);
    }
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: {
        ...todo,
        id: 'next-full',
        toolUseId: 'next',
        toolArgs: { todos: '1. [completed] Ship it' },
      },
    });
    assert.deepEqual(select(state), [{ status: 'completed', text: 'Ship it' }]);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...todo, id: 'clear', toolUseId: 'clear', toolArgs: { todos: '' } },
    });
    assert.deepEqual(select(state), []);
  }
});
