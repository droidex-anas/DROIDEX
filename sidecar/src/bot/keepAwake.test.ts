import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AwakeWhileWorking } from './keepAwake.js';

test('the computer stays awake through short gaps in the work, and may sleep once it is over', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const told: boolean[] = [];
  const awake = new AwakeWhileWorking((isOn) => told.push(isOn));
  awake.note(false);
  awake.note(true);
  awake.note(false);
  t.mock.timers.tick(20 * 60_000);
  awake.note(true);
  awake.note(false);
  t.mock.timers.tick(20 * 60_000);
  awake.note(false);
  assert.deepEqual(told, [true]);
  t.mock.timers.tick(10 * 60_000);
  assert.deepEqual(told, [true, false]);
});
