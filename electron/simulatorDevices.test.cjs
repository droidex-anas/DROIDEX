const assert = require('node:assert/strict');
const test = require('node:test');
const { createSimulatorDevices } = require('./simulatorDevices.cjs');

const TYPE = 'com.apple.CoreSimulator.SimDeviceType.';
const RUNTIME = 'com.apple.CoreSimulator.SimRuntime.';

// One answer of `simctl list --json`, cut down to a device of each kind.
const LISTED = {
  devicetypes: [
    { identifier: `${TYPE}iPhone-18-Pro`, name: 'iPhone 18 Pro', productFamily: 'iPhone' },
    { identifier: `${TYPE}iPhone-Duo`, name: 'iPhone Duo', productFamily: 'iPhone' },
    { identifier: `${TYPE}iPad-A16`, name: 'iPad (A16)', productFamily: 'iPad' },
    { identifier: `${TYPE}Apple-Watch-Ultra-3`, name: 'Ultra 3', productFamily: 'Apple Watch' },
  ],
  runtimes: [
    { identifier: `${RUNTIME}iOS-27-2`, name: 'iOS 27.2', version: '27.2', platform: 'iOS' },
    {
      identifier: `${RUNTIME}iOS-27-2-iPhone19-4`,
      name: 'iOS 27.2',
      version: '27.2',
      platform: 'iOS',
    },
    {
      identifier: `${RUNTIME}watchOS-27-2`,
      name: 'watchOS 27.2',
      version: '27.2',
      platform: 'watchOS',
    },
  ].map((runtime) => ({ ...runtime, isAvailable: true })),
  devices: {
    [`${RUNTIME}iOS-27-2-iPhone19-4`]: [listed('duo', 'iPhone Duo', 'iPhone-Duo')],
    [`${RUNTIME}iOS-26-4`]: [
      { ...listed('removed', 'iPhone 18 Pro', 'iPhone-18-Pro'), isAvailable: false },
    ],
    [`${RUNTIME}watchOS-27-2`]: [listed('watch', 'Ultra 3', 'Apple-Watch-Ultra-3')],
    [`${RUNTIME}iOS-27-2`]: [
      listed('ipad', 'iPad (A16)', 'iPad-A16'),
      listed('phone', 'iPhone 18 Pro', 'iPhone-18-Pro', 'Booted'),
    ],
  },
};

function listed(udid, name, type, state = 'Shutdown') {
  return { udid, name, state, isAvailable: true, deviceTypeIdentifier: `${TYPE}${type}` };
}

test('lists only what can run', async () => {
  const devices = createSimulatorDevices({ simctl: async () => JSON.stringify(LISTED) });
  const runtime = 'iOS 27.2';
  assert.deepEqual(await devices.list(), [
    { udid: 'phone', name: 'iPhone 18 Pro', runtime, family: 'iphone', state: 'on' },
    { udid: 'ipad', name: 'iPad (A16)', runtime, family: 'ipad', state: 'off' },
    { udid: 'duo', name: 'iPhone Duo', runtime, family: 'iphone', state: 'off' },
  ]);
});

test('starts again a device that came on without a screen', async () => {
  let state = 'Shutdown';
  const boots = [];
  const devices = createSimulatorDevices({
    simctl: async (action) => {
      if (action === 'list')
        return JSON.stringify({
          ...LISTED,
          devices: {
            [`${RUNTIME}iOS-27-2`]: [listed('phone', 'iPhone 18 Pro', 'iPhone-18-Pro', state)],
          },
        });
      if (action === 'shutdown') state = 'Shutdown';
      if (action !== 'boot') return '';
      boots.push(state);
      state = 'Booted';
      if (boots.length === 1) throw new Error('Invalid argument', { cause: { code: 22 } });
      return '';
    },
  });
  assert.equal(await devices.boot('phone'), true);
  assert.deepEqual(boots, ['Shutdown', 'Shutdown']);
});

test('Windows is told that simulators need a Mac, without running its tools', async () => {
  const devices = createSimulatorDevices({ platform: 'win32' });
  assert.deepEqual(await devices.support(), { ok: false, reason: 'mac' });
  await assert.rejects(devices.list(), { message: 'Simulators need a Mac.' });
});
