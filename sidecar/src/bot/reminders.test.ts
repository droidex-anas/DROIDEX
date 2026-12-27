import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOccurrence, routine } from './reminders.js';
import { setupWatchHarness } from './watchesTestSupport.js';

const reminder = {
  kind: 'time' as const,
  reason: 'Stand up and stretch',
  state: 'active' as const,
  createdAt: 1,
};

test('a routine keeps its local time, skips weekends when asked, and never catches up twice', () => {
  const friday = new Date(2026, 11, 18, 9, 30).getTime();
  const next = (repeat: 'daily' | 'weekdays' | 'weekly', now: Date) =>
    new Date(nextOccurrence(friday, routine(friday, repeat), now.getTime()));
  const morning = (day: number) => new Date(2026, 11, day, 9, 30);
  assert.deepEqual(next('daily', new Date(friday)), morning(19));
  assert.deepEqual(next('weekdays', new Date(friday)), morning(21));
  assert.deepEqual(next('weekly', new Date(friday)), morning(25));
  // The Mac was off for days: one firing, and the next is still ahead.
  assert.deepEqual(next('daily', new Date(2026, 11, 23, 12)), morning(24));
  // One in minutes keeps its beat, and the Mac asleep through some of them gets one.
  const every15 = routine(friday, 15);
  assert.equal(nextOccurrence(friday, every15, friday + 60_000), friday + 15 * 60_000);
  assert.equal(nextOccurrence(friday, every15, friday + 50 * 60_000), friday + 60 * 60_000);
  // A clock change that skipped its hour moved one day only.
  const moved = new Date(2026, 11, 18, 10, 30).getTime();
  assert.equal(nextOccurrence(moved, routine(friday, 'daily'), moved), morning(19).getTime());
});

test('a reminder that came due stays listed until Home has it', async (t) => {
  const h = await setupWatchHarness(t);
  await h.runtime.setPaused(true, 'pause');
  const at = Date.now() - 1;
  await h.service.setTimeWatch({ ...reminder, watchId: 'w_once', at });
  await h.service.fireDue(Date.now(), () => true);
  assert.deepEqual(
    h.service.snapshot().reminders.map(({ id }) => id),
    ['w_once'],
  );
  await h.runtime.setPaused(false, 'resume');
  await h.waitFor(() => h.service.snapshot().reminders.length === 0);
  assert.ok(h.host.delivered.some(({ prompt }) => /Stand up/.test(prompt)));
});
