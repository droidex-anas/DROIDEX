// Electron opens a dialog that names no folder in Downloads, so the folder the
// user last picked from is kept here, across restarts, for every such dialog.

const { app, dialog } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

function lastFolderFile() {
  return path.join(app.getPath('userData'), 'last-folder.json');
}

// No saved folder, or one that cannot be read, leaves Electron's own choice.
async function lastFolder() {
  try {
    const { folder } = JSON.parse(await fsp.readFile(lastFolderFile(), 'utf8'));
    if (typeof folder === 'string') return folder;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Failed to read the last picked folder:', error);
  }
  return undefined;
}

/** Electron's `showOpenDialog`, opened where the last pick was made. */
async function showOpenDialog(window, options) {
  const defaultPath = await lastFolder();
  const result = await dialog.showOpenDialog(window, { ...options, defaultPath });
  if (result.canceled || !result.filePaths[0]) return result;
  // The folder a pick sits in, so the next project is found beside the last.
  const folder = path.dirname(result.filePaths[0]);
  await writeJsonFile(fsp, lastFolderFile(), { version: 1, folder }).catch((error) => {
    console.error('Failed to save the last picked folder:', error);
  });
  return result;
}

module.exports = { showOpenDialog };
