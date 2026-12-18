import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import { AcpHarnessProvider } from './AcpHarnessProvider.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpFixture as fixture, acpRequests as requests } from './acpTestFixture.js';

function interactions(): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
  };
}

function openInput(cwd: string) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers: [],
    interactions: interactions(),
  };
}

test('resume keeps selector notifications when the response omits config state', async (t) => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'resume-notify-config'), '');
  const session = await new AcpHarnessProvider(ACP_HARNESSES.opencode).resume('session-1', {
    ...openInput(cwd),
    modelId: 'opencode/big-pickle',
  });
  t.after(() => session.close());

  assert.equal(
    session.configOptions.find((option) => option.id === 'model')?.currentValue,
    'opencode/big-pickle',
  );
});

test('a modern replacement retires its legacy write method', async (t) => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'mixed-legacy-acp'), '');
  await writeFile(join(cwd, 'replace-legacy-model'), '');
  const session = await new AcpHarnessProvider(ACP_HARNESSES.opencode).create(openInput(cwd));
  t.after(() => session.close());

  await session.setModel({ modelId: 'opencode/big-pickle' });
  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });

  const entries = await requests(cwd);
  assert.equal(entries.filter((request) => request.method === 'session/set_model').length, 1);
  assert.deepEqual(
    entries
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [['model', 'openai/gpt-6.1-sol']],
  );
});
