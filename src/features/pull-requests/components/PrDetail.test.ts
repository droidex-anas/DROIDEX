import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCommentPostSettlement } from './PrDetail';

test('comment submit settlement applies only to the pull request it was posted on', () => {
  const submitted = { cwd: '/repo', number: 1 };
  // Switching to another PR while posting must not clear its draft or posting flag.
  assert.equal(applyCommentPostSettlement(submitted, { cwd: '/repo', number: 2 }, true), null);
  assert.deepEqual(applyCommentPostSettlement(submitted, submitted, true), {
    clearDraft: true,
    posting: false,
  });
  assert.deepEqual(applyCommentPostSettlement(submitted, submitted, false), {
    clearDraft: false,
    posting: false,
  });
});
