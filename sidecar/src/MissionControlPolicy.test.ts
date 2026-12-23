import assert from 'node:assert/strict';
import test from 'node:test';
import { ReasoningEffort } from '@factory/droid-sdk';

import { MissionControlPolicy } from './MissionControlPolicy.js';
import type {
  ChildIdentity,
  ChildParentLease,
  ChildSpawnObservation,
} from './ChildSessionState.js';
import { isSettledChildStatus } from './childWaveWake.js';
import type { NormalizedSideEffects } from './SessionEventFlow.js';
import type { BridgeFeature, ServerEvent, SessionSummary } from '@droidex/protocol';
import { FakeFactorySession, type RecordedCall } from './testing/fakeFactoryRuntime.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

interface Harness {
  policy: MissionControlPolicy;
  admissions: ChildSpawnObservation[];
  events: ServerEvent[];
  summary: SessionSummary;
  apply(effects: NormalizedSideEffects): void;
  rejectProvider(providerSessionId: string): void;
}

function createHarness(
  sessionPurpose: SessionSummary['sessionPurpose'] = 'mission-control',
  interactionMode: SessionSummary['interactionMode'] = 'agi',
): Harness {
  const calls: RecordedCall[] = [];
  const events: ServerEvent[] = [];
  const admissions: ChildSpawnObservation[] = [];
  const childrenBySpawn = new Map<string, ChildIdentity>();
  const rejectedProviders = new Set<string>();
  const summary = missionSummary(sessionPurpose, interactionMode);
  const live: ChildParentLease = {
    turn: { closeMode: undefined },
    summary,
    droid: new FakeFactorySession('parent-provider', {}, calls, {
      settings: {
        modelId: 'accepted-parent-model',
        reasoningEffort: ReasoningEffort.Medium,
      },
    }),
    mcpConfigs: [],
  };
  const policy = new MissionControlPolicy({
    registry: {
      getLive: (appSessionId) => (appSessionId === summary.appSessionId ? live : undefined),
      updateSummary: (_appSessionId, patch) => {
        Object.assign(summary, patch);
        return summary;
      },
    },
    childSessions: {
      admitChildObservation: (observation) => {
        admissions.push(observation);
        if (isSettledChildStatus(observation.status) || !observation.spawnLink) return undefined;
        if (observation.providerSessionId && rejectedProviders.has(observation.providerSessionId))
          return undefined;
        const existing = childrenBySpawn.get(observation.spawnLink.id);
        if (existing) return existing;
        const identity = {
          parentAppSessionId: observation.parentAppSessionId,
          childSessionId: `child-${childrenBySpawn.size + 1}`,
        };
        childrenBySpawn.set(observation.spawnLink.id, identity);
        return identity;
      },
    },
    resolveCatalogDefaultSettings: () => ({
      modelId: 'catalog-model',
      reasoningEffort: ReasoningEffort.Low,
    }),
    emit: (event) => events.push(event),
  });
  return {
    policy,
    admissions,
    events,
    summary,
    apply: (effects) => policy.apply(summary.appSessionId, effects),
    rejectProvider: (providerSessionId) => {
      rejectedProviders.add(providerSessionId);
    },
  };
}

test('holds raw Mission workers until exact WorkerStarted spawn correlation', () => {
  const h = createHarness();
  h.apply({
    missionChild: { event: 'started', providerSessionId: 'provider-worker' },
  });
  assert.deepEqual(h.admissions, []);

  h.apply({
    progress: [
      {
        type: 'worker_started',
        timestamp: '2026-07-29T00:00:00.000Z',
        workerProviderSessionId: 'provider-worker',
        spawnId: 'spawn-1',
      },
    ],
  });

  assert.deepEqual(h.admissions, [
    {
      parentAppSessionId: 'parent-app',
      providerSessionId: 'provider-worker',
      role: 'worker',
      spawnLink: { kind: 'spawn', id: 'spawn-1' },
      status: 'running',
    },
  ]);
  assert.deepEqual(progressEntries(h.events), [
    {
      type: 'worker_started',
      timestamp: '2026-07-29T00:00:00.000Z',
      workerChildSessionId: 'child-1',
    },
  ]);
  assert.equal(JSON.stringify(h.events).includes('provider-worker'), false);
});

test('keeps same-role siblings distinct and projects later progress by exact correlation', () => {
  const h = createHarness();
  h.apply({
    progress: [
      workerStarted('provider-a', 'spawn-a'),
      workerStarted('provider-b', 'spawn-b'),
      {
        type: 'worker_selected_feature',
        timestamp: 'later',
        workerProviderSessionId: 'provider-a',
        featureId: 'feature-a',
      },
    ],
  });

  assert.deepEqual(
    h.admissions.map((observation) => observation.spawnLink?.id),
    ['spawn-a', 'spawn-b'],
  );
  assert.deepEqual(
    progressEntries(h.events).map((entry) => entry.workerChildSessionId),
    ['child-1', 'child-2', 'child-1'],
  );
});

test('settles completion received before exact spawn correlation', () => {
  const h = createHarness();
  h.apply({
    missionChild: { event: 'completed', providerSessionId: 'provider-worker' },
  });
  assert.deepEqual(h.admissions, []);
  h.apply({ progress: [workerStarted('provider-worker', 'spawn-1')] });

  assert.deepEqual(h.admissions, [
    {
      parentAppSessionId: 'parent-app',
      providerSessionId: 'provider-worker',
      role: 'worker',
      spawnLink: { kind: 'spawn', id: 'spawn-1' },
      status: 'running',
    },
    {
      parentAppSessionId: 'parent-app',
      providerSessionId: 'provider-worker',
      role: 'worker',
      spawnLink: { kind: 'spawn', id: 'spawn-1' },
      status: 'completed',
    },
  ]);
});

test('a nonzero worker exit settles the child as failed', () => {
  const h = createHarness();
  h.apply({ progress: [workerStarted('provider-worker', 'spawn-1')] });
  h.apply({
    missionChild: { event: 'completed', providerSessionId: 'provider-worker', exitCode: 7 },
  });

  assert.deepEqual(h.admissions.at(-1), {
    parentAppSessionId: 'parent-app',
    providerSessionId: 'provider-worker',
    role: 'worker',
    spawnLink: { kind: 'spawn', id: 'spawn-1' },
    status: 'failed',
  });
});

test('provider replacement preserves child identity and rejects stale provider completion', () => {
  const h = createHarness();
  h.apply({ progress: [workerStarted('provider-old', 'spawn-1')] });
  h.apply({ progress: [workerStarted('provider-new', 'spawn-1')] });
  h.apply({ progress: [workerStarted('provider-old', 'spawn-1')] });
  h.apply({
    progress: [
      {
        type: 'worker_failed',
        timestamp: 'stale',
        workerProviderSessionId: 'provider-old',
        spawnId: 'spawn-1',
      },
    ],
  });
  h.apply({
    missionChild: { event: 'completed', providerSessionId: 'provider-old' },
  });
  h.apply({
    missionChild: { event: 'completed', providerSessionId: 'provider-new' },
  });

  assert.deepEqual(
    progressEntries(h.events).map((entry) => entry.workerChildSessionId),
    ['child-1', 'child-1', undefined, undefined],
  );
  assert.equal(h.admissions.filter((observation) => observation.status === 'completed').length, 1);
  assert.equal(h.admissions.at(-1)?.providerSessionId, 'provider-new');
});

test('progress names no child for a provider rebound to another spawn, a provider its owner rejected, or validation', () => {
  const rebound = createHarness();
  rebound.apply({ progress: [workerStarted('provider-shared', 'spawn-1')] });
  rebound.apply({ progress: [workerStarted('provider-shared', 'spawn-2')] });
  assert.deepEqual(
    progressEntries(rebound.events).map((entry) => entry.workerChildSessionId),
    ['child-1', undefined],
  );
  assert.equal(rebound.admissions.length, 1);

  const rejected = createHarness();
  rejected.rejectProvider('provider-conflict');
  rejected.apply({ progress: [workerStarted('provider-conflict', 'spawn-conflict')] });
  assert.equal(progressEntries(rejected.events)[0]?.workerChildSessionId, undefined);

  // A validator child is never inferred from validation progress.
  const validation = createHarness();
  validation.apply({
    progress: [
      { type: 'milestone_validation_triggered', timestamp: 'now', featureId: 'feature-validation' },
    ],
  });
  assert.deepEqual(validation.admissions, []);
  assert.equal(progressEntries(validation.events)[0]?.workerChildSessionId, undefined);
});

test('ignores Mission effects for ordinary auto, spec, and agi chat sessions', () => {
  for (const interactionMode of ['auto', 'spec', 'agi'] as const) {
    const h = createHarness('chat', interactionMode);
    h.apply({
      missionChild: { event: 'started', providerSessionId: 'provider-worker' },
      progress: [workerStarted('provider-worker', 'spawn-1')],
      missionState: 'running',
      features: [],
    });
    assert.deepEqual(h.admissions, []);
    assert.deepEqual(h.events, []);
  }
});

test('owns Mission defaults, features, phase, and teardown-only correlation state', () => {
  const h = createHarness();
  h.summary.workerModelId = 'worker-model';
  h.summary.workerReasoningEffort = ReasoningEffort.High;
  assert.deepEqual(h.policy.resolveDefaultSettings('parent-app', 'worker'), {
    modelId: 'worker-model',
    reasoningEffort: ReasoningEffort.High,
  });
  assert.deepEqual(h.policy.resolveDefaultSettings('parent-app', 'validator'), {
    modelId: 'accepted-parent-model',
    reasoningEffort: ReasoningEffort.Medium,
  });

  const feature: BridgeFeature = {
    id: 'feature-1',
    description: 'Workers keep their own model',
    status: 'completed',
    skillName: 'mission-control',
    preconditions: ['A Mission exists'],
    expectedBehavior: ['A worker uses its configured model'],
    verificationSteps: ['Start a worker'],
  };
  h.apply({
    features: [feature],
    missionState: 'completed',
    missionChild: { event: 'started', providerSessionId: 'provider-stale' },
  });
  assert.equal(h.summary.phase, 'completed');
  assert.deepEqual(h.summary.features, [feature]);
  assert.deepEqual(h.events[0], {
    type: 'mission.features',
    appSessionId: 'parent-app',
    missionId: 'mission-1',
    features: [feature],
  });

  h.policy.forget('parent-app');
  h.apply({ progress: [workerStarted('provider-stale', 'spawn-fresh')] });
  assert.equal(h.admissions.length, 1);
  assert.equal(h.admissions[0]?.status, 'running');
  // A repeated log entry says nothing new about a worker that may have stopped.
  h.apply({ progress: [workerStarted('provider-stale', 'spawn-fresh')] });
  assert.equal(h.admissions[1]?.status, undefined);
  h.policy.clear();
});

function workerStarted(
  workerProviderSessionId: string,
  spawnId: string,
): NonNullable<NormalizedSideEffects['progress']>[number] {
  return {
    type: 'worker_started',
    timestamp: `${spawnId}-time`,
    workerProviderSessionId,
    spawnId,
  };
}

function progressEntries(events: ServerEvent[]) {
  return events
    .filter((event) => event.type === 'mission.progress')
    .flatMap((event) => event.entries);
}

function missionSummary(
  sessionPurpose: SessionSummary['sessionPurpose'],
  interactionMode: SessionSummary['interactionMode'],
): SessionSummary {
  return sessionSummary({
    appSessionId: 'parent-app',
    providerSessionId: 'parent-provider',
    missionId: 'mission-1',
    sessionPurpose,
    interactionMode,
    workspaceKind: 'none',
    autonomy: 'medium',
    phase: 'running',
  });
}
