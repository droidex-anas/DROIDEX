import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import { AcpProvider } from './AcpProvider.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpFixture as fixture } from './acpTestFixture.js';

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
  const session = await new AcpProvider(ACP_HARNESSES.opencode).resume('session-1', {
    ...openInput(cwd),
    modelId: 'opencode/big-pickle',
  });
  t.after(() => session.close());

  assert.equal(
    session.configOptions.find((option) => option.id === 'model')?.currentValue,
    'opencode/big-pickle',
  );
});
