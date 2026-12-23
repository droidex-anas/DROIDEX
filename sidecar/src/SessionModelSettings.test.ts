import assert from 'node:assert/strict';
import test from 'node:test';

import { catalogModel, type ModelInfo, type SessionSummary } from '@droidex/protocol';
import { PrimaryTurnState } from './PrimaryTurnState.js';
import type { LiveSession } from './SessionLifecycle.js';
import { createSessionSettingsForAgent, SessionModelSettings } from './SessionModelSettings.js';
import type { ProviderModelSettings } from './providers/session.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

test('agent settings map to the provider fields used by each role', () => {
  assert.deepEqual(
    createSessionSettingsForAgent('worker', { modelId: 'worker-model', reasoningEffort: 'high' }),
    { missionSettings: { workerModel: 'worker-model', workerReasoningEffort: 'high' } },
  );
  assert.deepEqual(createSessionSettingsForAgent('primary', { modelId: 'model-b' }), {
    modelId: 'model-b',
    specModeModelId: 'model-b',
  });
  assert.deepEqual(
    createSessionSettingsForAgent('primary', { modelId: 'model-b', reasoningEffort: 'high' }),
    {
      modelId: 'model-b',
      specModeModelId: 'model-b',
      reasoningEffort: 'high',
      specModeReasoningEffort: 'high',
    },
  );
  assert.deepEqual(
    createSessionSettingsForAgent('validator', {
      modelId: 'validator-model',
      reasoningEffort: 'low',
    }),
    {
      missionSettings: {
        validationWorkerModel: 'validator-model',
        validationWorkerReasoningEffort: 'low',
      },
    },
  );
  assert.deepEqual(createSessionSettingsForAgent('primary', {}), {});
  assert.deepEqual(createSessionSettingsForAgent('worker', {}), {});
});

const CLAUDE_MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-5-6',
    displayName: 'Opus 5.6',
    alias: 'opus',
    maxContextTokens: 1_000_000,
    isCustom: false,
  },
  {
    id: 'claude-opus-4-6',
    displayName: 'Opus 4.6',
    maxContextTokens: 1_000_000,
    isCustom: false,
  },
  {
    id: 'claude-haiku-4-5',
    displayName: 'Haiku 4.5',
    maxContextTokens: 200_000,
    isCustom: false,
  },
];

/** The settings owner over one Claude chat, open or stored. */
function claudeChat(saved: Partial<SessionSummary>, isOpen: boolean) {
  const summary = sessionSummary({ provider: 'claude', ...saved });
  const applied: ProviderModelSettings[] = [];
  const switches: string[] = [];
  const live = {
    summary,
    turn: new PrimaryTurnState(),
    session: {
      setModel: async (settings: ProviderModelSettings) => {
        applied.push(settings);
      },
    },
  } as unknown as LiveSession;
  const registry = {
    getLive: () => (isOpen ? live : undefined),
    getCanonicalSummary: () => ({ ...summary }),
    updateSummary: (_id: string, patch: Partial<SessionSummary>) => Object.assign(summary, patch),
    updateStoredSummary: async (_id: string, patch: Partial<SessionSummary>) =>
      Object.assign(summary, patch),
  };
  const settings = new SessionModelSettings({
    registry: registry as unknown as ConstructorParameters<
      typeof SessionModelSettings
    >[0]['registry'],
    runtime: {} as never,
    getFactoryDefaults: async () => ({}),
    providerDefaultModelId: () => undefined,
    knownModel: (_provider, modelId) => catalogModel(CLAUDE_MODELS, modelId),
    maxContextTokensForModel: () => undefined,
    isShutdownStarted: () => false,
    refreshPrimary: async () => undefined,
    onPrimaryModelChanged: async (_summary, { from, to }) => {
      switches.push(`${from} > ${to}`);
    },
    onSettled: () => undefined,
    emitError: (error) => assert.fail(error.message),
  });
  return { settings, summary, live, applied, switches };
}

test('a stored Claude chat told to run its own old id takes the exact version and no switch', async () => {
  for (const [saved, exact] of [
    [{ modelId: 'opus', contextWindowTokens: 1_000_000 }, 'claude-opus-5-6'],
    [{ modelId: 'claude-opus-4-6[1m]' }, 'claude-opus-4-6'],
  ] as const) {
    const { settings, summary, switches } = claudeChat(saved, false);
    await settings.update('app', 'primary', { modelId: saved.modelId, reasoningEffort: null });
    // What the next open runs, too: the remembered change is laid over the stored chat.
    for (const chat of [summary, settings.project(sessionSummary({ provider: 'claude' }))])
      assert.equal(chat.modelId, exact);
    assert.equal(summary.contextWindowTokens, 1_000_000);
    assert.deepEqual(switches, []);
  }
});

test('a 1M Claude chat that moves to a 200K model takes that window with it', async () => {
  const pinned = { modelId: 'claude-opus-4-6', contextWindowTokens: 1_000_000 } as const;
  const lowered = ({ summary, live }: ReturnType<typeof claudeChat>) => {
    assert.equal(summary.modelId, 'claude-haiku-4-5');
    assert.equal(summary.contextWindowTokens, 200_000);
    assert.equal(live.restartBeforeNextTurn, true);
  };

  const picked = claudeChat(pinned, true);
  await picked.settings.update('app', 'primary', { modelId: 'claude-haiku-4-5' });
  lowered(picked);
  // A Project wake can run before the restart, so the open runtime has the model already.
  assert.deepEqual(picked.applied, [{ modelId: 'claude-haiku-4-5', contextWindowTokens: 200_000 }]);

  const fallenBack = claudeChat(pinned, true);
  fallenBack.settings.adoptHarnessModel('app', {
    from: 'claude-opus-4-6',
    to: 'claude-haiku-4-5',
    cause: 'harness',
  });
  lowered(fallenBack);
  assert.deepEqual(fallenBack.applied, []);
});
