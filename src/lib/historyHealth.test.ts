import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  applyHistoryServerEvent,
  getHistoryHealth,
  resetHistoryHealthForTests,
  subscribeHistoryHealth,
} from './historyHealth';

afterEach(() => {
  resetHistoryHealthForTests();
});

test('persistence degradation is sticky until recovery and does not re-emit while set', () => {
  const seen: Array<ReturnType<typeof getHistoryHealth>> = [];
  const stop = subscribeHistoryHealth(() => {
    seen.push(getHistoryHealth());
  });
  applyHistoryServerEvent({
    type: 'error',
    code: 'history.persistence_degraded',
    message: 'worker failed',
    recoverable: true,
  });
  applyHistoryServerEvent({
    type: 'error',
    code: 'history.persistence_degraded',
    message: 'worker failed again',
    recoverable: true,
  });
  assert.deepEqual(getHistoryHealth(), { persistence: 'degraded', search: 'ok' });
  assert.equal(seen.length, 1);
  applyHistoryServerEvent({ type: 'history.persistenceRecovered' });
  applyHistoryServerEvent({ type: 'history.persistenceRecovered' });
  assert.deepEqual(getHistoryHealth(), { persistence: 'ok', search: 'ok' });
  assert.equal(seen.length, 2);
  applyHistoryServerEvent({ type: 'error', code: 'history.unavailable', message: 'cannot open' });
  applyHistoryServerEvent({
    type: 'error',
    code: 'history.persistence_degraded',
    message: 'failed',
  });
  assert.deepEqual(getHistoryHealth(), { persistence: 'unavailable', search: 'unavailable' });
  applyHistoryServerEvent({ type: 'history.persistenceRecovered' });
  assert.deepEqual(getHistoryHealth(), { persistence: 'ok', search: 'ok' });
  stop();
});
