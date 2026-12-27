const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createConnectorVault } = require('./connectorVault.cjs');

test('the connectors are kept encrypted, and what cannot be decrypted is never replaced', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-connectors-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const flip = (bytes) => Buffer.from(bytes.map((byte) => byte ^ 0x5a));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => flip(Buffer.from(text)),
    decryptString: (bytes) => flip(bytes).toString(),
  };
  const open = () => {
    const vault = createConnectorVault({ userData: () => folder, safeStorage });
    return (message) =>
      new Promise((resolve) => {
        assert.equal(
          vault.answer({ type: 'connectors.request', id: 1, ...message }, resolve),
          true,
        );
      });
  };
  const document = { connectors: [{ name: 'droidex-notion', token: 'secret-token' }] };
  await open()({ op: 'write', value: document });
  const file = path.join(folder, 'connectors.bin');
  assert.doesNotMatch((await fs.readFile(file)).toString(), /secret-token/);
  assert.deepEqual((await open()({ op: 'read' })).value, document);

  await fs.writeFile(file, 'another keychain wrote this');
  const other = open();
  assert.match((await other({ op: 'read' })).error, /could not be read/);
  assert.match((await other({ op: 'write', value: document })).error, /could not be read/);
  assert.equal((await fs.readFile(file)).toString(), 'another keychain wrote this');
});
