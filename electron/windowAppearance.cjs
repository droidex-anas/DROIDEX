const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

const PREFERENCE_VERSION = 1;
const DEFAULT_BACKGROUND_COLOR = '#0a0a0a';
const PREFERENCE_FILENAME = 'window-appearance-preferences.json';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const VIBRANCY = 'under-window';

function preferenceFilePath(userDataDir) {
  return path.join(userDataDir, PREFERENCE_FILENAME);
}

function normalizeBackgroundColor(value) {
  return typeof value === 'string' && HEX_COLOR_RE.test(value)
    ? value.toLowerCase()
    : DEFAULT_BACKGROUND_COLOR;
}

function normalizeWindowAppearance(payload) {
  if (typeof payload?.translucent !== 'boolean') {
    throw new Error('Window translucency preference must be boolean.');
  }
  if (typeof payload.backgroundColor !== 'string' || !HEX_COLOR_RE.test(payload.backgroundColor)) {
    throw new Error('Window background color must be a #rrggbb hex string.');
  }
  return {
    translucent: payload.translucent,
    backgroundColor: payload.backgroundColor.toLowerCase(),
  };
}

function defaultWindowAppearance() {
  return {
    translucent: false,
    backgroundColor: DEFAULT_BACKGROUND_COLOR,
  };
}

function parseWindowAppearance(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed?.version === PREFERENCE_VERSION &&
      typeof parsed.translucent === 'boolean' &&
      typeof parsed.backgroundColor === 'string' &&
      HEX_COLOR_RE.test(parsed.backgroundColor)
    ) {
      return {
        translucent: parsed.translucent,
        backgroundColor: parsed.backgroundColor.toLowerCase(),
      };
    }
  } catch {
    // Corrupt JSON is treated as missing so startup falls back safely.
  }
  return null;
}

function readWindowAppearanceSync(options) {
  const fs = options.fs ?? require('node:fs');
  try {
    const parsed = parseWindowAppearance(fs.readFileSync(options.filePath, 'utf8'));
    if (parsed) return parsed;
  } catch {
    // Missing, empty, or unreadable file falls back to the opaque default.
  }
  return defaultWindowAppearance();
}

async function saveWindowAppearance(options) {
  const normalized = normalizeWindowAppearance(options);
  await writeJsonFile(options.fs, options.filePath, {
    version: PREFERENCE_VERSION,
    ...normalized,
  });
  return normalized;
}

// Serializes live window updates with preference writes so overlapping theme
// toggles commit in arrival order, applies valid live changes even when saving
// the startup preference fails, and caches the latest valid appearance in
// memory so a window recreated mid-save opens with it immediately.
function createWindowAppearanceUpdater({ filePath, applyWindowAppearance: apply, fs, syncFs }) {
  const asyncFs = fs ?? require('node:fs/promises');
  let queue = Promise.resolve();
  let current = null;
  const update = (payload) => {
    let appearance;
    try {
      appearance = normalizeWindowAppearance(payload);
    } catch (error) {
      return Promise.reject(error);
    }
    current = appearance;
    const run = queue.then(async () => {
      apply?.(appearance);
      return saveWindowAppearance({
        filePath,
        translucent: appearance.translucent,
        backgroundColor: appearance.backgroundColor,
        fs: asyncFs,
      });
    });
    queue = run.catch(() => {});
    return run;
  };
  update.getCurrent = () => {
    current ??= readWindowAppearanceSync({ filePath, fs: syncFs });
    return current;
  };
  return update;
}

function windowBackground(appearance, platform) {
  return platform === 'darwin' && appearance?.translucent
    ? '#00000000'
    : normalizeBackgroundColor(appearance?.backgroundColor);
}

// Whether Chromium clears a window before repainting is fixed when the window is
// created, and on macOS only a window created with vibrancy gets it. Without it,
// a sidebar made translucent later keeps its old frames. So every macOS window is
// created with vibrancy, and applyWindowAppearance removes it from an opaque one,
// which then pays for no backdrop blur.
function windowOptionsForAppearance(appearance, platform = process.platform) {
  return {
    backgroundColor: windowBackground(appearance, platform),
    vibrancy: platform === 'darwin' ? VIBRANCY : undefined,
  };
}

function applyWindowAppearance(win, appearance, platform = process.platform) {
  if (!win || typeof win.isDestroyed !== 'function' || win.isDestroyed()) return;
  const backgroundColor = windowBackground(appearance, platform);
  if (platform === 'darwin') {
    if (appearance?.translucent) {
      win.setBackgroundColor?.(backgroundColor);
      win.setVibrancy?.(VIBRANCY);
    } else {
      win.setVibrancy?.(null);
      win.setBackgroundColor?.(backgroundColor);
    }
    return;
  }
  win.setBackgroundColor?.(backgroundColor);
}

module.exports = {
  applyWindowAppearance,
  createWindowAppearanceUpdater,
  defaultWindowAppearance,
  preferenceFilePath,
  readWindowAppearanceSync,
  saveWindowAppearance,
  windowOptionsForAppearance,
};
