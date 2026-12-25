const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installAppQuit } = require('./appQuit.cjs');

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ working, reminders: left, answer = 0, window = {} }) {
  const calls = [];
  const dialogs = [];
  const stopped = Promise.withResolvers();
  const app = new EventEmitter();
  app.getName = () => 'DROIDEX';
  app.quit = () => {
    calls.push('quit');
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => (prevented = true) });
    if (!prevented) calls.push('exit');
  };
  const sidecar = {
    working,
    lifecycle: 'healthy',
    stopping: false,
    isStopping: () => sidecar.stopping,
    snapshot: () => ({
      lifecycle: sidecar.lifecycle,
      processAlive: sidecar.lifecycle !== 'stopped',
    }),
    wakesDue: 0,
    reminders: left,
    workLeft: async () => {
      if (sidecar.working instanceof Error) throw sidecar.working;
      if (sidecar.lifecycle === 'stopped') return { working: 0, wakesDue: 0 };
      return { working: sidecar.working, wakesDue: sidecar.wakesDue, reminders: sidecar.reminders };
    },
    stop: () => {
      calls.push('stop sidecar');
      sidecar.lifecycle = 'stopped';
      sidecar.stopping = true;
      return stopped.promise.then(() => {
        sidecar.stopping = false;
      });
    },
  };
  installAppQuit({
    app,
    dialog: {
      showMessageBox: async (...args) => {
        dialogs.push(args.at(-1).message);
        return { response: answer };
      },
    },
    platform: 'darwin',
    sidecar,
    getMainWindow: () => window,
    openMainWindow: async () => calls.push('open window'),
    keepsSidecarWithoutWindows: () => false,
    hideWindows: () => calls.push('hide windows'),
    saveDocuments: async () => {},
    closeServices: () => calls.push('close services'),
    logError: () => {},
  });
  return { app, sidecar, calls, dialogs, finishStop: () => stopped.resolve() };
}

test('quitting while agents work asks first, and Cancel leaves the app and its sidecar running', async () => {
  const { app, calls, dialogs } = harness({ working: 2, answer: 0 });
  app.quit();
  await settle();
  assert.deepEqual(dialogs, ['2 agents are still working']);
  assert.deepEqual(calls, ['quit', 'open window']);
});

test('a confirmed quit exits only after the sidecar has stopped', async () => {
  const { app, calls, dialogs, finishStop } = harness({ working: 1, answer: 1 });
  app.quit();
  await settle();
  assert.deepEqual(dialogs, ['An agent is still working']);
  assert.deepEqual(calls, ['quit', 'hide windows', 'stop sidecar']);

  finishStop();
  await settle();
  assert.deepEqual(calls, [
    'quit',
    'hide windows',
    'stop sidecar',
    'quit',
    'close services',
    'stop sidecar',
    'exit',
  ]);
});

test('a second quit while the sidecar stops still waits for it to exit', async () => {
  const { app, calls, finishStop } = harness({ working: 0 });
  app.quit();
  await settle();
  app.quit();
  await settle();
  assert.deepEqual(calls, ['quit', 'hide windows', 'stop sidecar', 'quit']);

  finishStop();
  await settle();
  assert.deepEqual(calls, [
    'quit',
    'hide windows',
    'stop sidecar',
    'quit',
    'quit',
    'close services',
    'stop sidecar',
    'exit',
  ]);
});

test('a quit while an older sidecar still stops asks whether its replacement works', async () => {
  const { app, sidecar, calls, dialogs } = harness({ working: 1, answer: 0 });
  sidecar.stopping = true;
  app.quit();
  await settle();
  assert.deepEqual(dialogs, ['An agent is still working']);
  assert.deepEqual(calls, ['quit', 'open window']);
});

test('a sidecar started while a confirmed quit waits is stopped before the app exits', async () => {
  const { app, sidecar, calls, finishStop } = harness({ working: 1, answer: 1 });
  app.quit();
  await settle();
  sidecar.lifecycle = 'starting';
  finishStop();
  await settle();
  assert.deepEqual(calls, [
    'quit',
    'hide windows',
    'stop sidecar',
    'stop sidecar',
    'quit',
    'close services',
    'stop sidecar',
    'exit',
  ]);
});

test('a quit asks first when the sidecar cannot say whether agents work', async () => {
  const { app, calls, dialogs } = harness({ working: new Error('timed out'), answer: 0 });
  app.quit();
  await settle();
  assert.deepEqual(dialogs, ['Agents may still be working']);
  assert.deepEqual(calls, ['quit', 'open window']);
});

test('a quit while the sidecar starts asks first and waits for it to exit', async () => {
  const { app, sidecar, calls, dialogs, finishStop } = harness({
    working: new Error('starting'),
    answer: 1,
  });
  sidecar.lifecycle = 'starting';
  app.quit();
  await settle();
  assert.deepEqual(dialogs, ['Agents may still be working']);
  assert.deepEqual(calls, ['quit', 'hide windows', 'stop sidecar']);

  finishStop();
  await settle();
  assert.deepEqual(calls, [
    'quit',
    'hide windows',
    'stop sidecar',
    'quit',
    'close services',
    'stop sidecar',
    'exit',
  ]);
});

test('closing the last window on macOS keeps the sidecar until its agents and report wakes finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const busy of ['working', 'wakesDue']) {
    const { app, sidecar, calls } = harness({ working: 0, window: null });
    sidecar[busy] = 1;
    app.emit('window-all-closed');
    await settle();
    assert.deepEqual(calls, [], busy);

    sidecar[busy] = 0;
    t.mock.timers.tick(30_000);
    await settle();
    assert.deepEqual(calls, ['stop sidecar'], busy);
  }
});

test('a reminder still to come asks before DROIDEX closes, by a quit or by its last window', async () => {
  const reminders = { from: 'Anne', count: 2, next: Date.now() + 60_000 };
  const quit = harness({ working: 0, reminders, answer: 0 });
  quit.app.quit();
  await settle();
  assert.deepEqual(quit.dialogs, ['Anne still has 2 reminders for you']);
  assert.deepEqual(quit.calls, ['quit', 'open window']);

  const closed = harness({ working: 0, reminders, answer: 0, window: null });
  closed.app.emit('window-all-closed');
  await settle();
  assert.deepEqual(closed.dialogs, ['Anne still has 2 reminders for you']);
  assert.deepEqual(closed.calls, ['open window']);
});

test('a reminder set after the last window closed asks before the sidecar stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, sidecar, dialogs, calls } = harness({ working: 1, answer: 1, window: null });
  app.emit('window-all-closed');
  await settle();
  assert.deepEqual(dialogs, []);

  sidecar.working = 0;
  sidecar.reminders = { from: 'Anne', count: 1, next: Date.now() + 60_000 };
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(dialogs, ['Anne still has a reminder for you']);
  assert.deepEqual(calls, ['stop sidecar']);
});
