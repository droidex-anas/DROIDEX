import assert from 'node:assert/strict';
import test from 'node:test';
import { withLocalStorageMap } from '../test/localStorage';
import { archiveLegacyProjectThreads } from './legacyProjectThreads';

test("the Projects beta's thread chats are archived once", () => {
  const storage = new Map([
    ['droid-project-thread-ids-v1', JSON.stringify(['thread-a', 'thread-b', 'thread-c'])],
  ]);
  withLocalStorageMap(storage, () => {
    const metadata = {
      'thread-b': { displayTitle: 'Kept name' },
      'thread-c': { archivedAt: 50 },
      chat: { pinnedAt: 10 },
    };

    assert.deepEqual(archiveLegacyProjectThreads(metadata, 900), {
      'thread-a': { archivedAt: 900 },
      'thread-b': { displayTitle: 'Kept name', archivedAt: 900 },
      'thread-c': { archivedAt: 50 },
      chat: { pinnedAt: 10 },
    });
    assert.equal(storage.has('droid-project-thread-ids-v1'), false);
    assert.equal(archiveLegacyProjectThreads({ 'thread-a': {} }, 1000), null);
  });
});
