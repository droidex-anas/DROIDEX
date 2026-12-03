import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useCanvasDocumentExpansion } from './useCanvasDocumentExpansion';

test('a design document opening in the same chat expands its pane once committed', async (t) => {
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
  const expanded: string[] = [];
  const expand = (appSessionId: string) => {
    expanded.push(appSessionId);
  };
  function Harness({
    designSystemId,
    productMode,
  }: {
    designSystemId: string | null;
    productMode: string;
  }) {
    useCanvasDocumentExpansion({ appSessionId: 'chat', designSystemId }, productMode, expand);
    return null;
  }
  const root = createRoot(container as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const restore of restoreGlobals) restore();
  });

  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(Harness, { designSystemId: null, productMode: 'chat' }),
      ),
    ),
  );
  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(Harness, { designSystemId: 'doc-1', productMode: 'chat' }),
      ),
    ),
  );

  assert.deepEqual(expanded, ['chat']);

  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(Harness, { designSystemId: 'doc-2', productMode: 'design' }),
      ),
    ),
  );
  assert.deepEqual(expanded, ['chat']);
});
