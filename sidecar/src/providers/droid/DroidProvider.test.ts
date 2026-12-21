import assert from 'node:assert/strict';
import test from 'node:test';
import type { PermissionOutcome } from '@droidex/protocol';

import type { ProviderQuestionAnswers } from '../interactions.js';
import { FakeFactoryRuntime, FakeFactorySession } from '../../testing/fakeFactoryRuntime.js';
import { DroidProvider } from './DroidProvider.js';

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
    projectRole: 'lead',
    interactions: {
      requestApproval: () => new Promise<PermissionOutcome>(() => undefined),
      requestQuestion: () => new Promise<ProviderQuestionAnswers>(() => undefined),
      cancelPending: () => undefined,
      isActive: () => true,
    },
  });

  assert.deepEqual(session.settings.at(-1), { disabledToolIds: ['Execute'] });
});
