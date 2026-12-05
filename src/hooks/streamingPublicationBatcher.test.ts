import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrderedActionBatcher } from './orderedActionBatcher';
import { createStreamingPublicationBatcher } from './streamingPublicationBatcher';
import { initialState, reducer, type Action, type AppState } from './useStore';
import { sessionSummary } from '../test/sessionSummary';
import { textEvent } from '../test/textEvent';

function harness(isDeferrable: (action: string) => boolean) {
  const dispatched: string[] = [];
  const fastFlushers: (() => void)[] = [];
  let deferredFlush: (() => void) | undefined;
  let nextTimer = 1;
  const fastLane = createOrderedActionBatcher<string, number>({
    dispatchOne: (action) => dispatched.push(`fast-one:${action}`),
    dispatchBatch: (actions) =>
      dispatched.push(
        actions.length === 1 ? `fast-one:${actions[0]}` : `fast-batch:${actions.join(',')}`,
      ),
    schedule: (callback) => {
      fastFlushers.push(callback);
      return nextTimer++;
    },
    cancel: () => undefined,
    delayMs: 16,
  });
  const batcher = createStreamingPublicationBatcher<string, number>({
    fastLane,
    isDeferrable,
    dispatchOne: (action) => dispatched.push(`local:${action}`),
    dispatchBatch: (actions) => dispatched.push(`deferred-batch:${actions.join(',')}`),
    schedule: (callback) => {
      deferredFlush = callback;
      return nextTimer++;
    },
    cancel: () => undefined,
    delayMs: 240,
  });
  return {
    batcher,
    dispatched,
    flushFast: () => fastFlushers.shift()?.(),
    flushDeferred: () => deferredFlush?.(),
  };
}

test('off-screen streaming deltas coalesce into one ordered commit', () => {
  const { batcher, dispatched, flushDeferred } = harness((action) => action.startsWith('delta'));

  batcher.pushBridgeBatch(['delta-a', 'delta-b']);
  batcher.pushBridgeBatch(['delta-c']);
  assert.deepEqual(dispatched, []);

  flushDeferred();
  assert.deepEqual(dispatched, ['deferred-batch:delta-a,delta-b,delta-c']);
});

test('completion, approval, and other bridge barriers flush held deltas first', () => {
  const { batcher, dispatched, flushFast } = harness((action) => action.startsWith('delta'));

  batcher.pushBridgeBatch(['delta-before-approval']);
  batcher.pushBridgeBatch(['approval-requested', 'delta-after-approval']);
  batcher.pushBridgeBatch(['delta-before-completion', 'session-updated']);
  flushFast?.();

  assert.deepEqual(dispatched, [
    'deferred-batch:delta-before-approval',
    'fast-one:approval-requested',
    'deferred-batch:delta-after-approval,delta-before-completion',
    'fast-one:session-updated',
  ]);
});

test('switching sessions flushes held off-screen deltas before the local action', () => {
  const { batcher, dispatched } = harness((action) => action.startsWith('delta'));

  batcher.pushBridgeBatch(['delta-a', 'delta-b']);
  batcher.dispatchLocal('select-session');

  assert.deepEqual(dispatched, ['deferred-batch:delta-a,delta-b', 'local:select-session']);
});

test('consecutive visible bridge actions keep the existing 16 ms coalescing lane', () => {
  const { batcher, dispatched, flushFast } = harness(() => false);

  batcher.pushBridgeBatch(['N0']);
  batcher.pushBridgeBatch(['N1']);
  batcher.pushBridgeBatch(['N2']);
  batcher.pushBridgeBatch(['N3']);
  batcher.pushBridgeBatch(['N4']);

  assert.deepEqual(dispatched, ['fast-one:N0']);
  flushFast();
  assert.deepEqual(dispatched, ['fast-one:N0', 'fast-batch:N1,N2,N3,N4']);
});

test('deferred work never overtakes fast-lane followers that arrived first', () => {
  const { batcher, dispatched } = harness((action) => action.startsWith('offscreen'));

  batcher.pushBridgeBatch(['fast-leading']);
  batcher.pushBridgeBatch(['fast-follower']);
  assert.deepEqual(dispatched, ['fast-one:fast-leading']);
  batcher.pushBridgeBatch(['offscreen-delta']);
  batcher.pushBridgeBatch(['barrier']);

  assert.deepEqual(dispatched, [
    'fast-one:fast-leading',
    'fast-one:fast-follower',
    'deferred-batch:offscreen-delta',
    'fast-one:barrier',
  ]);
});

test('a session-list prune cannot reorder behind a held off-screen transcript delta', () => {
  const live = sessionSummary('sess-a', 3_000);
  const initial: AppState = {
    ...initialState,
    sessions: { 'sess-a': live },
    sessionOrder: ['sess-a'],
    listConfirmedSessionIds: ['sess-a'],
  };
  const delta = textEvent('live-after-prune', { appSessionId: 'sess-a' });
  const actions: Action[] = [
    { type: 'MARK_ALL_SESSIONS_READ', seenAt: 3_100 },
    { type: 'SESSION_LIST', sessions: [], earlierSessionsByCwd: {} },
    { type: 'SESSION_TRANSCRIPT', event: delta },
    { type: 'MARK_ALL_SESSIONS_READ', seenAt: 3_200 },
  ];
  const canonical = actions.reduce(reducer, initial);
  let actual = initial;

  const fastLane = createOrderedActionBatcher<Action, number>({
    dispatchOne: (action) => {
      actual = reducer(actual, action);
    },
    dispatchBatch: (batch) => {
      actual = reducer(actual, { type: 'BATCH', actions: batch });
    },
    schedule: () => 1,
    cancel: () => undefined,
    delayMs: 16,
  });
  const batcher = createStreamingPublicationBatcher<Action, number>({
    fastLane,
    isDeferrable: (action) => action.type === 'SESSION_TRANSCRIPT',
    dispatchOne: (action) => {
      actual = reducer(actual, action);
    },
    dispatchBatch: (batch) => {
      actual = reducer(actual, { type: 'BATCH', actions: batch });
    },
    schedule: () => 2,
    cancel: () => undefined,
    delayMs: 240,
  });

  for (const action of actions) batcher.pushBridgeBatch([action]);

  assert.deepEqual(
    actual.transcripts['sess-a']?.map((event) => event.id),
    ['live-after-prune'],
  );
  assert.deepEqual(
    { ...actual, transcriptMutations: {} },
    { ...canonical, transcriptMutations: {} },
  );
});

test('visible actions keep the fast lane while later off-screen deltas wait', () => {
  const { batcher, dispatched, flushFast, flushDeferred } = harness((action) =>
    action.startsWith('offscreen'),
  );

  batcher.pushBridgeBatch(['visible-a']);
  batcher.pushBridgeBatch(['offscreen-a']);
  batcher.pushBridgeBatch(['visible-b']);
  flushFast?.();

  assert.deepEqual(dispatched, [
    'fast-one:visible-a',
    'deferred-batch:offscreen-a',
    'fast-one:visible-b',
  ]);
  flushDeferred?.();
  assert.deepEqual(dispatched, [
    'fast-one:visible-a',
    'deferred-batch:offscreen-a',
    'fast-one:visible-b',
  ]);
});
