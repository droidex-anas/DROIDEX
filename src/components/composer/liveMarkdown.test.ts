import assert from 'node:assert/strict';
import test from 'node:test';

import { ComposerInsetRedraws } from './liveMarkdown';

function redrawHarness() {
  let now = 0;
  let nextHandle = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; due: number }>();
  const delays: number[] = [];
  const redraws: number[] = [];
  const controller = new ComposerInsetRedraws(
    {
      now: () => now,
      requestFrame: (callback) => {
        const handle = nextHandle++;
        frames.set(handle, callback);
        return handle;
      },
      cancelFrame: (handle) => {
        frames.delete(handle);
      },
      setTimeout: (callback, delayMs) => {
        delays.push(delayMs);
        const handle = nextHandle++;
        timers.set(handle, { callback, due: now + delayMs });
        return handle;
      },
      clearTimeout: (handle) => {
        timers.delete(handle);
      },
    },
    () => {
      redraws.push(now);
    },
  );
  return {
    controller,
    redraws,
    delays,
    counts: () => ({ frames: frames.size, timers: timers.size }),
    fireFrame(elapsedMs: number) {
      now += elapsedMs;
      const first = frames.entries().next();
      assert.equal(first.done, false, 'expected a scheduled animation frame');
      const [handle, callback] = first.value;
      frames.delete(handle);
      callback();
    },
    fireTimer() {
      const first = timers.entries().next();
      assert.equal(first.done, false, 'expected a scheduled fallback timer');
      const [handle, timer] = first.value;
      timers.delete(handle);
      now = timer.due;
      timer.callback();
    },
  };
}

test('composer insets redraw every frame and once more at the bounded completion', () => {
  const harness = redrawHarness();
  harness.controller.start();
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });
  assert.deepEqual(harness.delays, [320]);

  harness.fireFrame(16);
  harness.fireFrame(16);
  assert.deepEqual(harness.redraws, [16, 32]);
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });

  harness.fireTimer();
  assert.deepEqual(harness.redraws, [16, 32, 320]);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});

test('a rapid inset retarget extends redraws through the full second window', () => {
  const harness = redrawHarness();
  harness.controller.start();
  harness.fireFrame(16);
  harness.fireFrame(34);
  harness.controller.start();
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });
  assert.deepEqual(harness.delays, [320, 320]);

  harness.fireFrame(100);
  harness.fireFrame(100);
  harness.fireFrame(100);
  assert.deepEqual(harness.redraws, [16, 50, 150, 250, 350]);

  harness.fireTimer();
  assert.deepEqual(harness.redraws, [16, 50, 150, 250, 350, 370]);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});

test('destroy cancels frame and fallback work without a final redraw', () => {
  const harness = redrawHarness();
  harness.controller.start();
  harness.controller.destroy();
  assert.deepEqual(harness.redraws, []);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});
