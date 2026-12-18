import assert from 'node:assert/strict';
import test from 'node:test';
import { AcpHarnessProvider } from './AcpHarnessProvider.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpFixture, acpRequests } from './acpTestFixture.js';

function openInput(cwd: string) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers: [],
    interactions: {
      isActive: () => true,
      cancelPending: () => undefined,
      requestApproval: () => Promise.resolve('cancel' as const),
      requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    },
  };
}

test('resume ignores stored model settings the harness no longer offers', async (t) => {
  const cwd = await acpFixture(t);
  const provider = new AcpHarnessProvider(ACP_HARNESSES.opencode);
  const stale = await provider.resume('session-stale', {
    ...openInput(cwd),
    modelId: 'removed/model',
    reasoningEffort: 'high',
  });
  t.after(() => stale.close());

  assert.equal(
    stale.configOptions.find((option) => option.id === 'model')?.currentValue,
    'opencode/big-pickle',
  );
  assert.deepEqual(stale.discardedResumeSettings, {
    modelId: 'removed/model',
    reasoningEffort: 'high',
  });
  let entries = await acpRequests(cwd);
  assert.equal(
    entries.some((request) => request.params?.configId === 'model'),
    false,
  );
  assert.equal(
    entries.some((request) => request.params?.configId === 'effort'),
    false,
  );
  await stale.close();

  const effortOnly = await provider.resume('session-effort-only', {
    ...openInput(cwd),
    reasoningEffort: 'high',
  });
  t.after(() => effortOnly.close());
  assert.equal(
    effortOnly.configOptions.find((option) => option.id === 'effort'),
    undefined,
  );
  assert.deepEqual(effortOnly.discardedResumeSettings, { reasoningEffort: 'high' });
  entries = await acpRequests(cwd);
  assert.equal(
    entries.some((request) => request.params?.configId === 'effort'),
    false,
  );
  await effortOnly.close();

  const valid = await provider.resume('session-valid', {
    ...openInput(cwd),
    modelId: 'openai/gpt-6.1-sol',
    reasoningEffort: 'high',
  });
  t.after(() => valid.close());
  assert.equal(
    valid.configOptions.find((option) => option.id === 'model')?.currentValue,
    'openai/gpt-6.1-sol',
  );
  assert.equal(valid.configOptions.find((option) => option.id === 'effort')?.currentValue, 'high');
  assert.equal(valid.discardedResumeSettings, undefined);
});

test('resume keeps a stored effort the fallback model still offers', async (t) => {
  const cwd = await acpFixture(t, 'COPILOT_PATH');
  const provider = new AcpHarnessProvider(ACP_HARNESSES.copilot);
  const stale = await provider.resume('session-stale-copilot', {
    ...openInput(cwd),
    modelId: 'removed/model',
    reasoningEffort: 'high',
  });
  t.after(() => stale.close());

  assert.equal(
    stale.configOptions.find((option) => option.id === 'model')?.currentValue,
    'opencode/big-pickle',
  );
  assert.equal(stale.configOptions.find((option) => option.id === 'effort')?.currentValue, 'high');
  assert.deepEqual(stale.discardedResumeSettings, { modelId: 'removed/model' });
  const entries = await acpRequests(cwd);
  assert.equal(
    entries.some((request) => request.params?.configId === 'model'),
    false,
  );
  assert.equal(
    entries.some(
      (request) => request.params?.configId === 'effort' && request.params.value === 'high',
    ),
    true,
  );
});
