import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';

import { MessageFeed } from './MessageFeed';
import type { FeedItem } from './chatFeed';
import { useConversationVirtualItemKey } from './useConversationVirtualItemKey';
import {
  updateConversationRowLookup,
  findConversationRowIndex,
  measureConversationRow,
} from './conversationListState';
import type { TranscriptEvent } from '@droidex/protocol';

function messageItem(
  id: string,
  author: 'user' | 'assistant' = 'assistant',
): Extract<FeedItem, { type: 'message' }> {
  const event: TranscriptEvent = {
    id,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: 1,
    kind: 'text',
    author,
    text: id,
  };
  return { type: 'message', key: id, event };
}

function history(count: number): FeedItem[] {
  return Array.from({ length: count }, (_, index) =>
    messageItem(`row-${String(index)}`, index % 2 === 0 ? 'user' : 'assistant'),
  );
}

test('row measurement is owned by resize observer entries, never commit-time layout reads', () => {
  let layoutReads = 0;
  const element = {
    getAttribute: () => '12',
    get offsetHeight() {
      layoutReads += 1;
      return 41;
    },
  } as unknown as Element;
  const instance = {
    indexFromElement: () => 12,
    options: {
      getItemKey: () => 'row-12',
      estimateSize: () => 96,
    },
    itemSizeCache: new Map<string | number | bigint, number>(),
  } as unknown as Virtualizer<HTMLElement, Element>;

  assert.equal(measureConversationRow(element, undefined, instance), 96);
  instance.itemSizeCache.set('row-12', 42);
  assert.equal(measureConversationRow(element, undefined, instance), 42);
  assert.equal(layoutReads, 0);

  const entry = {
    borderBoxSize: [{ blockSize: 57.4 }],
    contentRect: { height: 57.4 },
  } as unknown as ResizeObserverEntry;
  assert.equal(measureConversationRow(element, entry, instance), 57);
  assert.equal(layoutReads, 0);
});

test('lookup rewinds past an uncommitted projection before applying the latest suffix', () => {
  const initial = history(5);
  const lookup = updateConversationRowLookup(null, initial);
  const skipped = [...initial.slice(0, 2), messageItem('replacement'), messageItem('new-turn')];
  const latest = [...skipped, messageItem('live-answer')];
  updateConversationRowLookup(lookup, latest, skipped.length);
  assert.equal(findConversationRowIndex(lookup, 'row-2'), undefined);
  assert.equal(findConversationRowIndex(lookup, 'replacement'), 2);
  assert.equal(findConversationRowIndex(lookup, 'new-turn'), 3);
  assert.equal(findConversationRowIndex(lookup, 'live-answer'), 4);
  assert.deepEqual(lookup, updateConversationRowLookup(null, latest));

  // A skipped prepend can extend just the first group without shifting rows.
  const prepended = [messageItem('older-group'), ...latest.slice(1)];
  const appended = [...prepended, messageItem('after-prepend')];
  updateConversationRowLookup(lookup, appended, prepended.length);
  assert.equal(findConversationRowIndex(lookup, 'row-0'), undefined);
  assert.equal(findConversationRowIndex(lookup, 'older-group'), 0);
  assert.deepEqual(lookup, updateConversationRowLookup(null, appended));
});

test('same-length feed key reorders invalidate virtual measurements without rebuilding streamed rows', async (t) => {
  const document = {
    nodeType: 9,
    activeElement: null,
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

  let keyFn!: (index: number) => string | number | bigint;
  let virtualizer!: Virtualizer<HTMLElement, Element>;
  function Harness({ items }: { items: readonly FeedItem[] }) {
    const getVirtualItemKey = useConversationVirtualItemKey(items);
    keyFn = getVirtualItemKey;
    virtualizer = useVirtualizer({
      count: items.length,
      getScrollElement: () => null,
      estimateSize: () => 96,
      overscan: 0,
      gap: 16,
      getItemKey: getVirtualItemKey,
      initialRect: { width: 720, height: 900 },
      directDomUpdates: true,
      useFlushSync: false,
    });
    return null;
  }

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
  const render = async (items: readonly FeedItem[]) => {
    await act(async () => root.render(createElement(Harness, { items })));
  };
  const virtualRows = () =>
    virtualizer.getVirtualItems().map((row) => ({ key: row.key, start: row.start, end: row.end }));

  const user = messageItem('u1', 'user');
  const spawn = messageItem('spawn');
  const thinking = messageItem('thinking');
  const reply = messageItem('reply');
  await render([user, spawn, thinking, reply]);
  // Real rows are virtualized before they are measured; initialize the same cache.
  virtualRows();
  await act(async () => {
    for (const [index, size] of [30, 86, 40, 130].entries()) virtualizer.resizeItem(index, size);
  });
  const initialKeyFn = keyFn;
  assert.deepEqual(virtualRows(), [
    { key: 'u1', start: 0, end: 30 },
    { key: 'spawn', start: 46, end: 132 },
    { key: 'thinking', start: 148, end: 188 },
    { key: 'reply', start: 204, end: 334 },
  ]);

  const streamedReply = { ...reply, event: { ...reply.event, text: 'reply continued' } };
  await render([user, spawn, thinking, streamedReply]);
  assert.equal(keyFn, initialKeyFn, 'content-only streaming must not rebuild measurements');

  const worked = messageItem('worked');
  await render([user, worked, spawn, reply]);
  assert.notEqual(keyFn, initialKeyFn, 'a same-length key reorder must invalidate measurements');
  assert.deepEqual(virtualRows(), [
    { key: 'u1', start: 0, end: 30 },
    { key: 'worked', start: 46, end: 142 },
    { key: 'spawn', start: 158, end: 244 },
    { key: 'reply', start: 260, end: 390 },
  ]);
});

test('MessageFeed mounts a bounded window for a long synthetic history', () => {
  const events: TranscriptEvent[] = Array.from({ length: 400 }, (_, index) => ({
    id: `e${String(index)}`,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: index + 1,
    kind: 'text',
    author: index % 2 === 0 ? 'user' : 'assistant',
    text: `row ${String(index)}`,
  }));
  const html = renderToStaticMarkup(createElement(MessageFeed, { events, pending: false }));
  const mounted = html.match(/data-feed-row-id=/g)?.length ?? 0;
  assert.ok(mounted > 0);
  assert.ok(mounted < 80, `expected a virtual window, mounted ${String(mounted)}`);
  assert.match(html, /row 399/);
  assert.doesNotMatch(html, /row 0</);
});
