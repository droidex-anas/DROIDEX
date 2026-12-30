import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderUsage } from '@droidex/protocol';
import { AccountUsage } from './accountUsage.js';
import type { ReportedMeter, UsageReading } from './session.js';

const fiveHour: ReportedMeter = {
  id: 'five_hour',
  window: 'five_hour',
  usedPercent: 20,
  resetsAt: 9_000_000,
};
const weekly: ReportedMeter = { id: 'seven_day', window: 'weekly', usedPercent: 40 };

test('a push replaces only its own window, and a failed read keeps the last good ones', async () => {
  let reads = 0;
  let answer = (): Promise<UsageReading> => Promise.resolve({ meters: [fiveHour, weekly] });
  let clock = 1_000_000;
  const emitted: ProviderUsage[] = [];
  const usage = new AccountUsage(
    {
      liveSession: () => ({
        usage: {
          read: () => {
            reads += 1;
            return answer();
          },
        },
      }),
      readWithoutSession: () => Promise.reject(new Error('a live session reads instead')),
      emit: (event) => {
        if (event.type === 'usage.updated') emitted.push(event.usage);
      },
    },
    () => clock,
  );

  await usage.refresh('claude', { panelOpen: false, immediate: false });
  usage.pushed('claude', [{ ...fiveHour, usedPercent: 35 }]);
  // A turn ending moments later keeps the answer it already has.
  usage.afterTurn('claude');
  answer = () => Promise.reject(new Error('get_usage changed shape'));
  clock += 61_000;
  await usage.refresh('claude', { panelOpen: false, immediate: false });
  usage.close();

  assert.equal(reads, 2);
  assert.deepEqual(
    emitted.map((entry) => [
      entry.meters.map((meter) => `${meter.id} ${String(meter.usedPercent)}`),
      entry.stale === true,
    ]),
    [
      [['five_hour 20', 'seven_day 40'], false],
      [['five_hour 35', 'seven_day 40'], false],
      [['five_hour 35', 'seven_day 40'], true],
    ],
  );
});

test('a partial Claude reading keeps the time of the last full one, and has none before that', async () => {
  let clock = 100_000;
  let reads = 0;
  let answer: () => Promise<UsageReading> = () => Promise.resolve({ meters: [fiveHour, weekly] });
  const emitted: ProviderUsage[] = [];
  const usage = new AccountUsage(
    {
      liveSession: () => undefined,
      readWithoutSession: () => {
        reads += 1;
        return answer();
      },
      emit: (event) => {
        if (event.type === 'usage.updated') emitted.push(event.usage);
      },
    },
    () => clock,
  );

  // Fresh read stamps updatedAt.
  await usage.refresh('claude', { panelOpen: true, immediate: true });
  const fresh = await usage.limits('claude');
  assert.equal(reads, 1);
  assert.deepEqual(
    fresh?.meters.map((meter) => (meter as { updatedAt?: number }).updatedAt),
    [100_000, 100_000],
  );

  // Immediate refresh within Claude's 60s cache window keeps the prior verified timestamp.
  clock += 5_000;
  await usage.refresh('claude', { panelOpen: true, immediate: true });
  const withinCache = await usage.limits('claude');
  assert.equal(reads, 1);
  assert.deepEqual(
    withinCache?.meters.map((meter) => (meter as { updatedAt?: number }).updatedAt),
    [100_000, 100_000],
  );

  // A partial answer, as while Claude's usage endpoint turns reads away, keeps the last full read's
  // time. An older one never empties a window that still runs, nor drops one.
  clock += 60_000;
  answer = () =>
    Promise.resolve({
      meters: [{ ...fiveHour, usedPercent: 0, resetsAt: undefined }],
      isPartial: true,
    });
  await usage.refresh('claude', { panelOpen: true, immediate: true });
  assert.equal(reads, 2);
  assert.deepEqual(
    emitted.at(-1)?.meters.map((meter) => meter.updatedAt),
    [100_000, 100_000],
  );
  const partial = await usage.limits('claude');
  assert.deepEqual(
    partial?.meters.map((meter) => [
      meter.usedPercent,
      (meter as { updatedAt?: number }).updatedAt,
    ]),
    [
      [20, 100_000],
      [40, 100_000],
    ],
  );

  // The next full read has its own time.
  clock += 60_000;
  answer = () => Promise.resolve({ meters: [fiveHour, weekly] });
  await usage.refresh('claude', { panelOpen: true, immediate: true });
  const restored = await usage.limits('claude');
  assert.equal(reads, 3);
  assert.deepEqual(
    restored?.meters.map((meter) => (meter as { updatedAt?: number }).updatedAt),
    [225_000, 225_000],
  );
  usage.close();
});
