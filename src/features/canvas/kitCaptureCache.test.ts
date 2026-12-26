import assert from 'node:assert/strict';
import test from 'node:test';
import { KitCaptureCache } from './kitCaptureCache';

const BUDGET_CHARS = 10;

test('character pressure preserves zero-character entries while trimming PNGs', () => {
  const cache = new KitCaptureCache(BUDGET_CHARS);
  cache.set('absent', null);
  cache.fail('failed');
  cache.set('old-png', '123456');
  cache.set('new-png', 'abcdef');
  assert.equal(cache.get('absent'), null);
  assert.equal(cache.get('failed'), null);
  assert.equal(cache.needsRead('absent'), false);
  assert.equal(cache.needsRead('failed'), true);
  assert.equal(cache.has('old-png'), false);
  assert.equal(cache.get('new-png'), 'abcdef');
});

test('failed reads display null, trim with entries, and are replaced by settled results', () => {
  const cache = new KitCaptureCache(BUDGET_CHARS, 1);
  cache.fail('old');
  assert.equal(cache.get('old'), null);
  assert.equal(cache.needsRead('old'), true);
  cache.fail('new');
  assert.equal(cache.has('old'), false);
  assert.equal(cache.get('old'), undefined);
  cache.set('old', null);
  assert.equal(cache.has('new'), false);
  assert.equal(cache.needsRead('old'), false);
  cache.fail('old');
  cache.set('old', 'url!');
  assert.equal(cache.get('old'), 'url!');
  assert.equal(cache.needsRead('old'), false);
});

test('a read that failed first counts once towards the budget when it succeeds', () => {
  const cache = new KitCaptureCache(BUDGET_CHARS);
  cache.fail('retried');
  cache.set('retried', '1234');
  cache.set('other', 'abcdef');
  assert.equal(cache.get('retried'), '1234');
  assert.equal(cache.get('other'), 'abcdef');
});

test('absent captures are bounded, oldest first, without evicting held entries', async () => {
  const cache = new KitCaptureCache(BUDGET_CHARS, 2);
  const release = cache.hold('held');
  cache.set('held', null);
  cache.set('old', null);
  cache.set('new', null);
  assert.equal(cache.has('old'), false);
  assert.equal(cache.get('held'), null);
  assert.equal(cache.get('new'), null);
  const releaseNew = cache.hold('new');
  const releaseLatest = cache.hold('latest');
  cache.set('latest', null);
  assert.equal(cache.get('held'), null);
  release();
  await Promise.resolve();
  assert.equal(cache.has('held'), false);
  releaseNew();
  releaseLatest();
});

test('a capture let go and shown again at once is kept', async () => {
  const cache = new KitCaptureCache(BUDGET_CHARS);
  const release = cache.hold('a');
  cache.set('a', 'a'.repeat(BUDGET_CHARS + 1));

  release();
  const again = cache.hold('a');
  await Promise.resolve();

  assert.equal(cache.has('a'), true);
  again();
  await Promise.resolve();
  assert.equal(cache.has('a'), false);
});
