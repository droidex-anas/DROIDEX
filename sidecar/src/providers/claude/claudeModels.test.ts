import assert from 'node:assert/strict';
import test from 'node:test';

import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';

import { claudeContextModel } from './claudeContextWindow.js';
import { ClaudeProvider } from './ClaudeProvider.js';
import {
  CLAUDE_MODEL_PICKER,
  claudeCatalog,
  claudeDefaultModel,
  claudeLaunchModel,
  claudeModelRows,
  cliRunsUltracode,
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

test('the catalog lists exact Anthropic versions, the current lineup first', () => {
  const rows = claudeModelRows(catalog, undefined, true);
  assert.deepEqual(
    rows.map(({ id, displayName, maxContextTokens }) => [id, displayName, maxContextTokens]),
    [
      ['claude-opus-5-6', 'Opus 5.6', 1000000],
      ['claude-haiku-5-5', 'Haiku 5.5', 1000000],
      ['claude-opus-5-5', 'Opus 5.5', 1000000],
      ['claude-opus-4-6', 'Opus 4.6', 1000000],
      ['claude-haiku-4-5', 'Haiku 4.5', 200000],
    ],
  );
  assert.deepEqual(rows[0], {
    id: 'claude-opus-5-6',
    displayName: 'Opus 5.6',
    alias: 'opus',
    provider: 'anthropic',
    isCustom: false,
    maxContextTokens: 1000000,
    supportsFastMode: true,
    supportedReasoningEfforts: ['low', 'high', 'xhigh'],
    supportsUltracode: true,
    defaultReasoningEffort: 'high',
  });
});

test('a cloud keeps its own ids and none of the first-party ones', () => {
  const cloud = claudeCatalog(
    [
      row('us.anthropic.claude-opus-4-1-v1:0', 'us.anthropic.claude-opus-4-1-v1:0', 'Opus 4.1'),
      row(
        'us.anthropic.claude-opus-5-6',
        'us.anthropic.claude-opus-5-6',
        'Opus',
        'Opus 5.6 · For complex work',
      ),
      requested('claude-opus-5-5[1m]', 'claude-opus-5-5', 'Opus 5.5'),
    ],
    'bedrock',
  );
  assert.deepEqual(
    claudeModelRows(cloud, undefined, true).map(({ id, displayName, alias }) => [
      id,
      displayName,
      alias,
    ]),
    [
      ['us.anthropic.claude-opus-4-1-v1:0', 'Opus 4.1', undefined],
      ['us.anthropic.claude-opus-5-6', 'Opus 5.6', 'opus'],
    ],
  );
});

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

test('the window a row offers is the window the launch accepts', () => {
  for (const { id, maxContextTokens } of claudeModelRows(catalog, undefined, true)) {
    assert.equal(claudeContextModel(id, 200000, catalog), id);
    if (maxContextTokens === 1000000)
      assert.equal(claudeContextModel(id, 1000000, catalog), `${id}[1m]`);
    else assert.throws(() => claudeContextModel(id, 1000000, catalog), /no 1M context window/);
  }
});

test('a chat pinned to 1M is accepted before the CLI has answered', () => {
  const provider = new ClaudeProvider();
  const pin = (modelId: string) => () => {
    provider.validateModelSettings({ modelId, contextWindowTokens: 1000000 });
  };
  assert.doesNotThrow(pin('claude-opus-4-6'));
  assert.throws(pin('claude-haiku-4-5'), /no 1M context window/);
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

test('Ultracode is offered only by a CLI that says it runs it', () => {
  const runs = (model: string, ultracodeAvailable?: boolean) =>
    cliRunsUltracode({ model, ultracodeAvailable }, catalog);
  assert.equal(runs('claude-opus-5-6', true), true);
  // Too old to run it below xhigh.
  assert.equal(runs('claude-opus-5-6'), false);
  // Workflows turned off, as against a default model that cannot run it.
  assert.equal(runs('claude-opus-5-6', false), false);
  assert.equal(runs('claude-haiku-4-5', false), true);
});
