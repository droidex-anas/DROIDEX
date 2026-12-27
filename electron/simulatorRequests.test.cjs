const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulatorRequests } = require('./simulatorRequests.cjs');

function setUp({ attachment = () => 'phone', started } = {}) {
  const run = { state: 'running', app: { name: 'Droidex' } };
  const elements = [{ ref: 'e1', role: 'button', label: 'Save' }];
  const requests = createSimulatorRequests({
    simulators: () => ({
      state: () => ({ phase: 'live' }),
      attachment,
      read: async () => elements,
      appInFront: async () => undefined,
      screenshot: async () => ({ data: 'picture' }),
      inputs: async (_appSessionId, _steps, checkWanted) => {
        await started;
        checkWanted();
      },
    }),
    builds: () => ({ run: async () => run, wait: async () => run, cancelByAgent: () => {} }),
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
  return { ask, run, elements };
}

test('waiting for a build tells how it went and never shows the screen', async () => {
  const { ask, run, elements } = setUp();
  assert.deepEqual((await ask('run')).elements, elements);
  assert.deepEqual(await ask('wait'), { ok: true, state: { phase: 'live' }, run });
});

test('a run shows nothing of a simulator the chat took since', async () => {
  const attached = ['first', 'second'];
  const { ask, run } = setUp({ attachment: () => attached.shift() });
  assert.deepEqual(await ask('run'), { ok: true, state: { phase: 'live' }, run });
});

test('a Stop takes back a tap that waits for the simulator, and not the next one', async () => {
  const started = Promise.withResolvers();
  const { ask } = setUp({ started: started.promise });
  const tap = ask('input');
  await ask('stop');
  const next = ask('input');
  started.resolve();
  assert.deepEqual(await tap, { ok: false, error: 'The user stopped this.' });
  assert.equal((await next).ok, true);
});
