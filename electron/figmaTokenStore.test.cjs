// The Figma token store: kept only behind the system keychain, removed by an
// empty save.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-figma-token-test-'));
const electron = createElectronStub({
  appRoot: path.resolve(__dirname, '..'),
  userData,
  version: '0.0.0-test',
});
let backend = 'keychain';
electron.safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => backend,
  encryptString: (text) => Buffer.from(`sealed:${text}`),
  decryptString: (bytes) => bytes.toString().replace(/^sealed:/, ''),
};
installElectronStub(electron, path.join(userData, 'resources'));
const { getFigmaToken, setFigmaToken } = require('./figmaTokenStore.cjs');
const tokenFile = path.join(userData, 'figma-token.bin');

test('a saved token is stored sealed and read back, and an empty save removes it', async () => {
  assert.equal(await getFigmaToken(), null);
  await setFigmaToken('  figd_secret  ');
  assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'sealed:figd_secret');
  assert.equal(await getFigmaToken(), 'figd_secret');
  await setFigmaToken('');
  assert.equal(fs.existsSync(tokenFile), false);
  assert.equal(await getFigmaToken(), null);
});

test('a token is refused when the only store is the hard-coded basic_text key', async () => {
  backend = 'basic_text';
  await assert.rejects(setFigmaToken('figd_secret'), /no keychain/);
  assert.equal(fs.existsSync(tokenFile), false);
  backend = 'keychain';
});
