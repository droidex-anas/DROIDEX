import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  createDesktopLinkKeyStore,
  createWorkerLinkKeyStore,
  type LinkKeyChannel,
} from './linkKeyStore.js';

interface ElectronLinkKeyStore {
  answer: (message: unknown, reply: (result: unknown) => void) => boolean;
}

const requireFromHere = createRequire(import.meta.url);
const { createLinkKeyStore } = requireFromHere('../../electron/linkKeyStore.cjs') as {
  createLinkKeyStore: (options: {
    userData: () => string;
    safeStorage: {
      isEncryptionAvailable: () => boolean;
      getSelectedStorageBackend?: () => string;
      encryptString: (text: string) => Buffer;
      decryptString: (bytes: Buffer) => string;
    };
    platform?: string;
  }) => ElectronLinkKeyStore;
};

function makeChannel(
  onSend: (message: unknown, emit: (reply: unknown) => void) => void,
): LinkKeyChannel {
  const emitter = new EventEmitter();
  const emit = (reply: unknown) => {
    queueMicrotask(() => emitter.emit('message', reply));
  };
  return {
    connected: true,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
    send(message: unknown, callback?: (error: Error | null) => void) {
      onSend(message, emit);
      callback?.(null);
      return true;
    },
  };
}

test('unreadable link key throws and never looks like no key, in both desktop and worker stores', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-link-key-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = 'link-private-key-secret-value-9f8e7d';

  // --- Desktop store (Electron safeStorage + IPC handoff) ---
  let available = true;
  let backend = 'keychain';
  let failDecrypt = false;
  const flip = (bytes: Buffer) => Buffer.from(bytes.map((b) => b ^ 0x5a));
  const safeStorage = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text: string) => flip(Buffer.from(text, 'utf8')),
    decryptString: (bytes: Buffer) => {
      if (failDecrypt) throw new Error(`decrypt failed for ${secret}`);
      return flip(bytes).toString('utf8');
    },
  };

  const makeDesktop = (platform: string) => {
    const mainStore = createLinkKeyStore({ userData: () => dir, safeStorage, platform });
    const channel = makeChannel((message, emit) => {
      assert.equal(mainStore.answer(message, emit), true);
    });
    return createDesktopLinkKeyStore({ channel, timeoutMs: 200 });
  };

  const macStore = makeDesktop('darwin');
  assert.equal(await macStore.loadKey(), null);

  await macStore.saveKey(secret);
  const raw = await readFile(join(dir, 'link-key.bin'));
  assert.equal(raw.toString('utf8').includes(secret), false);
  assert.equal(await macStore.loadKey(), secret);

  // Locked / unavailable keychain on macOS and Linux must throw, never return null.
  available = false;
  await assert.rejects(macStore.loadKey(), (error: Error) => {
    assert.match(error.message, /macOS Keychain.*Unlock/i);
    assert.equal(error.message.includes(secret), false);
    return true;
  });

  available = true;
  backend = 'basic_text';
  const linuxStore = makeDesktop('linux');
  await assert.rejects(linuxStore.loadKey(), (error: Error) => {
    assert.match(error.message, /GNOME Keyring or KWallet/i);
    assert.equal(error.message.includes(secret), false);
    return true;
  });

  // Decryption failure must throw without leaking the key.
  backend = 'gnome_libsecret';
  failDecrypt = true;
  await assert.rejects(macStore.loadKey(), (error: Error) => {
    assert.match(error.message, /macOS Keychain/i);
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  await assert.rejects(linuxStore.loadKey(), /GNOME Keyring or KWallet/i);
  failDecrypt = false;

  // Timeout and missing IPC channel must throw, never return null.
  const silentChannel = makeChannel(() => undefined);
  const slowStore = createDesktopLinkKeyStore({ channel: silentChannel, timeoutMs: 25 });
  await assert.rejects(slowStore.loadKey(), /Timed out/i);

  const bareStore = createDesktopLinkKeyStore({
    channel: {
      connected: false,
      on: () => process,
      once: () => process,
      off: () => process,
    },
  });
  await assert.rejects(bareStore.loadKey(), /desktop app/i);

  // --- Worker store (0600 file in 0700 folder) ---
  const keyFile = join(dir, 'worker', 'key');
  const workerStore = createWorkerLinkKeyStore(keyFile);
  assert.equal(await workerStore.loadKey(), null);

  await workerStore.saveKey(secret);
  assert.equal((await stat(dirname(keyFile))).mode & 0o777, 0o700);
  assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
  assert.equal(await workerStore.loadKey(), secret);

  // World-readable file (chmod 644) must be refused, never treated as "no key".
  await chmod(keyFile, 0o644);
  await assert.rejects(workerStore.loadKey(), (error: Error) => {
    assert.match(error.message, /0644.*chmod 600/i);
    assert.equal(error.message.includes(secret), false);
    return true;
  });

  // Unreadable file (chmod 000) and empty existing file must throw, never return null.
  await chmod(keyFile, 0o000);
  await assert.rejects(workerStore.loadKey(), /permission denied|chmod 600/i);
  await chmod(keyFile, 0o600);
  await writeFile(keyFile, '');
  await assert.rejects(workerStore.loadKey(), /empty/i);

  // Symlink must be refused.
  const linkPath = join(dir, 'worker', 'key-symlink');
  await symlink(keyFile, linkPath);
  await assert.rejects(createWorkerLinkKeyStore(linkPath).loadKey(), /symbolic link/i);

  // File owned by another user must be refused.
  if (process.getuid && process.getuid() !== 0) {
    await assert.rejects(createWorkerLinkKeyStore('/etc/hosts').loadKey(), /belongs to user 0/i);
  }
});
