import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderStatus } from '@droidex/protocol';
import { stepModel } from '../../components/ModelCatalogList';
import { harnessChoice, providerDefaultModel, providerModelSelection } from './providerIdentity';

test("a provider default can come from the catalog's default row", () => {
  const catalog = [
    { id: 'opencode/big-pickle', displayName: 'Big Pickle', isCustom: false, isDefault: true },
    { id: 'openai/gpt-5.4', displayName: 'GPT 5.4', isCustom: false },
  ];
  const ready: ProviderStatus = { provider: 'opencode', readiness: 'ready', models: catalog };
  assert.equal(providerDefaultModel('opencode', catalog, [ready])?.id, 'opencode/big-pickle');
  assert.equal(
    providerDefaultModel('opencode', catalog, [{ ...ready, readiness: 'unauthenticated' }]),
    undefined,
  );
});

test('Devin is selectable only when its provider probe is ready', () => {
  const ready: ProviderStatus = { provider: 'devin', readiness: 'ready', models: [] };
  assert.deepEqual(harnessChoice('devin', [ready]), { disabled: false, label: 'Devin' });
  assert.equal(harnessChoice('devin', []).disabled, true);
  const signedOut: ProviderStatus = {
    ...ready,
    readiness: 'unauthenticated',
    message: 'Run devin auth login to sign in.',
  };
  assert.deepEqual(harnessChoice('devin', [signedOut]), {
    disabled: true,
    label: `Devin\n${signedOut.message ?? ''}`,
  });
});

test('a Claude model saved before exact versions selects the version it runs', () => {
  const models = [
    { id: 'claude-opus-4-6', displayName: 'Opus 4.6', isCustom: false },
    { id: 'claude-opus-5-6', displayName: 'Opus 5.6', alias: 'opus', isCustom: false },
  ];
  const statuses: ProviderStatus[] = [{ provider: 'claude', readiness: 'ready', models }];
  const selected = (saved: string) => providerModelSelection('claude', saved, models, statuses);
  assert.equal(selected('opus'), 'claude-opus-5-6');
  assert.equal(selected('opus[1m]'), 'claude-opus-5-6');
  assert.equal(selected('claude-opus-4-6[1m]'), 'claude-opus-4-6');
  assert.equal(selected('claude-opus-4-6-20260205[1m]'), 'claude-opus-4-6');
  assert.equal(selected('sonnet'), undefined);
});

test('a model the account cannot run is neither a saved pick nor an arrow step', () => {
  const models = ['a', 'locked', 'b'].map((id) => ({
    id,
    displayName: id,
    isCustom: false,
    ...(id === 'locked' && { unavailableReason: 'Paid plan' }),
  }));
  const statuses: ProviderStatus[] = [{ provider: 'copilot', readiness: 'ready', models }];
  assert.equal(providerModelSelection('copilot', 'locked', models, statuses), undefined);
  assert.equal(stepModel(models, 'a', true), 'b');
  assert.equal(stepModel(models, 'b', false), 'a');
  assert.equal(stepModel(models, 'b', true), undefined);
  assert.equal(stepModel(models.slice(1), 'elsewhere', true), 'b');
});

test('an empty catalog drops a saved pin once its provider has answered, except for ready Droid', () => {
  const pin = 'factory/custom-model';
  assert.equal(providerModelSelection('droid', pin, [], []), pin);

  const status: ProviderStatus = { provider: 'droid', readiness: 'ready', models: [] };
  assert.equal(providerModelSelection('droid', pin, [], [status]), pin);
  assert.equal(
    providerModelSelection('droid', pin, [], [{ ...status, readiness: 'missing' }]),
    undefined,
  );

  assert.equal(providerModelSelection('opencode', pin, [], []), pin);
  // Other providers publish their models together with their readiness.
  assert.equal(
    providerModelSelection('opencode', pin, [], [{ ...status, provider: 'opencode' }]),
    undefined,
  );
});
