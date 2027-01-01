// This PC's DROIDEX Link private key, encrypted with safeStorage in the profile
// folder. Only Electron's main process reaches the keychain; the sidecar asks
// over its private process channel.

const fs = require('node:fs/promises');
const path = require('node:path');
const { lazySafeStorage } = require('./connectorVault.cjs');
const { createSecretsFile, SecretsRefusal } = require('./secretsFile.cjs');

const REQUEST = 'linkKey.request';
const RESULT = 'linkKey.result';
const UNREADABLE =
  "This PC's link key (link-key.bin) could not be read. Start over and link this PC again.";

function createLinkKeyStore({ userData, safeStorage = lazySafeStorage }) {
  const filePath = () => path.join(userData(), 'link-key.bin');
  const openFile = () =>
    createSecretsFile({
      filePath,
      safeStorage,
      empty: () => ({ key: null }),
      isValid: (doc) =>
        doc !== null &&
        typeof doc === 'object' &&
        (doc.key === null || (typeof doc.key === 'string' && doc.key.length > 0)),
      unreadable: UNREADABLE,
    });
  let file = openFile();

  async function loadKey() {
    return (await file.loaded()).key;
  }

  async function saveKey(secret) {
    if (typeof secret !== 'string' || !secret) {
      throw new SecretsRefusal('Cannot save an empty link key.');
    }
    await file.update(() => ({ key: secret }));
  }

  async function run(request) {
    if (request?.op === 'load') return loadKey();
    if (request?.op === 'delete') {
      // A file that can't be read can't be replaced either, so it goes.
      await fs.rm(filePath(), { force: true });
      file = openFile();
      return null;
    }
    if (request?.op === 'save') {
      await saveKey(request.secret);
      return null;
    }
    throw new SecretsRefusal('Unknown link key operation.');
  }

  function answer(message, reply) {
    if (message?.type !== REQUEST || typeof message.id !== 'string') return false;
    const { id, request } = message;
    run(request).then(
      (key) => reply({ type: RESULT, id, result: { ok: true, key } }),
      (error) =>
        reply({
          type: RESULT,
          id,
          result: {
            ok: false,
            error:
              error instanceof SecretsRefusal
                ? error.message
                : "This PC's link key could not be saved or read. Unlock the system keychain and check disk space.",
          },
        }),
    );
    return true;
  }

  return { loadKey, saveKey, answer };
}

module.exports = { createLinkKeyStore };
