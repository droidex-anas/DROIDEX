import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { DesktopChannelProcess } from './desktopRequestChannel.js';
import { createDesktopLinkKeyStore, createWorkerLinkKeyStore } from './linkKeyStore.js';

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
  }) => ElectronLinkKeyStore;
};

function makeChannel(onSend: (message: unknown, emit: (reply: unknown) => void) => void): {
  channel: DesktopChannelProcess;
  emitter: EventEmitter;
} {
  const emitter = new EventEmitter();
  const emit = (reply: unknown) => {
    queueMicrotask(() => emitter.emit('message', reply));
  };
  const send = ((message: unknown, callback?: (error: Error | null) => void) => {
    onSend(message, emit);
    if (typeof callback === 'function') callback(null);
    return true;
  }) as NonNullable<DesktopChannelProcess['send']>;
  return {
    emitter,
    channel: {
      connected: true,
      on: emitter.on.bind(emitter) as DesktopChannelProcess['on'],
      send,
    },
  };
}

test('unreadable link key throws and never looks like no key, in both stores', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-link-key-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = 'link-private-key-secret-value-9f8e7d';

  // --- Desktop store (Electron safeStorage + private IPC channel) ---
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
  const openDesktop = () => {
    const mainStore = createLinkKeyStore({ userData: () => dir, safeStorage });
    const { channel } = makeChannel((message, emit) => {
      assert.equal(mainStore.answer(message, emit), true);
    });
    return createDesktopLinkKeyStore(channel);
  };

  assert.equal(await openDesktop().loadKey(), null);
  await openDesktop().saveKey(secret);
  const keyBin = join(dir, 'link-key.bin');
  assert.equal((await readFile(keyBin)).toString('utf8').includes(secret), false);
  assert.equal(await openDesktop().loadKey(), secret);

  // Unavailable or basic_text keychain throws, never returns null.
  available = false;
  await assert.rejects(openDesktop().loadKey(), /keychain/i);
  available = true;
  backend = 'basic_text';
  await assert.rejects(openDesktop().loadKey(), /keychain/i);

  // Unreadable ciphertext throws without leaking the key and refuses overwrite.
  backend = 'gnome_libsecret';
  failDecrypt = true;
  await assert.rejects(openDesktop().loadKey(), (error: Error) => {
    assert.match(error.message, /link-key\.bin/i);
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  await assert.rejects(openDesktop().saveKey('replacement-key'), /link-key\.bin/i);
  failDecrypt = false;
  assert.equal(await openDesktop().loadKey(), secret);

  // Disconnected or missing channel throws, never returns null.
  const { channel: closingChannel, emitter } = makeChannel(() => {
    queueMicrotask(() => emitter.emit('disconnect'));
  });
  await assert.rejects(createDesktopLinkKeyStore(closingChannel).loadKey(), /closed/i);

  // --- Worker store (0600 file in 0700 folder) ---
  const keyFile = join(dir, 'worker', 'key');
  const workerStore = createWorkerLinkKeyStore(keyFile);
  assert.equal(await workerStore.loadKey(), null);
  await workerStore.saveKey(secret);
  assert.equal((await stat(dirname(keyFile))).mode & 0o777, 0o700);
  assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
  assert.equal(await workerStore.loadKey(), secret);

  // Open permissions (chmod 644), symlink, empty file, and foreign owner all throw.
  await chmod(keyFile, 0o644);
  await assert.rejects(workerStore.loadKey(), /0644.*chmod 600/i);
  await assert.rejects(workerStore.saveKey('replacement-key'), /0644.*chmod 600/i);
  await chmod(keyFile, 0o600);
  assert.equal(await workerStore.loadKey(), secret);
  await writeFile(keyFile, '');
  await assert.rejects(workerStore.loadKey(), /empty/i);
  const linkPath = join(dir, 'worker', 'key-symlink');
  await symlink(keyFile, linkPath);
  await assert.rejects(createWorkerLinkKeyStore(linkPath).loadKey(), /symbolic link/i);
  const linkedFolder = join(dir, 'folder-symlink');
  await symlink(join(dir, 'worker'), linkedFolder);
  await assert.rejects(
    createWorkerLinkKeyStore(join(linkedFolder, 'new')).saveKey(secret),
    /symbolic link/i,
  );
  if (process.getuid && process.getuid() !== 0) {
    await assert.rejects(createWorkerLinkKeyStore('/etc/hosts').loadKey(), /belongs to user 0/i);
  }
});
