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
  assert.equal(api.requestOlderSlice(), true, 'second concurrent non-overlapping slot is allowed');
  assert.equal(api.requestOlderSlice(), false, 'capped at MAX_IN_FLIGHT_SLICES while in flight');
  assert.equal(collectTurnSlices(sent).length, 2);

  // Silent drop: after IN_FLIGHT_TIMEOUT_MS, hook retries automatically (bounded to 3 retries).
  const initialCount = collectTurnSlices(sent).length;
  for (let retry = 1; retry <= 3; retry += 1) {
    await act(async () => {
      t.mock.timers.tick(8_000);
    });
    assert.equal(
      collectTurnSlices(sent).length,
      initialCount + retry,
      `automatic timeout retry #${String(retry)} should dispatch without a new scroll`,
    );
  }
  await act(async () => {
    t.mock.timers.tick(8_000);
  });
  assert.equal(
    collectTurnSlices(sent).length,
    initialCount + 3,
    'automatic retries must stop once MAX_SLICE_RETRIES is exhausted',
  );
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
