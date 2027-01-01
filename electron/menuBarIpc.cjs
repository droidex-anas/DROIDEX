const { ipcMain } = require('electron');
const { assertMainRenderer } = require('./mainWindow.cjs');
const { isPanelRenderer } = require('./menuBarPanel.cjs');

function assertPanelRenderer(event) {
  if (!isPanelRenderer(event)) throw new Error('Desktop request rejected for unknown renderer.');
}

function assertAppRenderer(event) {
  if (!isPanelRenderer(event)) assertMainRenderer(event);
}

function registerMenuBarIpc({ menuBar }) {
  const { panel } = menuBar;
  const handle = (channel, assertRenderer, handler) =>
    ipcMain.handle(channel, (event, payload) => {
      assertRenderer(event);
      return handler(payload, event.sender);
    });

  handle('menu-bar-preference-get', assertAppRenderer, () => menuBar.preference());
  handle('menu-bar-preference-set', assertAppRenderer, (patch) => menuBar.setPreference(patch));
  handle('menu-bar-chats-set', assertMainRenderer, ({ chats }) => menuBar.setChats(chats));
  handle('menu-bar-new-chat-take', assertMainRenderer, () => menuBar.takeNewChat());

  handle('menu-bar-bot-set', assertAppRenderer, (bot, sender) => menuBar.setBot(bot, sender));
  handle('menu-bar-bot-news', assertAppRenderer, (news, sender) => menuBar.followBot(sender, news));
  handle('menu-bar-panel-ready', assertPanelRenderer, () => panel.ready());
  handle('menu-bar-panel-view', assertPanelRenderer, () => panel.view());
  handle('menu-bar-panel-settle', assertPanelRenderer, async () => {
    if (panel.view() !== 'hidden') await menuBar.setPreference({ botSize: panel.sizeAfterDrag() });
  });
  handle('menu-bar-panel-close', assertPanelRenderer, () => panel.hide());
  handle('menu-bar-panel-open-in-app', assertPanelRenderer, ({ appSessionId }) =>
    menuBar.openInApp(appSessionId),
  );
  ipcMain.on('menu-bar-panel-drag', (event, { height }) => {
    assertPanelRenderer(event);
    if (Number.isFinite(height)) panel.drag(height);
  });
  ipcMain.on('menu-bar-panel-hold', (event, { isHeld }) => {
    assertPanelRenderer(event);
    panel.hold(isHeld === true);
  });
  ipcMain.on('menu-bar-panel-room', (event, { isNeeded }) => {
    assertPanelRenderer(event);
    menuBar.makeRoom(isNeeded === true);
  });
}

module.exports = { assertAppRenderer, registerMenuBarIpc };
