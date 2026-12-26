import assert from 'node:assert/strict';
import test from 'node:test';
import { KitCaptureCache } from './kitCaptureCache';

const BUDGET_CHARS = 10;

test('a read that failed first counts once towards the budget when it succeeds', () => {
  const cache = new KitCaptureCache(BUDGET_CHARS);
  cache.fail('retried');
  cache.set('retried', '1234');
  cache.set('other', 'abcdef');
  assert.equal(cache.get('retried'), '1234');
  assert.equal(cache.get('other'), 'abcdef');
});
