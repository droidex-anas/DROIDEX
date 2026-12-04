import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_PENDING_USAGE_SESSION_IDS, UsageSessionQueue } from './usageSessionQueue.js';

class FakeUsageLedger {
  hasFailed = false;
  readonly batches: string[][] = [];

  recordDroidexSessions(ids: readonly string[]): Promise<{ insertedSessions: number }> {
    this.batches.push([...ids]);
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

test('the analytics backlog is bounded by dropping its oldest ids', async () => {
  const usage = new FakeUsageLedger();
  const queue = new UsageSessionQueue(usage, () => undefined);
  const ids = Array.from(
    { length: MAX_PENDING_USAGE_SESSION_IDS + 1 },
    (_value, index) => `session-${String(index)}`,
  );

  await queue.queue(ids, true);

  const written = usage.batches.flat();
  assert.equal(written.length, MAX_PENDING_USAGE_SESSION_IDS);
  assert.equal(written.includes('session-0'), false);
  assert.equal(written.at(-1), `session-${String(MAX_PENDING_USAGE_SESSION_IDS)}`);
});
