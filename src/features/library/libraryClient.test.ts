import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, LibrarySnapshot, ServerEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import {
  fetchLibrarySnapshot,
  getCachedLibrarySnapshot,
  setCachedLibrarySnapshot,
  subscribeLibrarySnapshot,
} from './libraryClient';

function snapshotFixture(label: string): LibrarySnapshot {
  return {
    memories: [
      {
        id: label,
        kind: 'fact',
        scope: 'preference',
        text: label,
        status: 'active',
        sourceKind: 'user',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    artifacts: [],
    projects: [],
    profile: { name: label, addressAs: label, updatedAt: 1 },
    memoryTidy: { pendingCount: 0, running: false },
  } as unknown as LibrarySnapshot;
}

test('an older in-flight fetchLibrarySnapshot cannot overwrite a newer direct snapshot or newer forced fetch', async (t) => {
  const originalSend = bridge.send;
  const originalSubscribe = bridge.subscribe;
  const listeners = new Set<(event: ServerEvent) => void>();
  const sent: Array<{ requestId: string }> = [];

  bridge.subscribe = (fn) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };
  bridge.send = (command: ClientCommand) => {
    if (command.type === 'library.snapshot' && command.requestId) {
      sent.push({ requestId: command.requestId });
    }
  };

  const emitSnapshot = (requestId: string, snapshot: LibrarySnapshot) => {
    for (const fn of listeners) {
      fn({ type: 'library.snapshot', requestId, snapshot });
    }
  };

  try {
    // 1. In-flight fetch vs newer setCachedLibrarySnapshot.
    const slowFetch = fetchLibrarySnapshot({ force: true });
    const req1 = sent.at(-1)!.requestId;
    const directSnap = snapshotFixture('direct-mutation');
    setCachedLibrarySnapshot(directSnap);

    emitSnapshot(req1, snapshotFixture('stale-fetch'));
    await slowFetch;
    assert.equal(getCachedLibrarySnapshot()?.profile.name, 'direct-mutation');

    // 2. Overlapping forced fetches resolving out of order.
    const olderForce = fetchLibrarySnapshot({ force: true });
    const reqOld = sent.at(-1)!.requestId;
    const newerForce = fetchLibrarySnapshot({ force: true });
    const reqNew = sent.at(-1)!.requestId;

    emitSnapshot(reqNew, snapshotFixture('newer-force'));
    await newerForce;
    assert.equal(getCachedLibrarySnapshot()?.profile.name, 'newer-force');

    emitSnapshot(reqOld, snapshotFixture('older-force'));
    await olderForce;
    assert.equal(getCachedLibrarySnapshot()?.profile.name, 'newer-force');

    // 3. Mounted library.changed immediately after setCachedLibrarySnapshot still
    //    refreshes (e.g. concurrent edit from another window or MCP), and errors propagate.
    const seen: Array<string | undefined> = [];
    const errors: string[] = [];
    const unsubscribe = subscribeLibrarySnapshot(
      (snap) => {
        seen.push(snap?.profile.name);
      },
      (error) => {
        errors.push(error.message);
      },
    );
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    try {
      setCachedLibrarySnapshot(snapshotFixture('local-mutation'));
      const sentBefore = sent.length;
      for (const fn of listeners) fn({ type: 'library.changed' });
      t.mock.timers.tick(200);
      assert.equal(sent.length, sentBefore + 1);
      emitSnapshot(sent.at(-1)!.requestId, snapshotFixture('other-window-mutation'));
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(getCachedLibrarySnapshot()?.profile.name, 'other-window-mutation');
      assert.equal(seen.at(-1), 'other-window-mutation');

      const sentBeforeErr = sent.length;
      for (const fn of listeners) fn({ type: 'library.changed' });
      t.mock.timers.tick(200);
      assert.equal(sent.length, sentBeforeErr + 1);
      const refreshReq = sent.at(-1)!.requestId;
      for (const fn of listeners) {
        fn({
          type: 'library.error',
          requestId: refreshReq,
          message: 'Library refresh failed',
        });
      }
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      assert.deepEqual(errors, ['Library refresh failed']);
    } finally {
      unsubscribe();
      t.mock.timers.reset();
    }
  } finally {
    bridge.send = originalSend;
    bridge.subscribe = originalSubscribe;
  }
});
