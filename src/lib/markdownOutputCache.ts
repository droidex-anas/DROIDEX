import type { ReactElement } from 'react';

// A bounded LRU of rendered markdown output trees, shared across rows, mounts
// and sessions. The virtualizer mounts about a viewport plus overscan per pass,
// so scrolling the same rows re-parses them every time unless the trees survive
// unmounting. The byte weight is a heuristic for the retained element graph,
// not merely the source length; the entry cap keeps many tiny rows bounded too.
export const MARKDOWN_OUTPUT_CACHE_BYTE_BUDGET = 2 * 1024 * 1024;
const MARKDOWN_OUTPUT_CACHE_ENTRY_LIMIT = 128;
const ENTRY_OVERHEAD_BYTES = 4096;
const OUTPUT_GRAPH_FACTOR = 8;

// Every input that changes the output tree. Fence building state and file
// handlers are deliberately absent: they reach components through context at
// render time, never through the shared tree.
export interface MarkdownOutputVariant {
  specMode: boolean;
  breaks: boolean;
  allowImages: boolean;
}

interface CacheEntry {
  weightBytes: number;
  element: ReactElement;
  order: number;
}

// Variant first, then the source itself: joining both into one string copied
// every markdown body for every lookup, and retained a second copy of it.
const entriesByVariant = new Map<string, Map<string, CacheEntry>>();
let totalBytes = 0;
let entryCount = 0;
let nextOrder = 0;

function variantKey(variant: MarkdownOutputVariant): string {
  return `${variant.specMode ? 's' : 'c'}${variant.breaks ? 'b' : '-'}${variant.allowImages ? 'i' : '-'}`;
}

function evictOldest(): void {
  let oldestVariant = '';
  let oldestSource = '';
  let oldestOrder = Number.POSITIVE_INFINITY;
  for (const [variant, entries] of entriesByVariant) {
    for (const [source, entry] of entries) {
      if (entry.order >= oldestOrder) continue;
      oldestVariant = variant;
      oldestSource = source;
      oldestOrder = entry.order;
    }
  }
  const entries = entriesByVariant.get(oldestVariant);
  const entry = entries?.get(oldestSource);
  if (!entries || !entry) return;
  totalBytes -= entry.weightBytes;
  entryCount -= 1;
  entries.delete(oldestSource);
  if (entries.size === 0) entriesByVariant.delete(oldestVariant);
}

/**
 * The output tree for a settled markdown source, parsed once per unique
 * (source, variant) and shared by every later mount. `render` runs only on a
 * miss, so counting its invocations observes the cache. React element trees
 * are immutable, so sharing one across any number of mounts is safe; nested
 * components still mount fresh with their own state.
 */
export function cachedMarkdownOutputTree(
  source: string,
  variant: MarkdownOutputVariant,
  render: () => ReactElement,
): ReactElement {
  const key = variantKey(variant);
  const entries = entriesByVariant.get(key);
  const hit = entries?.get(source);
  if (hit) {
    hit.order = ++nextOrder;
    return hit.element;
  }
  const element = render();
  const weightBytes = ENTRY_OVERHEAD_BYTES + Math.max(source.length, 1) * OUTPUT_GRAPH_FACTOR;
  // A tree too large for the budget would flush every useful small entry and
  // then violate the budget alone. Large previews still render; they just miss.
  if (weightBytes > MARKDOWN_OUTPUT_CACHE_BYTE_BUDGET) return element;
  let variantEntries = entries;
  if (!variantEntries) {
    variantEntries = new Map();
    entriesByVariant.set(key, variantEntries);
  }
  variantEntries.set(source, { weightBytes, element, order: ++nextOrder });
  totalBytes += weightBytes;
  entryCount += 1;
  while (
    totalBytes > MARKDOWN_OUTPUT_CACHE_BYTE_BUDGET ||
    entryCount > MARKDOWN_OUTPUT_CACHE_ENTRY_LIMIT
  ) {
    evictOldest();
    if (entryCount === 0) break;
  }
  return element;
}

export function resetMarkdownOutputCacheForTest(): void {
  entriesByVariant.clear();
  totalBytes = 0;
  entryCount = 0;
  nextOrder = 0;
}
