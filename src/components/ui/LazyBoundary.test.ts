import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';

import { LazyBoundary } from './LazyBoundary';

test('a lazy boundary reports chunk failures to its recovery owner', () => {
  const errors: Error[] = [];
  const boundary = new LazyBoundary({
    fallback: createElement('div'),
    children: createElement('div'),
    onError: (error) => errors.push(error),
  });
  const failure = new Error('chunk unavailable');

  assert.deepEqual(LazyBoundary.getDerivedStateFromError(), { failed: true });
  boundary.componentDidCatch(failure);

  assert.deepEqual(errors, [failure]);
});
