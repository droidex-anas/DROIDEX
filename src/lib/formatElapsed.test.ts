import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElapsed } from './formatElapsed';

test('formatElapsed renders elapsed time compactly', () => {
  assert.equal(formatElapsed(0), '0s');
  assert.equal(formatElapsed(500), '0s');
  assert.equal(formatElapsed(45_000), '45s');
  assert.equal(formatElapsed(185_000), '3m 5s');
  assert.equal(formatElapsed(7_800_000), '2h 10m');
});
