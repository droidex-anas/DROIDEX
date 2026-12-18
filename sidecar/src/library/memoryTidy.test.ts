import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LibraryService } from './LibraryService.js';

const tempDirs: string[] = [];

function createTempService(): LibraryService {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-memory-tidy-test-'));
  tempDirs.push(dir);
  return new LibraryService(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('MemoryTidy snapshot cache invalidation', () => {
  it('invalidates the default snapshot cache before starting and when rolling back a failed run', async () => {
    const service = createTempService();
    try {
      service.memory.remember({
        kind: 'fact',
        scope: 'preference',
        text: 'First agent fact for memory tidy cache invalidation',
        sourceKind: 'agent',
      });
      service.memory.remember({
        kind: 'fact',
        scope: 'preference',
        text: 'Second agent fact for memory tidy cache invalidation',
        sourceKind: 'agent',
      });
      assert.equal(service.snapshot().memoryTidy.pendingCount, 2);

      const notifications: Array<{ skipAutoTidy?: boolean } | undefined> = [];
      service.onChange((info) => {
        notifications.push(info);
      });

      let midRunPendingCount = -1;
      await assert.rejects(
        service.tidy.run(async () => {
          midRunPendingCount = service.snapshot().memoryTidy.pendingCount;
          throw new Error('provider unavailable');
        }),
        /provider unavailable/,
      );
      assert.equal(midRunPendingCount, 0);
      assert.equal(service.snapshot().memoryTidy.pendingCount, 2);
      assert.deepEqual(notifications, [{ skipAutoTidy: true }]);
    } finally {
      service.close();
    }
  });
});
