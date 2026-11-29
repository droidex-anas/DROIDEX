import assert from 'node:assert/strict';
import test from 'node:test';
import { createPendingAdditions, pathsInSequence, saveImageUnlessStale } from './attachmentStaging';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test('knownSettled ignores additions that start after the snapshot', async () => {
  const additions = createPendingAdditions();
  const first = deferred();
  const second = deferred();
  additions.track(first.promise);
  const waiting = additions.knownSettled();
  additions.track(second.promise);
  first.resolve();
  await waiting;
  second.resolve();
});

test('pathsInSequence submits mixed attachments in intake order', () => {
  assert.deepEqual(
    pathsInSequence([
      { path: '/tmp/notes.pdf', sequence: 1 },
      { path: '/tmp/shot.png', sequence: 0 },
    ]),
    ['/tmp/shot.png', '/tmp/notes.pdf'],
  );
});

test('saveImageUnlessStale deletes a file a clear outdated mid-save and keeps a later one', async () => {
  // Regression for the addBlob/applyCrop submit races: a clear() while the
  // file is still being written must delete it on landing instead of letting
  // it surface (as a chip or an orphaned temp file) on a later prompt.
  const additions = createPendingAdditions();
  const beforeClear = additions.stamp();
  const write = deferred();
  const discarded: string[] = [];
  const discard = async (path: string) => {
    discarded.push(path);
  };
  const saving = saveImageUnlessStale(
    additions,
    beforeClear,
    async () => {
      await write.promise;
      return '/tmp/stale.png';
    },
    discard,
  );
  additions.invalidate(); // clear() while the file is being written
  write.resolve();
  assert.equal(await saving, null);
  assert.deepEqual(discarded, ['/tmp/stale.png']);

  // An addition stamped after the clear is not stale.
  const afterClear = additions.stamp();
  assert.equal(
    await saveImageUnlessStale(additions, afterClear, async () => '/tmp/fresh.png', discard),
    '/tmp/fresh.png',
  );
  assert.deepEqual(discarded, ['/tmp/stale.png']);
});
