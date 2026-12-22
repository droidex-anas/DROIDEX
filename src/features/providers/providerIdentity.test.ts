import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderStatus } from '@droidex/protocol';
import { offersFastMode } from '../../lib/fastMode';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  PROVIDER_SIGN_IN_COMMANDS,
  harnessChoice,
  providerDefaultModel,
  providerModelSelection,
  sessionResumeCommand,
  sessionResumeId,
  supportsSpecMode,
} from './providerIdentity';

test('Devin identity uses its CLI login, native session handle and planning mode', () => {
  assert.equal(PROVIDER_LABELS.devin, 'Devin');
  assert.equal(PROVIDER_MARKS.devin, 'devin');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.devin, 'devin auth login');
  assert.equal(sessionResumeId({ provider: 'devin', providerSessionId: 'acp-id' }), 'acp-id');
  assert.equal(sessionResumeCommand('devin', "'acp-id'"), "devin --resume 'acp-id'");
  assert.equal(supportsSpecMode('devin'), true);
  assert.equal(offersFastMode('devin'), false);
});

test('OpenCode identity uses its CLI login, session handle and planning mode', () => {
  assert.equal(PROVIDER_LABELS.opencode, 'OpenCode');
  assert.equal(PROVIDER_MARKS.opencode, 'opencode');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.opencode, 'opencode auth login');
  assert.equal(
    sessionResumeId({ provider: 'opencode', providerSessionId: 'ses_4f2a1c' }),
    'ses_4f2a1c',
  );
  assert.equal(sessionResumeCommand('opencode', "'ses_4f2a1c'"), "opencode --session 'ses_4f2a1c'");
  assert.equal(supportsSpecMode('opencode'), true);
  assert.equal(offersFastMode('opencode'), false);
});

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

test('an unprobed provider keeps a saved model pin until its catalog is judged', () => {
  const pin = 'openai/gpt-5.4';
  assert.equal(providerModelSelection('opencode', pin, [], []), pin);

  const readyWithoutCatalog: ProviderStatus = {
    provider: 'opencode',
    readiness: 'ready',
    models: [],
  };
  assert.equal(providerModelSelection('opencode', pin, [], [readyWithoutCatalog]), undefined);
  assert.equal(
    providerModelSelection('opencode', pin, [], [{ ...readyWithoutCatalog, readiness: 'missing' }]),
    undefined,
  );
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

test('a settled missing Droid drops a saved pin that unprobed or ready Droid keeps', () => {
  const pin = 'factory/custom-model';
  assert.equal(providerModelSelection('droid', pin, [], []), pin);

  const status: ProviderStatus = { provider: 'droid', readiness: 'ready', models: [] };
  assert.equal(providerModelSelection('droid', pin, [], [status]), pin);
  assert.equal(
    providerModelSelection('droid', pin, [], [{ ...status, readiness: 'missing' }]),
    undefined,
  );
});
