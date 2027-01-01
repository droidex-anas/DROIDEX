const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulators } = require('./simulators.cjs');

const RUNNING = { udid: 'running', name: 'iPhone 18 Pro', family: 'iphone', state: 'on' };
const OFF = { udid: 'off', name: 'iPhone 17', family: 'iphone', state: 'off' };

function setUp({
  canConnect = () => true,
  canShutDown = () => true,
  areOpenInXcode = async () => true,
  hasNewApp = async () => false,
  leftOn = async () => [],
  finishStarting = async () => {},
} = {}) {
  const engines = [];
  const states = new Map();
  const shutDown = [];
  const started = new Set();
  const watchers = new Map();
  const asleep = new Set();
  const opened = [];
  const simulators = createSimulators({
    onChange: (state) => states.set(state.appSessionId, state),
    devices: {
      list: async () => [RUNNING, { ...OFF, state: started.has('off') ? 'on' : 'off' }],
      boot: async (udid) => {
        const wasOff = udid === 'off' && !started.has(udid);
        started.add(udid);
        return wasOff;
      },
      finishStarting,
      areOpenInXcode,
      hasNewApp,
      isMemoryShort: async () => false,
      hold: () => () => {},
      isHeldElsewhere: async () => false,
      leftOn,
      setAppearance: async () => {},
      sleep: async (udid) => asleep.add(udid),
      wake: async (udid) => asleep.delete(udid),
      launch: async (udid, bundleId) => opened.push(bundleId),
      shutDown: async (udid) => {
        await new Promise(setImmediate);
        if (!canShutDown()) throw new Error('It would not shut down.');
        started.delete(udid);
        shutDown.push(udid);
      },
      watch: (udid, onChange) => {
        watchers.set(udid, onChange);
        return () => watchers.delete(udid);
      },
    },
    createEngine: ({ onScreen, onExit }) => {
      const asked = Promise.withResolvers();
      const reading = Promise.withResolvers();
      const engine = {
        onScreen,
        onExit,
        asked: asked.promise,
        reading,
        ready: canConnect(engines.length)
          ? Promise.resolve()
          : Promise.reject(new Error('No picture.')),
        elements: () => {
          asked.resolve();
          return reading.promise;
        },
        stop: async () => {},
      };
      engines.push(engine);
      return engine;
    },
  });
  return { simulators, engines, states, shutDown, started, watchers, asleep, opened };
}

test('one chat drives a device', async () => {
  const { simulators, states } = setUp();
  await simulators.attach('first', 'running');
  await assert.rejects(simulators.attach('second', 'running'), { code: 'in-use', chat: 'first' });
  const state = await simulators.attach('second', 'running', { takeOverFrom: 'first' });
  assert.equal(state.phase, 'live');
  assert.equal(states.get('first').phase, 'none');
});

test('an agent borrows a running device from a chat that is done with it', async () => {
  const { simulators, states } = setUp();
  simulators.setAgents({ second: 'working' });
  await simulators.attach('first', 'running');
  await simulators.attachForAgent('second');
  assert.equal(simulators.state('second').device.udid, 'running');
  assert.equal(states.get('first').device, undefined);

  simulators.setAgents({ second: 'working', third: 'working' });
  await simulators.attachForAgent('third');
  assert.equal(simulators.state('third').device.udid, 'off');
});

test('an old engine changes nothing', async () => {
  const { simulators, engines, states } = setUp();
  await simulators.attach('chat', 'running');
  const read = simulators.read('chat');
  await engines[0].asked;
  await simulators.attach('chat', 'off');
  const [old, current] = engines;
  current.onScreen({ width: 402, height: 874 });
  const before = states.get('chat');

  old.onScreen({ width: 1, height: 1 });
  old.reading.resolve([]);
  await assert.rejects(read, /connection .* lost/);
  old.onExit();

  assert.deepEqual(states.get('chat'), before);
  assert.equal(engines.length, 2);
});

test('gives up after three', async () => {
  const { simulators, engines, states } = setUp({ canConnect: (started) => started === 0 });
  await simulators.attach('chat', 'running');
  const read = simulators.read('chat');
  await engines[0].asked;
  engines[0].onExit();
  engines[0].reading.reject(new Error('The engine ended.'));
  await assert.rejects(read);
  await assert.rejects(simulators.read('chat'));
  assert.equal(states.get('chat').phase, 'lost');
  assert.equal(engines.length, 4);
});

test('quits only what it started', async () => {
  const { simulators, shutDown } = setUp();
  await simulators.attach('first', 'running');
  await simulators.attach('second', 'off');
  await simulators.closeAll();
  assert.deepEqual(shutDown, ['off']);
});

test('leaves running what somebody restarted', async () => {
  const { simulators, shutDown, watchers } = setUp();
  await simulators.attach('chat', 'off');
  watchers.get('off')({ ...OFF, state: 'on' }, true);
  await simulators.closeAll();
  assert.deepEqual(shutDown, []);
});

test('shuts down an unused device that a shell restarted, unless it is open in Xcode', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let isOpen = true;
  const { simulators, shutDown, watchers } = setUp({ areOpenInXcode: async () => isOpen });
  const goUnused = async () => {
    t.mock.timers.tick(30_000);
    t.mock.timers.tick(10 * 60_000);
    await new Promise(setImmediate);
    await simulators.list();
  };
  await simulators.attach('chat', 'off');
  watchers.get('off')({ ...OFF, state: 'on' }, true);
  await new Promise(setImmediate);
  await goUnused();
  assert.deepEqual(shutDown, []);
  isOpen = false;
  await goUnused();
  assert.deepEqual(shutDown, ['off']);
  assert.equal(simulators.state('chat').phase, 'off');
});

test('quitting shuts down what a chat used, unless it is open in Xcode', async () => {
  const { simulators, shutDown } = setUp({ areOpenInXcode: async () => false });
  await simulators.attach('chat', 'running');
  await simulators.closeAll();
  assert.deepEqual(shutDown, ['running']);
});

test('shuts down what it started once its chat takes another', async () => {
  const { simulators, shutDown } = setUp();
  await simulators.attach('chat', 'off');
  await simulators.attach('chat', 'running');
  await simulators.detach('chat');
  await simulators.list();
  assert.deepEqual(shutDown, ['off']);
});

test('a chat gets a running device that another is letting go of', async () => {
  const { simulators, started } = setUp();
  await simulators.attach('first', 'off');
  const [, state] = await Promise.all([
    simulators.detach('first'),
    simulators.attach('second', 'off'),
  ]);
  await new Promise(setImmediate);
  assert.equal(state.phase, 'live');
  assert.equal(started.has('off'), true);
});

test('letting go counts while a device is being attached', async () => {
  const { simulators, engines } = setUp();
  const attaching = simulators.attach('chat', 'running');
  await simulators.detach('chat');
  assert.equal((await attaching).phase, 'none');
  assert.equal(engines.length, 0);
});

test('a restart gives way to another choice made meanwhile', async () => {
  const { simulators } = setUp();
  await simulators.attach('chat', 'off');
  await Promise.all([simulators.restart('chat', 'off'), simulators.attach('chat', 'running')]);
  assert.equal(simulators.state('chat').device.udid, 'running');
});

test('shuts down what never finished starting', async (t) => {
  const finishStarting = async () => {
    throw new Error('It took too long.');
  };
  const attached = setUp({ finishStarting });
  await assert.rejects(attached.simulators.attach('chat', 'off'));
  await attached.simulators.list();
  assert.deepEqual(attached.shutDown, ['off']);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const booted = setUp({ finishStarting });
  await assert.rejects(booted.simulators.boot('chat', 'off'), /too long/);
  t.mock.timers.tick(10 * 60_000);
  await booted.simulators.list();
  assert.deepEqual(booted.shutDown, ['off']);
});

test('tries again when an unused simulator could not be shut down', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  let failures = 1;
  const { simulators, shutDown } = setUp({ canShutDown: () => failures-- <= 0 });
  await simulators.attach('chat', 'off');
  t.mock.timers.tick(30_000);
  t.mock.timers.tick(10 * 60_000);
  await simulators.list();
  await Promise.resolve();
  assert.deepEqual(shutDown, []);
  t.mock.timers.tick(10 * 60_000);
  await simulators.list();
  assert.deepEqual(shutDown, ['off']);
});

test('sleeps where it is unless somebody uses it, and shuts down later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { simulators, asleep, shutDown } = setUp({ areOpenInXcode: async () => false });
  simulators.setAgents({ chat: 'working' });
  const settle = () => new Promise(setImmediate);
  const pass = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  await simulators.attach('chat', 'off');

  await pass(30_000);
  await pass(9 * 60_000);
  assert.deepEqual([...asleep], [], 'its agent may be using it from a shell');
  await pass(60_000);
  assert.deepEqual([...asleep], ['off'], 'its agent works on something else');
  await pass(60 * 60_000);
  assert.deepEqual(shutDown, [], 'its agent may come back to it');
  simulators.usedFromShell('chat');
  await settle();
  assert.deepEqual([...asleep], [], 'its agent runs a command for it');

  simulators.setAgents({});
  await pass(30_000);
  assert.deepEqual([...asleep], ['off']);

  await simulators.setAppearance('chat', 'dark', () => {});
  assert.deepEqual([...asleep], [], 'it was used');

  await pass(30_000);
  assert.deepEqual([...asleep], ['off']);
  await pass(60 * 60_000);
  await simulators.list();
  assert.deepEqual(shutDown, ['off']);
});

test('shuts down what was left on, but nothing a chat has or Xcode shows', async () => {
  let isInXcode = true;
  const { simulators, shutDown } = setUp({
    leftOn: async () => ['running', 'left'],
    areOpenInXcode: async () => isInXcode,
  });
  await simulators.attach('chat', 'running');
  await simulators.shutDownStrays();
  assert.deepEqual(shutDown, []);
  isInXcode = false;
  await simulators.shutDownStrays();
  assert.deepEqual(shutDown, ['left']);
});

test('is not shut down when it is used again at the last moment', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise(setImmediate);
  let looking;
  const { simulators, shutDown } = setUp({
    areOpenInXcode: async () => false,
    hasNewApp: () => looking?.promise ?? Promise.resolve(false),
  });
  await simulators.attach('chat', 'running');
  t.mock.timers.tick(30_000);
  await settle();
  looking = Promise.withResolvers();
  t.mock.timers.tick(60 * 60_000);
  await settle();
  await simulators.setAppearance('chat', 'dark', () => {});
  looking.resolve(false);
  await simulators.list();
  assert.deepEqual(shutDown, []);
});

test('starting it again goes back to the app it ran', async () => {
  const { simulators, opened, states } = setUp();
  const app = { name: 'Pocket', bundleId: 'com.example.pocket' };
  await simulators.attach('chat', 'off');
  const target = await simulators.openForRun('chat');
  await target.open(app, { folder: __dirname, signal: target.signal });
  await simulators.shutDown('off');
  assert.deepEqual(states.get('chat').reopens, app);
  const { run } = await simulators.attach('chat', 'off');
  assert.deepEqual(opened, [app.bundleId, app.bundleId]);
  assert.deepEqual(run, { state: 'running', app, traced: false });
});

test('the app it ran does not come back over a new run', async () => {
  const { simulators } = setUp();
  await simulators.attach('chat', 'off');
  const before = await simulators.openForRun('chat');
  const app = { name: 'Pocket', bundleId: 'com.example.pocket' };
  await before.open(app, { folder: __dirname, signal: before.signal });
  await simulators.shutDown('off');
  const attached = simulators.attach('chat', 'off');
  while (simulators.state('chat').reopens || !simulators.state('chat').device)
    await new Promise(setImmediate);
  const building = { state: 'building', by: 'user' };
  (await simulators.openForRun('chat')).setRun(building);
  await attached;
  assert.deepEqual(simulators.state('chat').run, building);
});

test("an agent's note follows its element and goes with it", async () => {
  const { simulators, engines, states } = setUp();
  await simulators.attach('chat', 'running');
  const [engine] = engines;
  engine.onScreen({ width: 400, height: 800, turn: 0 });
  const button = { role: 'button', label: 'Save', box: { x: 10, y: 700, width: 100, height: 40 } };
  const see = (...elements) => {
    engine.elements = async () => elements;
    return simulators.read('chat');
  };
  await see({ ...button, ref: 'e1' });
  assert.throws(() => simulators.pointOut('chat', { ref: 'e1', text: 'a'.repeat(141) }));
  const area = { x: 390, y: 0, width: 20, height: 20 };
  assert.throws(() => simulators.pointOut('chat', { area, text: 'Here' }), /not inside/);
  simulators.pointOut('chat', { ref: 'e1', text: 'Moved this' });

  await see({ ...button, ref: 'e2', box: { ...button.box, y: 500 } });
  assert.equal(states.get('chat').notes[0].box.y, 500);
  simulators.pointOut('chat', { area: { x: 0, y: 490, width: 200, height: 60 }, text: 'Roomy' });
  await see({ ...button, ref: 'e3', box: { ...button.box, y: 500 } });
  assert.equal(states.get('chat').notes.length, 2);
  await see();
  assert.equal(states.get('chat').notes, undefined);
});
