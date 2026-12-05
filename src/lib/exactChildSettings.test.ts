import assert from 'node:assert/strict';
import test from 'node:test';

import type { ModelInfo } from '@droidex/protocol';
import {
  buildVisibleChildSettingsTarget,
  planChildModelUpdate,
  type ExactChildSettingsTarget,
} from './exactChildSettings.js';
import { visibleSessionTarget } from './childSessions.js';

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

test('a visible child plans settings for its exact identity', () => {
  const parentAppSessionId = 'parent-auto';
  const childSessionId = 'child-auto';
  const child = {
    parentAppSessionId,
    childSessionId,
    role: 'validator' as const,
    status: 'paused' as const,
    modelId: 'old-model',
    reasoningEffort: 'high' as const,
    transcriptAvailable: true,
    streamFidelity: 'state',
  };
  const visible = visibleSessionTarget(
    parentAppSessionId,
    { parentAppSessionId, childSessionId },
    { [parentAppSessionId]: { [childSessionId]: child } },
    {
      [parentAppSessionId]: {
        [childSessionId]: { state: 'ready', requestId: 'request-auto', runtimeGeneration: 3 },
      },
    },
  );
  const target = buildVisibleChildSettingsTarget(visible, 'auto child');
  assert.ok(target);
  assert.equal(target.role, 'validator');
  assert.equal(target.modelId, 'old-model');
  assert.equal(target.reasoningEffort, 'high');
  assert.equal(target.readiness, 'ready');
  assert.deepEqual(planChildModelUpdate(target, 'new-model', 'high', []), {
    parentAppSessionId,
    childSessionId,
    modelId: 'new-model',
  });
});
