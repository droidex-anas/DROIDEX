const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulatorRequests } = require('./simulatorRequests.cjs');

test('waiting for a build tells how it went and never shows the screen', async () => {
  const run = { state: 'running', app: { name: 'Droidex' } };
  const elements = [{ ref: 'e1', role: 'button', label: 'Save' }];
  const requests = createSimulatorRequests({
    simulators: () => ({
      state: () => ({ phase: 'live' }),
      read: async () => elements,
      appInFront: async () => undefined,
      screenshot: async () => ({ data: 'picture' }),
    }),
    builds: () => ({ run: async () => run, wait: async () => run }),
  });
  const ask = (action) =>
    new Promise((resolve) => {
      const message = { type: 'simulator.request', appSessionId: 'chat', request: { action } };
      requests.handle(
        { ...message, expiresAt: Date.now() + 1000 },
        ({ result }) => resolve(result),
        () => false,
      );
    });
  assert.deepEqual((await ask('run')).elements, elements);
  assert.deepEqual(await ask('wait'), { ok: true, state: { phase: 'live' }, run });
});
