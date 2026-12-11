// The Figma personal access token, encrypted at rest. It never leaves main:
// main reads Figma's API itself and hands the renderer the reduced frame.

const { app, safeStorage } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');

async function getFigmaToken() {
  try {
    return safeStorage.decryptString(await fsp.readFile(tokenPath()));
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Saves the token, or removes it when `token` is empty. */
async function setFigmaToken(token) {
  if (typeof token !== 'string') throw new Error('A Figma token is text.');
  const trimmed = token.trim();
  if (trimmed === '') {
    await fsp.rm(tokenPath(), { force: true });
    return;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Electron safeStorage encryption is not available on this system.');
  }
  await fsp.mkdir(path.dirname(tokenPath()), { recursive: true });
  await fsp.writeFile(tokenPath(), safeStorage.encryptString(trimmed));
}

function tokenPath() {
  return path.join(app.getPath('userData'), 'figma-token.bin');
}

module.exports = { getFigmaToken, setFigmaToken };
