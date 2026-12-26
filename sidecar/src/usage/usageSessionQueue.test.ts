import assert from 'node:assert/strict';
import test from 'node:test';

import { UsageSessionQueue } from './usageSessionQueue.js';

class FakeUsageLedger {
  hasFailed = false;
  started = true;
  failure: Error | null = null;
  readonly batches: string[][] = [];

  recordDroidexSessions(ids: readonly string[]): Promise<{ insertedSessions: number }> {
    this.batches.push([...ids]);
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve({ insertedSessions: ids.length });
  }
}

test('session ids stay in memory before the first flush and drain in order on demand', async () => {
  const usage = new FakeUsageLedger();
  const queue = new UsageSessionQueue(usage, () => undefined);

  await queue.queue(['first', 'second']);
  assert.deepEqual(usage.batches, []);
  await queue.queue(['third'], true);

  assert.deepEqual(usage.batches, [['first', 'second', 'third']]);
});

test('a permanently failed ledger drops analytics ids instead of growing forever', async () => {
  const usage = new FakeUsageLedger();
  const queue = new UsageSessionQueue(usage, () => undefined);
  usage.hasFailed = true;

  await queue.queue(['lost'], true);
  usage.hasFailed = false;
  await queue.queue(['later'], true);

  assert.deepEqual(usage.batches, [['later']]);
});

test('a large healthy backlog flushes instead of dropping its oldest ids', async () => {
  const usage = new FakeUsageLedger();
  const queue = new UsageSessionQueue(usage, () => undefined);
  const ids = Array.from({ length: 10_001 }, (_value, index) => `session-${String(index)}`);

  await queue.queue(ids);

  const written = usage.batches.flat();
  assert.equal(written.length, ids.length);
  assert.equal(written[0], 'session-0');
  assert.equal(written.at(-1), 'session-10000');
});

test('a failed analytics write is logged without rejecting the flush caller', async () => {
  const usage = new FakeUsageLedger();
  const errors: unknown[] = [];
  const queue = new UsageSessionQueue(usage, (error) => errors.push(error));
  usage.failure = new Error('ledger write failed');

  await queue.queue(['lost'], true);

  assert.deepEqual(errors, [usage.failure]);
  usage.failure = null;
  await queue.queue(['later'], true);
  assert.deepEqual(usage.batches.at(-1), ['later']);
});

test('shutdown never boots an unstarted ledger to write the backlog', async () => {
  const usage = new FakeUsageLedger();
  usage.started = false;
  const queue = new UsageSessionQueue(usage, () => undefined);

  await queue.queue(['held']);
  await queue.flushIfStarted();
  assert.deepEqual(usage.batches, []);

  usage.started = true;
  await queue.flushIfStarted();
  assert.deepEqual(usage.batches, [['held']]);
});
