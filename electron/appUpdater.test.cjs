const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppUpdater } = require('./appUpdater.cjs');

function harness() {
  const calls = [];
  let install;
  const autoUpdater = {
    downloadUpdate: async () => calls.push('download'),
    quitAndInstall: () => calls.push('install'),
  };
  const updater = createAppUpdater({
    autoUpdater,
    app: { getVersion: () => '1.2.3', isPackaged: true },
    platform: 'darwin',
    arch: 'arm64',
    prepareToInstall: async () => calls.push('prepare'),
    scheduleInstall: (callback) => {
      install = callback;
    },
  });
  return { updater, calls, runInstall: () => install?.() };
}

test('install waits for sidecar shutdown before handing control to the updater', async () => {
  const { updater, calls, runInstall } = harness();

  assert.deepEqual(await updater.downloadAndInstall(), { status: 'downloaded' });
  assert.deepEqual(calls, ['download', 'prepare']);

  runInstall();
  assert.deepEqual(calls, ['download', 'prepare', 'install']);
});
