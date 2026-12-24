import assert from 'node:assert/strict';
import test from 'node:test';
import type { PermissionOutcome } from '@droidex/protocol';

import type { ProviderQuestionAnswers } from '../interactions.js';
import { FakeFactoryRuntime, FakeFactorySession } from '../../testing/fakeFactoryRuntime.js';
import { DroidProvider } from './DroidProvider.js';

const interactions = {
  requestApproval: () => new Promise<PermissionOutcome>(() => undefined),
  requestQuestion: () => new Promise<ProviderQuestionAnswers>(() => undefined),
  cancelPending: () => undefined,
  isActive: () => true,
};

test('a resumed Project lead keeps its Project tools when Droid lists them unlabelled', async () => {
  const runtime = new FakeFactoryRuntime([]);
  const session = new FakeFactorySession('lead-1', {}, []);
  const tool = (id: string, source?: 'native' | 'mcp') => ({
    id,
    displayName: id,
    description: id,
    category: 'execute' as const,
    defaultAllowed: true,
    allowed: true,
    source,
  });
  session.nextTools = [
    tool('Execute', 'native'),
    tool('droidex-project__read_handoff'),
    tool('droidex-project__start_agent', 'mcp'),
  ];
  runtime.loadQueue.set('lead-1', [session]);

  await new DroidProvider(runtime, () => undefined).resume('lead-1', {
    appSessionId: 'lead-1',
    cwd: '/work',
    projectRole: 'lead',
    interactions,
  });

  assert.deepEqual(session.settings.at(-1), { disabledToolIds: ['Execute'] });
});

test("Droid asks about every step of a Project worker, whatever the worker's level", async () => {
  const runtime = new FakeFactoryRuntime([]);
  const provider = new DroidProvider(runtime, () => undefined);
  const worker = {
    interactions,
    cwd: '/work',
    projectRole: 'worker' as const,
    autonomy: 'medium' as const,
  };
  const opened = await provider.create({
    ...worker,
    interactionMode: 'auto',
    mcpServers: [],
  });
  assert.equal(opened.autonomy, 'medium');
  assert.equal(runtime.createCalls[0].autonomyLevel, 'off');

  // One an earlier DROIDEX left at Droid's own medium.
  const stored = new FakeFactorySession('worker-1', {}, []);
  stored.setInitAutonomy('medium');
  runtime.loadQueue.set('worker-1', [stored]);
  const resumed = await provider.resume('worker-1', { ...worker, appSessionId: 'worker-1' });
  assert.equal(resumed.autonomy, 'medium');
  assert.deepEqual(stored.settings, [{ autonomyLevel: 'off' }]);
});
