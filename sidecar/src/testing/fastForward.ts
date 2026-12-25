import type { TestContext } from 'node:test';

/** Runs mocked time until `work` settles, letting real I/O finish between steps. */
export async function fastForward<T>(t: TestContext, work: Promise<T>): Promise<T> {
  const progress = { settled: false };
  const settle = () => {
    progress.settled = true;
  };
  work.then(settle, settle);
  while (!progress.settled) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  return work;
}
