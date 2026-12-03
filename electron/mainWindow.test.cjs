// Focused checks for the readiness-gated window reveal: a focus request
// during startup and a confirmed quit must never show the window early.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-mainwindow-test-'));
const electron = createElectronStub({
  appRoot: path.resolve(__dirname, '..'),
  userData,
  version: '0.0.0-test',
});
const windows = [];
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.visible = options?.show !== false;
    this.focused = false;
    this.destroyed = false;
    this.webContents = new EventEmitter();
    this.webContents.mainFrame = {};
    this.webContents.send = () => {};
    this.webContents.setWindowOpenHandler = () => {};
    windows.push(this);
  }
  loadFile() {}
  loadURL() {}
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {
    this.focused = true;
  }
  isVisible() {
    return this.visible;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isMinimized() {
    return false;
  }
  restore() {}
  setIcon() {}
}
electron.BrowserWindow = BrowserWindow;
electron.Menu = { buildFromTemplate: () => ({ popup() {} }), setApplicationMenu() {} };
electron.clipboard = { readText: () => '', writeText() {} };
electron.shell = { openExternal: async () => {} };
installElectronStub(electron, path.join(userData, 'resources'));

function boot() {
  // mainWindow.cjs holds the window singleton in module state: re-require it
  // for an independent window per check.
  delete require.cache[require.resolve('./mainWindow.cjs')];
  windows.length = 0;
  const {
    createMainWindowController,
    focusMainWindow,
    cancelMainWindowReveal,
  } = require('./mainWindow.cjs');
  const controller = createMainWindowController({
    appName: 'DROIDEX',
    devInstance: null,
    installWebviewAttachment: () => {},
    deliverPendingNotificationOpen: () => {},
    reloadFocusedBrowser: () => false,
    closeRendererOwnedTerminals: () => {},
    forgetBrowserWatchers: () => {},
    cleanupClosedWindow: () => {},
    attachPowerTier: () => {},
  });
  return { windows, controller, focusMainWindow, cancelMainWindowReveal };
}

test('a focus request before ready-to-show waits for the reveal instead of flashing', () => {
  const h = boot();
  h.controller.createMainWindow();
  const window = h.windows[0];
  assert.equal(window.isVisible(), false, 'the window starts hidden');

  h.focusMainWindow();
  assert.equal(window.isVisible(), false, 'focus never shows the window before first paint');
  assert.equal(window.focused, false);

  window.emit('ready-to-show');
  assert.equal(window.isVisible(), true, 'ready-to-show reveals the window');
  assert.equal(window.focused, true, 'the requested focus lands with the reveal');
});

test('a cancelled reveal never re-shows a hidden quitting window', () => {
  const h = boot();
  h.controller.createMainWindow();
  const window = h.windows[0];

  h.cancelMainWindowReveal();
  window.emit('ready-to-show');
  assert.equal(window.isVisible(), false, 'ready-to-show after a confirmed quit stays hidden');
});

test('the reveal fallback respects a cancellation from a confirmed quit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = boot();
  h.controller.createMainWindow();
  const window = h.windows[0];

  t.mock.timers.tick(1_500);
  assert.equal(window.isVisible(), true, 'the fallback reveals a stuck window');

  const second = boot();
  second.controller.createMainWindow();
  const quitting = second.windows[0];
  second.cancelMainWindowReveal();
  t.mock.timers.tick(1_500);
  assert.equal(quitting.isVisible(), false, 'a cancelled fallback never fires after quit');
});
