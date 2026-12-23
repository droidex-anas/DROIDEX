/**
 * The apps DROIDEX can hand a project to: which ones this machine has, and what
 * each one actually looks like.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { bundleIcon } = require('./macAppIcons.cjs');

const execFileAsync = promisify(execFile);

const APP_DIRS = ['/Applications', path.join(os.homedir(), 'Applications')];

function userInstalled(...bundleNames) {
  return bundleNames.flatMap((name) => APP_DIRS.map((dir) => path.join(dir, name)));
}

// Where each launch target lives on macOS, most preferred bundle first.
const MAC_BUNDLES = {
  // VSCodium opens through the same target, as it did before the picker
  // learned real icons; a VSCodium-only machine then wears its icon.
  vscode: userInstalled('Visual Studio Code.app', 'VSCodium.app'),
  cursor: userInstalled('Cursor.app'),
  finder: ['/System/Library/CoreServices/Finder.app'],
  terminal: ['/System/Applications/Utilities/Terminal.app', '/Applications/Utilities/Terminal.app'],
  xcode: userInstalled('Xcode.app'),
};

function macBundlePath(editor) {
  if (!Object.hasOwn(MAC_BUNDLES, editor)) return null;
  return MAC_BUNDLES[editor].find((bundle) => fs.existsSync(bundle)) ?? null;
}

// Spawned, so never synchronous: this runs on the main process for every
// renderer that opens the picker, and the macOS branch below never spawns.
async function commandOnPath(command) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    await execFileAsync(probe, [command]);
    return true;
  } catch {
    return false;
  }
}

/** Which launch targets are installed, so the UI only offers ones that open. */
async function listEditors() {
  const editors = [];
  if (process.platform === 'darwin') {
    if (macBundlePath('vscode')) editors.push('vscode');
    if (macBundlePath('cursor')) editors.push('cursor');
    editors.push('finder', 'terminal');
    if (macBundlePath('xcode')) editors.push('xcode');
    return editors;
  }
  if (await commandOnPath('code')) editors.push('vscode');
  if (await commandOnPath('cursor')) editors.push('cursor');
  editors.push('finder');
  if (process.platform === 'win32' || (await commandOnPath('x-terminal-emulator')))
    editors.push('terminal');
  return editors;
}

/** The app's own icon, or null for the UI to fall back to its own glyph. */
async function editorIcon(editor) {
  const bundle = process.platform === 'darwin' ? macBundlePath(editor) : null;
  return bundle ? bundleIcon(bundle) : null;
}

module.exports = { listEditors, editorIcon, macBundlePath };
