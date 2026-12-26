import test from 'node:test';
import assert from 'node:assert/strict';
import { startAutomaticAppUpdateChecks } from './appUpdate';

test('new checks run when the user comes back, and at once after one that failed', async () => {
  const previousWindow = globalThis.window;
  const answers = ['failed', 'found', 'found'];
  let checks = 0;
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(events, {
      setInterval: () => 1,
      clearInterval: () => undefined,
      droidex: { checkAppUpdate: () => Promise.resolve(answers[checks++]) },
    }),
  });
  try {
    const stop = startAutomaticAppUpdateChecks();
    await new Promise(setImmediate);
    assert.equal(checks, 1);
    events.dispatchEvent(new Event('focus'));
    await new Promise(setImmediate);
    assert.equal(checks, 2);
    events.dispatchEvent(new Event('focus'));
    assert.equal(checks, 2);
    stop();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
  }
});
