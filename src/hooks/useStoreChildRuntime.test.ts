import assert from 'node:assert/strict';
import test from 'node:test';

import { initialState, reducer, type AppState } from './useStore';
import type { ChildSessionSummary } from '@droidex/protocol';
import { childSummary } from '../test/childSummary';
import { sessionSummary } from '../test/sessionSummary';

/** Reports parent-a/child-a's live runtime availability on a generation. */
function runtime(
  state: AppState,
  runtimeAvailable: boolean,
  runtimeGeneration: number,
  summary: ChildSessionSummary = childSummary('parent-a', 'child-a'),
): AppState {
  return reducer(state, {
    type: 'SESSION_CHILD',
    child: summary,
    runtimeAvailable,
    runtimeGeneration,
  });
}

test('a stale runtime summary cannot roll a child back', () => {
  const state = runtime(runtime(initialState, true, 3), true, 4);

  const stale = runtime(state, false, 3, {
    ...childSummary('parent-a', 'child-a'),
    status: 'completed',
    modelId: 'stale-model',
  });
  assert.equal(stale, state);

  const current = runtime(state, true, 4, {
    ...childSummary('parent-a', 'child-a'),
    modelId: 'accepted-model',
  });
  assert.equal(current.childSessions['parent-a']?.['child-a']?.modelId, 'accepted-model');
});

test('a disconnect clears child runtimes and their context, and keeps the parent context', () => {
  const stats = (used: number) => ({
    used,
    remaining: 100 - used,
    limit: 100,
    accuracy: 'exact' as const,
    updatedAt: '2026-07-30T00:00:00.000Z',
  });
  const live = {
    ...runtime(initialState, true, 2),
    contextStats: {
      primary: { 'parent-a': stats(10) },
      child: { 'parent-a': { 'child-a': stats(20) } },
    },
  };
  const state = reducer(live, { type: 'SET_CONNECTION', status: 'error', message: 'closed' });

  assert.deepEqual(state.childRuntime, {});
  assert.equal(state.contextStats.primary['parent-a']?.used, 10);
  assert.deepEqual(state.contextStats.child, {});
});

test('resuming a background parent does not steal the open chat', () => {
  const state = reducer(
    { ...initialState, activeAppSessionId: 'parent-a' },
    {
      type: 'SESSION_CREATED',
      clientRef: 'resume:parent-b',
      session: sessionSummary('parent-b', { providerSessionId: 'provider-b' }),
    },
  );
  assert.equal(state.activeAppSessionId, 'parent-a');
});
