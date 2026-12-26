import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProfileUsageSnapshot } from './profileShare';
import { useProfileUsage } from './useProfileUsage';

function usageWith(
  lifetimeTokens: number,
  status: 'ready' | 'indexing' = 'ready',
): ProfileUsageSnapshot {
  return {
    sync: { status, sources: { jsonl: status, openCode: 'ready', droid: 'ready' } },
    lifetimeTokens,
    peakDayTokens: lifetimeTokens,
    sessions: 1,
    currentStreak: 1,
    longestStreak: 1,
    trackingSince: 1,
    days: [],
    harnesses: [],
    models: [],
    mostUsedHarness: null,
    totals: {
      events: 1,
      inputTokens: lifetimeTokens,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      providerCostMicrousd: 0,
      estimatedCostMicrousd: 0,
      tokensComplete: true,
    },
    coverage: {},
    timeZone: 'UTC',
  };
}

async function mountLedger(t: TestContext) {
  let root: Root | null = null;
  t.after(async () => {
    await act(async () => root?.unmount());
  });
  const listeners = new Set<() => void>();
  const document = {
    nodeType: 9,
    activeElement: null,
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener(type: string, listener: () => void) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
  };
  const replies: ((usage: ProfileUsageSnapshot) => void)[] = [];
  const droidex = {
    getProfileUsage: () => new Promise<ProfileUsageSnapshot>((resolve) => replies.push(resolve)),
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
  const ledger: { current: ReturnType<typeof useProfileUsage> | null } = { current: null };
  function Harness() {
    ledger.current = useProfileUsage();
    return null;
  }
  const mounted = createRoot(container as unknown as HTMLElement);
  root = mounted;
  await act(async () => mounted.render(createElement(Harness)));
  const setVisibility = async (state: DocumentVisibilityState) => {
    document.visibilityState = state;
    await act(async () => {
      for (const listener of listeners) listener();
    });
  };
  return { ledger, replies, setVisibility };
}

test('an older background poll reply does not replace a finished manual refresh', async (t) => {
  const { ledger, replies } = await mountLedger(t);
  await act(async () => replies[0](usageWith(500)));
  await act(async () => t.mock.timers.tick(60_000));
  assert.equal(replies.length, 2, 'the background poll is in flight');

  let refresh!: Promise<void>;
  await act(async () => {
    refresh = ledger.current!.refresh();
  });
  await act(async () => {
    replies[2](usageWith(2000));
    await refresh;
  });
  assert.equal(ledger.current?.usage?.lifetimeTokens, 2000);

  await act(async () => replies[1](usageWith(1000)));
  assert.equal(ledger.current?.usage?.lifetimeTokens, 2000, 'the older poll reply must be dropped');
  assert.equal(ledger.current?.loading, false);
});

test('polls often while indexing, rarely once ready, and never while hidden', async (t) => {
  const { ledger, replies, setVisibility } = await mountLedger(t);
  await act(async () => replies[0](usageWith(1, 'indexing')));
  await act(async () => t.mock.timers.tick(5_000));
  assert.equal(replies.length, 2, 'indexing progress is read every few seconds');

  await act(async () => replies[1](usageWith(2)));
  const ready = ledger.current?.usage;
  await act(async () => t.mock.timers.tick(59_000));
  assert.equal(replies.length, 2, 'a read ledger is not asked again within the minute');
  await act(async () => t.mock.timers.tick(1_000));
  assert.equal(replies.length, 3);
  await act(async () => replies[2](usageWith(2)));
  assert.equal(ledger.current?.usage, ready, 'an unchanged ledger keeps its object');

  await setVisibility('hidden');
  await act(async () => t.mock.timers.tick(10 * 60_000));
  assert.equal(replies.length, 3, 'a hidden window does not poll');
  await setVisibility('visible');
  assert.equal(replies.length, 4, 'coming back into view reads at once');
});
