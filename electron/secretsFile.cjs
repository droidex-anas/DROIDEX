// One JSON document encrypted with safeStorage. It is read on first use, then
// replaced only by a completed write; writes are a serialized
// read-modify-write. Only DROIDEX's keychain entry can read the file or write
// one it will accept.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');

/** A failure the user or agent can act on; its message is shown as is and never holds a value. */
class SecretsRefusal extends Error {}

function isKeychainAvailable(safeStorage) {
  return (
    Boolean(safeStorage.isEncryptionAvailable()) &&
    safeStorage.getSelectedStorageBackend?.() !== 'basic_text'
  );
}

function keychainProblem(safeStorage) {
  return isKeychainAvailable(safeStorage)
    ? null
    : 'Secrets need the system keychain. Unlock it and restart DROIDEX.';
}

async function writeAtomicFile(targetPath, bytes) {
  const temporary = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  // Flushed before the rename, so a crash cannot leave a truncated file in its place.
  const handle = await fs.open(temporary, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, targetPath);
    renamed = true;
  } finally {
    if (!renamed) await fs.unlink(temporary).catch(() => {});
  }
}

/**
 * `filePath()` is read on every access, so a test or a profile switch can move
 * it. `empty()` is the document before the first write; `unreadable` is the
 * sentence shown when the file cannot be decrypted, parsed, or fails `isValid`.
 */
function createSecretsFile({ filePath, safeStorage, empty, isValid, unreadable }) {
  let document = null;
  let reading = null;
  let writes = Promise.resolve();

  async function read() {
    let bytes;
    try {
      bytes = await fs.readFile(filePath());
    } catch (error) {
      if (error.code === 'ENOENT') return empty();
      throw error;
    }
    const problem = keychainProblem(safeStorage);
    if (problem) throw new SecretsRefusal(problem);
    let parsed;
    try {
      parsed = JSON.parse(safeStorage.decryptString(bytes));
    } catch {
      // A parse error quotes the text it choked on, which is the secret.
      parsed = undefined;
    }
    if (!isValid(parsed)) throw new SecretsRefusal(unreadable);
    return parsed;
  }

  async function loaded() {
    if (!document) {
      const value = await (reading ??= read().finally(() => (reading = null)));
      document ??= value;
    }
    return document;
  }

  /** `change` returns the next document, or the same one when there is nothing to write. Resolves to whether it wrote. */
  function update(change) {
    const run = writes.then(async () => {
      const current = await loaded();
      const next = change(current);
      if (next === current) return false;
      const problem = keychainProblem(safeStorage);
      if (problem) throw new SecretsRefusal(problem);
      await writeAtomicFile(filePath(), safeStorage.encryptString(JSON.stringify(next)));
      document = next;
      return true;
    });
    writes = run.catch(() => {});
    return run;
  }

  return { loaded, update };
}

module.exports = {
  createSecretsFile,
  isKeychainAvailable,
  keychainProblem,
  SecretsRefusal,
  writeAtomicFile,
};
