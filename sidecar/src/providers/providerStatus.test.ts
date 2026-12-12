import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelInfo } from '@droidex/protocol';
import { providerStatuses } from './providerStatus.js';

const model: ModelInfo = { id: 'auto', displayName: 'Auto', isCustom: false };

test('an installed but signed-out Droid is not runnable', () => {
  const [status] = providerStatuses('/test/droid', false, [model], 'auto', () => undefined);
  assert.deepEqual(status, {
    provider: 'droid',
    readiness: 'unauthenticated',
    message: 'Run droid login to sign in.',
    models: [],
  });
});

test('an installed signed-in Droid keeps its catalog runnable', () => {
  const [status] = providerStatuses('/test/droid', true, [model], 'auto', () => undefined);
  assert.equal(status?.readiness, 'ready');
  assert.equal(status?.defaultModelId, 'auto');
  assert.deepEqual(status?.models, [model]);
});
