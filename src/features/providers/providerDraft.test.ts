import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderKind, ProviderReadiness, ProviderStatus } from '@droidex/protocol';
import { effectiveProvider } from './providerDraft';

function status(readiness: ProviderReadiness, provider: ProviderKind = 'opencode'): ProviderStatus {
  return { provider, readiness, models: [] };
}

test('an unprobed draft provider stays selected until its readiness settles', () => {
  assert.equal(effectiveProvider('opencode', []), 'opencode');
  assert.equal(effectiveProvider('opencode', [status('ready')]), 'opencode');

  for (const readiness of ['missing', 'unauthenticated', 'unsupported', 'error'] as const) {
    assert.equal(effectiveProvider('opencode', [status(readiness)]), 'droid');
  }
});

test('an unavailable draft falls back to the first runnable harness', () => {
  assert.equal(
    effectiveProvider('opencode', [
      status('missing', 'droid'),
      status('unauthenticated', 'opencode'),
      status('ready', 'grok'),
    ]),
    'grok',
  );
});

test('a ready but unchosen draft falls back to a chosen runnable harness', () => {
  assert.equal(
    effectiveProvider('opencode', [status('ready', 'opencode'), status('ready', 'grok')], ['grok']),
    'grok',
  );
});

test('an excluded Droid is not the fallback when a chosen harness still needs setup', () => {
  assert.equal(
    effectiveProvider(
      'opencode',
      [status('ready', 'opencode'), status('ready', 'droid'), status('unauthenticated', 'grok')],
      ['grok'],
    ),
    'grok',
  );
  assert.equal(effectiveProvider('opencode', [], ['grok']), 'grok');
});
