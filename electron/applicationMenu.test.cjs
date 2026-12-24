const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HELP_URL,
  LATEST_RELEASE_URL,
  PRIVACY_SECURITY_PANE,
  createApplicationMenuTemplate,
  installApplicationMenu,
} = require('./applicationMenu.cjs');

function menuOptions(overrides = {}) {
  return {
    appName: 'DROIDEX',
    platform: 'darwin',
    isPackaged: true,
    reload() {},
    checkForUpdates() {},
    openPath() {},
    openExternal() {},
    ...overrides,
  };
}

function submenu(template, label) {
  return template.find((item) => item.label === label)?.submenu;
}

test('macOS menu exposes supported editing, reload, window, update, and help actions', () => {
  const template = createApplicationMenuTemplate(menuOptions());

  assert.deepEqual(
    template.map((item) => item.label || item.role),
    ['DROIDEX', 'File', 'Edit', 'View', 'Window', 'help'],
  );
  assert.deepEqual(
    submenu(template, 'Edit')
      .filter(({ role }) => role)
      .map(({ role }) => role),
    ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll'],
  );
  assert.deepEqual(
    submenu(template, 'Window')
      .filter(({ role }) => role)
      .map(({ role }) => role),
    ['minimize', 'zoom', 'front'],
  );
  assert.equal(
    submenu(template, 'View').some(({ role }) => role === 'toggleDevTools'),
    false,
  );
  // Developer tools stay available only in development builds.
  const development = createApplicationMenuTemplate(menuOptions({ isPackaged: false }));
  assert.equal(
    submenu(development, 'View').some(({ role }) => role === 'toggleDevTools'),
    true,
  );
});

test('closing the window leaves Cmd/Ctrl+W to the renderer tabs', () => {
  const macClose = submenu(createApplicationMenuTemplate(menuOptions()), 'File').find(
    ({ role }) => role === 'close',
  );
  const otherClose = submenu(
    createApplicationMenuTemplate(menuOptions({ platform: 'linux' })),
    'Window',
  ).find(({ role }) => role === 'close');

  assert.equal(macClose.accelerator, 'CmdOrCtrl+Shift+W');
  assert.equal(otherClose.accelerator, 'CmdOrCtrl+Shift+W');
});

test('installer wires native dependencies and logs failed system actions', async () => {
  const calls = [];
  let installedMenu;
  installApplicationMenu({
    appName: 'DROIDEX',
    platform: 'darwin',
    app: { isPackaged: true },
    appUpdater: {
      async check(options) {
        calls.push(['update', options]);
      },
    },
    reload(ignoreCache) {
      calls.push(['reload', ignoreCache]);
    },
    shell: {
      async openPath(target) {
        calls.push(['path', target]);
        return 'denied';
      },
      async openExternal(url) {
        calls.push(['url', url]);
      },
    },
    logError(message) {
      calls.push(['error', message]);
    },
    Menu: {
      buildFromTemplate(template) {
        return template;
      },
      setApplicationMenu(menu) {
        installedMenu = menu;
      },
    },
  });

  submenu(installedMenu, 'DROIDEX')
    .find(({ label }) => label === 'Check for Updates…')
    .click();
  submenu(installedMenu, 'DROIDEX')
    .find(({ label }) => label === 'Privacy & Security Settings…')
    .click();
  installedMenu.find(({ role }) => role === 'help').submenu.forEach(({ click }) => click());
  const view = submenu(installedMenu, 'View');
  assert.equal(view[0].accelerator, 'CmdOrCtrl+R');
  assert.equal(view[1].accelerator, 'CmdOrCtrl+Alt+R');
  view[0].click();
  view[1].click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, [
    [
      'update',
      {
        interactive: true,
        automaticChecks: true,
        configureAutomaticChecks: false,
      },
    ],
    ['path', PRIVACY_SECURITY_PANE],
    ['url', HELP_URL],
    ['url', LATEST_RELEASE_URL],
    ['reload', false],
    ['reload', true],
    ['error', `Could not open ${PRIVACY_SECURITY_PANE}: denied`],
  ]);
});
