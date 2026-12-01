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

test('renders all five harnesses in a balanced two-row radiogroup with disabled states', () => {
  const html = renderSegments('opencode', [
    ready('droid'),
    { provider: 'claude', readiness: 'unauthenticated' },
    ready('codex'),
    { provider: 'devin', readiness: 'missing' },
    ready('opencode'),
  ]);

  assert.match(html, /role="radiogroup"/);
  assert.match(html, /grid-cols-6/);
  assert.equal((html.match(/col-span-2/g) ?? []).length, 3);
  assert.equal((html.match(/col-span-3/g) ?? []).length, 2);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 5);
  assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="true"[^>]*tabindex="0"[\s\S]*?>OpenCode</);
});

test('keeps the radiogroup keyboard-reachable when the selected harness is unavailable', () => {
  const html = renderSegments('opencode', [
    { provider: 'droid', readiness: 'missing' },
    ready('claude'),
    { provider: 'opencode', readiness: 'unauthenticated' },
  ]);

  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="false"[^>]*tabindex="0"[\s\S]*?>Claude</);
});
