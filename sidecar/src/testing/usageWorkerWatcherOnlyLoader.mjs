import { register } from 'tsx/esm/api';

register();

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) => {
  if (delay !== 60_000) return realSetTimeout(callback, delay, ...args);
  const timer = realSetTimeout(callback, 2_147_483_647, ...args);
  timer.unref();
  return timer;
};

await import('../usage/usageWorker.ts');
