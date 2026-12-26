import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDraftFormat } from './composerFormatting';

test('a line in one kind of list changes kind instead of collecting markers', () => {
  assert.equal(applyDraftFormat('- a', 0, 3, 'numberedList').text, '1. a');
  assert.equal(applyDraftFormat('1. a', 0, 4, 'taskList').text, '- [ ] a');
  assert.equal(applyDraftFormat('- [x] a', 0, 7, 'bulletList').text, '- a');
});
