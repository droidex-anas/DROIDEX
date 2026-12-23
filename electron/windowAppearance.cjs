const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

const PREFERENCE_VERSION = 1;
const DEFAULT_BACKGROUND_COLOR = '#121212';
const PREFERENCE_FILENAME = 'window-appearance-preferences.json';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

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

// Opaque windows skip macOS NSVisualEffectView / WindowServer backdrop blur
// completely; vibrancy is attached only when the user opts into a frosted sidebar.
function windowOptionsForAppearance(appearance, platform = process.platform) {
  const translucent = Boolean(appearance?.translucent);
  const backgroundColor = normalizeBackgroundColor(appearance?.backgroundColor);
  if (platform === 'darwin' && translucent) {
    return {
      backgroundColor: '#00000000',
      vibrancy: 'under-window',
    };
  }
  return {
    backgroundColor,
    vibrancy: undefined,
  };
}

function applyWindowAppearance(win, appearance, platform = process.platform) {
  if (!win || typeof win.isDestroyed !== 'function' || win.isDestroyed()) return;
  const { backgroundColor, vibrancy } = windowOptionsForAppearance(appearance, platform);
  if (platform === 'darwin') {
    if (vibrancy) {
      win.setBackgroundColor?.(backgroundColor);
      win.setVibrancy?.(vibrancy);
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
