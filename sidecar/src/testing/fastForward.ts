import type { TestContext } from 'node:test';

const MAX_FAST_FORWARD_MS = 60_000;
const STEP_MS = 50;
const REAL_INTERVAL_NS = 1_000_000n;

/** Runs mocked time until `work` settles, letting real I/O finish between steps. */
export async function fastForward<T>(t: TestContext, work: Promise<T>): Promise<T> {
  const progress = { settled: false };
  const isSettled = () => progress.settled;
  const settle = () => {
    progress.settled = true;
  };
  work.then(settle, settle);
  let elapsed = 0;
  let lastTick = 0n;
  while (!isSettled()) {
    await new Promise((resolve) => setImmediate(resolve));
    if (isSettled()) break;
    const now = process.hrtime.bigint();
    if (lastTick !== 0n && now - lastTick < REAL_INTERVAL_NS) continue;
    lastTick = now;
    elapsed += STEP_MS;
    if (elapsed > MAX_FAST_FORWARD_MS) {
      throw new Error(`fastForward exceeded ${String(MAX_FAST_FORWARD_MS)}ms of mocked time`);
    }
    t.mock.timers.tick(STEP_MS);
  }
  return work;
}
