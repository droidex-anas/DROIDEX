import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PersistenceDirtyMarker, persistenceDirtyMarkerPath } from './persistenceDirtyMarker.js';

test('a dirty marker left by a dead process reports unflushed work, and a cleared one reports none', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirty-marker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = persistenceDirtyMarkerPath(dir);

  new PersistenceDirtyMarker(path, 4242, () => false).markDirty();
  const recovery = new PersistenceDirtyMarker(path, 99, () => false).recovery();
  assert.equal(recovery.durable, false);
  assert.equal(recovery.hadUnflushedWork, true);
  assert.match(recovery.message ?? '', /unflushed history/);

  const marker = new PersistenceDirtyMarker(path, 7, () => false);
  marker.markDirty();
  marker.markClean();
  marker.settleClean();
  assert.deepEqual(new PersistenceDirtyMarker(path, 8, () => false).recovery(), {
    durable: true,
    hadUnflushedWork: false,
  });
});

test('a dirty transition cancels a pending clean before it can remove the live marker', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirty-marker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = persistenceDirtyMarkerPath(dir);
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const marker = new PersistenceDirtyMarker(path, 7, () => false, {
    schedule: (callback) => {
      nextTimer += 1;
      timers.set(nextTimer, callback);
      return nextTimer as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: (timer) => {
      timers.delete(timer as unknown as number);
    },
  });

  marker.markDirty();
  marker.markClean();
  assert.equal(timers.size, 1);
  marker.markDirty();
  assert.equal(timers.size, 0);
  marker.markClean();
  const clean = timers.get(2);
  assert.ok(clean);
  marker.markDirty();
  clean();

  assert.equal(new PersistenceDirtyMarker(path, 8, () => false).recovery().durable, false);
});
