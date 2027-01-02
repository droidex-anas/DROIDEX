const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

const PNG = 'data:image/png;base64,Zg==';
const BOT = { name: 'Anne', status: 'Working', icon: { x1: PNG, x2: PNG } };
const NEWS = { title: 'Anne', body: 'Done', appSessionId: 'droidex-bot' };

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-menu-bar-test-'));
test.after(() => fs.rmSync(profile, { recursive: true, force: true }));
const electron = createElectronStub({
  appRoot: path.resolve(__dirname, '..'),
  userData: profile,
  version: '0.0.0-test',
});

let idleState = 'active';
let isRestarting = false;
let banners = [];
let trays = [];
let panels = [];
let beeps = 0;

class FakeTray extends EventEmitter {
  constructor(initialImage) {
    super();
    this.image = initialImage;
    trays.push(this);
  }
  setToolTip(text) {
    this.toolTip = text;
  }
  setImage(nextImage) {
    this.image = nextImage;
  }
  setIgnoreDoubleClickEvents() {}
  setContextMenu(menu) {
    this.menu = menu;
  }
  getBounds() {
    return { x: 900, y: 0, width: 30, height: 24 };
  }
  destroy() {
    trays = trays.filter((tray) => tray !== this);
  }
}

class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.visible = false;
    this.opacity = 1;
    this.ignoreMouseEvents = false;
    this.isInFront = false;
    this.webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      send: (channel, payload) => this.sent.push([channel, payload]),
      setWindowOpenHandler() {},
    });
  }
  setVisibleOnAllWorkspaces() {}
  setBackgroundColor() {}
  setVibrancy() {}
  loadFile() {}
  loadURL() {}
  isDestroyed() {
    return false;
  }
  isFocused() {
    return this.isInFront;
  }
  isVisible() {
    return this.visible;
  }
  setOpacity(value) {
    this.opacity = value;
  }
  setIgnoreMouseEvents(value) {
    this.ignoreMouseEvents = value;
  }
  setBounds(bounds) {
    this.bounds = bounds;
  }
  getBounds() {
    return this.bounds;
  }
  show() {
    this.visible = true;
    this.focus();
  }
  showInactive() {
    this.visible = true;
  }
  focus() {
    this.emit('focus');
  }
  hide() {
    this.visible = false;
    this.emit('hide');
  }
  destroy() {
    panels = panels.filter((panel) => panel !== this);
    this.emit('closed');
  }
}

class FakePanel extends FakeWindow {
  constructor() {
    super();
    panels.push(this);
  }
}

class FakeNotification extends EventEmitter {
  show() {
    banners.push(this);
    this.emit('show');
  }
  close() {}
}

function createFakeImage() {
  return {
    representations: [],
    isTemplate: false,
    isEmpty: () => false,
    getSize: () => ({ width: 18, height: 18 }),
    addRepresentation(rep) {
      this.representations.push(rep);
    },
    setTemplateImage(value) {
      this.isTemplate = value;
    },
  };
}
Object.assign(electron, {
  BrowserWindow: FakePanel,
  Tray: FakeTray,
  Notification: FakeNotification,
  Menu: { buildFromTemplate: (template) => Object.assign(new EventEmitter(), { template }) },
  nativeImage: { createFromDataURL: createFakeImage, createEmpty: createFakeImage },
  screen: Object.assign(new EventEmitter(), {
    getDisplayMatching: () => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
    }),
  }),
  systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) },
  clipboard: {},
  shell: {
    beep: () => {
      beeps += 1;
    },
  },
});
electron.powerMonitor.getSystemIdleState = () => idleState;
installElectronStub(electron, path.join(profile, 'resources'));

// The main window belongs to its own module, which these tests stand in for.
let mainWindow = null;
require('./mainWindow.cjs').getMainWindow = () => mainWindow;
const { createDesktopIpc } = require('./desktopIpc.cjs');
const { createMenuBar } = require('./menuBar.cjs');
const {
  nearestPanelSize,
  panelBounds,
  panelHeight,
  panelPlace,
} = require('./menuBarPlacement.cjs');
const { registerNotificationIpc } = require('./notificationIpc.cjs');
const { createRemoteDesktop } = require('./remoteDesktop.cjs');

function start(t, saved, platform = 'darwin') {
  const dir = fs.mkdtempSync(path.join(profile, 'case-'));
  const preferencePath = path.join(dir, 'menu-bar.json');
  if (saved !== undefined) fs.writeFileSync(preferencePath, saved);
  mainWindow = new FakeWindow();
  idleState = 'active';
  isRestarting = false;
  electron.nativeTheme.shouldUseDarkColors = false;
  banners = [];
  beeps = 0;
  const opened = [];
  const phones = [];
  const menuBar = createMenuBar({
    preferencePath,
    getAppearance: () => ({ translucent: false, backgroundColor: '#0a0a0a' }),
    openMainWindow: async () => {},
    openSession: (id) => opened.push(id),
    installWebviewAttachment: () => {},
    isRestartingToUpdate: () => isRestarting,
    platform,
  });
  const desktopIpc = createDesktopIpc({ ipcMain: electron.ipcMain, assertRenderer: () => {} });
  registerNotificationIpc({
    desktopIpc,
    remoteAccess: { notifyDevices: (id) => phones.push(id) },
    notificationActivation: { queueNotificationSessionOpen: (id) => opened.push(id) },
    menuBar,
  });
  menuBar.start();
  t.after(() => menuBar.close());
  return {
    menuBar,
    preferencePath,
    opened,
    phones,
    desktopIpc,
    notify: (sender, payload = NEWS) => desktopIpc.invoke('notify', payload, sender),
  };
}

test('a menu bar preference keeps valid patches across starts and refuses the rest', async (t) => {
  const { menuBar, preferencePath } = start(t);
  menuBar.setBot(BOT);
  menuBar.panel.open('compact');
  const [panel] = panels;
  const defaults = { app: true, bot: true, botSize: 'compact', botDropsDown: false };
  assert.deepEqual(menuBar.preference(), defaults);

  for (const patch of [null, { bot: 'no' }, { botSize: 'huge' }, { app: false, botDropsDown: 1 }]) {
    assert.throws(() => menuBar.setPreference(patch));
  }
  assert.deepEqual(menuBar.preference(), defaults, 'a refused patch changed a field');

  mainWindow = new FakeWindow();
  const expected = { ...defaults, app: false, botSize: 'expanded' };
  await Promise.all([
    menuBar.setPreference({ app: undefined, botSize: 'expanded' }),
    menuBar.setPreference({ app: false }),
  ]);
  for (const window of [mainWindow, panel]) {
    assert.deepEqual(window.sent.at(-1), ['menu-bar-preference-changed', expected]);
  }
  const saved = fs.readFileSync(preferencePath, 'utf8');
  menuBar.close();
  const restarted = start(t, saved).menuBar;
  assert.deepEqual(restarted.preference(), expected);
  restarted.close();

  // v1 saved botDropsDown: true by default; upgrade resets it to false once while keeping other choices.
  const v1 = JSON.stringify({
    version: 1,
    app: false,
    bot: true,
    botSize: 'expanded',
    botDropsDown: true,
  });
  const upgraded = start(t, v1);
  assert.deepEqual(upgraded.menuBar.preference(), {
    app: false,
    bot: true,
    botSize: 'expanded',
    botDropsDown: false,
  });
  await upgraded.menuBar.setPreference({ botDropsDown: true });
  const v2 = fs.readFileSync(upgraded.preferencePath, 'utf8');
  upgraded.menuBar.close();
  const keptOn = start(t, v2).menuBar;
  assert.deepEqual(keptOn.preference(), {
    app: false,
    bot: true,
    botSize: 'expanded',
    botDropsDown: true,
  });
  keptOn.close();

  assert.deepEqual(start(t, '{"version":2,"bot":').menuBar.preference(), defaults);
});

test('the panel stays on the screen that holds its icon and snaps to the nearer size', () => {
  const workArea = { x: 1440, y: 24, width: 1280, height: 776 };
  const place = { workArea, tray: { x: 2000, y: 0, width: 30, height: 24 } };
  assert.deepEqual(panelBounds(340, place), { x: 1825, y: 30, width: 380, height: 340 });
  assert.equal(panelBounds(10, place).height, 340);
  assert.equal(panelBounds(5000, place).height, 720);
  assert.equal(nearestPanelSize(529, place), 'compact');
  assert.equal(nearestPanelSize(531, place), 'expanded');

  const atEdge = { workArea, tray: { x: 2700, y: 0, width: 20, height: 24 } };
  const { x, width } = panelBounds(340, atEdge);
  assert.equal(x + width, workArea.x + workArea.width - 8);

  // A menu bar that hides itself leaves the whole short screen as the work area.
  const short = { workArea: { ...workArea, y: 0, height: 600 }, tray: place.tray };
  assert.equal(panelBounds(720, short).y, 30);
  assert.equal(30 + panelHeight('expanded', short), 592);
  assert.equal(nearestPanelSize(500, short), 'expanded');

  // What macOS reports for an icon a full menu bar has no room for.
  const display = {
    bounds: { x: 0, y: 0, width: 1470, height: 956 },
    workArea: { x: 0, y: 33, width: 1470, height: 863 },
  };
  const unseen = panelPlace({ x: 0, y: 940, width: 34, height: 33 }, display);
  assert.deepEqual(panelBounds(340, unseen), { x: 1082, y: 39, width: 380, height: 340 });
});

test('pressing the icon of an open panel closes it, even though the press blurs it first', (t) => {
  const { menuBar } = start(t);
  menuBar.setBot(BOT);
  assert.equal(panels.length, 0);
  const botTray = trays.at(-1);
  const press = () => botTray.emit('mouse-down', { ctrlKey: false });
  press();
  assert.equal(menuBar.panel.view(), 'open');

  const [panel] = panels;
  press();
  menuBar.panel.ready();
  assert.equal(panel.visible, false, 'a cancelled open came back when the page loaded');
  press();
  assert.equal(panel.visible, true);
  panel.emit('blur');
  press();
  assert.equal(menuBar.panel.view(), 'hidden');
  press();
  assert.equal(menuBar.panel.view(), 'open');

  panel.emit('sheet-begin');
  panel.emit('blur');
  assert.equal(menuBar.panel.view(), 'open', "the panel's own file dialog hid it");
});

test("a new message drops the bot's panel down until it has been left alone for a while", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { menuBar, notify: notifyFrom, phones } = start(t);
  const notify = () => notifyFrom(mainWindow.webContents);
  menuBar.setBot(BOT);
  await menuBar.setPreference({ botDropsDown: true });

  assert.deepEqual(await notify(), { shown: true });
  assert.equal(menuBar.panel.view(), 'peek');
  t.mock.timers.tick(5_000);
  await notify();
  t.mock.timers.tick(5_000);
  assert.equal(menuBar.panel.view(), 'peek', 'another message did not restart the wait');
  menuBar.panel.hold(true);
  t.mock.timers.tick(60_000);
  assert.equal(menuBar.panel.view(), 'peek', 'a held peek went away');
  menuBar.panel.hold(false);
  t.mock.timers.tick(8_000);
  assert.equal(menuBar.panel.view(), 'hidden');

  assert.deepEqual([banners.length, beeps], [0, 2]);
  assert.deepEqual(phones, ['droidex-bot', 'droidex-bot']);
});

test("the bot's news is told once, by its panel or by the window the user is in", async (t) => {
  const { menuBar, notify, phones } = start(t);
  const main = mainWindow.webContents;
  menuBar.setBot(BOT);
  const first = { message: 'one', decisions: [] };
  const next = { message: 'two', decisions: ['ask'] };
  assert.equal(menuBar.followBot(main, first), null);
  main.emit('render-process-gone', {}, { reason: 'crashed' });
  const [handover] = panels;
  assert.deepEqual(menuBar.followBot(handover.webContents, next), first);
  await notify(handover.webContents, { ...NEWS, silent: true });
  assert.deepEqual([phones.length, banners.length, beeps], [1, 1, 0]);
  assert.deepEqual(menuBar.followBot(main, next), next);
  assert.equal(panels.length, 0);

  menuBar.panel.open('compact');
  const [panel] = panels;
  menuBar.panel.hide();
  assert.equal(menuBar.followBot(panel.webContents, first), false);
  assert.deepEqual(menuBar.followBot(main, first), next);
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  panel.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await notify(main);
  assert.equal(banners.length, 2, 'a crashed panel kept the main window quiet');
  await notify(main, { ...NEWS, appSessionId: 'another-chat' });
  assert.equal(banners.length, 3);
});

test('a banner tells the news where the panel may not drop down', async (t) => {
  const { menuBar, notify, phones, opened, desktopIpc } = start(t);
  menuBar.setBot(BOT);
  mainWindow.emit('closed');
  mainWindow = null;
  const [panel] = panels;
  await notify(panel.webContents);
  assert.equal(menuBar.panel.view(), 'hidden');
  banners.at(-1).emit('click');
  assert.equal(menuBar.panel.view(), 'open', 'without a window the banner opens the panel');
  menuBar.panel.hide();
  assert.equal(banners.length, 1);

  mainWindow = new FakeWindow();
  await menuBar.setPreference({ botDropsDown: true });
  idleState = 'locked';
  await notify(panel.webContents);
  banners.at(-1).emit('click');
  assert.deepEqual(opened, ['droidex-bot']);
  assert.equal(banners.length, 2);

  idleState = 'active';
  const remote = createRemoteDesktop({ desktopIpc });
  remote.open('phone');
  await remote.call('phone', 'notify', ['Anne', 'Done', { appSessionId: 'droidex-bot' }]);
  assert.equal(banners.length, 3, 'a paired browser drops nothing down on the laptop');
  assert.equal(phones.length, 2);
});

test("the bot's icon is a template when unmarked and follows light and dark menu bars when marked", (t) => {
  const { menuBar } = start(t);
  menuBar.followBot(mainWindow.webContents, { decisions: [] });
  menuBar.setBot(BOT);
  const botTray = trays.at(-1);
  assert.equal(botTray.image.isTemplate, true);

  const LIGHT_PNG = 'data:image/png;base64,bA==';
  const DARK_PNG = 'data:image/png;base64,ZA==';
  menuBar.setBot({
    name: 'Anne',
    status: 'Idle, 1 new message',
    icon: {
      light: { x1: LIGHT_PNG, x2: LIGHT_PNG },
      dark: { x1: DARK_PNG, x2: DARK_PNG },
    },
  });
  assert.equal(botTray.image.isTemplate, false);
  assert.equal(botTray.image.representations[0].dataURL, LIGHT_PNG);

  electron.nativeTheme.shouldUseDarkColors = true;
  electron.nativeTheme.emit('updated');
  assert.equal(botTray.image.isTemplate, false);
  assert.equal(botTray.image.representations[0].dataURL, DARK_PNG);

  electron.nativeTheme.shouldUseDarkColors = false;
  electron.nativeTheme.emit('updated');
  assert.equal(botTray.image.representations[0].dataURL, LIGHT_PNG);

  assert.throws(() =>
    menuBar.setBot({
      name: 'Anne',
      status: 'Idle',
      icon: { light: { x1: 'bad', x2: PNG }, dark: { x1: PNG, x2: PNG } },
    }),
  );
});

test('what opens over the chat gets the full height without changing the saved size', async (t) => {
  const { menuBar } = start(t);
  menuBar.setBot(BOT);
  const heights = () => [panels[0].bounds.height, menuBar.preference().botSize];
  menuBar.panel.open('compact');
  menuBar.makeRoom(true);
  assert.deepEqual(heights(), [720, 'compact']);
  menuBar.panel.hide();
  menuBar.panel.open('compact');
  assert.deepEqual(heights(), [720, 'compact'], 'it came back without room for what is open');
  await menuBar.setPreference({ botSize: 'expanded' });
  await menuBar.setPreference({ botSize: 'compact' });
  assert.deepEqual(heights(), [720, 'compact'], 'choosing a size took the room away');
  menuBar.makeRoom(false);
  assert.deepEqual(heights(), [340, 'compact']);
});

test('an update that closed the panel and did not install leaves no dead icon', (t) => {
  const { menuBar } = start(t);
  menuBar.setBot(BOT);
  menuBar.panel.open('compact');
  const [panel] = panels;
  isRestarting = true;
  panel.destroy();
  assert.deepEqual([trays.length, menuBar.hasBot()], [1, false]);
  isRestarting = false;
  menuBar.start();
  assert.deepEqual([trays.length, panels.length, menuBar.hasBot()], [2, 0, true]);
});

test('turning the bot off takes its item and window away, and quitting takes everything', async (t) => {
  const { menuBar } = start(t);
  menuBar.setBot(BOT);
  menuBar.panel.open('compact');
  assert.deepEqual([trays.length, panels.length, menuBar.hasBot()], [2, 1, true]);
  await menuBar.setPreference({ bot: false });
  assert.deepEqual([trays.length, panels.length, menuBar.hasBot()], [1, 0, false]);
  await menuBar.setPreference({ bot: true });
  await menuBar.setPreference({ app: false });
  await menuBar.setPreference({ app: true });
  assert.equal(trays.length, 2);
  assert.equal(trays.at(-1).toolTip, 'Anne, Working', 'macOS hides all but the newest item first');
  menuBar.close();
  assert.deepEqual([trays.length, panels.length, menuBar.hasBot()], [0, 0, false]);
});

test('Windows gets no menu bar items, whatever the preference', async (t) => {
  const { menuBar } = start(t, undefined, 'win32');
  await menuBar.setPreference({ bot: true, botSize: 'expanded' });
  assert.deepEqual([trays.length, panels.length, menuBar.hasBot()], [0, 0, false]);
});
