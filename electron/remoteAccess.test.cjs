const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRemoteAccess } = require('./remoteAccess.cjs');

test('failed host start is retried on the next call and close copes with it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-access-'));
  const hostModule = path.join(dir, 'host.mjs');
  const stateFile = path.join(dir, 'remote-access.bin');
  await fs.writeFile(stateFile, Buffer.from('sealed'));
  await fs.writeFile(
    hostModule,
    `let starts = 0;
export async function createRemoteHost({ load }) {
  starts++;
  const value = await load();
  return {
    snapshot: () => ({ starts, value }),
    resume: () => {},
    close: async () => {},
  };
}
`,
  );

  let unlocked = false;
  const handlers = new Map();
  const remote = createRemoteAccess({
    app: { getPath: () => dir },
    safeStorage: {
      isEncryptionAvailable: () => unlocked,
      decryptString: (bytes) => bytes.toString('utf8'),
      encryptString: (value) => Buffer.from(value, 'utf8'),
    },
    powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => false },
    hostModule,
    bridgeInfo: async () => ({ port: 0, token: '' }),
    desktop: {},
    changed: () => {},
  });
  remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
  const getState = handlers.get('remote-state');

  try {
    await assert.rejects(() => remote.resume(), /keychain/i);
    await remote.close();

    unlocked = true;
    const [first, second] = await Promise.all([getState(), getState()]);
    assert.deepEqual(first, { starts: 2, value: 'sealed' });
    assert.deepEqual(second, { starts: 2, value: 'sealed' });
    await remote.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
