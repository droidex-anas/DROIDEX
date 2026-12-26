import assert from 'node:assert/strict';
import test from 'node:test';
import { copyTold, recordTold, untold } from './acpToldGuidance.js';

test('a conversation, or a copy of it, is told only the paragraphs that changed', async () => {
  assert.equal(await untold('opencode', 'source', 'Tools.'), undefined);
  await recordTold('opencode', 'source', 'Memory: two facts.\n\nTools.');
  await copyTold('opencode', 'source', 'copy');
  for (const id of ['source', 'copy']) {
    assert.equal(await untold('opencode', id, 'Memory: two facts.\n\nTools.'), '');
    assert.equal(await untold('opencode', id, 'Memory: one fact.\n\nTools.'), 'Memory: one fact.');
  }
});
