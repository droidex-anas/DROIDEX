const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  createAppUpdater,
  compareSemverParts,
  parseSparkleVersion,
  readBoundedText,
} = require('./appUpdater.cjs');

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ latest = '1.3.0', packaged = true, platform = 'darwin', confirms = true } = {}) {
  const calls = [];
  const feed = { latest };
  const sparkle = {
    download: (listener) => {
      calls.push('download');
      sparkle.report = listener;
    },
    install: () => calls.push('install'),
  };
  const updater = createAppUpdater({
    app: { getVersion: () => '1.2.3', getName: () => 'DROIDEX', isPackaged: packaged },
    platform,
    installMode: 'sparkle',
    sparkleFeedUrl: 'https://updates.example/appcast.xml',
    fetchText: async () => {
      calls.push('fetch');
      if (!feed.latest) throw new Error('offline');
      return `<sparkle:shortVersionString>${feed.latest}</sparkle:shortVersionString>`;
    },
    sparkleUpdater: () => sparkle,
    onState: () => {},
    confirmRestart: async () => confirms,
    logError: () => {},
  });
  return { updater, sparkle, feed, calls, status: () => updater.state().status };
}

async function readyHarness(options) {
  const app = harness(options);
  await app.updater.check();
  app.updater.download();
  app.sparkle.report('ready');
  app.calls.length = 0;
  return app;
}

test('a release goes from found to downloaded to a restart', async () => {
  const { updater, sparkle, calls, status } = harness();

  assert.equal(await updater.check(), 'found');
  assert.deepEqual(updater.state(), { status: 'available', current: '1.2.3', version: '1.3.0' });

  updater.download();
  sparkle.report('found', '1.3.1');
  sparkle.report('downloading', 42);
  assert.deepEqual(updater.state(), {
    status: 'downloading',
    current: '1.2.3',
    version: '1.3.1',
    percent: 42,
  });
  sparkle.report('preparing');
  sparkle.report('ready');
  assert.equal(status(), 'ready');

  await Promise.all([updater.restart(), updater.restart()]);
  assert.equal(status(), 'restarting');
  assert.deepEqual(calls, ['fetch', 'download', 'install']);
});

test('a check that fails keeps the release already found, and one that finds it withdrawn drops it', async () => {
  const { updater, feed, status } = harness();
  await updater.check();

  feed.latest = null;
  assert.equal(await updater.check(), 'failed');
  assert.equal(status(), 'available');

  feed.latest = '1.2.3';
  assert.equal(await updater.check(), 'current');
  assert.equal(status(), 'idle');
});

test('automatic updates download a release by themselves, and give up on one that keeps failing', async () => {
  const { updater, sparkle, feed, calls, status } = harness();
  await Promise.all([updater.checkAndDownload(), updater.checkAndDownload()]);
  assert.equal(status(), 'downloading');
  assert.deepEqual(calls, ['fetch', 'download']);

  sparkle.report('failed', 'The connection was lost.');
  feed.latest = null;
  await updater.checkAndDownload();
  assert.equal(status(), 'failed', 'no try is spent while offline');
  feed.latest = '1.3.0';

  for (let attempt = 0; attempt < 4; attempt += 1) {
    sparkle.report('failed', 'The signature does not match.');
    await updater.checkAndDownload();
  }
  assert.equal(status(), 'failed');
  assert.equal(calls.filter((call) => call === 'download').length, 3);

  feed.latest = '1.3.1';
  await updater.checkAndDownload();
  assert.equal(status(), 'downloading');
});

test('checks asked for together share one answer', async () => {
  const { updater, calls } = harness();
  assert.deepEqual(await Promise.all([updater.check(), updater.check()]), ['found', 'found']);
  assert.deepEqual(calls, ['fetch']);
});

test('a check never disturbs an update that is downloading or ready', async () => {
  const { updater, status, calls } = await readyHarness();
  assert.equal(await updater.check(), 'found');
  assert.equal(status(), 'ready');
  assert.deepEqual(calls, []);
});

test('declining the restart keeps the downloaded update ready', async () => {
  const { updater, status, calls } = await readyHarness({ confirms: false });
  await updater.restart();
  assert.equal(status(), 'ready');
  assert.deepEqual(calls, []);
});

test('a failed download can be tried again', async () => {
  const { updater, sparkle, status, calls } = harness();
  await updater.check();
  updater.download();
  sparkle.report('failed', 'The network connection was lost.');
  sparkle.report('dismissed');
  assert.equal(updater.state().error, 'The network connection was lost.');

  updater.download();
  assert.equal(status(), 'downloading');
  assert.deepEqual(calls, ['fetch', 'download', 'download']);
});

test('an install that fails or is refused is no longer restarting', async () => {
  for (const [event, status] of [
    ['failed', 'failed'],
    ['dismissed', 'available'],
  ]) {
    const app = await readyHarness();
    await app.updater.restart();
    app.sparkle.report(event, 'Not installed.');
    assert.equal(app.status(), status);
  }
});

test('the electron-updater engine follows the same steps', async () => {
  const calls = [];
  const autoUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => ({ updateInfo: { version: '1.3.0' } }),
    downloadUpdate: async () => autoUpdater.emit('download-progress', { percent: 42.9 }),
    quitAndInstall: () => calls.push('install'),
  });
  const states = [];
  const updater = createAppUpdater({
    app: { getVersion: () => '1.2.3', isPackaged: true },
    platform: 'darwin',
    installMode: 'automatic',
    loadAutoUpdater: () => autoUpdater,
    onState: ({ status, percent }) => states.push(percent ? `${status} ${percent}` : status),
    confirmRestart: async () => true,
    logError: () => {},
  });

  await updater.check();
  updater.download();
  await settle();
  await updater.restart();

  assert.equal(autoUpdater.autoDownload, false);
  assert.deepEqual(states, ['available', 'downloading', 'downloading 42', 'ready', 'restarting']);
  assert.deepEqual(calls, ['install']);

  autoUpdater.emit('error', new Error('The signature does not match.'));
  assert.equal(updater.state().error, 'The signature does not match.');
});

test('development and Windows builds never contact the production update feed', async () => {
  for (const options of [{ packaged: false }, { platform: 'win32' }]) {
    const { updater, calls } = harness(options);
    assert.equal(await updater.checkAndDownload(), 'current');
    updater.download();
    await updater.restart();
    assert.deepEqual(calls, []);
  }
});

test('versions compare numerically and Sparkle appcast versions are parsed explicitly', () => {
  assert.equal(compareSemverParts('1.10.0', '1.9.9') > 0, true);
  assert.equal(compareSemverParts('v2.0', '2.0.0'), 0);

  assert.equal(
    parseSparkleVersion(
      '<item><sparkle:shortVersionString>\n  1.0.1\n</sparkle:shortVersionString></item>',
    ),
    '1.0.1',
  );
  assert.throws(() => parseSparkleVersion('<rss />'), /no valid release version/);
  assert.throws(
    () =>
      parseSparkleVersion('<sparkle:shortVersionString>1.0.1-beta.1</sparkle:shortVersionString>'),
    /no valid release version/,
  );
});

test('Sparkle appcast reads are size bounded', async () => {
  const response = new Response('x'.repeat(9));
  await assert.rejects(() => readBoundedText(response, 8), /size limit/);
});
