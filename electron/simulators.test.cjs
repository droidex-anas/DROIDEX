const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulators } = require('./simulators.cjs');

const RUNNING = { udid: 'running', name: 'iPhone 18 Pro', family: 'iphone', state: 'on' };
const OFF = { udid: 'off', name: 'iPhone 17', family: 'iphone', state: 'off' };

function setUp({
  canConnect = () => true,
  canShutDown = () => true,
  finishStarting = async () => {},
} = {}) {
  const engines = [];
  const states = new Map();
  const shutDown = [];
  const started = new Set();
  const watchers = new Map();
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
  return { simulators, engines, states, shutDown, started, watchers };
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
  await simulators.attach('first', 'running');
  await simulators.attachForAgent('second', undefined, ['second']);
  assert.equal(simulators.state('second').device.udid, 'running');
  assert.equal(states.get('first').device, undefined);

  await simulators.attachForAgent('third', undefined, ['second', 'third']);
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
