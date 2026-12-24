import assert from 'node:assert/strict';
import test from 'node:test';

import { delta, fmt, median, spread } from './gui-bench-report.ts';

test('median and spread match odd/even samples', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.deepEqual(spread([10, 2, 6]), { median: 6, min: 2, max: 10 });
  assert.equal(fmt({ median: 1.5, min: 1, max: 2 }), '1.5 [1.0–2.0]');
  assert.equal(delta(2, 5), '+3.0');
});
