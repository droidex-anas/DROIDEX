import { createProbeContainer } from '../lib/domShim';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ServerEvent } from '@droidex/protocol';
import { bridge } from '../lib/bridge';
import { withLocalStorageMapAsync } from '../test/localStorage';
import { StoreProvider, useStoreDispatch, type StoreRole } from './useStore';
import type { Action } from './useStore';

const SAVED = {
  'droid-theme': '{"appIconMode":"dark"}',
  'droid-workspaces': '["/repo/app"]',
  'droid-composer-drafts': '{"chat:c1":{"text":"half a thought"}}',
};

/** Lets React's effects and what they await run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Runs a store through a boot, edits and a close, and returns everything it left behind. */
async function leftBehind(role: StoreRole, pass: (ms: number) => void) {
  const storage = new Map(Object.entries(SAVED));
  const calls: string[] = [];
  const call = (name: string) => () => {
    calls.push(name);
    return Promise.resolve();
  };
  Object.assign(window, {
    droidex: {
      writeSharedStorage: call('writeSharedStorage'),
      reconcileDraftAttachments: call('reconcileDraftAttachments'),
    },
  });
  let deliver: (events: ServerEvent[]) => void = () => undefined;
  const { subscribeBatch, send } = bridge;
  bridge.subscribeBatch = (listener) => {
    deliver = (events) => {
      listener(events, false);
    };
    return () => undefined;
  };
  bridge.send = (command) => {
    calls.push(command.type);
  };

  let dispatch: (action: Action) => void = () => undefined;
  function Probe() {
    const storeDispatch = useStoreDispatch();
    useEffect(() => {
      dispatch = storeDispatch;
    }, [storeDispatch]);
    return null;
  }
  try {
    await withLocalStorageMapAsync(storage, async () => {
      Object.assign(window, { localStorage: globalThis.localStorage });
      const root = createRoot(createProbeContainer() as unknown as HTMLElement);
      flushSync(() => {
        root.render(createElement(StoreProvider, { role, children: createElement(Probe) }));
      });
      // The main window's store loads this by itself, which can take longer than a turn.
      await import('../features/composer-drafts/composerDraftBoot');
      await settle();
      pass(50);
      await settle();
      // The store's development log needs Vite, so the main window skips this one here.
      if (role === 'companion')
        deliver([
          {
            type: 'settings.defaults',
            defaults: { compactionTokenLimit: 120_000 },
          } as unknown as ServerEvent,
        ]);
      flushSync(() => {
        dispatch({ type: 'SET_THEME', theme: { appIconMode: 'light' } });
        dispatch({ type: 'ADD_WORKSPACE', cwd: '/repo/site' });
      });
      // The reload snapshot is saved 400 ms after the last change.
      await settle();
      pass(500);
      await settle();
      flushSync(() => {
        root.unmount();
      });
    });
  } finally {
    Object.assign(bridge, { subscribeBatch, send });
    Reflect.deleteProperty(window, 'droidex');
    Reflect.deleteProperty(window, 'localStorage');
  }
  return { storage: Object.fromEntries(storage), calls };
}

test('a companion window saves nothing and sets nothing up, where the main window does both', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pass = (ms: number) => {
    t.mock.timers.tick(ms);
  };
  const main = await leftBehind('main', pass);
  assert.notDeepEqual(main.storage, SAVED);
  for (const done of [
    'writeSharedStorage',
    'reconcileDraftAttachments',
    'settings.compaction.update',
  ]) {
    assert.ok(main.calls.includes(done), `${done} in ${main.calls.join(', ')}`);
  }

  assert.deepEqual(await leftBehind('companion', pass), { storage: SAVED, calls: [] });
});
