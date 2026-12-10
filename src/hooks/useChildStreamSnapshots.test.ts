import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChildSessionSummary, TranscriptEvent } from '@droidex/protocol';
import { useChildStreamSnapshots } from './useChildStreamSnapshots';

function nullRenderRoot(t: TestContext) {
  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const window = { document, HTMLIFrameElement: class {} };
  const restoreGlobals: Array<() => void> = [];
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restoreGlobals.push(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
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
  return root;
}

test('spawn-linked mission children reuse their cached stream projection', async (t) => {
  const root = nullRenderRoot(t);
  const missionChild: ChildSessionSummary = {
    parentAppSessionId: 'parent',
    childSessionId: 'mission-child',
    role: 'worker',
    modelId: 'droid-core',
    status: 'completed',
    transcriptAvailable: false,
    spawnLink: { kind: 'spawn', id: 'spawn-mission-child' },
    startedAt: 1_000,
    streamFidelity: 'state',
  };
  let polledActivityReads = 0;
  const observedChild = new Proxy(missionChild, {
    get(target, property, receiver) {
      if (property === 'activity') polledActivityReads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const children = [observedChild];
  const firstTranscript: readonly TranscriptEvent[] = [];
  const secondTranscript: readonly TranscriptEvent[] = [];

  function Probe({ transcript }: { transcript: readonly TranscriptEvent[] }) {
    useChildStreamSnapshots(children, transcript, undefined);
    return null;
  }

  await act(async () => root.render(createElement(Probe, { transcript: firstTranscript })));
  await act(async () => root.render(createElement(Probe, { transcript: secondTranscript })));

  assert.equal(polledActivityReads, 1, 'the second projection should be a cache hit');
});
