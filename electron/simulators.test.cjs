const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulators } = require('./simulators.cjs');

const RUNNING = { udid: 'running', name: 'iPhone 18 Pro', family: 'iphone', state: 'on' };
const OFF = { udid: 'off', name: 'iPhone 17', family: 'iphone', state: 'off' };

function setUp({ canConnect = () => true } = {}) {
  const engines = [];
  const states = new Map();
  const shutDown = [];
  const watchers = new Map();
  const simulators = createSimulators({
    onChange: (state) => states.set(state.appSessionId, state),
    devices: {
      list: async () => [RUNNING, OFF],
      boot: async (udid) => udid === 'off',
      finishStarting: async () => {},
      shutDown: async (udid) => void shutDown.push(udid),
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
  return { simulators, engines, states, shutDown, watchers };
}

test('one chat drives a device', async () => {
  const { simulators, states } = setUp();
  await simulators.attach('first', 'running');
  await assert.rejects(simulators.attach('second', 'running'), { code: 'in-use', chat: 'first' });
  const state = await simulators.attach('second', 'running', { takeOverFrom: 'first' });
  assert.equal(state.phase, 'live');
  assert.equal(states.get('first').phase, 'none');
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
  await simulators.detach('chat');
  watchers.get('off')({ ...OFF, state: 'on' }, true);
  await simulators.closeAll();
  assert.deepEqual(shutDown, []);
});

test('letting go counts while a device is being attached', async () => {
  const { simulators, engines } = setUp();
  const attaching = simulators.attach('chat', 'running');
  await simulators.detach('chat');
  assert.equal((await attaching).phase, 'none');
  assert.equal(engines.length, 0);
});
