// This PC's DROIDEX Link private key, encrypted with safeStorage in the profile
// folder. Only Electron's main process reaches the keychain; the sidecar asks
// over its private process channel.

const fs = require('node:fs/promises');
const path = require('node:path');
const { isKeychainAvailable, writeAtomicFile } = require('./secretsFile.cjs');

const REQUEST = 'linkKey.request';
const RESULT = 'linkKey.result';

class LinkKeyError extends Error {}

const lazySafeStorage = {
  isEncryptionAvailable: () => require('electron').safeStorage.isEncryptionAvailable(),
  getSelectedStorageBackend: () => require('electron').safeStorage.getSelectedStorageBackend?.(),
  encryptString: (text) => require('electron').safeStorage.encryptString(text),
  decryptString: (bytes) => require('electron').safeStorage.decryptString(bytes),
};

function keychainError(kind, platform) {
  const [name, missing, locked] =
    platform === 'darwin'
      ? [
          'the macOS Keychain',
          'Unlock your login keychain in Keychain Access and restart DROIDEX.',
          'Unlock your login keychain, allow DROIDEX in Keychain Access, and try again.',
        ]
      : platform === 'linux'
        ? [
            'the system keyring',
            'Unlock GNOME Keyring or KWallet, or install a Secret Service keyring, and restart DROIDEX.',
            'Unlock GNOME Keyring or KWallet and try again.',
          ]
        : ['the system keychain', 'Unlock it and restart DROIDEX.', 'Unlock it and try again.'];
  if (kind === 'unavailable')
    return `DROIDEX Link needs ${name} to protect this PC's key. ${missing}`;
  const action = kind === 'load' ? "read this PC's link key from" : "save this PC's link key in";
  return `Could not ${action} ${name}. ${locked}`;
}

function createLinkKeyStore({
  userData,
  safeStorage = lazySafeStorage,
  platform = process.platform,
}) {
  let writes = Promise.resolve();
  const filePath = () => path.join(userData(), 'link-key.bin');
  const requireKeychain = () => {
    if (!isKeychainAvailable(safeStorage))
      throw new LinkKeyError(keychainError('unavailable', platform));
  };

  async function loadKey() {
    let bytes;
    try {
      bytes = await fs.readFile(filePath());
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new LinkKeyError("Could not read this PC's link key file. Check folder permissions.");
    }
    requireKeychain();
    try {
      const secret = bytes.length ? safeStorage.decryptString(bytes) : '';
      if (secret) return secret;
    } catch {
      // Never surface raw safeStorage errors.
    }
    throw new LinkKeyError(keychainError('load', platform));
  }

  function saveKey(secret) {
    if (typeof secret !== 'string' || !secret)
      return Promise.reject(new LinkKeyError('Cannot save an empty link key.'));
    const run = writes.then(async () => {
      requireKeychain();
      let encrypted;
      try {
        encrypted = safeStorage.encryptString(secret);
      } catch {
        throw new LinkKeyError(keychainError('save', platform));
      }
      const target = filePath();
      try {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await writeAtomicFile(target, encrypted);
      } catch {
        throw new LinkKeyError(
          "Could not write this PC's link key file. Check disk space and permissions.",
        );
      }
    });
    writes = run.catch(() => {});
    return run;
  }

  function answer(message, reply) {
    if (message?.type !== REQUEST) return false;
    const { id, op } = message;
    if (typeof id !== 'number') return true;
    const pending =
      op === 'load'
        ? loadKey().then((key) => ({ type: RESULT, id, ok: true, key }))
        : op === 'save'
          ? saveKey(message.secret).then(() => ({ type: RESULT, id, ok: true }))
          : Promise.reject(new LinkKeyError('Unknown link key operation.'));
    pending.then(reply, (error) =>
      reply({
        type: RESULT,
        id,
        ok: false,
        error:
          error instanceof LinkKeyError ? error.message : "Could not access this PC's link key.",
      }),
    );
    return true;
  }

  return { loadKey, saveKey, answer };
}

module.exports = { createLinkKeyStore };
