const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNativeBrowserManager } = require('./nativeBrowser.cjs');

const ERROR_PAGE = 'chrome-error://chromewebdata/';
const HOST = { id: 1 };

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'native-browser-'));
test.after(() => fs.rmSync(userData, { recursive: true }));

// Guests are the <webview> contents the renderer mounts; loading a URL listed
// in `unreachable` lands on Chromium's error page, as an unreachable host does.
function createBrowser() {
  const folder = fs.mkdtempSync(path.join(userData, 'app-'));
  const unreachable = new Set();
  const loads = [];
  const loadFailures = [];
  const sessions = new Map();
  const session = {
    fromPartition(partition) {
      const ses = {
        setDevicePermissionHandler: (handler) => (ses.device = handler),
        setPermissionCheckHandler: (handler) => (ses.check = handler),
        setPermissionRequestHandler: (handler) => (ses.request = handler),
        on() {},
        webRequest: {
          onSendHeaders: (_filter, handler) => (ses.requestSent = handler),
          onCompleted: (_filter, handler) => (ses.requestDone = handler),
          onErrorOccurred() {},
        },
      };
      sessions.set(partition, ses);
      return ses;
    },
  };
  const manager = createNativeBrowserManager({
    app: { isPackaged: true, getPath: () => folder },
    appName: 'DROIDEX',
    session,
    dialog: {},
    safeStorage: {},
    getMainWindow: () => ({ isDestroyed: () => false }),
    onBrowserInput() {},
    preloadPath: '/app/nativeBrowserPreload.cjs',
    getHostAppUrl: () => 'http://localhost:5173/',
    sendToRenderer: (channel, payload) => {
      if (channel === 'native-browser-load-failed') loadFailures.push(payload.error);
    },
  });

  // What the renderer and Electron do when the pane mounts a page.
  function mountGuest(browserSessionId) {
    const { src } = manager.reserve(browserSessionId, HOST);
    const webPreferences = {};
    manager.handleWillAttach({ preventDefault() {} }, webPreferences, { src }, HOST);
    const guest = new EventEmitter();
    Object.assign(guest, {
      url: 'about:blank',
      webPreferences,
      getType: () => 'webview',
      isDestroyed: () => false,
      close() {},
      getURL: () => guest.url,
      getTitle: () => 'Page',
      isLoadingMainFrame: () => false,
      navigationHistory: {
        getActiveIndex: () => 0,
        canGoBack: () => false,
        canGoForward: () => false,
      },
      loadURL: async (url) => {
        loads.push(url);
        guest.url = unreachable.has(url) ? ERROR_PAGE : url;
      },
      reload: () => loads.push(`reload:${guest.url}`),
      setWindowOpenHandler() {},
      setBackgroundThrottling() {},
    });
    manager.handleCreated(guest);
    manager.handleAttached(guest);
    return guest;
  }

  return { manager, mountGuest, unreachable, loads, loadFailures, sessions };
}

test('browser pages use their own persistent partition and are denied every permission', async () => {
  const { manager, mountGuest, sessions } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://example.test/');

  assert.equal(guest.webPreferences.partition, 'persist:droidex-browser');
  const ses = sessions.get('persist:droidex-browser');
  assert.equal(ses.device({ deviceType: 'hid' }), false);
  assert.equal(ses.check(null, 'media'), false);
  let granted;
  ses.request(null, 'geolocation', (value) => (granted = value));
  assert.equal(granted, false);
});

test('a page switched to another profile reopens there, and keeps it after it is closed', async () => {
  const { manager, mountGuest, loads } = createBrowser();
  const url = 'https://example.test/';
  mountGuest('tab');
  await manager.open('tab', url);
  const work = manager.profiles.create({ name: 'Work' });

  manager.profiles.use({ browserSessionId: 'tab', id: work.id });
  const { partition } = mountGuest('tab').webPreferences;
  await new Promise(setImmediate);
  assert.notEqual(partition, 'persist:droidex-browser');
  assert.deepEqual(loads, [url, url]);

  // Quitting closes every page.
  manager.close('tab');
  manager.profiles.use({ id: manager.profiles.list().firstId });
  assert.equal(mountGuest('tab').webPreferences.partition, partition);
});

test('a remounted page reopens its URL, but not one that failed until it is retried', async () => {
  const { manager, mountGuest, unreachable, loads, loadFailures } = createBrowser();
  const url = 'https://down.test/';
  const remount = () => {
    manager.release('tab');
    return mountGuest('tab');
  };
  unreachable.add(url);
  let guest = mountGuest('tab');
  await manager.open('tab', url);
  guest.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', url, true);
  assert.deepEqual(loadFailures, ['ERR_NAME_NOT_RESOLVED']);

  guest = remount();
  assert.deepEqual(loads, [url]);
  await manager.reload('tab');
  assert.deepEqual(loads, [url, url]);

  unreachable.clear();
  guest.emit('did-navigate', {}, url);
  remount();
  await new Promise(setImmediate);
  assert.deepEqual(loads, [url, url, url]);
});

test('opening a page that does not load says so, unless something replaced the load', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { manager, mountGuest } = createBrowser();
  const guest = mountGuest('tab');
  const failWith = (code) => {
    guest.loadURL = () => Promise.reject(new Error(`${code} loading 'https://down.test/'`));
  };
  failWith('ERR_FAILED (-2)');
  await assert.rejects(manager.open('tab', 'https://down.test/'), /did not load: ERR_FAILED/);
  failWith('ERR_ABORTED (-3)');
  await manager.open('tab', 'https://down.test/');
});

test('a crashed page reports the crash and blocks actions until it is reloaded', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { manager, mountGuest, loads, loadFailures } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://app.test/');

  guest.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.deepEqual(loadFailures, ['crashed']);
  await assert.rejects(manager.open('tab', 'https://app.test/next'), /crashed/);

  await manager.reload('tab');
  await manager.open('tab', 'https://app.test/next');
  assert.deepEqual(loads, [
    'https://app.test/',
    'reload:https://app.test/',
    'https://app.test/next',
  ]);
});

test('a page is where it stayed, not where a link would have led', async () => {
  const { manager, mountGuest } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://app.test/');
  guest.emit('will-navigate', { preventDefault() {} }, 'https://app.test/next');
  assert.equal(manager.handOver('tab', true).url, 'https://app.test/');
});

test('what the page logs while the user has it is never the agent’s', async () => {
  const { manager, mountGuest } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://app.test/');
  const log = (message) => guest.emit('console-message', { level: 'info', message });
  log('before');
  manager.handOver('tab', true);
  log('signed in as the user');
  manager.handOver('tab', false);
  log('after');

  const read = { action: 'console', browserSessionId: 'tab', startBy: Infinity };
  const { consoleEvents } = await manager.runAgentAction(read);
  assert.deepEqual(
    consoleEvents.map(({ message }) => message),
    ['before', 'after'],
  );
});

test('what Electron says about a page is not in its console', async () => {
  const { manager, mountGuest } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://app.test/');
  const sourceId = 'https://app.test/';
  for (const message of ['Electron Security Warning (Insecure Resources) …', 'from the page'])
    guest.emit('console-message', { level: 'warning', message, sourceId });

  const read = { action: 'console', browserSessionId: 'tab', startBy: Infinity };
  const { consoleEvents } = await manager.runAgentAction(read);
  assert.deepEqual(
    consoleEvents.map(({ message }) => message),
    ['from the page'],
  );
});

test('a request the user made is not the agent’s when it is answered after the page is given back', async () => {
  const { manager, mountGuest, sessions } = createBrowser();
  mountGuest('tab').id = 7;
  await manager.open('tab', 'https://app.test/');
  const [{ requestSent, requestDone }] = sessions.values();
  const request = (id) => ({ id, webContentsId: 7, url: `https://app.test/${id}` });
  const send = (id, timestamp) => requestSent({ ...request(id), timestamp });
  const answer = (id) => requestDone({ ...request(id), timestamp: Date.now(), statusCode: 200 });

  manager.handOver('tab', true);
  send('sign-in', Date.now() - 1000);
  manager.handOver('tab', false);
  send('sign-in', Date.now() + 1); // a redirect goes on under the same id
  answer('sign-in');
  send('mine', Date.now() + 1);
  answer('mine');

  const read = { action: 'network', browserSessionId: 'tab', startBy: Infinity };
  const { networkEvents } = await manager.runAgentAction(read);
  assert.deepEqual(
    networkEvents.map(({ url }) => url),
    ['https://app.test/mine'],
  );
});

test('a page action still waiting on a load does nothing once the browser closes', async () => {
  const { manager, mountGuest } = createBrowser();
  const guest = mountGuest('tab');
  await manager.open('tab', 'https://app.test/');
  let finishLoad;
  guest.loadURL = () => new Promise((resolve) => (finishLoad = resolve));
  guest.navigationHistory.canGoBack = () => true;
  guest.navigationHistory.goBack = () => assert.fail('went back after the browser closed');
  const opening = manager.open('tab', 'https://app.test/next');
  await new Promise(setImmediate);

  const back = manager.goBack('tab');
  await new Promise(setImmediate);
  manager.close('tab');
  finishLoad();
  await assert.rejects(back, /browser is not open/);
  await opening;
});
