import assert from 'node:assert/strict';
import test from 'node:test';

import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';

import {
  CLAUDE_MODEL_PICKER,
  claudeCatalog,
  claudeDefaultModel,
  claudeLaunchModel,
} from './claudeModels.js';

const row = (value: string, resolvedModel: string, displayName: string, description = '') => ({
  value,
  resolvedModel,
  displayName,
  description,
});
// The rows DROIDEX asks for, as the CLI describes them.
const requested = (value: string, resolvedModel: string, displayName: string): ModelInfo => {
  const option = CLAUDE_MODEL_PICKER.options.find(({ model }) => model === value);
  assert.ok(option, `${value} is not requested`);
  return row(value, resolvedModel, displayName, option.description);
};

// Shaped like the rows the installed CLI publishes: its lineup by alias, with no
// `[1m]` anywhere, then a gateway's models, then the versions DROIDEX asked for.
const models: ModelInfo[] = [
  row('default', 'claude-opus-5-6', 'Default (recommended)', 'Opus 5.6 · For complex work'),
  {
    ...row('opus', 'claude-opus-5-6', 'Opus', 'Opus 5.6 · For complex work'),
    supportedEffortLevels: ['low', 'high', 'xhigh'],
    supportsFastMode: true,
  },
  row('haiku', 'claude-haiku-5-5', 'Haiku', 'Haiku 5.5 · Fastest for quick answers'),
  row('claude-gpt-6-astra[1m]', 'claude-gpt-6-astra[1m]', 'GPT-6-astra (Codex)', 'From gateway'),
  row('claude-grok-4.5[1m]', 'claude-grok-4.5[1m]', 'Grok 4.5', 'From gateway'),
  requested('claude-opus-5-5[1m]', 'claude-opus-5-5', 'Opus 5.5'),
  requested('claude-opus-4-6[1m]', 'claude-opus-4-6[1m]', 'Opus 4.6 (1M context)'),
  requested('claude-haiku-4-5', 'claude-haiku-4-5', 'Haiku 4.5'),
];
const catalog = claudeCatalog(models, 'firstParty');

test('the default model is an exact version and keeps the window it asks for', () => {
  const opus = { modelId: 'claude-opus-5-6', launchModelId: 'claude-opus-5-6' };
  const extendedOpus = {
    modelId: 'claude-opus-5-6',
    launchModelId: 'claude-opus-5-6[1m]',
    contextWindowTokens: 1000000,
  };
  assert.deepEqual(claudeDefaultModel(models, catalog, undefined), opus);
  assert.deepEqual(claudeDefaultModel(models, catalog, 'opus'), opus);
  assert.equal(
    claudeDefaultModel(models, catalog, 'claude-haiku-4-5-20251001')?.modelId,
    'claude-haiku-4-5',
  );
  assert.deepEqual(claudeDefaultModel(models, catalog, 'opus[1m]'), extendedOpus);
  assert.deepEqual(claudeDefaultModel(models, catalog, 'claude-opus-5-6[1m]'), extendedOpus);
  assert.equal(
    claudeDefaultModel(models, catalog, 'my-proxy-model')?.launchModelId,
    'my-proxy-model',
  );
  assert.equal(claudeDefaultModel([], [], undefined), undefined);
});

test('a chat on the default model that pins no window launches what the CLI default would', () => {
  const defaultModel = claudeDefaultModel(models, catalog, 'opus[1m]');
  const launch = (modelId?: string, window?: 200000) =>
    claudeLaunchModel(modelId, window, catalog, defaultModel);
  assert.equal(launch(), 'claude-opus-5-6[1m]');
  assert.equal(launch('claude-opus-5-6'), 'claude-opus-5-6[1m]');
  assert.equal(launch('claude-opus-5-6', 200000), 'claude-opus-5-6');
  assert.equal(launch('claude-haiku-5-5'), 'claude-haiku-5-5');
});
