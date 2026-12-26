import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkForAppUpdateAutomatically,
  consumeDeferredAppUpdate,
  isAppUpdateInstalling,
  prepareAppUpdateRequest,
  startAppUpdate,
} from './appUpdate';
import { createSession } from './commands';

const DEFERRED_KEY = 'droidex.app-update.deferred';

const update = {
  current: '1.1.3',
  latest: '1.1.4',
  updateAvailable: true,
  arch: 'arm64',
  platform: 'darwin',
  installMode: 'automatic' as const,
};

function updateStorage(entries: Array<[string, string]> = []) {
  const values = new Map(entries);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  return { values, storage };
}

test('waiting on an update during active work carries that approval to the next launch check', () => {
  const { storage } = updateStorage();

  assert.equal(
    prepareAppUpdateRequest(true, () => false, storage),
    false,
  );
  assert.equal(consumeDeferredAppUpdate(false, storage), false);
  assert.equal(consumeDeferredAppUpdate(true, storage), true);
  assert.equal(consumeDeferredAppUpdate(true, storage), false);
});

test('only the launch check may resume a deferred update', async () => {
  const { values, storage } = updateStorage([[DEFERRED_KEY, '1']]);
  let installs = 0;
  const check = async () => update;
  const install = async () => {
    installs += 1;
  };

  await checkForAppUpdateAutomatically(false, check, install, storage);
  assert.equal(installs, 0);
  assert.equal(values.get(DEFERRED_KEY), '1');
  await checkForAppUpdateAutomatically(true, check, install, storage);
  assert.equal(installs, 1);
  assert.equal(values.has(DEFERRED_KEY), false);
});

test('new agent work is blocked for the full automatic update transaction', async () => {
  const previousWindow = globalThis.window;
  let finishDownload: (() => void) | undefined;
  const download = new Promise<null>((resolve) => {
    finishDownload = () => {
      resolve(null);
    };
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { droidex: { downloadAppUpdate: () => download } },
  });

  try {
    const installing = startAppUpdate(update);
    assert.equal(isAppUpdateInstalling(), true);
    assert.throws(
      () =>
        createSession({
          clientRef: 'blocked',
          title: 'Blocked during update',
          goal: 'Do not send',
          sessionPurpose: 'chat',
          autonomy: 'off',
        }),
      /new agent work is paused until restart/,
    );
    finishDownload?.();
    await installing;
    assert.equal(isAppUpdateInstalling(), false);
  } finally {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: previousWindow,
    });
  }
});
