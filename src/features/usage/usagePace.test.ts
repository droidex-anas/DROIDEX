import assert from 'node:assert/strict';
import test from 'node:test';
import type { UsageMeter } from '@droidex/protocol';
import { paceWarning, usagePace } from './usagePace';

const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 9, 1, 12);

// A 5-hour window `elapsedHours` along, with `usedPercent` spent.
function fiveHour(usedPercent: number, elapsedHours: number): UsageMeter {
  return {
    id: 'five_hour',
    window: 'five_hour',
    usedPercent,
    durationMs: 5 * HOUR,
    resetsAt: NOW + (5 - elapsedHours) * HOUR,
    updatedAt: NOW,
  };
}

test('pace projects the average rate since the window opened to its reset', () => {
  // 40% in 2h runs at 20%/h: the last 60% takes 3h, exactly the time left.
  assert.deepEqual(usagePace(fiveHour(40, 2), NOW), { kind: 'lasts' });
  // 60% in 2h runs at 30%/h: the last 40% is gone in 80 minutes, before the reset.
  const fast = usagePace(fiveHour(60, 2), NOW);
  assert.equal(fast?.kind === 'runs_out' && Math.round(fast.inMs / 60_000), 80);
  // Half an hour after that reading, it runs out half an hour sooner.
  const later = usagePace(fiveHour(60, 2), NOW + HOUR / 2);
  assert.equal(later?.kind === 'runs_out' && Math.round(later.inMs / 60_000), 50);
  assert.deepEqual(usagePace(fiveHour(100, 2), NOW), { kind: 'reached' });
  // A burst in the window's first minute is too small a sample to read a pace from.
  assert.equal(usagePace(fiveHour(10, 1 / 60), NOW), undefined);
  // Without a reset time, or past it, nothing is known.
  assert.equal(usagePace({ ...fiveHour(60, 2), resetsAt: undefined }, NOW), undefined);
  assert.equal(usagePace({ ...fiveHour(100, 2), resetsAt: NOW - 1 }, NOW), undefined);
});

test('the warning waits for a window to pass 90%, then names the one that runs out first', () => {
  const weekly: UsageMeter = {
    id: 'seven_day',
    window: 'weekly',
    usedPercent: 95,
    durationMs: 168 * HOUR,
    resetsAt: NOW + 84 * HOUR,
    updatedAt: NOW,
  };
  // The weekly runs out in about 4h; the 5-hour one in about 10 minutes.
  const warning = paceWarning([weekly, fiveHour(92, 2)], NOW);
  assert.equal(warning?.meter.id, 'five_hour');
  assert.equal(warning?.pace?.kind === 'runs_out' && Math.round(warning.pace.inMs / 60_000), 10);
  // A fast pace alone says nothing: 60% in 2h runs out early, and stays quiet.
  assert.equal(paceWarning([fiveHour(60, 2)], NOW), undefined);
  // Past 90% the line shows even where the pace is unknown or lasts to the reset.
  const unknown = paceWarning([{ ...fiveHour(95, 2), resetsAt: undefined }], NOW);
  assert.equal(unknown?.meter.id, 'five_hour');
  assert.equal(unknown?.pace, undefined);
  assert.equal(paceWarning([fiveHour(95, 4.9)], NOW)?.pace?.kind, 'lasts');
  assert.equal(paceWarning([{ ...fiveHour(100, 2), resetsAt: NOW - 1 }], NOW), undefined);
});
