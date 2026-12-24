import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';
import HarnessSegments from './HarnessSegments';

function renderSegments(provider: ProviderKind, statuses: ProviderStatus[]): string {
  return renderToStaticMarkup(
    createElement(HarnessSegments, {
      provider,
      statuses,
      onSelect: () => undefined,
    }),
  );
}

const ready = (provider: ProviderKind): ProviderStatus => ({
  provider,
  readiness: 'ready',
  models: [],
});

test('a chosen harness that became unavailable stays chosen and keyboard-reachable', () => {
  const html = renderSegments('opencode', [
    { provider: 'droid', readiness: 'missing' },
    ready('claude'),
    { provider: 'opencode', readiness: 'unauthenticated' },
  ]);

  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="true"[^>]*aria-disabled="true"[^>]*tabindex="0"/);
});
