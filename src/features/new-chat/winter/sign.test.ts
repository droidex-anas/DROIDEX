import assert from 'node:assert/strict';
import test from 'node:test';
import { newYearSign } from './sign';

test('the sign counts down to local midnight, then says the new year', () => {
  const at = (...time: [number, number, number, number, number, number]) =>
    newYearSign(new Date(...time)).text;
  assert.equal(at(2026, 11, 31, 9, 0, 0), '15:00:00');
  assert.equal(at(2026, 11, 31, 23, 0, 1), '59:59');
  assert.equal(at(2026, 11, 31, 23, 59, 50), '10');
  assert.equal(at(2026, 11, 31, 23, 59, 59), '1');
  assert.equal(at(2027, 0, 1, 0, 0, 0), '2027');
});
