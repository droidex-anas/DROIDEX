import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOccurrence, routine } from './reminders.js';
import { BotWatches } from './watches.js';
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

test('a reminder comes back until the user removes it, and serves no commitment', async (t) => {
  const h = await setupWatchHarness(t);
  const at = Date.now() - 1_000;
  await h.service.setTimeWatch({
    ...reminder,
    watchId: 'w_stretch',
    at,
    repeat: routine(at, 'daily'),
  });
  await h.waitFor(() => h.host.delivered.some(({ prompt }) => /Stand up/.test(prompt)));
  const [next] = h.service.snapshot().reminders;
  assert.equal(next.id, 'w_stretch');
  assert.ok(next.at > Date.now());
  assert.deepEqual(h.runtime.remindersAhead(), { from: 'Bot', count: 1, next: next.at });

  // One that came due while Bot is paused goes with the routine.
  await h.runtime.setPaused(true, 'pause');
  assert.equal(h.runtime.remindersAhead(), undefined);
  await h.service.fireDue(next.at, () => true);
  assert.equal(h.service.readRecord().inbox.length, 1);
  await h.service.cancelReminder(next.id);
  assert.deepEqual(h.service.snapshot().reminders, []);
  assert.doesNotMatch(JSON.stringify(h.service.readRecord().inbox), /was due/);
  await assert.rejects(h.service.cancelReminder(next.id), { code: 'not-found' });
});

test('Home changes the rhythm of a watch in place, and it ends at its last time', async (t) => {
  const h = await setupWatchHarness(t);
  const now = () => undefined;
  const watches = new BotWatches(h.service, h.host.host, h.prWatch, now, { run: h.ghRun });
  const set = (more: object) =>
    watches.setWatch({ kind: 'time', reason: 'Look for the offer', ...more }, 'turn', now);
  await assert.rejects(set({ repeat: 60 }), /until/);
  const until = new Date(Date.now() + 40 * 60_000).toISOString();
  await assert.rejects(set({ repeat: 30, until, watchId: 'w_gone' }), /no time watch/);
  const { watchId } = await set({ repeat: 30, until });
  const changed = await set({ repeat: 10, until, watchId, title: 'The offer' });
  assert.equal(changed.watchId, watchId);
  const [offer, ...others] = h.service.snapshot().reminders;
  assert.deepEqual([offer.id, offer.repeat, others.length], [watchId, 10, 0]);
  assert.deepEqual([offer.title, offer.text], ['The offer', 'Look for the offer']);

  await h.runtime.setPaused(true, 'pause');
  const heard = () => JSON.stringify(h.service.readRecord().inbox);
  await h.service.fireDue(offer.at, () => true);
  assert.match(heard(), /every 10 minutes until/);
  await h.service.fireDue(offer.at + 29 * 60_000, () => true);
  assert.match(heard(), /its last time/);
  assert.equal(h.service.readRecord().watches[0].state, 'due');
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
