const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

const PREFERENCE_VERSION = 2;
const PREFERENCE_FILENAME = 'menu-bar-preferences.json';
const DEFAULT_PREFERENCE = { app: true, bot: true, botSize: 'compact', botDropsDown: false };

const isBoolean = (value) => typeof value === 'boolean';
const FIELD_CHECKS = {
  app: isBoolean,
  bot: isBoolean,
  botSize: (value) => value === 'compact' || value === 'expanded',
  botDropsDown: isBoolean,
};

function preferenceFilePath(userDataDir) {
  return path.join(userDataDir, PREFERENCE_FILENAME);
}

function parseMenuBarPreference(raw) {
  try {
    const { version, ...saved } = JSON.parse(raw);
    if (version === PREFERENCE_VERSION) return { ...DEFAULT_PREFERENCE, ...menuBarPatch(saved) };
    // v1 saved botDropsDown: true by default; upgrade once to the off default while keeping other choices.
    if (version === 1) {
      return { ...DEFAULT_PREFERENCE, ...menuBarPatch({ ...saved, botDropsDown: undefined }) };
    }
  } catch {
    // Corrupt JSON is the same as an unrecognized preference document.
  }
  return null;
}

function readMenuBarPreferenceSync(options) {
  const fs = options.fs ?? require('node:fs');
  try {
    const preference = parseMenuBarPreference(fs.readFileSync(options.filePath, 'utf8'));
    if (preference) return preference;
  } catch {
    // A missing or unreadable file falls back to the defaults.
  }
  return { ...DEFAULT_PREFERENCE };
}

/** The fields a patch sets, checked. The preload names every field, so an unset one is undefined. */
function menuBarPatch(payload) {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Menu bar preference must be an object.');
  }
  const patch = {};
  for (const [field, isValid] of Object.entries(FIELD_CHECKS)) {
    if (payload[field] === undefined) continue;
    if (!isValid(payload[field])) throw new Error(`Menu bar preference ${field} is invalid.`);
    patch[field] = payload[field];
  }
  return patch;
}

function saveMenuBarPreference({ fs, filePath, preference }) {
  return writeJsonFile(fs, filePath, { version: PREFERENCE_VERSION, ...preference });
}

module.exports = {
  menuBarPatch,
  preferenceFilePath,
  readMenuBarPreferenceSync,
  saveMenuBarPreference,
};
