import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';
import { noteOnboardingState } from '../../lib/onboarding';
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

test('renders every enabled harness in one radiogroup, naming only the chosen one and dimming the unavailable', () => {
  const html = renderSegments('opencode', [
    ready('droid'),
    { provider: 'claude', readiness: 'unauthenticated' },
    ready('codex'),
    { provider: 'devin', readiness: 'missing' },
    ready('opencode'),
    ready('grok'),
    ready('copilot'),
  ]);

  assert.equal((html.match(/role="radiogroup"/g) ?? []).length, 1);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 7);
  assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-disabled="true"/g) ?? []).length, 2);
  assert.equal((html.match(/data-word/g) ?? []).length, 1);
  assert.match(html, /aria-label="Claude Code\nSign in required"/);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="true"[^>]*tabindex="0"[\s\S]*?>OpenCode</);
});

test('renders only the harnesses chosen in setup', () => {
  noteOnboardingState({ completed: true, version: 1, enabledAgents: ['grok', 'copilot'] });
  try {
    const html = renderSegments('grok', [ready('grok'), ready('copilot')]);
    assert.equal((html.match(/role="radio"/g) ?? []).length, 2);
    assert.equal((html.match(/OpenCode/g) ?? []).length, 0);
    assert.match(html, />Grok</);
    assert.match(html, /aria-label="Copilot CLI"/);
  } finally {
    noteOnboardingState({ completed: true, version: 1 });
  }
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
