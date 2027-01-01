// Readies main.cjs and its owners under the mainBootEval electron stub, then calls
// IPC handlers as the main window's top frame and as renderers they must reject,
// or (argv[2] === 'window') checks the main window's guards and teardown.
const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');
const { preferenceFilePath } = require('./hardwareAcceleration.cjs');
const { preferenceFilePath: menuBarPreferenceFilePath } = require('./menuBarPreference.cjs');
const { LOCAL_IMAGE_SCHEME } = require('./localImages.cjs');

const SENTINEL = 'MAIN_IPC_EVAL_OK';
const REJECTED = 'Desktop request rejected for unknown renderer.';
const PASSED = 'passed the sender check';
const PR_WORKSPACE_OPERATIONS = {
  'github-detect-pr': 'detectPr',
  'github-list-prs': 'listPrs',
  'github-view-pr': 'viewPr',
  'github-pr-diff': 'prDiff',
  'github-pr-checks': 'prChecks',
  'github-pr-comments': 'prComments',
  'github-create-pr': 'createPr',
  'github-post-comment': 'postComment',
  'github-merge-pr': 'mergePr',
};

// Browser pane pages send these through nativeBrowserPreload.cjs, so they
// cannot require the main window.
const BROWSER_PANE_CHANNELS = [
  'native-browser-design-event',
  'native-browser-passkey-refused',
  'native-browser-credential-capture',
];

function createBrowserWindowStub() {
  const created = Promise.withResolvers();
  const windows = [];
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      windows.push(this);
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.send = () => {};
      this.webContents.executeJavaScript = async () => undefined;
      this.webContents.setWindowOpenHandler = () => {};
      created.resolve(this);
    }
    loadFile() {}
    loadURL() {}
    isDestroyed() {
      return false;
    }
    isVisible() {
      return true;
    }
    isMinimized() {
      return false;
    }
    show() {}
    hide() {}
    focus() {}
    restore() {}
    setIcon() {}
    setVisibleOnAllWorkspaces() {}
    destroy() {
      windows.splice(windows.indexOf(this), 1);
      this.emit('closed');
    }
    static getAllWindows() {
      return windows;
    }
  }
  return { BrowserWindow, created: created.promise, windows };
}

// Guards run before a handler's first await, so even an async handler has
// rejected once the queued microtasks drain. Nothing here yields to the event
// loop, so a handler that gets past its guard never reaches its I/O.
async function senderCheck(handler, event) {
  const posted = [];
  // A listener that owns a MessagePort reports its rejection on the port.
  const port = { postMessage: (message) => posted.push(message.message), close() {} };
  let rejection;
  try {
    // Handlers destructure their payload before the guard runs, so pass an empty one.
    Promise.resolve(handler({ ...event, ports: [port] }, {})).catch((error) => {
      rejection = error.message;
    });
  } catch (error) {
    return error.message;
  }
  await null;
  return rejection ?? posted[0] ?? PASSED;
}

// Records what the main-process owners ask of modules that spawn gh or ptys,
// and of app lifecycle calls Electron only honours before ready.
function observeMain(electron) {
  const calls = [];
  const operationArgs = [];
  const boot = { privilegedSchemes: [], protocolHandlers: new Map() };
  let ready = false;
  const beforeReady = (name) => {
    if (ready) throw new Error(`${name} must be called before the app is ready`);
  };
  electron.app.whenReady = () => Promise.resolve().then(() => (ready = true));
  electron.app.disableHardwareAcceleration = () => {
    beforeReady('app.disableHardwareAcceleration');
    boot.hardwareAccelerationDisabled = true;
  };
  electron.app.relaunch = () => calls.push('relaunch');
  electron.protocol.registerSchemesAsPrivileged = (schemes) => {
    beforeReady('protocol.registerSchemesAsPrivileged');
    boot.privilegedSchemes.push(...schemes.map((entry) => entry.scheme));
  };
  // Only default-session handlers are recorded: web pages in other partitions must not reach them.
  electron.session.defaultSession.protocol = {
    handle: (scheme, handler) => boot.protocolHandlers.set(scheme, handler),
  };

  const github = require('./github.cjs');
  const conversation = require('./githubPrConversation.cjs');
  for (const operation of Object.values(PR_WORKSPACE_OPERATIONS)) {
    const owner = operation === 'prComments' ? conversation : github;
    owner[operation] = async (dir, options) => {
      operationArgs.push({ operation, dir, options });
      calls.push(operation);
    };
  }
  github.authenticate = async ({ onDeviceCode }) => onDeviceCode('ABCD-1234');
  github.cancelSetup = () => calls.push('cancel GitHub setup');
  const terminal = require('./terminal.cjs');
  const createTerminalManager = terminal.createTerminalManager;
  terminal.createTerminalManager = (options) => {
    const manager = createTerminalManager(options);
    const closeAll = manager.closeAll;
    manager.closeAll = () => {
      calls.push('close terminals');
      closeAll();
    };
    return manager;
  };
  return { calls, operationArgs, boot };
}

/**
 * The guest session every preview attaches into. Memoized the way Electron
 * memoizes a partition, because readiness is a property of that one session
 * object, and `setProxy` is held until a test releases it.
 */
function createGuestSessionStub() {
  const proxy = Promise.withResolvers();
  const calls = { proxy: 0 };
  const guestSession = {
    protocol: { handle() {} },
    webRequest: { onBeforeRequest() {} },
    setProxy() {
      calls.proxy += 1;
      return proxy.promise;
    },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
  };
  return { guestSession, release: proxy.resolve, calls };
}

/** Lets the main module's startup chain run until `done()` or the turns run out. */
async function settle(done, label) {
  for (let turn = 0; turn < 200; turn += 1) {
    if (done()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function bootMain(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-ipc-eval-'));
  process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'profile');
  fs.mkdirSync(userData);
  fs.writeFileSync(preferenceFilePath(userData), JSON.stringify({ version: 1, enabled: false }));
  // Only the menu bar check wants the panel, which would count as a second window.
  fs.writeFileSync(
    menuBarPreferenceFilePath(userData),
    JSON.stringify({ version: 1, app: false, bot: options.hasMenuBar === true }),
  );
  const sidecarEntry = path.join(root, 'sidecar.cjs');
  // Never reports ready, and runs until the supervisor stops it.
  fs.writeFileSync(
    sidecarEntry,
    "setInterval(() => {}, 60_000);\nprocess.on('disconnect', () => process.exit(0));\n",
  );
  // Even a handler that slips past its guard must not reach the real home directory.
  process.env.HOME = root;
  process.env.DROIDEX_USER_DATA_DIR = userData;
  process.env.SIDECAR_ENTRY = sidecarEntry;
  delete process.env.SENTRY_DSN;
  delete process.env.ELECTRON_START_URL;

  const electron = createElectronStub({
    appRoot: path.resolve(__dirname, '..'),
    userData,
    version: '0.0.0',
  });
  // The sidecar's utility process, as a plain Node child.
  electron.utilityProcess = {
    fork(modulePath, args, { cwd, env }) {
      const child = fork(modulePath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      const utility = new EventEmitter();
      utility.stdout = child.stdout;
      utility.stderr = child.stderr;
      utility.pid = child.pid;
      utility.postMessage = (message) => child.send(message);
      utility.kill = () => child.kill();
      child.on('message', (message) => utility.emit('message', message));
      child.on('exit', (code) => utility.emit('exit', code ?? 1));
      return utility;
    },
  };
  const channels = new Map();
  const register = (channel, handler) => channels.set(channel, handler);
  electron.ipcMain.handle = register;
  electron.ipcMain.on = register;
  const { BrowserWindow, created, windows } = createBrowserWindowStub();
  electron.BrowserWindow = BrowserWindow;
  electron.Menu = { buildFromTemplate: () => ({ popup() {} }), setApplicationMenu() {} };
  electron.session.defaultSession.getUserAgent = () => 'DROIDEX';
  // A quit while the stub sidecar starts asks whether to stop its agents.
  electron.dialog = { showMessageBox: async () => ({ response: 1 }) };
  const observed = observeMain(electron);
  if (options.remotePairing) {
    const hostModule = path.join(root, 'remoteHost.mjs');
    fs.writeFileSync(path.join(userData, 'remote-access.bin'), 'saved remote configuration');
    fs.writeFileSync(
      hostModule,
      `export function createRemoteHost(options) {
        return { resume() { options.changed({ enabled: true, pending: [{ id: 'pairing' }] }); } };
      }`,
    );
    const remoteAccess = require('./remoteAccess.cjs');
    const createRemoteAccess = remoteAccess.createRemoteAccess;
    remoteAccess.createRemoteAccess = (settings) => {
      const access = createRemoteAccess({
        ...settings,
        hostModule,
        changed(state) {
          settings.changed(state);
          options.remotePairing.delivered = true;
        },
      });
      const resume = access.resume;
      access.resume = () => {
        const promise = resume.call(access);
        options.remotePairing.resumePromise = promise;
        return promise;
      };
      return access;
    };
  }
  // Owned here rather than in `observeMain`: a startup check holds its `setProxy`.
  const guest = options.guestSession ?? createGuestSessionStub();
  if (!options.guestSession) guest.release();
  electron.session.fromPartition = () => guest.guestSession;
  installElectronStub(electron, path.join(root, 'resources'));
  require('./main.cjs');
  if (options.deferWindow) return { electron, channels, windows, guest, root, ...observed };
  return { electron, channels, mainWindow: await created, windows, guest, root, ...observed };
}

/**
 * A window — and therefore a guest — must not exist before the preview session's
 * network is off, and an `activate` that arrives during startup must wait for the
 * same setup rather than race it into a second window.
 */
async function checkStartupOrder() {
  const guest = createGuestSessionStub();
  const booted = await bootMain({ guestSession: guest, deferWindow: true });

  await settle(() => guest.calls.proxy === 1, 'the preview session to be configured');
  assert.deepEqual(
    booted.windows,
    [],
    'a window existed before the preview session was configured',
  );

  booted.electron.app.emit('activate');
  await settle(() => true, 'activate');
  assert.deepEqual(
    booted.windows,
    [],
    'activate opened a window before the session was configured',
  );

  guest.release();
  await settle(() => booted.windows.length > 0, 'the app window');
  assert.equal(booted.windows.length, 1, 'startup and activate both opened a window');

  booted.electron.app.emit('activate');
  await settle(() => true, 'activate after startup');
  assert.equal(booted.windows.length, 1, 'activate opened a second window');
}

async function checkRemotePairingStartupOrder() {
  const guest = createGuestSessionStub();
  const remotePairing = { delivered: false };
  const booted = await bootMain({ guestSession: guest, deferWindow: true, remotePairing });
  await settle(() => guest.calls.proxy === 1, 'preview proxy setup to start');
  assert.equal(booted.windows.length, 0);

  booted.electron.app.emit('activate');
  assert.ok(remotePairing.resumePromise, 'activate did not resume the remote host');
  await remotePairing.resumePromise;
  assert.equal(remotePairing.delivered, true);
  assert.equal(
    booted.windows.length,
    0,
    'remote pairing opened a window before the preview session was configured',
  );

  guest.release();
  await settle(() => booted.windows.length > 0, 'the app window');
  assert.equal(booted.windows.length, 1);
}

async function checkSenders({ channels, mainWindow }) {
  const mainFrameEvent = {
    sender: mainWindow.webContents,
    senderFrame: mainWindow.webContents.mainFrame,
  };
  assert.equal(await senderCheck(channels.get('bridge-info'), mainFrameEvent), PASSED);

  assert.deepEqual(
    BROWSER_PANE_CHANNELS.filter((channel) => !channels.has(channel)),
    [],
    'Browser pane channels that main.cjs no longer registers',
  );
  const foreignSenders = {
    'another renderer': { sender: new EventEmitter(), senderFrame: {} },
    'a main window subframe': { sender: mainWindow.webContents, senderFrame: {} },
  };
  const accepted = [];
  for (const [channel, handler] of channels) {
    if (BROWSER_PANE_CHANNELS.includes(channel)) continue;
    for (const [senderName, event] of Object.entries(foreignSenders)) {
      const outcome = await senderCheck(handler, event);
      if (outcome !== REJECTED) accepted.push(`${channel} from ${senderName}: ${outcome}`);
    }
  }
  assert.deepEqual(accepted, [], 'IPC handlers that did not reject a foreign sender');
}

/** The bot's panel reaches the desktop API and its own channels, and nothing else. */
async function checkMenuBarPanel() {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const { channels, windows, mainWindow } = await bootMain({ hasMenuBar: true });
  assert.equal(windows.length, 1);
  mainWindow.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await settle(() => windows.length === 2, "the bot's panel");
  const panel = windows.find((window) => window !== mainWindow);
  const topFrame = ({ webContents }) => ({
    sender: webContents,
    senderFrame: webContents.mainFrame,
  });
  const outcome = (channel, event) => senderCheck(channels.get(channel), event);

  const forEither = ['bridge-info', 'menu-bar-preference-get'];
  const forMain = [
    'menu-bar-chats-set',
    'menu-bar-new-chat-take',
    'secrets-list',
    'sign-ins-browsers',
    'simulator-support',
    'mac-permissions-status',
    'canvas-preview-terminate',
    'terminal-subscribe',
  ];
  const forPanel = [...channels.keys()].filter((name) => name.startsWith('menu-bar-panel-'));
  assert.equal(forPanel.length, 8);
  for (const channel of forEither) {
    assert.equal(await outcome(channel, topFrame(mainWindow)), PASSED, channel);
    assert.equal(await outcome(channel, topFrame(panel)), PASSED, channel);
  }
  for (const channel of forMain) {
    assert.equal(await outcome(channel, topFrame(panel)), REJECTED, `${channel} from the panel`);
  }
  for (const channel of forPanel) {
    assert.equal(await outcome(channel, topFrame(mainWindow)), REJECTED, `${channel} from main`);
  }
  const subframe = { sender: panel.webContents, senderFrame: {} };
  for (const channel of [...forEither, ...forPanel]) {
    assert.equal(await outcome(channel, subframe), REJECTED, `${channel} from a panel subframe`);
  }
  assert.notEqual(await outcome('menu-bar-panel-view', topFrame(panel)), REJECTED);
  assert.equal(await outcome('menu-bar-bot-set', subframe), REJECTED);
  assert.equal(await outcome('menu-bar-bot-news', subframe), REJECTED);
  assert.notEqual(await outcome('menu-bar-bot-news', topFrame(panel)), REJECTED);
  assert.notEqual(await outcome('menu-bar-bot-news', topFrame(mainWindow)), REJECTED);
}

async function checkMainWindow({
  electron,
  channels,
  mainWindow,
  root,
  calls,
  operationArgs,
  boot,
}) {
  const contents = mainWindow.webContents;
  const call = (channel, payload) =>
    channels.get(channel)({ sender: contents, senderFrame: contents.mainFrame }, payload);

  assert.equal(boot.hardwareAccelerationDisabled, true, 'saved GPU preference ignored at boot');
  assert.ok(boot.privilegedSchemes.includes(LOCAL_IMAGE_SCHEME));
  const svgPath = path.join(root, 'shot.svg');
  fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const image = await boot.protocolHandlers.get(LOCAL_IMAGE_SCHEME)({
    url: `${LOCAL_IMAGE_SCHEME}://image?p=${encodeURIComponent(svgPath)}`,
  });
  assert.equal(
    image.headers.get('content-security-policy'),
    "default-src 'none'; style-src 'unsafe-inline'",
  );
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');

  let prevented = false;
  contents.emit('will-navigate', { preventDefault: () => (prevented = true) }, 'https://x.test/');
  assert.equal(prevented, true, 'the main window navigated away from the app');

  for (const channel of Object.keys(PR_WORKSPACE_OPERATIONS)) {
    for (const dir of [undefined, 42, '  ']) {
      assert.equal((await call(channel, { dir })).ok, false, `${channel} with dir ${dir}`);
    }
    const plainFolder = await call(channel, { dir: root });
    assert.equal(plainFolder.reason, 'not_repository', `${channel} in a plain folder`);
    assert.equal(plainFolder.message, 'Not a git repository.', `${channel} in a plain folder`);
  }
  const bareRepository = path.join(root, 'bare.git');
  execFileSync('git', ['init', '--bare', '-q', bareRepository]);
  const bareResult = await call('github-list-prs', { dir: bareRepository });
  assert.equal(bareResult.reason, 'repository_lookup_failed');
  assert.match(bareResult.message, /work tree/);

  const missing = await call('github-list-prs', { dir: path.join(root, 'missing') });
  assert.equal(missing.reason, 'repository_lookup_failed');
  assert.equal(missing.message, 'Project folder does not exist.');

  if (process.platform !== 'win32') {
    const inaccessible = await call('github-list-prs', {
      dir: path.join(root, 'x'.repeat(300)),
    });
    assert.equal(inaccessible.reason, 'repository_lookup_failed');
    assert.match(inaccessible.message, /Could not access the project folder/);
  }

  await call('hardware-acceleration-preference-set', { enabled: true });
  await call('diagnostics-preference-set', { enabled: false });
  assert.deepEqual(calls, [], 'invalid PR requests or preference changes reached an operation');

  const repository = path.join(root, 'repository');
  const nested = path.join(repository, 'nested');
  fs.mkdirSync(nested, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repository });
  for (const [channel, operation] of Object.entries(PR_WORKSPACE_OPERATIONS)) {
    const before = operationArgs.length;
    await call(channel, { dir: nested });
    assert.equal(operationArgs.length, before + 1, `${channel} did not reach its operation`);
    assert.equal(
      operationArgs.at(-1)?.dir,
      fs.realpathSync(repository),
      `${channel} did not resolve the repository root`,
    );
    assert.equal(operationArgs.at(-1)?.operation, operation);
  }

  const spacedRepository = path.join(root, 'repository-with-trailing-space ');
  const spacedNested = path.join(spacedRepository, 'nested');
  fs.mkdirSync(spacedNested, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: spacedRepository });
  await call('github-list-prs', { dir: spacedNested });
  assert.equal(operationArgs.at(-1)?.dir, fs.realpathSync(spacedRepository));

  if (process.platform !== 'win32') {
    const cacheOne = path.join(root, 'cache-one');
    const cacheTwo = path.join(root, 'cache-two');
    fs.mkdirSync(cacheOne);
    fs.mkdirSync(cacheTwo);
    execFileSync('git', ['init', '-q'], { cwd: cacheOne });
    execFileSync('git', ['init', '-q'], { cwd: cacheTwo });
    const link = path.join(root, 'workspace-link');
    fs.symlinkSync(cacheOne, link, 'dir');
    await call('git-environment', { dir: link });
    fs.rmSync(link);
    fs.symlinkSync(cacheTwo, link, 'dir');
    await call('github-merge-pr', { dir: link, options: { number: 7 } });
    assert.equal(operationArgs.at(-1)?.dir, fs.realpathSync(cacheTwo));
  }
  calls.length = 0;

  const icons = [];
  mainWindow.setIcon = (iconPath) => icons.push(path.basename(iconPath));
  assert.throws(() => call('app-set-icon', { mode: 'sepia' }), /light, dark, or system/);
  electron.nativeTheme.shouldUseDarkColors = true;
  call('app-set-icon', { mode: 'system' });
  electron.nativeTheme.shouldUseDarkColors = false;
  electron.nativeTheme.emit('updated');
  call('app-set-icon', { mode: 'dark' });
  electron.nativeTheme.emit('updated');
  assert.deepEqual(icons, ['icon-dark.png', 'icon.png', 'icon-dark.png']);

  const deviceCodes = [];
  contents.send = (channel, payload) => channel === 'github-auth-code' && deviceCodes.push(payload);
  contents.isDestroyed = () => false;
  await call('github-authenticate');
  assert.deepEqual(deviceCodes, [{ code: 'ABCD-1234' }]);

  // The window closes last: afterwards mainWindow.cjs has no main window to address.
  const teardowns = {
    'renderer navigation': () => {
      contents.emit('did-start-navigation', {}, 'https://x.test/', false, true);
      assert.deepEqual(calls, [], 'a navigation the guard blocks tore the renderer down');
      const entry = pathToFileURL(path.join(electron.app.getAppPath(), 'dist/index.html')).href;
      contents.emit('did-start-navigation', {}, entry, false, true);
    },
    'renderer crash': () => contents.emit('render-process-gone', {}, { reason: 'crashed' }),
    // The app quits again once a starting sidecar has exited, or at once when the
    // login shell is so slow that none has started.
    'app quit': () =>
      new Promise((resolve) => {
        electron.app.quit = () => {
          let isPrevented = false;
          electron.app.emit('before-quit', { preventDefault: () => (isPrevented = true) });
          if (!isPrevented) resolve();
        };
        electron.app.quit();
      }),
    'window close': () => mainWindow.emit('closed'),
  };
  for (const [name, tearDown] of Object.entries(teardowns)) {
    contents.emit('did-finish-load');
    calls.length = 0;
    await tearDown();
    assert.deepEqual(calls, ['cancel GitHub setup', 'close terminals'], name);
  }
}

module.exports = { SENTINEL };

if (require.main === module) {
  const checks = {
    window: checkMainWindow,
    startup: checkStartupOrder,
    'remote-pairing-startup': checkRemotePairingStartupOrder,
    'menu-bar': checkMenuBarPanel,
  };
  const check = checks[process.argv[2]] ?? checkSenders;
  // Exit once the checks settle: the sidecar stub holds the event loop open, and
  // a handler that got past its sender guard must not reach its I/O.
  (['startup', 'remote-pairing-startup', 'menu-bar'].includes(process.argv[2])
    ? check()
    : bootMain().then(check)
  ).then(
    () => {
      process.stdout.write(`${SENTINEL}\n`);
      process.exit(0);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
