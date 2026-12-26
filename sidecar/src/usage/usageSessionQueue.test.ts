import assert from 'node:assert/strict';
import test from 'node:test';

import { UsageSessionQueue } from './usageSessionQueue.js';

class FakeUsageLedger {
  hasFailed = false;
  readonly batches: string[][] = [];

  recordDroidexSessions(ids: readonly string[]): Promise<{ insertedSessions: number }> {
    this.batches.push([...ids]);
    return Promise.resolve({ insertedSessions: ids.length });
  }
}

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
