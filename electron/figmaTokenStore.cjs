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
  // basic_text is a hard-coded key, not the system keychain.
  if (
    !safeStorage.isEncryptionAvailable() ||
    safeStorage.getSelectedStorageBackend?.() === 'basic_text'
  ) {
    throw new Error('This system has no keychain to keep the Figma token in.');
  }
  const target = tokenPath();
  await fsp.mkdir(path.dirname(target), { recursive: true });
  // Written beside and renamed over, so a crash never leaves half a token.
  const temporary = `${target}.tmp`;
  await fsp.writeFile(temporary, safeStorage.encryptString(trimmed), { mode: 0o600 });
  await fsp.rename(temporary, target);
}

function tokenPath() {
  return path.join(app.getPath('userData'), 'figma-token.bin');
}

module.exports = { getFigmaToken, setFigmaToken };
