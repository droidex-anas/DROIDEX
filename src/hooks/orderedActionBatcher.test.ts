import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrderedActionBatcher } from './orderedActionBatcher';

test('an idle server batch commits at once and later batches in the frame follow it', () => {
  const dispatched: string[] = [];
  let flush: (() => void) | undefined;
  const batcher = createOrderedActionBatcher<string, number>({
    dispatchOne: (action) => dispatched.push(`one:${action}`),
    dispatchBatch: (actions) => dispatched.push(`batch:${actions.join(',')}`),
    schedule: (callback) => {
      flush = callback;
      return 1;
    },
    cancel: () => undefined,
    delayMs: 16,
  });

  batcher.pushBridgeBatch(['leading-a', 'leading-b']);
  assert.deepEqual(dispatched, ['batch:leading-a,leading-b']);
  batcher.pushBridgeBatch(['follower-a', 'follower-b']);
  flush?.();

  assert.deepEqual(dispatched, ['batch:leading-a,leading-b', 'batch:follower-a,follower-b']);

  // A follower arriving right after a timer flush stays coalesced in the
  // trailing cooldown window instead of double-firing immediately.
  batcher.pushBridgeBatch(['burst-a']);
  batcher.pushBridgeBatch(['burst-b']);
  assert.deepEqual(dispatched, ['batch:leading-a,leading-b', 'batch:follower-a,follower-b']);
  flush?.();
  assert.deepEqual(dispatched, [
    'batch:leading-a,leading-b',
    'batch:follower-a,follower-b',
    'batch:burst-a,burst-b',
  ]);

  // Once the cooldown expires with no queued events, the next batch returns
  // to immediate leading-edge dispatch.
  flush?.();
  batcher.pushBridgeBatch(['fresh-leading']);
  assert.deepEqual(dispatched, [
    'batch:leading-a,leading-b',
    'batch:follower-a,follower-b',
    'batch:burst-a,burst-b',
    'one:fresh-leading',
  ]);
});

test('local actions flush already-received bridge followers first', () => {
  const dispatched: string[] = [];
  const cancelled: number[] = [];
  let nextTimer = 1;
  const batcher = createOrderedActionBatcher<string, number>({
    dispatchOne: (action) => dispatched.push(action),
    dispatchBatch: (actions) => dispatched.push(`batch:${actions.join(',')}`),
    schedule: () => nextTimer++,
    cancel: (timer) => cancelled.push(timer),
    delayMs: 16,
  });

  batcher.pushBridgeBatch(['bridge-leading']);
  batcher.pushBridgeBatch(['bridge-follower']);
  batcher.dispatchLocal('local');

  assert.deepEqual(dispatched, ['bridge-leading', 'batch:bridge-follower', 'local']);
  assert.deepEqual(cancelled, [1]);
});
