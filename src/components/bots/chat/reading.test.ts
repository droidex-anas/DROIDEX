import assert from 'node:assert/strict';
import test from 'node:test';
import { REST, restAfter } from './reading';

test('the sheet settles where you leave it, or where you throw it', () => {
  assert.equal(restAfter(8, 0), 'tall');
  assert.equal(restAfter(35, 0), 'half');
  assert.equal(restAfter(80, 0), null);
  assert.equal(restAfter(REST.half, -200), 'tall');
  assert.equal(restAfter(10, 400), null);
});
