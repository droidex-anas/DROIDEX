import assert from 'node:assert/strict';
import test from 'node:test';

import { createSessionSettingsForAgent, SessionModelSettings } from './SessionModelSettings.js';
import { createHarness, summary } from './testing/sessionLifecycleHarness.js';

test('agent settings map to the provider fields used by each role', () => {
  assert.deepEqual(
    createSessionSettingsForAgent('worker', { modelId: 'worker-model', reasoningEffort: 'high' }),
    { missionSettings: { workerModel: 'worker-model', workerReasoningEffort: 'high' } },
  );
  assert.deepEqual(createSessionSettingsForAgent('primary', { modelId: 'model-b' }), {
    modelId: 'model-b',
    specModeModelId: 'model-b',
  });
  assert.deepEqual(
    createSessionSettingsForAgent('primary', { modelId: 'model-b', reasoningEffort: 'high' }),
    {
      modelId: 'model-b',
      specModeModelId: 'model-b',
      reasoningEffort: 'high',
      specModeReasoningEffort: 'high',
    },
  );
  assert.deepEqual(
    createSessionSettingsForAgent('validator', {
      modelId: 'validator-model',
      reasoningEffort: 'low',
    }),
    {
      missionSettings: {
        validationWorkerModel: 'validator-model',
        validationWorkerReasoningEffort: 'low',
      },
    },
  );
  assert.deepEqual(createSessionSettingsForAgent('primary', {}), {});
  assert.deepEqual(createSessionSettingsForAgent('worker', {}), {});
});

test('discarding pending settings removes only the rejected values', async () => {
  const h = createHarness();
  const settings = new SessionModelSettings({
    registry: h.registry,
    runtime: h.runtime,
    getFactoryDefaults: async () => ({}),
    providerDefaultModelId: () => undefined,
    knownModel: () => undefined,
    maxContextTokensForModel: () => undefined,
    isShutdownStarted: () => false,
    refreshPrimary: async () => undefined,
    onPrimaryModelChanged: async () => undefined,
    onSettled: () => undefined,
    emitError: (error) => assert.fail(error.message),
  });
  await settings.update('closed-chat', 'primary', {
    modelId: 'removed/model',
    reasoningEffort: 'high',
  });
  const base = summary('closed-chat', 'provider-closed', {
    provider: 'opencode',
    modelId: undefined,
    reasoningEffort: undefined,
  });

  settings.discardPending('closed-chat', { modelId: 'removed/model' });
  assert.equal(settings.project({ ...base }).modelId, undefined);
  assert.equal(settings.project({ ...base }).reasoningEffort, 'high');

  settings.discardPending('closed-chat', { reasoningEffort: 'high' });
  assert.equal(settings.project({ ...base }).reasoningEffort, undefined);
  assert.equal(settings.hasPending('closed-chat'), false);
});
