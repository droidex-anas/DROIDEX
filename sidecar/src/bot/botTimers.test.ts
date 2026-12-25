import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BotTimer } from './botTimers.js';

test('one timer fires once at the deadline scheduled last, and never after stop', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  let fired = 0;
  const timer = new BotTimer(() => {
    fired += 1;
  });

  timer.schedule(5_000);
  timer.schedule(3_000);
  t.mock.timers.tick(1_999);
  assert.equal(fired, 0);
  t.mock.timers.tick(1);
  assert.equal(fired, 1);
  t.mock.timers.tick(10_000);
  assert.equal(fired, 1);

  timer.schedule(undefined);
  t.mock.timers.tick(10_000);
  assert.equal(fired, 1);

  timer.schedule(20_000);
  timer.stop();
  timer.schedule(21_000);
  t.mock.timers.tick(30_000);
  assert.equal(fired, 1);
});
