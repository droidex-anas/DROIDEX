import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrderedActionBatcher } from './orderedActionBatcher';
import { createStreamingPublicationBatcher } from './streamingPublicationBatcher';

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
