const HELP_URL = 'https://github.com/droidex-anas/droidex-releases#readme';
const LATEST_RELEASE_URL = 'https://github.com/droidex-anas/droidex-releases/releases/latest';
const PRIVACY_SECURITY_PANE = '/System/Library/PreferencePanes/Security.prefPane';

function createApplicationMenuTemplate(options) {
  const isMac = options.platform === 'darwin';
  // Cmd/Ctrl+W closes the renderer's active tab, so the window takes the
  // browser's close-window chord instead.
  const closeWindowItem = { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' };
  const reloadItem = () => ({
    label: `Reload ${options.appName}`,
    accelerator: 'CmdOrCtrl+R',
    click: () => options.reload(false),
  });
  const forceReloadItem = () => ({
    label: `Force Reload ${options.appName}`,
    accelerator: 'CmdOrCtrl+Alt+R',
    click: () => options.reload(true),
  });
  const viewItems = [
    reloadItem(),
    forceReloadItem(),
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
  if (!options.isPackaged) {
    viewItems.push({ type: 'separator' }, { role: 'toggleDevTools' });
  }

  return [
    ...(isMac
      ? [
          {
            label: options.appName,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              {
                label: 'Check for Updates…',
                click: () => options.checkForUpdates(),
              },
              {
                label: 'Privacy & Security Settings…',
                click: () => options.openPath(PRIVACY_SECURITY_PANE),
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [isMac ? closeWindowItem : { role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' }] : []),
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    { label: 'View', submenu: viewItems },
    {
      label: 'Window',
      submenu: isMac
        ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
        : [{ role: 'minimize' }, closeWindowItem],
    },
    {
      role: 'help',
      submenu: [
        ...(isMac
          ? []
          : [
              {
                label: 'Check for Updates…',
                click: () => options.checkForUpdates(),
              },
              { type: 'separator' },
            ]),
        {
          label: `${options.appName} Help`,
          click: () => options.openExternal(HELP_URL),
        },
        {
          label: 'View Latest Release',
          click: () => options.openExternal(LATEST_RELEASE_URL),
        },
      ],
    },
  ];
}

async function checkForUpdatesInteractively(options) {
  const platform = options.platform || process.platform;
  const result = await options.appUpdater.check({
    interactive: true,
    automaticChecks: true,
    configureAutomaticChecks: false,
  });
  if (platform === 'darwin') return;
  if (!result?.updateAvailable) {
    await options.dialog.showMessageBox({
      type: 'info',
      message: 'DROIDEX is up to date',
      detail: result?.current ? `Version ${result.current} is the latest release.` : undefined,
      buttons: ['OK'],
    });
    return;
  }
  const answer = await options.dialog.showMessageBox({
    type: 'question',
    message: `DROIDEX ${result.latest} is available`,
    detail: `You are running ${result.current}. Download and install the update now?`,
    buttons: ['Download and Install', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response === 0) await options.appUpdater.downloadAndInstall();
}

function installApplicationMenu(options) {
  const template = createApplicationMenuTemplate({
    appName: options.appName,
    platform: options.platform || process.platform,
    isPackaged: options.app.isPackaged,
    reload: options.reload,
    checkForUpdates: () =>
      void checkForUpdatesInteractively(options).catch(async (error) => {
        options.logError(error.message);
        if ((options.platform || process.platform) === 'darwin') return;
        await options.dialog
          .showMessageBox({
            type: 'error',
            message: 'Update check failed',
            detail: 'DROIDEX could not reach the update service. Try again later.',
            buttons: ['OK'],
          })
          .catch(() => {});
      }),
    openPath: (target) =>
      void options.shell
        .openPath(target)
        .then((error) => {
          if (error) options.logError(`Could not open ${target}: ${error}`);
        })
        .catch((error) => options.logError(error.message)),
    openExternal: (url) =>
      void options.shell.openExternal(url).catch((error) => options.logError(error.message)),
  });
  options.Menu.setApplicationMenu(options.Menu.buildFromTemplate(template));
}

module.exports = {
  HELP_URL,
  LATEST_RELEASE_URL,
  PRIVACY_SECURITY_PANE,
  createApplicationMenuTemplate,
  installApplicationMenu,
};
