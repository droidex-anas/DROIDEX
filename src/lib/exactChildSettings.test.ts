import assert from 'node:assert/strict';
import test from 'node:test';

import type { ModelInfo } from '@droidex/protocol';
import { planChildModelUpdate, type ExactChildSettingsTarget } from './exactChildSettings.js';

test('child model planning is readiness-gated and emits only the exact command identity', () => {
  const target: ExactChildSettingsTarget = {
    parentAppSessionId: 'parent-a',
    childSessionId: 'validator-logical',
    role: 'validator',
    label: 'Sub-agent 2',
    modelId: 'old-model',
    reasoningEffort: 'high',
    readiness: 'ready',
  };
  const models: ModelInfo[] = [
    {
      id: 'new-model',
      displayName: 'New model',
      isCustom: false,
      supportedReasoningEfforts: ['low'],
      defaultReasoningEffort: 'low',
    },
  ];

  assert.equal(
    planChildModelUpdate({ ...target, readiness: 'opening' }, 'new-model', 'high', models),
    undefined,
  );
  assert.equal(
    planChildModelUpdate({ ...target, readiness: 'failed' }, 'new-model', 'high', models),
    undefined,
  );
  assert.deepEqual(planChildModelUpdate(target, 'new-model', 'high', models), {
    parentAppSessionId: 'parent-a',
    childSessionId: 'validator-logical',
    modelId: 'new-model',
    reasoningEffort: 'low',
  });
  assert.deepEqual(planChildModelUpdate(target, undefined, 'high', models), {
    parentAppSessionId: 'parent-a',
    childSessionId: 'validator-logical',
    modelId: null,
  });
});
