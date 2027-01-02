// DROIDEX in the macOS menu bar: its own item, a menu of recent chats, and the
// bot's item, which drops down the bot's chat. This owns the preference behind
// both and applies every change, whether from Settings, the panel or a menu.
const { app, Menu, nativeImage, nativeTheme, powerMonitor, shell, Tray } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { getMainWindow, isWindowUsable } = require('./mainWindow.cjs');
const { appMenuTemplate, botMenuTemplate, menuBarChats } = require('./menuBarMenus.cjs');
const { createMenuBarPanel, isPanelSender } = require('./menuBarPanel.cjs');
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
  let hoverTimer = null;
  let mainHasBot = false;
  const startedAt = Date.now();
  let heard = null;
  // As the bot last drew it, for an item that is made again or flips with the menu bar.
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
    onClosed: () => {
      if (isRestartingToUpdate()) removeBotTray();
    },
  });

  function removeBotTray() {
    clearTimeout(hoverTimer);
    botTray?.destroy();
    botTray = null;
  }

  function hasBot() {
    return isStarted && preference.bot && !isRestartingToUpdate();
  }

  function handOverToPanel() {
    mainHasBot = false;
    if (!hasBot()) return;
    panel.create({ paintWhenInitiallyHidden: false });
    panel.send('menu-bar-bot-handover');
  }

  function onMainRendererGone(_event, { reason } = {}) {
    if (reason !== 'clean-exit') handOverToPanel();
  }

  // The page taking over compares its first read with what the last page heard.
  function followBot(sender, { message, at, decisions }) {
    if (
      (message !== undefined && typeof message !== 'string') ||
      (at !== undefined && !Number.isFinite(at)) ||
      !Array.isArray(decisions) ||
      decisions.some((id) => typeof id !== 'string')
    ) {
      throw new Error('Invalid Bot news.');
    }
    if (isPanelSender(sender)) {
      if (mainHasBot) return false;
    } else if (!mainHasBot) {
      mainHasBot = true;
      panel.releaseIfUnused();
      panel.send('menu-bar-bot-handover');
    }
    const previous = heard;
    heard = { message, decisions };
    if (panel.view() === 'open') return null;
    if (!previous && at >= startedAt) return { decisions };
    return previous;
  }

  function sendToMainWindow(channel, payload) {
    if (isWindowUsable(getMainWindow())) getMainWindow().webContents.send(channel, payload);
  }

  function apply() {
    if (!isStarted) return;
    if (!preference.app) removeAppTray();
    if (!preference.bot) {
      removeBotTray();
      panel.destroy();
    }
    // The newest item stands nearest the clock, and a full menu bar hides the
    // others behind the notch, so the bot's is always the last one made.
    const isAppNew = preference.app && !appTray;
    if (isAppNew) createAppTray();
    if (preference.bot && botImages && (isAppNew || !botTray)) createBotTray();
    if (preference.bot && !isWindowUsable(getMainWindow())) {
      panel.create({ paintWhenInitiallyHidden: false });
    }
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

  function setBot({ name, status, icon } = {}, sender) {
    // Keep the last drawing until the new owner has read its messages.
    if (isPanelSender(sender) ? mainHasBot : botImages && !mainHasBot) return;
    if (typeof name !== 'string' || typeof status !== 'string') {
      throw new Error('The menu bar bot needs a name and a status.');
    }
    // An open panel marks a new message read at once, so its dot would only flash.
    if (icon?.light && panel.view() === 'open') return;
    botImages = botIcon(icon);
    botToolTip = [name, status].filter(Boolean).join(', ').slice(0, 300);
    if (!botTray) return apply();
    applyBotImage();
    botTray.setToolTip(botToolTip);
  }

  function createBotTray() {
    removeBotTray();
    botTray = new Tray(currentBotImage(), BOT_ITEM_ID);
    botTray.setToolTip(botToolTip);
    // Otherwise a quick second press is a double click, and the menu misses it.
    botTray.setIgnoreDoubleClickEvents(true);
    // Passing over the item on the way to another one should cost no window.
    botTray.on('mouse-enter', () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        if (mainHasBot) panel.create();
        else panel.warm(preference.botSize);
      }, 100);
    });
    botTray.on('mouse-leave', () => {
      clearTimeout(hoverTimer);
      if (mainHasBot) panel.releaseIfUnused();
      else panel.rest();
    });
    botTray.on('mouse-down', (event) => {
      clearTimeout(hoverTimer);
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
      if (isStarted) {
        const window = getMainWindow();
        if (isWindowUsable(window)) {
          window.off('closed', handOverToPanel);
          window.webContents.off('render-process-gone', onMainRendererGone);
          window.on('closed', handOverToPanel);
          window.webContents.on('render-process-gone', onMainRendererGone);
        } else {
          handOverToPanel();
        }
      }
      apply();
    },
    close() {
      if (isStarted) nativeTheme.off('updated', applyBotImage);
      isStarted = false;
      removeAppTray();
      removeBotTray();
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
    followBot,
    setBot,
    openInApp,
    makeRoom: (isNeeded) => panel.makeRoom(isNeeded, preference.botSize),
    panel,
    /** The bot answers from the menu bar, so it keeps working without a window. */
    hasBot,
    /** Shows a message of the bot's in its panel. False leaves it to a notification. */
    showNews(appSessionId, { silent }) {
      if (appSessionId !== BOT_SESSION_ID || !botTray || isScreenLocked()) return false;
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
