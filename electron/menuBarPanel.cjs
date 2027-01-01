const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  screen,
  shell,
  systemPreferences,
} = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { appRoot } = require('./appPaths.cjs');
const { installContextMenu } = require('./contextMenu.cjs');
const { openExternal } = require('./externalLinks.cjs');
const {
  nearestPanelSize,
  panelBounds,
  panelHeight,
  panelPlace,
  PANEL_HEIGHTS,
  PANEL_WIDTH,
} = require('./menuBarPlacement.cjs');
const { installRendererNavigationGuard } = require('./rendererSecurity.cjs');
const { applyWindowAppearance, windowOptionsForAppearance } = require('./windowAppearance.cjs');

const PEEK_MS = 8_000;
// Pressing the icon takes focus from an open panel before the press arrives.
const ICON_PRESS_BLUR_MS = 200;
const RELOAD_DELAY_MS = 1_000;
// A panel that crashes again this soon is left down for as long before the next try.
const REPEATED_CRASH_MS = 60_000;

let panelWindow = null;

/** The bot's panel under the menu bar, or null until it is needed. */
function getPanelWindow() {
  return panelWindow;
}

function isPanelSender(sender) {
  return panelWindow !== null && sender === panelWindow.webContents;
}

/** Whether an IPC event comes from the panel's own page rather than a frame inside it. */
function isPanelRenderer(event) {
  return isPanelSender(event.sender) && event.senderFrame === panelWindow.webContents.mainFrame;
}

function createMenuBarPanel({
  getAppearance,
  getTrayBounds,
  installWebviewAttachment,
  isRestartingToUpdate,
  onClosed,
}) {
  // 'hidden', 'peek' (came down by itself, not used yet) or 'open'.
  let view = 'hidden';
  let peekTimer = null;
  let isHeld = false;
  // Something opened over the chat stands in the full height until it closes.
  let needsRoom = false;
  let hasSheet = false;
  let blurredAt = 0;
  let wasShown = false;
  let paintsHidden = true;
  let ready = false;
  let hidingToPaint = false;
  let revealTimer = null;

  function send(channel, payload) {
    if (panelWindow && !panelWindow.isDestroyed()) panelWindow.webContents.send(channel, payload);
  }

  function setView(next) {
    if (view === next) return;
    view = next;
    if (next !== 'hidden') wasShown = true;
    clearTimeout(revealTimer);
    clearTimeout(peekTimer);
    if (next === 'hidden') isHeld = false;
    send('menu-bar-panel-view-changed', view);
  }

  function place() {
    const tray = getTrayBounds();
    return panelPlace(tray, screen.getDisplayMatching(tray));
  }

  function resizeTo(height, { isAnimated = false } = {}) {
    const animates = isAnimated && !systemPreferences.getAnimationSettings().prefersReducedMotion;
    panelWindow.setBounds(panelBounds(height, place()), animates);
  }

  function open(botSize) {
    create();
    resizeTo(heightFor(botSize));
    setView('open');
    showWhenReady();
  }

  // A handover or reloaded panel does not paint while hidden. Showing it at zero opacity wakes it.
  function preparePaint() {
    if (!panelWindow || ready || paintsHidden || hidingToPaint) return;
    hidingToPaint = true;
    panelWindow.setOpacity(0);
    panelWindow.setIgnoreMouseEvents(true);
    panelWindow.showInactive();
  }

  function stopPaintingHidden() {
    if (!hidingToPaint) return;
    hidingToPaint = false;
    panelWindow?.setIgnoreMouseEvents(false);
    panelWindow?.setOpacity(1);
  }

  function showWhenReady() {
    // Give a page that fails to load a window too, so it can be reloaded.
    clearTimeout(revealTimer);
    if (ready) reveal();
    else {
      preparePaint();
      revealTimer = setTimeout(reveal, 1500);
    }
  }

  function reveal() {
    clearTimeout(revealTimer);
    ready = true;
    if (view === 'hidden') return;
    stopPaintingHidden();
    if (view === 'peek') panelWindow.showInactive();
    if (view === 'open') {
      panelWindow.show();
      panelWindow.focus();
    }
  }

  function hide() {
    // First, so what hiding sets off, a blur or a closing sheet, finds it done.
    setView('hidden');
    if (panelWindow?.isVisible()) panelWindow.hide();
    stopPaintingHidden();
  }

  function toggle(botSize) {
    const wasOpen = view === 'open' || Date.now() - blurredAt < ICON_PRESS_BLUR_MS;
    blurredAt = 0;
    if (wasOpen) hide();
    else open(botSize);
  }

  function startPeekTimer() {
    clearTimeout(peekTimer);
    if (!isHeld) peekTimer = setTimeout(hide, PEEK_MS);
  }

  function peek() {
    if (view === 'hidden') {
      create();
      resizeTo(PANEL_HEIGHTS.compact);
      setView('peek');
      showWhenReady();
    }
    if (view === 'peek') startPeekTimer();
  }

  function hold(next) {
    isHeld = next;
    if (view === 'peek') startPeekTimer();
  }

  function heightFor(botSize) {
    return panelHeight(needsRoom ? 'expanded' : botSize, place());
  }

  function showSize(botSize) {
    if (view !== 'hidden') resizeTo(heightFor(botSize), { isAnimated: true });
  }

  function followDisplays() {
    if (view !== 'hidden') resizeTo(panelWindow.getBounds().height);
  }

  function create({ paintWhenInitiallyHidden = true } = {}) {
    if (panelWindow) return;
    paintsHidden = paintWhenInitiallyHidden;
    const devStartUrl = app.isPackaged ? undefined : process.env.ELECTRON_START_URL;
    const rendererFile = path.join(appRoot(), 'dist/menu-bar.html');
    const hash = paintWhenInitiallyHidden ? '' : 'handover';
    const entryUrl = devStartUrl
      ? new URL(hash ? `/menu-bar.html#${hash}` : '/menu-bar.html', devStartUrl).href
      : pathToFileURL(rendererFile).href;
    const appearance = getAppearance();
    const window = new BrowserWindow({
      type: 'panel',
      width: PANEL_WIDTH,
      height: PANEL_HEIGHTS.compact,
      title: 'DROIDEX',
      show: false,
      paintWhenInitiallyHidden,
      // The first press on a peek does what it says instead of only waking it.
      acceptFirstMouse: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      // Another app stays the active one, and its windows must not cover a peek.
      alwaysOnTop: true,
      ...windowOptionsForAppearance(appearance),
      visualEffectState: 'active',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        // A design opened from the chat is a Canvas live preview.
        webviewTag: true,
      },
    });
    panelWindow = window;
    const contents = window.webContents;
    applyWindowAppearance(window, appearance);
    // Without the last option macOS hides the Dock icon for a moment.
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    installWebviewAttachment(contents);
    installRendererNavigationGuard(contents, entryUrl, (url) => shell.openExternal(url));
    installContextMenu({
      Menu,
      clipboard,
      openExternal,
      window,
      webContents: contents,
      logError: (message) => console.error('[context-menu] %s', message),
    });
    reloadAfterCrashes(window);

    window.on('focus', () => {
      setView('open');
      send('window-focus', true);
    });
    window.on('blur', () => {
      send('window-focus', false);
      // A file dialog of the panel's own is a sheet on it.
      if (hasSheet || view !== 'open') return;
      blurredAt = Date.now();
      hide();
    });
    window.on('sheet-begin', () => {
      hasSheet = true;
    });
    window.on('sheet-end', () => {
      hasSheet = false;
      if (view === 'open') window.focus();
    });
    window.on('hide', () => setView('hidden'));
    window.on('close', (event) => {
      // An update waits for every window to close before it installs.
      if (isRestartingToUpdate()) return;
      event.preventDefault();
      hide();
    });
    window.on('closed', () => {
      clearTimeout(peekTimer);
      clearTimeout(revealTimer);
      paintsHidden = true;
      ready = false;
      hidingToPaint = false;
      view = 'hidden';
      isHeld = false;
      needsRoom = false;
      hasSheet = false;
      wasShown = false;
      panelWindow = null;
      for (const event of DISPLAY_EVENTS) screen.off(event, followDisplays);
      onClosed();
    });
    for (const event of DISPLAY_EVENTS) screen.on(event, followDisplays);

    if (devStartUrl) window.loadURL(entryUrl);
    else window.loadFile(rendererFile, hash ? { hash } : undefined);
  }

  function reloadAfterCrashes(window) {
    let crashedAt = -Infinity;
    let reloadTimer = null;
    window.webContents.on('render-process-gone', (_event, { reason }) => {
      if (reason === 'clean-exit') return;
      console.error('[menu-bar] The panel stopped (%s) and will reload', reason);
      ready = false;
      paintsHidden = false;
      hide();
      const isRepeated = Date.now() - crashedAt < REPEATED_CRASH_MS;
      crashedAt = Date.now();
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(
        () => window.webContents.reload(),
        isRepeated ? REPEATED_CRASH_MS : RELOAD_DELAY_MS,
      );
    });
    window.on('closed', () => clearTimeout(reloadTimer));
  }

  return {
    create,
    warm(botSize) {
      if (!panelWindow || ready || paintsHidden || hidingToPaint) return;
      resizeTo(heightFor(botSize));
      preparePaint();
    },
    rest() {
      if (view !== 'hidden' || !hidingToPaint) return;
      if (panelWindow?.isVisible()) panelWindow.hide();
      stopPaintingHidden();
    },
    ready() {
      if (!ready) reveal();
    },
    destroy: () => panelWindow?.destroy(),
    releaseIfUnused() {
      if (!wasShown) panelWindow?.destroy();
    },
    view: () => view,
    send,
    open,
    hide,
    toggle,
    peek,
    hold,
    showSize,
    makeRoom(next, botSize) {
      if (needsRoom === next) return;
      needsRoom = next;
      showSize(botSize);
    },
    reloadIfFocused() {
      if (!panelWindow?.isFocused()) return false;
      panelWindow.webContents.reload();
      return true;
    },
    drag(height) {
      if (view !== 'hidden') resizeTo(height);
    },
    sizeAfterDrag: () => nearestPanelSize(panelWindow.getBounds().height, place()),
  };
}

const DISPLAY_EVENTS = ['display-metrics-changed', 'display-added', 'display-removed'];

module.exports = { createMenuBarPanel, getPanelWindow, isPanelRenderer, isPanelSender };
