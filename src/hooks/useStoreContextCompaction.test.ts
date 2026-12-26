import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer, type AppState } from './useStore';
import type { ContextStatsSnapshot } from '@droidex/protocol';
import { sessionSummary } from '../test/sessionSummary';
import { childSummary } from '../test/childSummary';

const session = (autoCompactions = 0) =>
  sessionSummary('m1', {
    providerSessionId: 'provider-1',
    title: 'Context test',
    cwd: '/tmp',
    autonomy: 'off',
    phase: 'running',
    contextTokens: autoCompactions ? 0 : 100_000,
    contextAccuracy: autoCompactions ? undefined : 'exact',
    maxContextTokens: 100_000,
    autoCompactions,
    updatedAt: autoCompactions + 1,
  });

const snapshot = (used: number): ContextStatsSnapshot => ({
  used,
  remaining: 100_000 - used,
  limit: 100_000,
  accuracy: 'exact',
  updatedAt: '2026-07-11T07:49:46.824Z',
});

test('a delayed session summary cannot roll back a restored compaction generation', () => {
  const restored = {
    ...session(4),
    contextTokens: 25_000,
    contextRemainingTokens: 75_000,
    contextAccuracy: 'estimated' as const,
    contextUpdatedAt: '2026-08-05T08:00:00.000Z',
  };
  const start: AppState = {
    ...initialState,
    sessions: { m1: restored },
  };

  const next = reducer(start, { type: 'SESSION_UPDATED', session: session(0) });

  assert.equal(next.sessions.m1.autoCompactions, 4);
  assert.equal(next.sessions.m1.contextTokens, 25_000);
  assert.equal(next.sessions.m1.contextRemainingTokens, 75_000);
  assert.equal(next.sessions.m1.contextAccuracy, 'estimated');
  assert.equal(next.sessions.m1.contextUpdatedAt, '2026-08-05T08:00:00.000Z');
});

test('a replaced or closed child runtime clears only that child context snapshot', () => {
  const child = childSummary('parent', 'child', { status: 'running', modelId: 'model-child' });
  const start: AppState = {
    ...initialState,
    childSessions: { parent: { child } },
    childRuntime: { parent: { child: { available: true, runtimeGeneration: 3 } } },
    contextStats: {
      primary: {},
      child: {
        parent: { child: snapshot(80_000), sibling: snapshot(20_000) },
        other: { child: snapshot(30_000) },
      },
    },
  };
  // [runtime still available, generation]: a replacement, then a same-generation close.
  for (const [runtimeAvailable, runtimeGeneration] of [
    [true, 4],
    [false, 3],
  ] as const) {
    const next = reducer(start, {
      type: 'SESSION_CHILD',
      child,
      runtimeAvailable,
      runtimeGeneration,
    });
    const label = `available=${String(runtimeAvailable)}`;
    assert.equal(next.contextStats.child.parent?.child, undefined, label);
    assert.equal(next.contextStats.child.parent?.sibling?.used, 20_000, label);
    assert.equal(next.contextStats.child.other?.child?.used, 30_000, label);
  }
});
