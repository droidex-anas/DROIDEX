// A Node `electron` stub for requiring main.cjs and its owners. By default it does
// not ready the app, create windows, dispatch IPC, or spawn the sidecar.
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function unused(name) {
  const throwOnUse = () => {
    throw new Error(`electron stub: ${name} was used during main-module evaluation`);
  };
  return new Proxy(throwOnUse, {
    get(_target, prop) {
      if (prop === 'prototype') return Function.prototype;
      throw new Error(
        `electron stub: ${name}.${String(prop)} was used during main-module evaluation`,
      );
    },
    apply: throwOnUse,
    construct: throwOnUse,
  });
}

function createElectronStub(options) {
  const appRoot = options.appRoot;
  const paths = {
    home: os.homedir(),
    appData: path.join(options.userData, 'appData'),
    userData: options.userData,
    temp: os.tmpdir(),
    exe: process.execPath,
    logs: path.join(options.userData, 'logs'),
    crashDumps: path.join(options.userData, 'crashDumps'),
    sessionData: path.join(options.userData, 'sessionData'),
  };

  const app = new EventEmitter();
  app.isPackaged = false;
  app.name = 'DROIDEX';
  app.setName = (name) => {
    app.name = name;
  };
  app.getName = () => app.name;
  app.getVersion = () => options.version;
  app.getAppPath = () => appRoot;
  app.getPath = (name) => {
    if (!Object.hasOwn(paths, name)) throw new Error(`electron stub: unknown app path ${name}`);
    return paths[name];
  };
  app.setPath = (name, value) => {
    if (!path.isAbsolute(value) || !fs.existsSync(value)) {
      throw new Error('Electron app.setPath requires an existing absolute directory');
    }
    paths[name] = value;
  };
  app.disableHardwareAcceleration = () => {};
  app.requestSingleInstanceLock = () => true;
  app.isReady = () => false;
  // Stay pending: resolving would enter createMainWindow, which this stub refuses.
  app.whenReady = () => new Promise(() => {});
  app.quit = () => {};
  app.exit = () => {};
  app.relaunch = () => {};
  app.commandLine = { appendSwitch() {} };
  app.getAppMetrics = () => [];

  const protocol = {
    registerSchemesAsPrivileged() {},
    handle() {},
    registerStringProtocol() {},
  };
  const defaultSession = {
    protocol,
    setProxy: () => Promise.resolve(),
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    getPreloads: () => [],
    setPreloads() {},
    registerPreloadScript() {},
  };
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  ipcMain.removeHandler = () => {};

  const nativeTheme = new EventEmitter();
  nativeTheme.shouldUseDarkColors = false;

  const powerMonitor = new EventEmitter();
  powerMonitor.isOnBatteryPower = () => false;

  return {
    app,
    BrowserWindow: unused('BrowserWindow'),
    Menu: unused('Menu'),
    Notification: unused('Notification'),
    WebContentsView: unused('WebContentsView'),
    dialog: unused('dialog'),
    ipcMain,
    nativeTheme,
    powerMonitor,
    protocol,
    safeStorage: unused('safeStorage'),
    session: {
      defaultSession,
      fromPartition() {
        return defaultSession;
      },
    },
    shell: unused('shell'),
    webContents: { getAllWebContents: () => [] },
    net: unused('net'),
    // electron-updater's MacUpdater registers native autoUpdater listeners
    // while `require('electron-updater')` evaluates on darwin.
    autoUpdater: new EventEmitter(),
    screen: new EventEmitter(),
    Tray: unused('Tray'),
  };
}

function installElectronStub(electron, resourcesPath) {
  process.resourcesPath = resourcesPath;
  Object.defineProperty(process.versions, 'electron', { value: '37.2.0', configurable: true });
  Object.defineProperty(process.versions, 'chrome', { value: '136.0.0.0', configurable: true });
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
}

module.exports = { createElectronStub, installElectronStub };
