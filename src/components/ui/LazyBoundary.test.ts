import { createProbeContainer } from '../../lib/domShim';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { LazyBoundary } from './LazyBoundary';

function Suspending(): never {
  throw new Promise(() => undefined);
}

test('a lazy boundary shows its loading copy while the child is suspended', () => {
  const container = createProbeContainer();
  const root = createRoot(container as never, { onCaughtError: () => undefined });

  flushSync(() => {
    root.render(
      createElement(LazyBoundary, {
        loading: createElement('div', null, 'loading surface'),
        error: createElement('div', null, 'surface failed'),
        children: createElement(Suspending),
      }),
    );
  });

  assert.equal(container.textContent, 'loading surface');
  flushSync(() => root.unmount());
});

test('a lazy boundary shows its error copy and reports a chunk failure', () => {
  const failure = new Error('chunk unavailable');
  const errors: Error[] = [];
  function Throwing(): never {
    throw failure;
  }
  const container = createProbeContainer();
  const root = createRoot(container as never, { onCaughtError: () => undefined });

  flushSync(() => {
    root.render(
      createElement(LazyBoundary, {
        loading: createElement('div', null, 'loading surface'),
        error: createElement('div', null, 'surface failed'),
        children: createElement(Throwing),
        onError: (error) => errors.push(error),
      }),
    );
  });

  assert.equal(container.textContent, 'surface failed');
  assert.deepEqual(errors, [failure]);
  flushSync(() => root.unmount());
});
