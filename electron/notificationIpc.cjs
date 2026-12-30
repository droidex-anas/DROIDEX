const { nativeImage, Notification } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { getAppIconMode, resolveAppIconFile } = require('./appIcon.cjs');
const { getMainWindow, isWindowUsable } = require('./mainWindow.cjs');
const { isPanelSender } = require('./menuBarPanel.cjs');
const { showDesktopNotification } = require('./notifications.cjs');
const { isRemoteSender } = require('./remoteDesktop.cjs');

const MAX_PICTURE_CHARS = 1024 * 1024;

function pictureFrom(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_PICTURE_CHARS) return null;
  if (!dataUrl.startsWith('data:image/png;base64,')) return null;
  const picture = nativeImage.createFromDataURL(dataUrl);
  return picture.isEmpty() ? null : picture;
}

// Both windows follow the bot. Its panel tells its news, except while the user
// is in the main window, which shows a card for it.
function isToldElsewhere(sender, appSessionId, menuBar) {
  const mainWindow = getMainWindow();
  if (!isWindowUsable(mainWindow)) return false;
  if (isPanelSender(sender)) return mainWindow.isFocused();
  return sender === mainWindow.webContents && menuBar.tellsNews(appSessionId);
}

function registerNotificationIpc({ desktopIpc, remoteAccess, notificationActivation, menuBar }) {
  // OS finish/status banners. silent=false plays the system notification sound.
  // Foreground suppress is owned by the renderer; click opens the finished
  // session via the pending-open queue.
  desktopIpc.handle('notify', (payload = {}, sender) => {
    const appSessionId =
      typeof payload.appSessionId === 'string' && payload.appSessionId.trim()
        ? payload.appSessionId.trim().slice(0, 200)
        : null;
    if (isToldElsewhere(sender, appSessionId, menuBar)) return { shown: true };
    const title =
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim().slice(0, 120)
        : 'DROIDEX';
    const body = typeof payload.body === 'string' ? payload.body.trim().slice(0, 280) : '';
    const silent = payload.silent === true;
    // Whatever needs the user at the laptop also needs them on a paired phone,
    // which opens the same session when it comes to the foreground.
    if (!isRemoteSender(sender)) {
      remoteAccess.notifyDevices(appSessionId);
      if (menuBar.showNews(appSessionId, { silent })) return { shown: true };
    }
    // Dock icon is applied on launch / icon settings; reuse that path for the banner.
    const iconPath = path.join(__dirname, 'assets', resolveAppIconFile(getAppIconMode()));
    return showDesktopNotification(Notification, {
      title,
      body,
      silent,
      icon: pictureFrom(payload.picture) ?? (fs.existsSync(iconPath) ? iconPath : undefined),
      // Queue first so focus/show handlers can re-send if this IPC is dropped.
      onActivate: () => {
        if (!isWindowUsable(getMainWindow()) && menuBar.openPanelFor(appSessionId)) return;
        notificationActivation.queueNotificationSessionOpen(appSessionId);
      },
    });
  });
  // Renderer acks after applying SET_ACTIVE_SESSION so we stop re-delivering.
  desktopIpc.handle('notification-activate-ack', (payload = {}) => {
    const appSessionId =
      typeof payload.appSessionId === 'string' ? payload.appSessionId.trim() : '';
    return notificationActivation.acknowledge(appSessionId);
  });
  // Pull path: renderer asks on focus/visibility in case the push event was lost.
  // The chat it names opens in the main window, so the panel never collects it.
  desktopIpc.handle('notification-read-pending', (_payload, sender) => {
    if (isPanelSender(sender)) return null;
    return notificationActivation.readPendingNotificationOpen();
  });
}

module.exports = { pictureFrom, registerNotificationIpc };
