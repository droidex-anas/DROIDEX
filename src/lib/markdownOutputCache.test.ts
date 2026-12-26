import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';

import {
  cachedMarkdownOutputTree,
  resetMarkdownOutputCacheForTest,
  type MarkdownOutputVariant,
} from './markdownOutputCache';

const CHAT: MarkdownOutputVariant = { specMode: false, breaks: false, allowImages: true };

// Counts how often the parse behind a source actually runs: a hit never
// re-renders, an eviction forces one more render on the next lookup.
function renderCounts() {
  const counts = new Map<string, number>();
  return {
    counts,
    lookup(source: string, variant: MarkdownOutputVariant = CHAT) {
      return cachedMarkdownOutputTree(source, variant, () => {
        counts.set(source, (counts.get(source) ?? 0) + 1);
        return createElement('p', null, source);
      });
    },
  };
}

test('a source and variant parse once and share one tree across later mounts', () => {
  resetMarkdownOutputCacheForTest();
  const { counts, lookup } = renderCounts();

  const first = lookup('the settled answer');
  const second = lookup('the settled answer');

  assert.equal(counts.get('the settled answer'), 1);
  assert.equal(second, first);
});

test('every output-changing input keys its own tree', () => {
  resetMarkdownOutputCacheForTest();
  const { lookup } = renderCounts();
  const base = lookup('same source');

  for (const variant of [
    { ...CHAT, specMode: true },
    { ...CHAT, breaks: true },
    { ...CHAT, allowImages: false },
  ]) {
    assert.notEqual(lookup('same source', variant), base);
  }
  assert.notEqual(lookup('other source'), base);
});
