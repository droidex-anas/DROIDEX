import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOccurrence, routine } from './reminders.js';
import { setupWatchHarness } from './watchesTestSupport.js';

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
  // A clock change that skipped its hour moved one day only.
  const moved = new Date(2026, 11, 18, 10, 30).getTime();
  assert.equal(nextOccurrence(moved, routine(friday, 'daily'), moved), morning(19).getTime());
});

test('a reminder comes back until the user removes it, and serves no commitment', async (t) => {
  const h = await setupWatchHarness(t);
  const at = Date.now() - 1_000;
  await h.service.addTimeWatch({
    watchId: 'w_stretch',
    kind: 'time',
    at,
    repeat: routine(at, 'daily'),
    reason: 'Stand up and stretch',
    state: 'active',
    createdAt: 1,
  });
  await h.waitFor(() => h.host.delivered.some(({ prompt }) => /Stand up/.test(prompt)));
  const [next] = h.service.snapshot().reminders;
  assert.equal(next.id, 'w_stretch');
  assert.ok(next.at > Date.now());

  // One that came due while Bot is paused goes with the routine.
  await h.runtime.setPaused(true, 'pause');
  await h.service.fireDueWatches(next.at);
  assert.equal(h.service.readRecord().inbox.length, 1);
  await h.service.cancelReminder(next.id);
  assert.deepEqual(h.service.snapshot().reminders, []);
  assert.doesNotMatch(JSON.stringify(h.service.readRecord().inbox), /was due/);
  await assert.rejects(h.service.cancelReminder(next.id), { code: 'not-found' });
});
