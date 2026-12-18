import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ServerEvent } from '@droidex/protocol';
import { bridge } from '../lib/bridge';
import { sessionSummary } from '../test/sessionSummary';
import { BOT_CHAT, closeBotChat, isBotChatOpen, openBotChat } from '../components/bots/botChatOpen';
import { useFinishNotifications } from './useFinishNotifications';
import {
  StoreProvider,
  useStoreApi,
  useStoreDispatch,
  type Action,
  type AppState,
} from './useStore';

type PendingOpen = { appSessionId: string } | null;

// Faithful fake of main's pending click: reads leave it, a matching ack clears it.
async function mountWithNotifications(
  t: TestContext,
  main: { pending: PendingOpen; unreachable?: boolean },
) {
  const acks: string[] = [];
  const storage = new Map<string, string>();
  const document = {
    nodeType: 9,
    activeElement: null,
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  };
  let push!: (payload: { appSessionId: string }) => void;
  const window = {
    document,
    HTMLIFrameElement: class {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    droidex: {
      onNotificationActivate: (handler: typeof push) => {
        push = handler;
        return () => {};
      },
      readPendingNotificationSession: async () => {
        if (main.unreachable) throw new Error('Your laptop is not connected.');
        return main.pending;
      },
      ackNotificationActivate: async (appSessionId: string) => {
        acks.push(appSessionId);
        if (main.pending?.appSessionId === appSessionId) main.pending = null;
        return { ok: true };
      },
    },
  };
  const restoreGlobals: Array<() => void> = [];
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restoreGlobals.push(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.method(bridge, 'subscribeBatch', () => () => {});
  t.mock.method(bridge, 'subscribeRuntimeReplaced', () => () => {});
  t.mock.method(bridge, 'send', () => true);
  let serve: (event: ServerEvent) => void = () => {};
  t.mock.method(bridge, 'subscribe', (listener: typeof serve) => {
    serve = listener;
    return () => {};
  });
  let getState!: () => AppState;
  let dispatch!: (action: Action) => void;
  function Harness() {
    useFinishNotifications(true);
    getState = useStoreApi().getState;
    dispatch = useStoreDispatch();
    return null;
  }
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  const root = createRoot(container as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const restore of restoreGlobals) restore();
  });
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Harness))));
  return {
    acks,
    getState: () => getState(),
    dispatch: (action: Action) => dispatch(action),
    push,
    serve: (event: ServerEvent) => serve(event),
  };
}

test('a late push for an older click does not replace the chat main opened', async (t) => {
  const main = { pending: { appSessionId: 'newer' } as PendingOpen };
  const app = await mountWithNotifications(t, main);
  await act(async () => {
    app.dispatch({
      type: 'SESSION_LIST',
      sessions: [sessionSummary('older'), sessionSummary('newer')],
    });
  });
  assert.equal(app.getState().activeAppSessionId, 'newer');

  await act(async () => app.push({ appSessionId: 'older' }));
  assert.equal(app.getState().activeAppSessionId, 'newer');
  assert.deepEqual(app.acks, ['newer']);
});

test("a lead's banner clicked before the Projects list arrives opens its Project once it does", async (t) => {
  const main = { pending: { appSessionId: 'lead' } as PendingOpen };
  const app = await mountWithNotifications(t, main);
  await act(async () => {
    app.dispatch({
      type: 'SESSION_LIST',
      sessions: [sessionSummary('lead', { projectTools: 'lead-1' })],
    });
  });
  assert.deepEqual(app.acks, []);

  await act(async () => {
    app.serve({
      type: 'projects.snapshot',
      projects: [
        {
          id: 'project-1',
          name: 'Ship search',
          goal: 'Make search fast',
          cwd: '/repo',
          folder: '/projects/project-1',
          lead: { provider: 'droid', appSessionId: 'lead' },
          tasks: [],
          waiting: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
  });
  assert.equal(app.getState().activeProjectId, 'project-1');
  assert.deepEqual(app.acks, ['lead']);
  assert.equal(main.pending, null);
});

test("a click on the Bot's banner opens its chat from behind Settings", async (t) => {
  t.after(closeBotChat);
  const main = { pending: null as PendingOpen };
  const app = await mountWithNotifications(t, main);
  await act(async () => app.dispatch({ type: 'TOGGLE_SETTINGS' }));
  assert.equal(app.getState().settingsOpen, true);

  main.pending = { appSessionId: BOT_CHAT };
  await act(async () => app.push({ appSessionId: BOT_CHAT }));
  assert.equal(isBotChatOpen(), true);
  assert.equal(app.getState().settingsOpen, false);
  assert.deepEqual(app.acks, [BOT_CHAT]);
});

test("a chat's banner opens it from behind the Bot's chat, even when it was already the open one", async (t) => {
  t.after(closeBotChat);
  const main = { pending: null as PendingOpen };
  const app = await mountWithNotifications(t, main);
  await act(async () => {
    app.dispatch({ type: 'SESSION_LIST', sessions: [sessionSummary('open')] });
    app.dispatch({ type: 'SET_ACTIVE_SESSION', id: 'open' });
    openBotChat();
  });

  main.pending = { appSessionId: 'open' };
  await act(async () => app.push({ appSessionId: 'open' }));
  assert.equal(isBotChatOpen(), false);
});

test('a failed read keeps a held click, which opens once its chat arrives', async (t) => {
  const main: { pending: PendingOpen; unreachable?: boolean } = {
    pending: { appSessionId: 'restored' },
  };
  const app = await mountWithNotifications(t, main);
  main.unreachable = true;
  await act(async () => app.push({ appSessionId: 'restored' }));
  main.unreachable = false;

  await act(async () => {
    app.dispatch({ type: 'SESSION_LIST', sessions: [sessionSummary('restored')] });
  });
  assert.equal(app.getState().activeAppSessionId, 'restored');
  assert.deepEqual(app.acks, ['restored']);
});
