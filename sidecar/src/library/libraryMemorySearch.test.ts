import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { LibraryService } from './LibraryService.js';

it('finds memories for a natural question, not only for every word of it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new LibraryService(dir);
  try {
    const { entry: liked } = service.memory.remember({
      scope: 'preference',
      kind: 'rule',
      text: 'I like short, plain commit messages.',
      sourceKind: 'user',
    });
    const { entry: concise } = service.memory.remember({
      scope: 'preference',
      kind: 'rule',
      text: 'Prefer concise replies.',
      sourceKind: 'user',
    });

    // A general question returns every preference, worded with "like" or not.
    const found = service.memory.search({ query: 'What do I like?' });
    assert.deepEqual(found.map((entry) => entry.id).sort(), [liked.id, concise.id].sort());
    assert.deepEqual(
      service.memory.search({ query: 'commit messages' }).map((entry) => entry.id),
      [liked.id],
    );
  } finally {
    service.close();
  }
});
