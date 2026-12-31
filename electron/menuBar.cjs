// DROIDEX in the macOS menu bar: its own item, a menu of recent chats, and the
// bot's item, which drops down the bot's chat. This owns the preference behind
// both and applies every change, whether from Settings, the panel or a menu.
const { app, Menu, nativeImage, nativeTheme, powerMonitor, shell, Tray } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { getMainWindow, isWindowUsable } = require('./mainWindow.cjs');
const { appMenuTemplate, botMenuTemplate, menuBarChats } = require('./menuBarMenus.cjs');
const { createMenuBarPanel } = require('./menuBarPanel.cjs');
const {
  menuBarPatch,
  readMenuBarPreferenceSync,
  saveMenuBarPreference,
} = require('./menuBarPreference.cjs');
const { pictureFrom } = require('./notificationIpc.cjs');

const BOT_SESSION_ID = 'droidex-bot';
const APP_ICON = path.join(__dirname, 'assets', 'menuBarTemplate.png');
const MAX_ICON_POINTS = 44;
// macOS keeps an item where the user moved it for as long as its id stays the same.
const APP_ITEM_ID = '5f0f3c1e-6d0b-4c56-9a41-6d3b8f2c7a10';
const BOT_ITEM_ID = 'b1c7a2d4-93f5-4e0e-8c1d-2f7e5a9046bb';

function createMenuBar({
  preferencePath,
  getAppearance,
  openMainWindow,
  openSession,
  installWebviewAttachment,
  isRestartingToUpdate,
  platform = process.platform,
}) {
  let preference = readMenuBarPreferenceSync({ filePath: preferencePath });
  let saving = Promise.resolve();
  let isStarted = false;
  let chats = [];
  let hasNewChatRequest = false;
  let appTray = null;
  let isAppMenuOpen = false;
  let botTray = null;
  // As the panel last drew it, for an item that is made again or flips with the menu bar.
  let botImages = null;
  let botToolTip = '';

  function currentBotImage() {
    if (!botImages) return null;
    return nativeTheme.shouldUseDarkColors ? botImages.dark : botImages.light;
  }

  function applyBotImage() {
    const image = currentBotImage();
    if (image) botTray?.setImage(image);
  }
  const panel = createMenuBarPanel({
    getAppearance,
    getTrayBounds: () => botTray.getBounds(),
    installWebviewAttachment,
    isRestartingToUpdate,
    // An update closes every window first, and an item without its panel does nothing.
    onClosed: () => {
      botTray?.destroy();
      botTray = null;
    },
  });

  function sendToMainWindow(channel, payload) {
    if (isWindowUsable(getMainWindow())) getMainWindow().webContents.send(channel, payload);
  }

  function apply() {
    if (!isStarted) return;
    if (!preference.app) removeAppTray();
    if (!preference.bot) panel.destroy();
    // The newest item stands nearest the clock, and a full menu bar hides the
    // others behind the notch, so the bot's is always the last one made.
    const isAppNew = preference.app && !appTray;
    if (isAppNew) createAppTray();
    if (preference.bot && (isAppNew || !botTray)) createBotTray();
  }

  // Applies before saving, so a failed write costs only the next start.
  function setPreference(payload) {
    const patch = menuBarPatch(payload);
    preference = { ...preference, ...patch };
    const saved = preference;
    apply();
    if (patch.botSize) panel.showSize(patch.botSize);
    sendToMainWindow('menu-bar-preference-changed', saved);
    panel.send('menu-bar-preference-changed', saved);
    const save = saving.then(() =>
      saveMenuBarPreference({ fs: fsp, filePath: preferencePath, preference: saved }),
    );
    saving = save.catch(() => {});
    return save.then(() => saved);
  }

  function setFromMenu(patch) {
    setPreference(patch).catch((error) =>
      console.error('[menu-bar] Could not save the preference:', error),
    );
  }

  function createAppTray() {
    appTray = new Tray(APP_ICON, APP_ITEM_ID);
    appTray.setToolTip('DROIDEX');
    // The press opens the menu set by then, so it lists each chat's age as of now.
    appTray.on('mouse-down', refreshAppMenu);
    refreshAppMenu();
  }

  function removeAppTray() {
    appTray?.destroy();
    appTray = null;
    isAppMenuOpen = false;
  }

  // Replacing a menu while it is open would leave its rows dead.
  function refreshAppMenu() {
    if (!appTray || isAppMenuOpen) return;
    const menu = Menu.buildFromTemplate(
      appMenuTemplate({
        chats,
        now: Date.now(),
        newChat: requestNewChat,
        openChat: openSession,
        openApp: () => void openMainWindow(),
        quit: () => app.quit(),
      }),
    );
    menu.on('menu-will-show', () => {
      isAppMenuOpen = true;
    });
    menu.on('menu-will-close', () => {
      isAppMenuOpen = false;
    });
    appTray.setContextMenu(menu);
  }

  function requestNewChat() {
    hasNewChatRequest = true;
    void openMainWindow().then(() => sendToMainWindow('menu-bar-new-chat'));
  }

  function setBot({ name, status, icon } = {}) {
    if (typeof name !== 'string' || typeof status !== 'string') {
      throw new Error('The menu bar bot needs a name and a status.');
    }
    botImages = botIcon(icon);
    panel.markBotDrawn();
    botToolTip = [name, status].filter(Boolean).join(', ').slice(0, 300);
    applyBotImage();
    botTray?.setToolTip(botToolTip);
  }

  // The panel draws the icon, so the item is blank until its page has loaded.
  function createBotTray() {
    if (botTray) botTray.destroy();
    else panel.create();
    botTray = new Tray(currentBotImage() ?? nativeImage.createEmpty(), BOT_ITEM_ID);
    botTray.setToolTip(botToolTip);
    // Otherwise a quick second press is a double click, and the menu misses it.
    botTray.setIgnoreDoubleClickEvents(true);
    botTray.on('mouse-down', (event) => {
      if (!event.ctrlKey) panel.toggle(preference.botSize);
    });
    botTray.on('click', (event) => {
      if (event.ctrlKey) showBotMenu();
    });
    botTray.on('right-click', showBotMenu);
  }

  function showBotMenu() {
    panel.hide();
    botTray.popUpContextMenu(
      Menu.buildFromTemplate(
        botMenuTemplate({
          botSize: preference.botSize,
          openInApp: () => openInApp(BOT_SESSION_ID),
          setBotSize: (botSize) => setFromMenu({ botSize }),
          remove: () => setFromMenu({ bot: false }),
        }),
      ),
    );
  }

  function openInApp(appSessionId) {
    if (typeof appSessionId !== 'string' || !appSessionId.trim()) {
      throw new Error('A session id is required.');
    }
    panel.hide();
    openSession(appSessionId.trim());
  }

  return {
    /** Puts the items that are missing in the menu bar. Only macOS has one. */
    start() {
      const wasStarted = isStarted;
      isStarted = platform === 'darwin';
      if (isStarted && !wasStarted) nativeTheme.on('updated', applyBotImage);
      apply();
    },
    close() {
      if (isStarted) nativeTheme.off('updated', applyBotImage);
      isStarted = false;
      removeAppTray();
      panel.destroy();
    },
    preference: () => preference,
    setPreference,
    setChats(payload) {
      chats = menuBarChats(payload);
      refreshAppMenu();
    },
    takeNewChat() {
      const hadRequest = hasNewChatRequest;
      hasNewChatRequest = false;
      return hadRequest;
    },
    setBot,
    openInApp,
    makeRoom: (isNeeded) => panel.makeRoom(isNeeded, preference.botSize),
    panel,
    /** The bot answers from the menu bar, so it keeps working without a window. */
    hasBot: () => botTray !== null,
    /** Whether the panel tells the bot's news, so the main window leaves it to it. */
    tellsNews: (appSessionId) => appSessionId === BOT_SESSION_ID && panel.hasBot(),
    /** Shows a message of the bot's in its panel. False leaves it to a notification. */
    showNews(appSessionId, { silent }) {
      if (appSessionId !== BOT_SESSION_ID || !panel.hasBot() || isScreenLocked()) return false;
      if (panel.view() === 'hidden' && !preference.botDropsDown) return false;
      panel.peek();
      if (!silent) shell.beep();
      return true;
    },
    /** Opens the bot's panel for a session of the bot's. False leaves it to a window. */
    openPanelFor(appSessionId) {
      if (appSessionId !== BOT_SESSION_ID || !botTray) return false;
      panel.open(preference.botSize);
      return true;
    },
  };
}

function isScreenLocked() {
  return powerMonitor.getSystemIdleState(1) === 'locked';
}

function trayImage(icon, isTemplate) {
  const [x1, x2] = [pictureFrom(icon?.x1), pictureFrom(icon?.x2)];
  if (!x1 || !x2) throw new Error('The menu bar icon must be PNG data URLs.');
  const { width, height } = x1.getSize();
  if (width > MAX_ICON_POINTS || height > MAX_ICON_POINTS) {
    throw new Error('The menu bar icon is too large.');
  }
  const image = nativeImage.createEmpty();
  image.addRepresentation({ scaleFactor: 1, dataURL: icon.x1 });
  image.addRepresentation({ scaleFactor: 2, dataURL: icon.x2 });
  if (isTemplate) image.setTemplateImage(true);
  return image;
}

function botIcon(icon) {
  if (icon && typeof icon === 'object' && ('light' in icon || 'dark' in icon)) {
    return {
      light: trayImage(icon.light, false),
      dark: trayImage(icon.dark, false),
    };
  }
  const template = trayImage(icon, true);
  return { light: template, dark: template };
}

module.exports = { createMenuBar };
