import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PublicProfileKeeper } from './PublicProfileKeeper';

const REFRESH_INTERVAL_MS = 10 * 60_000;

async function mountKeeper(t: TestContext, username: string, stored: unknown) {
  let root: Root | null = null;
  t.after(() => act(async () => root?.unmount()));
  const relay = { reads: 0 };
  const document = { nodeType: 9, activeElement: null, addEventListener() {} };
  const droidex = {
    getRemoteState: async () => ({
      profile: { username },
      pairingUrl: 'https://remote.example/pair',
    }),
    getProfileUsage: async () => ({ sync: { status: 'ready' }, lifetimeTokens: 1, sessions: 1 }),
    getPublishedProfile: async () => {
      relay.reads += 1;
      return stored;
    },
  };
  const window = { document, HTMLIFrameElement: class {}, droidex };
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  const mounted = createRoot(container as unknown as HTMLElement);
  root = mounted;
  await act(async () => mounted.render(createElement(PublicProfileKeeper)));
  const nextCheck = async () => {
    t.mock.timers.tick(REFRESH_INTERVAL_MS);
    for (let turn = 0; turn < 5; turn += 1) await new Promise(setImmediate);
  };
  return { relay, nextCheck };
}

test('a profile that is not published is not looked up again', async (t) => {
  const { relay, nextCheck } = await mountKeeper(t, 'unpublished-user', null);
  await nextCheck();
  await nextCheck();
  assert.equal(relay.reads, 1);
});

test('a published profile that cannot be verified is looked up again', async (t) => {
  const { relay, nextCheck } = await mountKeeper(t, 'unverified-user', { payload: 'altered' });
  await nextCheck();
  await nextCheck();
  assert.equal(relay.reads, 2);
});
