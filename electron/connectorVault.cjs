/**
 * The connected services, with their tokens, in one file encrypted with
 * safeStorage. The sidecar owns the document and asks for it over its private
 * line; this side only encrypts, decrypts and never looks inside.
 */

const path = require('node:path');
const { createSecretsFile, SecretsRefusal } = require('./secretsFile.cjs');

const REQUEST = 'connectors.request';
const RESULT = 'connectors.result';
const UNREADABLE =
  'Your connected services could not be read. Delete connectors.bin in the DROIDEX data folder and connect them again.';

/** Electron is asked for safeStorage on first use, so the supervisor still loads under plain Node. */
const lazySafeStorage = {
  isEncryptionAvailable: () => require('electron').safeStorage.isEncryptionAvailable(),
  getSelectedStorageBackend: () => require('electron').safeStorage.getSelectedStorageBackend?.(),
  encryptString: (text) => require('electron').safeStorage.encryptString(text),
  decryptString: (bytes) => require('electron').safeStorage.decryptString(bytes),
};

function createConnectorVault({ userData, safeStorage = lazySafeStorage }) {
  const file = createSecretsFile({
    filePath: () => path.join(userData(), 'connectors.bin'),
    safeStorage,
    empty: () => ({ connectors: [] }),
    isValid: (document) => Array.isArray(document?.connectors),
    unreadable: UNREADABLE,
  });

  async function run({ op, value }) {
    if (op === 'read') return file.loaded();
    await file.update(() => value);
    return undefined;
  }

  /** Answers a message from the sidecar. False when it is about something else. */
  function answer(message, reply) {
    if (message?.type !== REQUEST) return false;
    const { id } = message;
    run(message).then(
      (value) => reply({ type: RESULT, id, value }),
      (error) =>
        reply({
          type: RESULT,
          id,
          error:
            error instanceof SecretsRefusal
              ? error.message
              : 'Your connected services could not be saved or read. Check that the disk is not full.',
        }),
    );
    return true;
  }

  return { answer };
}

module.exports = { createConnectorVault, lazySafeStorage };
