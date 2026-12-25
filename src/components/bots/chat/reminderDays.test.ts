import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotReminder } from '@droidex/protocol';
import { comingOn, monthDays, startOfDay, timeOn } from './reminderDays';

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const reminder = (change: Partial<BotReminder>): BotReminder => ({
  id: 'r1',
  text: 'Check the release',
  at: at(24, 9, 30),
  ...change,
});
const daysOf = (change: Partial<BotReminder>) =>
  monthDays(new Date(2026, 11, 1)).flatMap((day) =>
    day && timeOn(reminder(change), day) !== undefined ? [day.getDate()] : [],
  );

test('a reminder comes on its own day, and on every day its repeat brings it back', () => {
  assert.deepEqual(daysOf({}), [24]);
  assert.deepEqual(daysOf({ repeat: 'daily' }), [24, 25, 26, 27, 28, 29, 30, 31]);
  assert.deepEqual(daysOf({ repeat: 'weekdays' }), [24, 25, 28, 29, 30, 31]);
  assert.deepEqual(daysOf({ repeat: 'weekly' }), [24, 31]);
  assert.deepEqual(daysOf({ repeat: 2 * 24 * 60 }), [24, 26, 28, 30]);
  assert.deepEqual(daysOf({ repeat: 'daily', until: at(26, 9, 30) }), [24, 25, 26]);
  // It would stop before that day's time.
  assert.deepEqual(daysOf({ repeat: 'daily', until: at(26, 9) }), [24, 25]);
});

test('a day lists what comes on it by the time it comes', () => {
  const often = reminder({ id: 'often', at: at(24, 23, 50), repeat: 20 });
  const daily = reminder({ id: 'daily', repeat: 'daily' });
  assert.deepEqual(
    comingOn([daily, often], startOfDay(at(25, 15))).map(({ reminder: { id }, at }) => [id, at]),
    [
      ['often', at(25, 0, 10)],
      ['daily', at(25, 9, 30)],
    ],
  );
});
