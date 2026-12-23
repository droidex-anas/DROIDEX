// The macOS privacy permissions agents' tools run under. macOS credits every
// process DROIDEX starts to DROIDEX, so one grant covers all of them.
//
// macOS saves the app's code signature with each permission and checks it on
// every use. An entry saved for an ad-hoc build matches that build alone: its
// switch in System Settings stays on, nothing works, and flipping the switch
// never replaces the saved signature. Only removing the entry does.

const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { writeJsonFile } = require('./preferenceFile.cjs');

const execFileAsync = promisify(execFile);
const BUNDLE_ID = 'app.droidex';
// Every Mac has this file and only Full Disk Access opens it. Never read.
const PROTECTED_FILE = '/Library/Application Support/com.apple.TCC/TCC.db';
const SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?';

function createMacPermissions({
  app,
  systemPreferences,
  desktopCapturer,
  shell,
  isSignedRelease,
  run = execFileAsync,
  logError,
}) {
  // `service` is tccutil's name for the entry, `pane` its System Settings page.
  // `works` asks macOS for a real answer without prompting.
  const permissions = {
    accessibility: {
      service: 'Accessibility',
      pane: 'Privacy_Accessibility',
      works: async () => systemPreferences.isTrustedAccessibilityClient(false),
      prompt: async () => systemPreferences.isTrustedAccessibilityClient(true),
    },
    screenRecording: {
      service: 'ScreenCapture',
      pane: 'Privacy_ScreenCapture',
      works: async () => systemPreferences.getMediaAccessStatus('screen') === 'granted',
      // Asking for sources is what raises the prompt; without the permission
      // the call itself always fails.
      prompt: () =>
        desktopCapturer
          .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
          .catch(() => undefined),
    },
    fullDiskAccess: {
      service: 'SystemPolicyAllFiles',
      pane: 'Privacy_AllFiles',
      works: canOpenProtectedFile,
      // macOS has no prompt for this one. The refused open lists DROIDEX there.
      prompt: canOpenProtectedFile,
    },
  };
  let cleanup = Promise.resolve();

  async function canOpenProtectedFile() {
    try {
      const file = await fsp.open(PROTECTED_FILE, 'r');
      await file.close();
      return true;
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') return false;
      throw error;
    }
  }

  async function status() {
    const entries = await Promise.all(
      Object.entries(permissions).map(async ([name, { works }]) => [name, await works()]),
    );
    return Object.fromEntries(entries);
  }

  /**
   * Raises macOS's own request. It never removes an entry: a permission granted
   * a moment ago can still read as missing until DROIDEX restarts.
   */
  async function request(name) {
    if (!Object.hasOwn(permissions, name)) throw new Error('Unknown macOS permission.');
    const permission = permissions[name];
    await cleanup;
    if (await permission.works()) return;
    await permission.prompt();
    await shell.openExternal(SETTINGS_URL + permission.pane);
  }

  /**
   * Runs at launch and does its work once per profile: removes the entries
   * earlier ad-hoc releases left behind. A permission that works is kept. Any
   * other build shares the bundle ID and would remove the release's grants.
   */
  function removeOutdatedEntries() {
    if (app.isPackaged && isSignedRelease)
      cleanup = removeBrokenEntries().catch((error) => {
        logError('could not remove outdated permission entries', error);
      });
    return cleanup;
  }

  async function removeBrokenEntries() {
    const marker = path.join(app.getPath('userData'), 'permission-entries.json');
    if (await exists(marker)) return;
    const results = await Promise.allSettled(
      Object.values(permissions).map(async ({ service, works }) => {
        if (!(await works())) await run('/usr/bin/tccutil', ['reset', service, BUNDLE_ID]);
      }),
    );
    // Without the marker, the next launch tries again.
    const failed = results.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
    await writeJsonFile(fsp, marker, { version: 1 });
  }

  return { status, request, removeOutdatedEntries };
}

async function exists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Registered on ipcMain directly rather than through desktopIpc, so a paired
// Remote browser can never raise a permission prompt on this Mac.
function registerMacPermissionsIpc({ ipcMain, assertRenderer, macPermissions }) {
  ipcMain.handle('mac-permissions-status', (event) => {
    assertRenderer(event);
    return macPermissions.status();
  });
  ipcMain.handle('mac-permissions-request', (event, payload) => {
    assertRenderer(event);
    return macPermissions.request(payload?.name);
  });
}

module.exports = { createMacPermissions, registerMacPermissionsIpc };
