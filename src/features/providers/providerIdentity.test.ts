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
  assert.deepEqual(harnessChoice('devin', 'droid', [ready]), {
    selected: false,
    disabled: false,
    title: 'Run this chat on Devin',
  });
  assert.equal(harnessChoice('devin', 'droid', []).disabled, true);
  const signedOut: ProviderStatus = {
    ...ready,
    readiness: 'unauthenticated',
    message: 'Run devin auth login to sign in.',
  };
  assert.equal(harnessChoice('devin', 'droid', [signedOut]).title, signedOut.message);
  assert.equal(harnessChoice('devin', 'droid', [signedOut]).disabled, true);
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

test('ACP harness identity uses each official CLI command surface', () => {
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.grok, 'grok login');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.gemini, 'gemini');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.cursor, 'cursor-agent login');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.pi, 'pi');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.amp, 'amp login');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.antigravity, 'agy login');
  assert.equal(PROVIDER_SIGN_IN_COMMANDS.copilot, 'copilot login');
  assert.equal(sessionResumeCommand('grok', "'ses'"), "grok --resume 'ses'");
  assert.equal(sessionResumeCommand('gemini', "'ses'"), "gemini --resume 'ses'");
  assert.equal(sessionResumeCommand('cursor', "'ses'"), "cursor-agent --resume 'ses'");
  assert.equal(sessionResumeCommand('pi', "'ses'"), "pi --session 'ses'");
  assert.equal(sessionResumeCommand('antigravity', "'ses'"), "agy --conversation 'ses'");
  assert.equal(sessionResumeCommand('copilot', "'ses'"), "copilot --resume='ses'");
  assert.equal(sessionResumeId({ provider: 'amp', providerSessionId: 'S-1' }), undefined);
  assert.equal(sessionResumeCommand('amp', "'S-1'"), undefined);
});
