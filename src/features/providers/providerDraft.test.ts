import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderReadiness, ProviderStatus } from '@droidex/protocol';
import { effectiveProvider } from './providerDraft';

function status(readiness: ProviderReadiness): ProviderStatus {
  return { provider: 'opencode', readiness, models: [] };
}

test('an unprobed draft provider stays selected until its readiness settles', () => {
  assert.equal(effectiveProvider('opencode', []), 'opencode');
  assert.equal(effectiveProvider('opencode', [status('ready')]), 'opencode');

  for (const readiness of ['missing', 'unauthenticated', 'unsupported', 'error'] as const) {
    assert.equal(effectiveProvider('opencode', [status(readiness)]), 'droid');
  }
});
