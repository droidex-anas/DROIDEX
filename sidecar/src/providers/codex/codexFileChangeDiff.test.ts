import assert from 'node:assert/strict';
import test from 'node:test';

import { CodexEventMapper } from './codexEvents.js';

const detailOf = (changes: unknown[]) => {
  const mapper = new CodexEventMapper('app');
  mapper.map('item/started', {
    item: { type: 'fileChange', id: 'edit', changes, status: 'inProgress' },
  });
  return mapper.toolDetail('edit')?.diff;
};

test('an approval diff names the file a Codex change moves, deletes or adds beside another', () => {
  assert.equal(
    detailOf([
      {
        path: '/workspace/a.ts',
        kind: { type: 'update', move_path: '/workspace/b.ts' },
        diff: '-a\n+b',
      },
    ]),
    '*** Update File: /workspace/a.ts\n*** Move to: /workspace/b.ts\n-a\n+b',
  );
  assert.equal(
    detailOf([{ path: '/workspace/old.ts', kind: { type: 'delete' }, diff: 'gone\n' }]),
    '*** Delete File: /workspace/old.ts\n@@ -1,1 +0,0 @@\n-gone',
  );
  assert.equal(
    detailOf([
      { path: '/workspace/a.ts', kind: { type: 'update', move_path: null }, diff: '-a\n+b' },
      { path: '/workspace/new.ts', kind: { type: 'add' }, diff: 'hi\n' },
    ]),
    '*** Update File: /workspace/a.ts\n-a\n+b\n*** Add File: /workspace/new.ts\n@@ -0,0 +1,1 @@\n+hi',
  );
});
