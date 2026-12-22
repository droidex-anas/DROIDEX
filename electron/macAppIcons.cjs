/**
 * Installed Mac apps' own icons, so the UI shows Safari's real mark rather than
 * a drawing of it.
 *
 * The reader is Quick Look rather than `app.getFileIcon`, which on macOS hands
 * back the generic bundle placeholder for every app and hangs the main process
 * outright when asked for its 'large' size. 64px covers a 32px mark on retina,
 * and an installed app's icon does not change under us, so each one is read
 * once and kept for the life of the process.
 */

const { nativeImage } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

// For an app known only by its name, and for macOS's own, which Spotlight leaves out.
const APP_FOLDERS = [
  '/Applications',
  '/System/Applications',
  '/System/Applications/Utilities',
  '/System/Library/CoreServices',
];

const iconsByBundle = new Map();

async function readIcon(bundle) {
  // Safari's place in Applications is a link, and Quick Look would draw the link.
  const app = await fs.promises.realpath(bundle);
  const icon = await nativeImage.createThumbnailFromPath(app, { width: 64, height: 64 });
  return icon.isEmpty() ? null : icon.toDataURL();
}

/** The icon of the app at this path as a PNG data URL, or null when it has none to read. */
function bundleIcon(bundle) {
  let pending = iconsByBundle.get(bundle);
  if (!pending) {
    pending = readIcon(bundle).catch(() => null);
    iconsByBundle.set(bundle, pending);
    // Only a real icon is worth keeping; a read that failed (Quick Look busy,
    // bundle mid-update) is asked again next time instead of pinning the
    // fallback glyph until restart.
    pending.then((icon) => {
      if (icon === null) iconsByBundle.delete(bundle);
    });
  }
  return pending;
}

async function findBundle({ bundleId, name }) {
  if (bundleId) {
    const { stdout } = await execFileAsync('/usr/bin/mdfind', [
      `kMDItemCFBundleIdentifier == "${bundleId}"`,
    ]);
    const [installed] = stdout.split('\n');
    if (installed) return installed;
  }
  return APP_FOLDERS.map((folder) => path.join(folder, `${name}.app`)).find((bundle) =>
    fs.existsSync(bundle),
  );
}

async function macAppIcon({ bundleId, name }) {
  if (process.platform !== 'darwin') return null;
  if (!/^[\w.-]*$/.test(bundleId) || name !== path.basename(name)) return null;
  const bundle = await findBundle({ bundleId, name });
  return bundle ? bundleIcon(bundle) : null;
}

module.exports = { bundleIcon, macAppIcon };
