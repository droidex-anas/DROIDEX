import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClientCommand, TranscriptTurnOutline, TranscriptTurnRange } from '@droidex/protocol';
import type { FeedItem } from '../components/chatFeed';
import { bridge } from '../lib/bridge';
import type { SessionTurnHistory } from '../lib/transcriptTurnOutline';
import type { ConversationViewportLayout } from './conversationViewportAnchor';
import { useTurnSliceLoader } from './useTurnSliceLoader';

function makeOutline(count: number): TranscriptTurnOutline[] {
  return Array.from({ length: count }, (_, turnIndex) => ({
    turnIndex,
    promptEventId: `u-${String(turnIndex)}`,
    startSeq: (turnIndex + 1) * 100,
    endSeq: (turnIndex + 1) * 100 + 99,
    estimatedHeightPx: 180,
    promptLines: 1,
    replyLines: 2,
    label: `Prompt ${String(turnIndex)}`,
  }));
}

function makeSkeletonFeed(outline: readonly TranscriptTurnOutline[]): FeedItem[] {
  return outline.map((entry) => ({
    type: 'turn_skeleton',
    key: `turn-skeleton:${entry.promptEventId}`,
    outline: entry,
  }));
}

function mountRoot(t: test.TestContext) {
  const document = {
    nodeType: 9,
    addEventListener() {},
    removeEventListener() {},
  };
  const window = { document, HTMLIFrameElement: class {} };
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
  });
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return root;
}

function collectTurnSlices(commands: readonly ClientCommand[]): TranscriptTurnRange[] {
  return commands
    .filter(
      (cmd): cmd is Extract<ClientCommand, { type: 'session.loadHistory' }> =>
        cmd.type === 'session.loadHistory' && cmd.turnRange !== undefined,
    )
    .map((cmd) => cmd.turnRange!);
}

test('useTurnSliceLoader retries silently dropped slices up to MAX_SLICE_RETRIES without user input', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent: ClientCommand[] = [];
  t.mock.method(bridge, 'send', (cmd: ClientCommand) => {
    sent.push(cmd);
  });

  const outline = makeOutline(10);
  const feedItems = makeSkeletonFeed(outline);
  const viewportLayoutRef: RefObject<ConversationViewportLayout | null> = {
    current: {
      rowContentOffset: () => 0,
      visibleItemRange: () => ({ startIndex: 0, endIndex: 1 }),
    },
  };
  const isPinnedRef: RefObject<boolean> = { current: false };
  const turnHistory: SessionTurnHistory = {
    outline,
    loadedRanges: [{ start: 8, end: 9 }],
    hydrationVersion: 1,
  };

  let api!: ReturnType<typeof useTurnSliceLoader>;
  function Harness({ history }: { history: SessionTurnHistory }) {
    api = useTurnSliceLoader({
      appSessionId: 'app-1',
      enabled: true,
      turnHistory: history,
      feedItems,
      viewportLayoutRef,
      isPinnedRef,
    });
    return null;
  }

  const root = mountRoot(t);

  await act(async () => root.render(createElement(Harness, { history: turnHistory })));
  assert.equal(collectTurnSlices(sent).length, 1, 'initial visible skeleton triggers one fetch');

  // Repeated requestOlderSlice deduplicates while slice is already in flight.
  await act(async () => {
    assert.equal(
      api.requestOlderSlice(),
      true,
      'second concurrent non-overlapping slot is allowed',
    );
    assert.equal(api.requestOlderSlice(), false, 'capped at MAX_IN_FLIGHT_SLICES while in flight');
  });
  assert.equal(collectTurnSlices(sent).length, 2);

  // Silent drop: after IN_FLIGHT_TIMEOUT_MS, both the visible slice and the
  // explicit older slice retry automatically (bounded to 3 retries each).
  const initialCount = collectTurnSlices(sent).length;
  for (let retry = 1; retry <= 3; retry += 1) {
    await act(async () => {
      t.mock.timers.tick(8_000);
    });
    assert.equal(
      collectTurnSlices(sent).length,
      initialCount + retry * 2,
      `automatic timeout retry #${String(retry)} should dispatch for both slices`,
    );
  }
  await act(async () => {
    t.mock.timers.tick(8_000);
  });
  assert.equal(
    collectTurnSlices(sent).length,
    initialCount + 6,
    'automatic retries must stop once MAX_SLICE_RETRIES is exhausted',
  );
  assert.equal(api.olderSliceStatus, 'failed');
  assert.equal(api.sliceLoadFailed, true);
});

test('useTurnSliceLoader settles immediately and retries on lastFailedSlice without waiting 8s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent: ClientCommand[] = [];
  t.mock.method(bridge, 'send', (cmd: ClientCommand) => {
    sent.push(cmd);
  });

  const outline = makeOutline(6);
  const feedItems = makeSkeletonFeed(outline);
  const viewportLayoutRef: RefObject<ConversationViewportLayout | null> = {
    current: {
      rowContentOffset: () => 0,
      visibleItemRange: () => ({ startIndex: 0, endIndex: 1 }),
    },
  };
  const isPinnedRef: RefObject<boolean> = { current: false };
  const baseHistory: SessionTurnHistory = {
    outline,
    loadedRanges: [{ start: 4, end: 5 }],
    hydrationVersion: 1,
  };

  function Harness({ history }: { history: SessionTurnHistory }) {
    useTurnSliceLoader({
      appSessionId: 'app-1',
      enabled: true,
      turnHistory: history,
      feedItems,
      viewportLayoutRef,
      isPinnedRef,
    });
    return null;
  }

  const root = mountRoot(t);

  await act(async () => root.render(createElement(Harness, { history: baseHistory })));
  const firstSlice = collectTurnSlices(sent)[0];
  assert.ok(firstSlice);

  // Sidecar error for that slice arrives immediately -> hook retries after 400ms backoff.
  await act(async () =>
    root.render(
      createElement(Harness, {
        history: {
          ...baseHistory,
          lastFailedSlice: { turnRange: firstSlice, seq: 1 },
        },
      }),
    ),
  );
  await act(async () => {
    t.mock.timers.tick(400);
  });
  assert.equal(
    collectTurnSlices(sent).length,
    2,
    'slice error must clear in-flight immediately and retry after short backoff',
  );
});

test('useTurnSliceLoader retries explicit off-viewport requestOlderSlice, surfaces error on exhaustion, and refreshes stale outlines', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent: ClientCommand[] = [];
  t.mock.method(bridge, 'send', (cmd: ClientCommand) => {
    sent.push(cmd);
  });

  const outline = makeOutline(10);
  // Tail turns 8..9 are hydrated and visible in the viewport; turns 0..7 are
  // skeletons completely outside the visible range.
  const feedItems: FeedItem[] = [
    ...makeSkeletonFeed(outline.slice(0, 8)),
    {
      type: 'message',
      key: 'u-8',
      event: {
        id: 'u-8',
        appSessionId: 'app-1',
        sourceSessionId: 'app-1',
        role: 'primary',
        ts: 800,
        seq: 900,
        kind: 'text',
        author: 'user',
        text: 'Prompt 8',
      },
    },
    {
      type: 'message',
      key: 'u-9',
      event: {
        id: 'u-9',
        appSessionId: 'app-1',
        sourceSessionId: 'app-1',
        role: 'primary',
        ts: 900,
        seq: 1000,
        kind: 'text',
        author: 'user',
        text: 'Prompt 9',
      },
    },
  ];
  const viewportLayoutRef: RefObject<ConversationViewportLayout | null> = {
    current: {
      rowContentOffset: () => 0,
      visibleItemRange: () => ({ startIndex: 8, endIndex: 9 }),
    },
  };
  const isPinnedRef: RefObject<boolean> = { current: true };
  let history: SessionTurnHistory = {
    outline,
    loadedRanges: [{ start: 8, end: 9 }],
    hydrationVersion: 1,
  };

  let api!: ReturnType<typeof useTurnSliceLoader>;
  function Harness({ turnHistory }: { turnHistory: SessionTurnHistory }) {
    api = useTurnSliceLoader({
      appSessionId: 'app-1',
      enabled: true,
      turnHistory,
      feedItems,
      viewportLayoutRef,
      isPinnedRef,
    });
    return null;
  }

  const root = mountRoot(t);
  await act(async () => root.render(createElement(Harness, { turnHistory: history })));
  assert.equal(collectTurnSlices(sent).length, 0, 'no visible skeletons means no initial slice');

  // Explicit Find -> Load older history requests off-viewport turns 0..7.
  await act(async () => {
    assert.equal(api.requestOlderSlice(), true);
  });
  assert.equal(api.olderSliceStatus, 'loading');
  assert.equal(api.sliceLoadFailed, false);
  const olderSlice = collectTurnSlices(sent)[0];
  assert.deepEqual(olderSlice, { start: 0, end: 7 });

  // Sidecar errors trigger 3 automatic retries even though turns 0..7 are outside viewport.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    history = {
      ...history,
      lastFailedSlice: { turnRange: olderSlice, seq: attempt },
    };
    await act(async () => root.render(createElement(Harness, { turnHistory: history })));
    await act(async () => {
      t.mock.timers.tick(400 * 2 ** (attempt - 1));
    });
    assert.equal(
      collectTurnSlices(sent).length,
      1 + attempt,
      `off-viewport older slice retry #${String(attempt)} must dispatch`,
    );
    assert.equal(api.olderSliceStatus, 'loading');
  }

  // 4th failure exhausts retries and surfaces visible error state.
  history = {
    ...history,
    lastFailedSlice: { turnRange: olderSlice, seq: 4 },
  };
  await act(async () => root.render(createElement(Harness, { turnHistory: history })));
  assert.equal(api.olderSliceStatus, 'failed');
  assert.equal(api.sliceLoadFailed, true);

  // Explicit Retry resets exhaustion and dispatches again.
  await act(async () => {
    api.retryFailedSlices();
  });
  assert.equal(api.olderSliceStatus, 'loading');
  assert.equal(api.sliceLoadFailed, false);
  assert.equal(collectTurnSlices(sent).length, 5);

  // Stale outline rejection triggers a single full history/outline reload.
  history = {
    ...history,
    staleOutlineSeq: 1,
  };
  await act(async () => root.render(createElement(Harness, { turnHistory: history })));
  const outlineRefreshes = sent.filter(
    (cmd) => cmd.type === 'session.loadHistory' && cmd.turnRange === undefined,
  );
  assert.equal(outlineRefreshes.length, 1);

  // A second stale rejection on the same outline reference does not loop refreshes.
  history = {
    ...history,
    staleOutlineSeq: 2,
  };
  await act(async () => root.render(createElement(Harness, { turnHistory: history })));
  assert.equal(
    sent.filter((cmd) => cmd.type === 'session.loadHistory' && cmd.turnRange === undefined).length,
    1,
  );
});
