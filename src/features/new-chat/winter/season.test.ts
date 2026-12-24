import assert from 'node:assert/strict';
import test from 'node:test';
import { winterSeason } from './season';

test('the winter scene keeps to its dates', () => {
  const on = (month: number, day: number) => winterSeason(new Date(2026, month - 1, day));
  assert.equal(on(11, 30), null);
  assert.equal(on(12, 1), 'christmas');
  assert.equal(on(12, 30), 'christmas');
  assert.equal(on(12, 31), 'new-year');
  assert.equal(on(1, 6), 'new-year');
  assert.equal(on(1, 7), null);
});
