import assert from 'node:assert/strict';
import test from 'node:test';
import { McpServerConfigSchema, ReasoningEffort, type McpServerConfig } from '@factory/droid-sdk';

import { ChildSessions } from './ChildSessions.js';
import type { ChildSessionsDependencies } from './ChildSessionsTypes.js';
import type { ChildParentLease } from './ChildSessionState.js';
import type { FactorySession } from './DroidRuntime.js';
import type { PersistedChildSession } from './history.js';
import type {
  AutoCompactionSettlement,
  ChildAutomaticCompactionTarget,
} from './SessionCompaction.js';
import type { PermissionOutcome, ServerEvent, SessionSummary } from '@droidex/protocol';
import type { ProviderQuestionAnswers } from './providers/interactions.js';
import {
  FakeFactoryRuntime,
  FakeFactorySession,
  type RecordedCall,
  type StreamGate,
  assistantTextDelta,
} from './testing/fakeFactoryRuntime.js';
import { FakeHistoryIndex } from './testing/historyCharacterizationSupport.js';

interface Harness {
  calls: RecordedCall[];
  events: ServerEvent[];
  sequence: string[];
  history: FakeHistoryIndex;
  runtime: FakeFactoryRuntime;
  owner: ChildSessions;
  parentId: string;
  advanceClock(ms: number): void;
  settleStreamingGate?: StreamGate;
  replaceParent(): void;
  open(record: PersistedChildSession, session?: FakeFactorySession): Promise<FakeFactorySession>;
  target(childSessionId: string): ChildAutomaticCompactionTarget;
}

function createHarness(
  records: PersistedChildSession[],
  options: {
    acceptAgentWave?: () => boolean;
    parentProvider?: SessionSummary['provider'];
    maxOpenSessions?: number;
    maxLiveRuntimes?: number;
    maxQueuedRuntimes?: number;
    failForgetChild?: string;
    failDriveSetup?: 'beginTurn' | 'commit' | 'startPolling';
    failFlushStreamingOnce?: boolean;
    failSettleStreamingOnce?: boolean;
    deferSettleStreamingOnce?: boolean;
    failResolveLimitOnce?: boolean;
    missReplayChildOnce?: boolean;
    deferDurabilityForStatus?: PersistedChildSession['status'];
    childRuntimeIdleMs?: number;
    adoptDescendants?: (isCurrent: () => boolean) => Promise<boolean>;
    parentMcpConfigs?: McpServerConfig[];
  } = {},
): Harness {
  const calls: RecordedCall[] = [];
  const events: ServerEvent[] = [];
  const sequence: string[] = [];
  const history = new FakeHistoryIndex(calls);
  const runtime = new FakeFactoryRuntime(calls);
  const parentId = 'parent';
  let missReplayChildOnce = options.missReplayChildOnce;
  let failDriveSetup = options.failDriveSetup;
  let failFlushStreaming = options.failFlushStreamingOnce;
  let failSettleStreaming = options.failSettleStreamingOnce;
  let heldSettleStreaming: { promise: Promise<void>; resolve(): void } | undefined;
  let settleStreamingGate: StreamGate | undefined;
  if (options.deferSettleStreamingOnce) {
    let resolve = (): void => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    heldSettleStreaming = { promise, resolve };
    settleStreamingGate = { resolve };
  }
  let failResolveLimit = options.failResolveLimitOnce;
  let deferDurabilityForStatus = options.deferDurabilityForStatus;
  let clock = 100;
  let childSequence = 0;
  const throwDriveSetup = (stage: NonNullable<typeof options.failDriveSetup>) => {
    if (failDriveSetup !== stage) return;
    failDriveSetup = undefined;
    throw new Error(`${stage} failed`);
  };
  const record = (target: RecordedCall['target'], method: string, ...args: unknown[]): void => {
    calls.push({ target, method, args });
  };
  const upsertChildSession = history.upsertChildSession.bind(history);
  history.upsertChildSession = (child) => {
    if (child.status === 'running') throwDriveSetup('commit');
    const durable = upsertChildSession(child);
    if (child.status === deferDurabilityForStatus) {
      deferDurabilityForStatus = undefined;
      return false;
    }
    return durable;
  };
  history.seedChildSessions(records);
  let parent = parentLease(parentId, calls);
  if (options.parentMcpConfigs) parent.mcpConfigs = options.parentMcpConfigs;
  if (options.parentProvider) {
    parent.summary.provider = options.parentProvider;
    parent.summary.modelId = 'parent-model';
    parent.droid = undefined;
  }
  const dependencies: ChildSessionsDependencies = {
    runtime,
    agentProcesses: {
      track: (appSessionId, pid) => record('runtime', 'processes.track', appSessionId, pid),
      untrack: (pid) => record('cleanup', 'processes.untrack', pid),
      adoptDescendantsAsRoots: (appSessionId, pid, isCurrent = () => true) => {
        record('cleanup', 'processes.adopt', appSessionId, pid);
        return options.adoptDescendants?.(isCurrent) ?? Promise.resolve(true);
      },
      noteActivity: () => undefined,
    },
    registry: { getLive: (id) => (id === parentId ? parent : undefined) },
    history,
    timeline: {
      append: (event) => record('protocol', 'timeline.append', event),
      appendStatus: (...args) => record('protocol', 'timeline.status', ...args),
      appendPrompt: (...args) => record('protocol', 'timeline.prompt', ...args),
      flushStreamingFor: () => {
        sequence.push('timeline.flushStreaming');
        if (!failFlushStreaming) return;
        failFlushStreaming = false;
        throw new Error('flush failed');
      },
      settleStreaming: async () => {
        sequence.push('timeline.settleStreaming');
        const held = heldSettleStreaming;
        heldSettleStreaming = undefined;
        await held?.promise;
        if (!failSettleStreaming) return;
        failSettleStreaming = false;
        throw new Error('settle failed');
      },
      loadChildHistory: async (...args) => {
        if (missReplayChildOnce) {
          missReplayChildOnce = false;
          return;
        }
        record('protocol', 'timeline.loadChildHistory', ...args);
      },
    },
    eventFlow: {
      beginTurn: (...args) => {
        throwDriveSetup('beginTurn');
        record('protocol', 'turn.begin', ...args);
      },
      applyNotification: (...args) => record('protocol', 'notification.apply', ...args),
      applyStreamEvent: (...args) => record('protocol', 'stream.apply', ...args),
    },
    interactions: {
      interactionsFor: () => ({
        requestApproval: () => new Promise<PermissionOutcome>(() => undefined),
        requestQuestion: () => new Promise<ProviderQuestionAnswers>(() => undefined),
        cancelPending: () => undefined,
        isActive: () => true,
      }),
    },
    context: {
      forgetChild: (identity) => {
        if (identity.childSessionId === options.failForgetChild) throw new Error('forget failed');
        record('cleanup', 'context.forgetChild', identity.childSessionId);
      },
      refresh: () => Promise.resolve(),
      startPolling: () => throwDriveSetup('startPolling'),
      stopPolling: (target) => {
        sequence.push('context.stopPolling');
        record('cleanup', 'context.stopPolling', target.sourceSessionId);
      },
    },
    compaction: {
      afterTurn: () => undefined,
      arm: () => Promise.resolve(true),
      cancel: (target) => {
        if (target.kind === 'child') target.setAutoCompacting(false);
      },
      forgetChild: ({ parentAppSessionId, childSessionId }) =>
        record('cleanup', 'compaction.forgetChild', parentAppSessionId, childSessionId),
      handleChildNotification: (_target, note) => {
        record('protocol', 'compaction.notification', note);
        return false;
      },
      rearmModelChangedChild: () => Promise.resolve(),
      resolveLimit: () => {
        if (!failResolveLimit) return Promise.resolve(800);
        failResolveLimit = false;
        return Promise.reject(new Error('limit lookup failed'));
      },
    },
    onAgentWaveSettled: (parentAppSessionId, agents) => {
      record(
        'protocol',
        'agents.waveSettled',
        parentAppSessionId,
        agents.map((agent) => `${agent.name}:${agent.status}`).join(','),
        ...agents.flatMap((agent) => (agent.step ? [agent.step] : [])),
      );
      return options.acceptAgentWave?.() ?? true;
    },
    resolveDefaultSettings: () => ({
      modelId: 'model-default',
      reasoningEffort: ReasoningEffort.Low,
    }),
    isShutdownStarted: () => false,
    emit: (event) => {
      events.push(event);
      if (event.type === 'child.error') sequence.push(`child.error:${event.code}`);
    },
    nextChildSessionId: () => {
      childSequence += 1;
      return childSequence === 1 ? 'generated-child' : `generated-child-${childSequence}`;
    },
    maxOpenSessions: options.maxOpenSessions ?? 4,
    maxLiveRuntimes: options.maxLiveRuntimes ?? options.maxOpenSessions ?? 4,
    maxQueuedRuntimes: options.maxQueuedRuntimes ?? 16,
    childRuntimeIdleMs: options.childRuntimeIdleMs ?? 5 * 60_000,
    now: () => clock,
  };
  const owner = new ChildSessions(dependencies);
  owner.attachParent(parentId);
  const harness: Harness = {
    calls,
    events,
    sequence,
    history,
    runtime,
    owner,
    parentId,
    advanceClock: (ms) => {
      clock += ms;
    },
    ...(settleStreamingGate ? { settleStreamingGate } : {}),
    replaceParent: () => {
      parent = parentLease(parentId, calls);
      owner.attachParent(parentId);
    },
    open: async (
      record,
      session = new FakeFactorySession(record.providerSessionId!, {}, calls),
    ) => {
      runtime.loadQueue.set(record.providerSessionId!, [session]);
      await owner.open({
        type: 'child.open',
        parentAppSessionId: record.parentAppSessionId,
        childSessionId: record.childSessionId,
        requestId: `open-${record.childSessionId}`,
      });
      return session;
    },
    target: (childSessionId) => {
      const target = owner
        .compactionRetuneTargets()
        .find(
          (candidate) => candidate.kind === 'child' && candidate.childSessionId === childSessionId,
        );
      assert.ok(target?.kind === 'child');
      return target;
    },
  };
  return harness;
}

function parentLease(appSessionId: string, calls: RecordedCall[]): ChildParentLease {
  return {
    turn: { closeMode: undefined },
    summary: summary(appSessionId),
    droid: new FakeFactorySession(`${appSessionId}-provider`, {}, calls),
    mcpConfigs: [],
  };
}

function summary(appSessionId: string): SessionSummary {
  return {
    appSessionId,
    providerSessionId: `${appSessionId}-provider`,
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'user',
    title: appSessionId,
    goal: 'test',
    cwd: '/workspace',
    workspaceKind: 'folder',
    modelId: 'model-default',
    reasoningEffort: ReasoningEffort.Low,
    autonomy: 'low',
    phase: 'paused',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

function childRecord(
  childSessionId: string,
  providerSessionId: string,
  toolUseId = `tool-${childSessionId}`,
): PersistedChildSession {
  return {
    parentAppSessionId: 'parent',
    childSessionId,
    providerSessionId,
    role: 'worker',
    status: 'paused',
    modelId: 'model-default',
    spawnLink: { kind: 'tool-use', id: toolUseId },
    transcriptAvailable: true,
    updatedAt: 1,
  };
}

type ChildObservation = Parameters<ChildSessions['admitChildObservation']>[0];

function observe(
  h: Harness,
  observation: Omit<ChildObservation, 'parentAppSessionId'>,
): ReturnType<ChildSessions['admitChildObservation']> {
  return h.owner.admitChildObservation({ parentAppSessionId: h.parentId, ...observation });
}

function updateModel(h: Harness, record: PersistedChildSession, modelId: string): Promise<void> {
  return h.owner.updateSettings({
    type: 'child.updateSettings',
    parentAppSessionId: h.parentId,
    childSessionId: record.childSessionId,
    modelId,
  });
}

function recorded(h: Harness, target: string, method: string, firstArg?: unknown): boolean {
  return h.calls.some(
    (call) =>
      call.target === target &&
      call.method === method &&
      (firstArg === undefined || call.args[0] === firstArg),
  );
}

function settlement(target: ChildAutomaticCompactionTarget): AutoCompactionSettlement {
  return {
    kind: 'child',
    parentAppSessionId: target.parentAppSessionId,
    childSessionId: target.childSessionId,
    parentGeneration: target.parentGeneration,
    runtimeGeneration: target.runtimeGeneration,
    turnGeneration: target.turnGeneration,
    configurationGeneration: target.configurationGeneration,
  };
}

function mutationCount(h: Harness): number {
  return (
    h.events.length +
    h.calls.filter((call) => call.target === 'history' && call.method === 'upsertChildSession')
      .length
  );
}

async function queueForAutomaticSettlement(
  h: Harness,
  childSessionId: string,
): Promise<{
  runtime: FakeFactorySession;
  target: ChildAutomaticCompactionTarget;
  settlement: AutoCompactionSettlement;
}> {
  const record = h.history.childSession(h.parentId, childSessionId);
  assert.ok(record);
  const runtime = await h.open(record);
  const target = h.target(childSessionId);
  target.setAutoCompacting(true);
  await h.owner.send({ parentAppSessionId: h.parentId, childSessionId }, 'must remain queued');
  return { runtime, target, settlement: settlement(target) };
}

async function keepChildBusy(
  h: Harness,
  record: PersistedChildSession,
): Promise<() => Promise<void>> {
  const session = new FakeFactorySession(record.providerSessionId!, {}, h.calls);
  const streamGate = session.deferNextStream();
  await h.open(record, session);
  const sending = h.owner.send(
    { parentAppSessionId: h.parentId, childSessionId: record.childSessionId },
    'keep busy',
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  return async () => {
    streamGate.resolve();
    await sending;
  };
}

test('stale automatic settlement cannot cross owner generation changes', async () => {
  for (const kind of ['parent', 'runtime', 'turn', 'configuration'] as const) {
    const record = childRecord('child', 'provider-old');
    const h = createHarness([record]);
    const captured = await queueForAutomaticSettlement(h, record.childSessionId);
    let currentRuntime = captured.runtime;
    let activeTurn: Promise<void> | undefined;
    let activeGate: StreamGate | undefined;

    if (kind === 'parent') {
      await h.owner.closeParent(h.parentId);
      h.replaceParent();
      currentRuntime = await h.open(record, new FakeFactorySession('provider-old', {}, h.calls));
      const current = h.target(record.childSessionId);
      current.setAutoCompacting(true);
      await h.owner.send(record, 'new parent queue');
    } else if (kind === 'runtime') {
      observe(h, {
        providerSessionId: 'provider-new',
        role: 'worker',
        spawnLink: { kind: 'tool-use', id: `tool-${record.childSessionId}` },
      });
      const replacement = { ...record, providerSessionId: 'provider-new' };
      currentRuntime = await h.open(
        replacement,
        new FakeFactorySession('provider-new', {}, h.calls),
      );
      const current = h.target(record.childSessionId);
      current.setAutoCompacting(true);
      await h.owner.send(record, 'new runtime queue');
    } else if (kind === 'turn') {
      captured.target.setAutoCompacting(false);
      activeGate = currentRuntime.deferNextStream();
      activeTurn = h.owner.send(record, 'active turn');
      await currentRuntime.waitForPrompts(1);
    } else {
      await updateModel(h, record, 'model-new');
      h.target(record.childSessionId).setAutoCompacting(true);
    }

    const before = mutationCount(h);
    const prompts = currentRuntime.prompts.length;
    const summaryBefore = h.owner.list(h.parentId);
    h.owner.settleAutomatic(captured.settlement);
    await Promise.resolve();

    assert.equal(mutationCount(h), before, kind);
    assert.equal(currentRuntime.prompts.length, prompts, kind);
    assert.deepEqual(h.owner.list(h.parentId), summaryBefore, kind);
    activeGate?.resolve();
    await activeTurn;
  }
});

test('provider conflict preserves both exact child memberships', () => {
  const first = childRecord('first', 'provider-first', 'tool-first');
  const second = childRecord('second', 'provider-second', 'tool-second');
  const h = createHarness([first, second]);
  const before = h.owner.list(h.parentId);
  h.calls.length = 0;

  const identity = observe(h, {
    providerSessionId: 'provider-second',
    role: 'validator',
    spawnLink: { kind: 'tool-use', id: 'tool-first' },
  });

  assert.equal(identity, undefined);
  assert.deepEqual(h.owner.list(h.parentId), before);
  assert.equal(mutationCount(h), 0);

  observe(h, {
    providerSessionId: 'provider-second',
    role: 'worker',
    spawnLink: first.spawnLink,
    transcriptAvailable: false,
    status: 'failed',
    group: 'review',
  });
  assert.deepEqual(
    h.owner.list(h.parentId).map((child) => child.status),
    ['paused', 'failed'],
  );
  assert.equal(h.owner.list(h.parentId)[1]?.group, 'review');
});

test('completion requires provider and spawn to resolve the same exact child', () => {
  const first = childRecord('first', 'provider-first', 'tool-first');
  const second = childRecord('second', 'provider-second', 'tool-second');
  const h = createHarness([first, second]);

  observe(h, {
    providerSessionId: 'provider-first',
    role: 'worker',
    spawnLink: second.spawnLink,
    status: 'completed',
  });
  assert.deepEqual(
    h.owner.list(h.parentId).map((child) => child.status),
    ['paused', 'paused'],
  );

  observe(h, {
    providerSessionId: 'provider-first',
    role: 'worker',
    spawnLink: first.spawnLink,
    status: 'completed',
  });
  assert.deepEqual(
    h.owner.list(h.parentId).map((child) => child.status),
    ['completed', 'paused'],
  );
});

test('result-only completion admits the exact pending spawn as historical', () => {
  const h = createHarness([]);
  observe(h, {
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: 'tool-current' },
    label: 'worker',
    prompt: 'Reply exactly CHILD_SMOKE_OK and stop.',
  });

  observe(h, {
    providerSessionId: 'provider-child-current',
    role: 'worker',
    modelId: 'model-default',
    reasoningEffort: ReasoningEffort.Low,
    spawnLink: { kind: 'tool-use', id: 'tool-current' },
    status: 'completed',
  });

  assert.deepEqual(h.owner.list(h.parentId), [
    {
      parentAppSessionId: h.parentId,
      childSessionId: 'generated-child',
      role: 'worker',
      status: 'completed',
      label: 'worker',
      prompt: 'Reply exactly CHILD_SMOKE_OK and stop.',
      modelId: 'model-default',
      reasoningEffort: ReasoningEffort.Low,
      spawnLink: { kind: 'tool-use', id: 'tool-current' },
      transcriptAvailable: true,
      startedAt: 100,
      settledAt: 100,
      streamFidelity: 'state',
    },
  ]);
  assert.equal(h.history.childSessions(h.parentId)[0]?.providerSessionId, 'provider-child-current');
});

test('a failed spawn that never received a provider id becomes one canonical failed child', () => {
  const h = createHarness([]);
  const spawnLink = { kind: 'tool-use' as const, id: 'tool-failed-spawn' };
  observe(h, {
    role: 'worker',
    spawnLink,
    label: 'worker',
    prompt: 'inspect the repository',
  });

  const identity = observe(h, {
    role: 'worker',
    spawnLink,
    status: 'failed',
    transcriptAvailable: false,
    requiresExactLaunchSettings: true,
    activity: { preview: 'usage limit reached' },
  });

  assert.deepEqual(identity, undefined);
  assert.deepEqual(h.owner.list(h.parentId), [
    {
      parentAppSessionId: h.parentId,
      childSessionId: 'generated-child',
      role: 'worker',
      status: 'failed',
      label: 'worker',
      prompt: 'inspect the repository',
      modelId: 'model-default',
      reasoningEffort: ReasoningEffort.Low,
      spawnLink,
      transcriptAvailable: false,
      startedAt: 100,
      settledAt: 100,
      // Why it failed is the one thing left to say about it.
      activity: { preview: 'usage limit reached' },
      streamFidelity: 'state',
    },
  ]);
  assert.equal(h.history.childSessions(h.parentId).length, 1);
  assert.equal(h.history.childSessions(h.parentId)[0]?.providerSessionId, undefined);
});

test('a settled state-only child keeps the moment it stopped', () => {
  const h = createHarness([]);
  const observation = {
    parentAppSessionId: h.parentId,
    providerSessionId: 'provider-state-only',
    role: 'worker' as const,
    modelId: 'model-default',
    transcriptAvailable: false,
    status: 'completed' as const,
  };
  h.owner.admitChildObservation(observation);
  h.advanceClock(60_000);
  h.owner.admitChildObservation(observation);

  const child = h.owner.list(h.parentId)[0];
  assert.equal(child?.status, 'completed');
  assert.equal(child?.settledAt, 100);
});

test('native child admission waits for its own model instead of inheriting the parent model', () => {
  const h = createHarness([], { parentProvider: 'codex' });
  const identity = observe(h, {
    providerSessionId: 'agent-1',
    role: 'worker',
    label: 'echo:ONE',
    requiresExactLaunchSettings: true,
    transcriptAvailable: false,
    status: 'running',
  });

  assert.equal(identity, undefined);
  assert.deepEqual(h.owner.list(h.parentId), []);
  const admitted = observe(h, {
    providerSessionId: 'agent-1',
    role: 'worker',
    modelId: 'native-child-model',
    transcriptAvailable: true,
  });
  assert.ok(admitted);
  assert.deepEqual(
    h.owner.list(h.parentId).map((child) => [child.label, child.status, child.modelId]),
    [['echo:ONE', 'running', 'native-child-model']],
  );
});

test('Codex children sharing a spawn keep exact native scopes and open their saved transcripts', async () => {
  const h = createHarness([], { parentProvider: 'codex' });
  const ids = ['native-first', 'native-second'].map((providerSessionId) => {
    const identity = observe(h, {
      providerSessionId,
      role: 'worker',
      spawnLink: { kind: 'tool-use', id: 'shared-spawn' },
      modelId: 'native-child-model',
      transcriptAvailable: true,
      streamFidelity: 'token',
    });
    assert.ok(identity);
    return identity.childSessionId;
  });
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(h.owner.childScopeForProvider(h.parentId, 'native-second'), {
    childSessionId: ids[1],
    role: 'worker',
  });
  assert.equal(
    h.owner.childScopeForSpawn(h.parentId, { kind: 'tool-use', id: 'shared-spawn' }),
    'ambiguous',
  );
  await h.owner.open({
    type: 'child.open',
    parentAppSessionId: h.parentId,
    childSessionId: ids[1],
    requestId: 'open-native',
  });
  const ready = h.events.find(
    (event) => event.type === 'child.updated' && event.requestId === 'open-native',
  );
  assert.equal(ready?.type === 'child.updated' && ready.access, 'history');
  assert.ok(recorded(h, 'protocol', 'timeline.loadChildHistory'));
  assert.ok(!h.calls.some((call) => call.method === 'loadSession'));
});

test('missing Task settings defer exact admission and preserve provider-only completion', () => {
  const h = createHarness([]);
  observe(h, {
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: 'tool-deferred' },
    label: 'worker-2',
    requiresExactLaunchSettings: true,
  });

  assert.doesNotThrow(() =>
    observe(h, {
      providerSessionId: 'provider-deferred',
      role: 'worker',
      spawnLink: { kind: 'tool-use', id: 'tool-deferred' },
      requiresExactLaunchSettings: true,
    }),
  );
  assert.deepEqual(h.owner.list(h.parentId), []);

  observe(h, {
    providerSessionId: 'provider-deferred',
    role: 'worker',
    requiresExactLaunchSettings: true,
    status: 'completed',
  });
  assert.deepEqual(h.owner.list(h.parentId), []);

  h.history.seedSessionLaunchSettings('provider-deferred', {
    modelId: 'custom:glm-5.2',
    reasoningEffort: ReasoningEffort.High,
  });
  h.owner.retryPendingLaunchSettings(['provider-deferred']);

  assert.deepEqual(h.owner.list(h.parentId), [
    {
      parentAppSessionId: h.parentId,
      childSessionId: 'generated-child',
      role: 'worker',
      status: 'completed',
      label: 'worker-2',
      modelId: 'custom:glm-5.2',
      reasoningEffort: ReasoningEffort.High,
      spawnLink: { kind: 'tool-use', id: 'tool-deferred' },
      transcriptAvailable: true,
      startedAt: 100,
      settledAt: 100,
      streamFidelity: 'state',
    },
  ]);
});

test('exact launch settings replace stale reasoning as one snapshot', () => {
  const record = {
    ...childRecord('child', 'provider'),
    reasoningEffort: ReasoningEffort.High,
  };
  const h = createHarness([record]);

  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'worker',
    spawnLink: record.spawnLink,
    modelId: record.modelId,
  });

  assert.equal(h.owner.list(h.parentId)[0]?.reasoningEffort, undefined);
});

test('poll observations never rekey a child away from its spawn link', () => {
  const h = createHarness([]);
  observe(h, {
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: 'tool-spawn' },
    label: 'worker',
    prompt: 'Reply with hi',
  });
  observe(h, {
    providerSessionId: 'provider-child',
    role: 'worker',
    modelId: 'model-default',
    reasoningEffort: ReasoningEffort.Low,
    spawnLink: { kind: 'tool-use', id: 'tool-spawn' },
  });

  // A TaskOutput poll carries its own call's tool_use id, which must not rekey the child.
  observe(h, {
    providerSessionId: 'provider-child',
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: 'tool-poll' },
    prompt: 'Reply with hi',
  });

  const children = h.owner.list(h.parentId);
  assert.equal(children.length, 1);
  assert.deepEqual(children[0]?.spawnLink, { kind: 'tool-use', id: 'tool-spawn' });
  assert.equal(children[0]?.label, 'worker');
  assert.equal(children[0]?.status, 'running');
  assert.equal(children[0]?.streamFidelity, 'state');
  assert.deepEqual(h.owner.childScopeForSpawn(h.parentId, { kind: 'tool-use', id: 'tool-spawn' }), {
    childSessionId: children[0].childSessionId,
    role: 'worker',
  });
  assert.equal(
    h.owner.childScopeForSpawn(h.parentId, { kind: 'tool-use', id: 'tool-poll' }),
    undefined,
  );
});

test('spawn routing indexes hydrated siblings and moves a late spawn link', async () => {
  const h = createHarness([
    { ...childRecord('a', 'provider-a', 'shared'), group: 'persisted-workflow' },
    childRecord('b', 'provider-b', 'shared'),
    childRecord('c', 'provider-c', 'original'),
  ]);
  const manifest = h.owner
    .attachParent(h.parentId)
    .find((child) => child.providerSessionId === 'provider-a');
  assert.deepEqual(manifest?.spawnLink, { kind: 'tool-use', id: 'shared' });
  assert.equal(manifest?.group, 'persisted-workflow');
  const scope = (id: string) => h.owner.childScopeForSpawn(h.parentId, { kind: 'tool-use', id });
  assert.equal(scope('shared'), 'ambiguous');
  assert.deepEqual(scope('original'), { childSessionId: 'c', role: 'worker' });

  observe(h, {
    role: 'validator',
    spawnLink: { kind: 'tool-use', id: 'replacement' },
  });
  observe(h, {
    providerSessionId: 'provider-c',
    role: 'validator',
    spawnLink: { kind: 'tool-use', id: 'replacement' },
    modelId: 'model-default',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(scope('original'), undefined);
  assert.deepEqual(scope('replacement'), { childSessionId: 'c', role: 'validator' });
  assert.equal(scope('shared'), 'ambiguous');
});

test('polled children keep state fidelity until driven with partial messages', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'worker',
    spawnLink: record.spawnLink,
    activity: { preview: 'poll-sized lump' },
  });
  const polled = h.owner.list(h.parentId)[0];
  assert.equal(polled?.streamFidelity, 'state');
  assert.equal(polled?.activity?.preview, 'poll-sized lump');
  const published = h.events.find((event) => event.type === 'session.child');
  assert.equal(published?.type === 'session.child' && published.child.streamFidelity, 'state');

  await h.open(record);
  assert.equal(h.owner.list(h.parentId)[0]?.streamFidelity, 'state');

  await h.owner.send(record, 'stream tokens');
  const driven = h.owner.list(h.parentId)[0];
  assert.equal(driven?.streamFidelity, 'token');
  const upserted = h.events.filter(
    (event) => event.type === 'session.child' && event.child.streamFidelity === 'token',
  );
  assert.ok(upserted.length > 0);
});

test('opening a child the harness is still driving keeps it running', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], {
    parentMcpConfigs: [
      McpServerConfigSchema.parse({
        type: 'http',
        name: 'droidex-canvas',
        url: 'http://127.0.0.1/canvas',
      }),
      McpServerConfigSchema.parse({
        type: 'http',
        name: 'test-browser',
        url: 'http://127.0.0.1/browser',
      }),
    ],
  });
  // The parent spawned this child through Task, so the harness drives it; the
  // app has no runtime for it until someone opens it to watch.
  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'worker',
    spawnLink: record.spawnLink,
    label: 'worker',
    status: 'running',
  });
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'running');

  await h.open(record);

  const replayIndex = h.calls.findIndex(
    (call) => call.target === 'protocol' && call.method === 'timeline.loadChildHistory',
  );
  const loadIndex = h.calls.findIndex(
    (call) => call.target === 'runtime' && call.method === 'loadSession',
  );
  assert.ok(replayIndex >= 0);
  assert.ok(loadIndex >= 0);
  assert.ok(replayIndex < loadIndex, 'cached history must render before provider hydration');
  assert.deepEqual(
    h.runtime.loadCalls[0]?.handlers.mcpServers?.map((server) => server.name),
    ['test-browser'],
  );

  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'child.updated' &&
        event.requestId === 'open-child' &&
        event.access === 'ready',
    ),
    true,
  );
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'running');
});

test('a child restored as running reports idle until work is observed again', async () => {
  const attached = { ...childRecord('child', 'provider'), status: 'running' as const };
  const detached = {
    ...childRecord('other-child', 'other-provider'),
    parentAppSessionId: 'other-parent',
    status: 'running' as const,
  };
  const h = createHarness([attached, detached]);

  assert.equal(h.owner.list(h.parentId)[0]?.status, 'paused');
  assert.equal(h.owner.list('other-parent')[0]?.status, 'paused');

  observe(h, {
    providerSessionId: attached.providerSessionId,
    role: 'worker',
    spawnLink: attached.spawnLink,
    status: 'running',
  });

  assert.equal(h.owner.list(h.parentId)[0]?.status, 'running');
});

test('a child counts as working only while it has work in flight', async () => {
  const restoredPending = {
    ...childRecord('pending', 'provider-pending'),
    status: 'pending' as const,
  };
  const busy = childRecord('busy', 'provider-busy');
  const h = createHarness([restoredPending, busy]);
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'paused');
  assert.equal(h.owner.counts().working, 0);

  const release = await keepChildBusy(h, busy);
  assert.equal(h.owner.counts().working, 1);
  await release();
  assert.equal(h.owner.counts().working, 0);

  observe(h, {
    providerSessionId: restoredPending.providerSessionId,
    role: 'worker',
    transcriptAvailable: false,
    status: 'pending',
  });
  assert.equal(h.owner.counts().working, 1);

  observe(h, {
    providerSessionId: 'provider-new',
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: 'tool-new' },
    transcriptAvailable: false,
    modelId: 'model-default',
  });
  const children = h.owner.list(h.parentId);
  assert.equal(children.length, 3);
  assert.equal(children.at(-1)?.status, 'pending');
  assert.equal(h.owner.counts().working, 2);
});

test('completed child under a live parent opens only as history', async () => {
  const record = { ...childRecord('child', 'provider'), status: 'completed' as const };
  const h = createHarness([record]);

  await h.owner.open({
    type: 'child.open',
    parentAppSessionId: h.parentId,
    childSessionId: record.childSessionId,
    requestId: 'history-open',
  });
  await h.owner.send(record, 'must not resurrect');

  assert.equal(recorded(h, 'runtime', 'loadSession'), false);
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'completed');
  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'child.updated' &&
        event.requestId === 'history-open' &&
        event.access === 'history',
    ),
    true,
  );
});

test('missing child history does not block provider hydration', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { missReplayChildOnce: true });
  await h.open(record);

  assert.equal(h.owner.compactionRetuneTargets().length, 1);
  assert.equal(recorded(h, 'runtime', 'loadSession'), true);
  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'child.updated' &&
        event.requestId === 'open-child' &&
        event.access === 'ready',
    ),
    true,
  );
  assert.equal(
    h.events.some((event) => event.type === 'child.error' && event.requestId === 'open-child'),
    false,
  );
  assert.equal(h.target(record.childSessionId).providerSessionId, record.providerSessionId);
});

test('completion during a live stream rejects queued resurrection', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  const gate = runtime.deferNextStream();
  const active = h.owner.send(record, 'active turn');
  await runtime.waitForPrompts(1);
  await h.owner.send(record, 'queued before completion');

  observe(h, {
    providerSessionId: 'provider',
    role: 'worker',
    status: 'completed',
  });
  gate.resolve();
  await active;

  assert.deepEqual(runtime.prompts, ['active turn']);
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'completed');
  assert.equal(recorded(h, 'cleanup', 'session.close', record.providerSessionId), true);
});

test('completion during automatic compaction discards queued resurrection', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const captured = await queueForAutomaticSettlement(h, record.childSessionId);

  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'worker',
    status: 'completed',
  });
  h.owner.settleAutomatic(captured.settlement);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(captured.runtime.prompts, []);
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'completed');
  assert.equal(recorded(h, 'cleanup', 'session.close'), true);
});

test('turn setup failures settle cleanly and permit the next send', async () => {
  for (const failDriveSetup of ['beginTurn', 'commit', 'startPolling'] as const) {
    const record = childRecord('child', 'provider');
    const h = createHarness([record], { failDriveSetup });
    const runtime = await h.open(record);

    await h.owner.send(record, `fail during ${failDriveSetup}`);

    assert.deepEqual(runtime.prompts, [], failDriveSetup);
    assert.equal(h.owner.list(h.parentId)[0]?.status, 'paused', failDriveSetup);
    assert.equal(recorded(h, 'cleanup', 'context.stopPolling'), true, failDriveSetup);
    assert.equal(
      h.events.some(
        (event) =>
          event.type === 'child.error' &&
          event.operation === 'send' &&
          event.message === `${failDriveSetup} failed`,
      ),
      true,
      failDriveSetup,
    );

    await h.owner.send(record, `recover after ${failDriveSetup}`);
    assert.deepEqual(runtime.prompts, [`recover after ${failDriveSetup}`], failDriveSetup);
    assert.equal(h.owner.list(h.parentId)[0]?.status, 'paused', failDriveSetup);
  }
});

test('child settlement stops polling and returns idle when streaming persistence fails', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { failSettleStreamingOnce: true });
  const runtime = await h.open(record);
  runtime.nextStreamError = new Error('stream failed');
  h.sequence.length = 0;

  await h.owner.send(record, 'fail after output');

  assert.deepEqual(h.sequence, [
    'timeline.flushStreaming',
    'child.error:child.send_failed',
    'timeline.settleStreaming',
    'child.error:child.transcript_persist_failed',
    'context.stopPolling',
  ]);
  assert.equal(h.owner.list(h.parentId)[0]?.status, 'paused');
});

test('completed child publication waits for durability recovery', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { deferDurabilityForStatus: 'completed' });
  await h.open(record);
  h.events.length = 0;

  observe(h, {
    role: 'worker',
    providerSessionId: 'provider',
    status: 'completed',
  });

  assert.equal(h.owner.list(h.parentId)[0]?.status, 'completed');
  assert.equal(
    h.events.some((event) => event.type === 'session.child' && event.child.status === 'completed'),
    false,
  );

  h.owner.retryPendingDurability();
  assert.equal(
    h.events.some((event) => event.type === 'session.child' && event.child.status === 'completed'),
    true,
  );
});

test('completion rejects a stale role observation, whether queued behind settings or after it', async () => {
  for (const order of ['queued behind settings', 'after completion'] as const) {
    const record = childRecord('child', 'provider');
    const h = createHarness([record]);
    const runtime = await h.open(record);
    h.events.length = 0;
    const observeStaleRole = () =>
      observe(h, {
        providerSessionId: record.providerSessionId,
        role: 'validator',
        ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
      });
    const complete = () =>
      observe(h, { providerSessionId: 'provider', role: 'worker', status: 'completed' });

    if (order === 'queued behind settings') {
      const gate = runtime.deferNextUpdateSettings();
      const update = updateModel(h, record, 'stale-model');
      await new Promise<void>((resolve) => setImmediate(resolve));
      observeStaleRole();
      complete();
      gate.resolve();
      await update;
    } else {
      complete();
      observeStaleRole();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(h.owner.list(h.parentId)[0]?.status, 'completed', order);
    assert.equal(h.owner.list(h.parentId)[0]?.role, 'worker', order);
    assert.equal(
      h.events.some(
        (event) =>
          event.type === 'session.child' &&
          (event.child.role === 'validator' || event.child.status === 'running'),
      ),
      false,
      order,
    );
  }
});

test('repeated child observations publish only new task prompts', () => {
  const record = childRecord('child', 'provider');
  const observePrompt = (h: Harness, prompt?: string, transcriptHasPrompt = false) =>
    observe(h, {
      transcriptHasPrompt,
      providerSessionId: record.providerSessionId,
      role: record.role,
      ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
      ...(prompt ? { prompt } : {}),
    });
  const publishedPrompts = (h: Harness) =>
    h.calls
      .filter((call) => call.target === 'protocol' && call.method === 'timeline.prompt')
      .map((call) => call.args[1]);

  const streamed = createHarness([record]);
  observePrompt(streamed, 'first prompt');
  observePrompt(streamed);
  observePrompt(streamed, 'first prompt');
  observePrompt(streamed, 'changed prompt');
  assert.deepEqual(publishedPrompts(streamed), ['first prompt', 'changed prompt']);

  const ownRecord = createHarness([record]);
  observePrompt(ownRecord, 'first prompt', true);
  assert.deepEqual(publishedPrompts(ownRecord), []);
});

test('a repeated same-provider observation preserves in-flight compaction and settings settlement', async () => {
  const record = childRecord('child', 'provider');
  const repeat = (h: Harness) =>
    observe(h, {
      providerSessionId: record.providerSessionId,
      role: record.role,
      ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
    });

  const compacting = createHarness([record]);
  const compactingRuntime = await compacting.open(record);
  const target = compacting.target(record.childSessionId);
  const captured = settlement(target);
  target.setAutoCompacting(true);
  await compacting.owner.send(record, 'queued after compaction');
  repeat(compacting);
  compacting.owner.settleAutomatic(captured);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(compactingRuntime.prompts, ['queued after compaction']);

  const updating = createHarness([record]);
  const updatingRuntime = await updating.open(record);
  const gate = updatingRuntime.deferNextUpdateSettings();
  const update = updateModel(updating, record, 'accepted-model');
  await new Promise<void>((resolve) => setImmediate(resolve));
  repeat(updating);
  gate.resolve();
  await update;
  assert.equal(updating.owner.list(updating.parentId)[0]?.modelId, 'accepted-model');
});

test('changed role is serialized after accepted in-flight settings', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  h.events.length = 0;
  const gate = runtime.deferNextUpdateSettings();
  const update = updateModel(h, record, 'accepted-model');
  await new Promise<void>((resolve) => setImmediate(resolve));

  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'validator',
    ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
  });
  assert.equal(h.owner.list(h.parentId)[0]?.role, 'worker');
  assert.equal(
    h.events.some((event) => event.type === 'session.child' && event.child.role === 'validator'),
    false,
  );

  gate.resolve();
  await update;
  await new Promise<void>((resolve) => setImmediate(resolve));

  const published = h.events
    .filter((event) => event.type === 'session.child')
    .map((event) => [event.child.role, event.child.modelId]);
  assert.deepEqual(published, [
    ['worker', 'accepted-model'],
    ['validator', 'accepted-model'],
  ]);
  assert.equal(h.owner.list(h.parentId)[0]?.role, 'validator');
  assert.equal(recorded(h, 'cleanup', 'session.close'), false);
});

test('changed role cancels and invalidates its captured automatic target', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  await h.open(record);
  const target = h.target(record.childSessionId);
  const captured = settlement(target);
  target.setAutoCompacting(true);

  observe(h, {
    providerSessionId: record.providerSessionId,
    role: 'validator',
    ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.owner.settleAutomatic(captured);

  assert.equal(target.isCurrent(), false);
  assert.equal(target.isAutoCompacting(), false);
  assert.equal(h.target(record.childSessionId).isAutoCompacting(), false);
  assert.equal(recorded(h, 'cleanup', 'session.close'), false);
});

test('stale automatic callbacks cannot mutate newer turn or configuration state', async () => {
  for (const kind of ['turn', 'configuration'] as const) {
    const record = childRecord('child', 'provider');
    const h = createHarness([record]);
    const runtime = await h.open(record);
    const stale = h.target(record.childSessionId);
    let turn: Promise<void> | undefined;
    let gate: StreamGate | undefined;
    if (kind === 'turn') {
      gate = runtime.deferNextStream();
      turn = h.owner.send(record, 'advance turn');
      await runtime.waitForPrompts(1);
    } else {
      await updateModel(h, record, 'model-new');
    }

    stale.setAutoCompacting(true);
    assert.equal(stale.isAutoCompacting(), false, kind);
    assert.equal(stale.isStreaming(), false, kind);
    assert.equal(h.target(record.childSessionId).isAutoCompacting(), false, kind);
    gate?.resolve();
    await turn;
  }
});

test('queued settings admitted to an old runtime cannot cross provider replacement', async () => {
  const record = childRecord('child', 'provider-old');
  const h = createHarness([record]);
  const original = await h.open(record);
  const firstGate = original.deferNextUpdateSettings();
  const first = updateModel(h, record, 'stale-first');
  await original.waitForSettings(1);
  const second = updateModel(h, record, 'stale-second');

  observe(h, {
    providerSessionId: 'provider-new',
    role: 'worker',
    spawnLink: { kind: 'tool-use', id: `tool-${record.childSessionId}` },
  });
  const replacementRecord = { ...record, providerSessionId: 'provider-new' };
  const replacementSession = new FakeFactorySession('provider-new', {}, h.calls);
  const replacing = h.open(replacementRecord, replacementSession);
  await Promise.resolve();

  assert.equal(recorded(h, 'cleanup', 'session.close', 'provider-old'), false);
  assert.equal(replacementSession.settings.length, 0);

  firstGate.resolve();
  await Promise.all([first, second, replacing]);

  assert.deepEqual(
    original.settings.map((settings) => settings.modelId),
    ['stale-first'],
  );
  assert.deepEqual(replacementSession.settings, []);
  assert.ok(
    h.calls.findIndex((call) => call.target === 'provider' && call.method === 'updateSettings') <
      h.calls.findIndex((call) => call.target === 'cleanup' && call.method === 'session.close'),
  );
  assert.equal(h.owner.list(h.parentId)[0]?.modelId, 'model-default');
});

test('rapid provider replacements retire every intermediate identity', async () => {
  const record = childRecord('child', 'provider-a');
  const h = createHarness([record]);
  const original = await h.open(record);
  const settingsGate = original.deferNextUpdateSettings();
  const update = updateModel(h, record, 'accepted-before-replacement');
  await original.waitForSettings(1);

  for (const providerSessionId of ['provider-b', 'provider-c'])
    observe(h, {
      providerSessionId,
      role: 'worker',
      ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
    });
  observe(h, {
    providerSessionId: 'provider-b',
    role: 'validator',
    ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
  });
  settingsGate.resolve();
  await update;
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(
    h.history.childSession(h.parentId, record.childSessionId)?.providerSessionId,
    'provider-c',
  );
  assert.deepEqual(
    h.history.childSession(h.parentId, record.childSessionId)?.previousProviderSessionIds,
    ['provider-a', 'provider-b'],
  );
  assert.equal(h.owner.list(h.parentId)[0]?.role, 'worker');
  await h.owner.loadHistory({
    type: 'child.loadHistory',
    parentAppSessionId: h.parentId,
    childSessionId: record.childSessionId,
  });
  const historyCall = h.calls.findLast(
    (call) => call.target === 'protocol' && call.method === 'timeline.loadChildHistory',
  );
  const historyRequest = historyCall?.args[0];
  assert.ok(isChildHistoryRequest(historyRequest));
  assert.deepEqual(historyRequest.childProviderSessionIds, [
    'provider-a',
    'provider-b',
    'provider-c',
  ]);
  const replacement = { ...record, providerSessionId: 'provider-c' };
  await h.open(replacement, new FakeFactorySession('provider-c', {}, h.calls));
  const before = mutationCount(h);
  const listedBefore = h.owner.list(h.parentId);
  const observed = observe(h, {
    providerSessionId: 'provider-b',
    role: 'validator',
    ...(record.spawnLink ? { spawnLink: record.spawnLink } : {}),
  });

  const completed = observe(h, {
    providerSessionId: 'provider-a',
    role: 'worker',
    status: 'completed',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(observed, undefined);
  assert.equal(completed, undefined);
  assert.equal(mutationCount(h), before);
  assert.deepEqual(h.owner.list(h.parentId), listedBefore);
  assert.equal(h.target(record.childSessionId).providerSessionId, 'provider-c');
});

function isChildHistoryRequest(value: unknown): value is { childProviderSessionIds: unknown } {
  return (
    typeof value === 'object' && value !== null && Object.hasOwn(value, 'childProviderSessionIds')
  );
}

test('missing child history uses the loadHistory operation for visible retry feedback', async () => {
  const h = createHarness([]);

  await h.owner.loadHistory({
    type: 'child.loadHistory',
    parentAppSessionId: h.parentId,
    childSessionId: 'missing-child',
  });

  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'child.error' &&
        event.childSessionId === 'missing-child' &&
        event.operation === 'loadHistory' &&
        event.code === 'child.not_in_session',
    ),
    true,
  );
});

test('runtime close invalidates immediately and waits for in-flight settings teardown', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  const settingsGate = runtime.deferNextUpdateSettings();
  const update = updateModel(h, record, 'stale-model');
  await runtime.waitForSettings(1);

  const closing = h.owner.close(record);
  await Promise.resolve();
  assert.equal(h.owner.compactionRetuneTargets().length, 0);
  assert.equal(recorded(h, 'cleanup', 'context.forgetChild'), true);
  assert.equal(recorded(h, 'cleanup', 'compaction.forgetChild'), true);
  assert.equal(recorded(h, 'cleanup', 'context.stopPolling'), true);
  assert.equal(recorded(h, 'cleanup', 'session.close'), false);

  settingsGate.resolve();
  await Promise.all([update, closing]);
  await h.owner.close(record);

  assert.equal(
    h.calls.filter((call) => call.target === 'cleanup' && call.method === 'session.close').length,
    1,
  );
  assert.equal(h.owner.list(h.parentId)[0]?.modelId, 'model-default');
});

test('closing a streaming child invalidates the turn before settlement finishes', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { deferSettleStreamingOnce: true });
  const runtime = await h.open(record);
  runtime.queueStreamEvents([assistantTextDelta('late output')]);
  const streamGate = runtime.deferNextStream();
  const sending = h.owner.send(record, 'stream output');
  await runtime.waitForPrompts(1);
  const appliedBeforeClose = h.calls.filter(
    (call) => call.target === 'protocol' && call.method === 'stream.apply',
  ).length;

  const closing = h.owner.close(record);
  await new Promise<void>((resolve) => setImmediate(resolve));
  streamGate.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(
    h.calls.filter((call) => call.target === 'protocol' && call.method === 'stream.apply').length,
    appliedBeforeClose,
    'a provider event behind the settlement wait must not apply to the closing runtime',
  );

  h.settleStreamingGate?.resolve();
  await Promise.all([closing, sending]);
});

test('closing a streaming child settles buffered output during runtime cleanup', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  const streamGate = runtime.deferNextStream();
  const sending = h.owner.send(record, 'stream output');
  await runtime.waitForPrompts(1);
  h.sequence.length = 0;

  const closeGate = runtime.deferNextClose();
  const closing = h.owner.close(record);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(h.sequence, ['timeline.settleStreaming', 'context.stopPolling']);

  closeGate.resolve();
  streamGate.resolve();
  await Promise.all([closing, sending]);
});

test('capacity eviction blocks victim reopen until old provider close settles', async () => {
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], { maxOpenSessions: 1 });
  const firstRuntime = await h.open(first);
  const closeGate = firstRuntime.deferNextClose();
  h.runtime.loadQueue.set('provider-second', [
    new FakeFactorySession('provider-second', {}, h.calls),
  ]);
  h.runtime.loadQueue.set('provider-first', [
    new FakeFactorySession('provider-first', {}, h.calls),
  ]);

  const openingSecond = h.owner.open({
    type: 'child.open',
    parentAppSessionId: h.parentId,
    childSessionId: second.childSessionId,
    requestId: 'open-second',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const reopeningFirst = h.owner.open({
    type: 'child.open',
    parentAppSessionId: h.parentId,
    childSessionId: first.childSessionId,
    requestId: 'reopen-first',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(
    h.calls
      .filter((call) => call.target === 'runtime' && call.method === 'loadSession')
      .map((call) => call.args[0]),
    ['provider-first'],
  );

  closeGate.resolve();
  await Promise.all([openingSecond, reopeningFirst]);
  const oldClose = h.calls.findIndex(
    (call) =>
      call.target === 'cleanup' &&
      call.method === 'session.close' &&
      call.args[0] === 'provider-first',
  );
  const laterLoad = h.calls.findIndex(
    (call, index) => index > oldClose && call.target === 'runtime' && call.method === 'loadSession',
  );
  assert.ok(oldClose >= 0);
  assert.ok(laterLoad > oldClose);
});

test('late notification after child close cannot publish, mutate, or rearm compaction', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  const automatic = h.target(record.childSessionId);
  automatic.setAutoCompacting(true);
  const deliverLate = runtime.captureNotification({
    type: 'droid_working_state_changed',
    newState: 'streaming',
  });
  const closeGate = runtime.deferNextClose();
  const closing = h.owner.close(record);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const callsBefore = h.calls.length;
  const eventsBefore = h.events.length;
  const summaryBefore = h.owner.list(h.parentId);
  assert.doesNotThrow(deliverLate);
  assert.equal(h.calls.length, callsBefore);
  assert.equal(h.events.length, eventsBefore);
  assert.deepEqual(h.owner.list(h.parentId), summaryBefore);
  assert.equal(automatic.isAutoCompacting(), false);

  closeGate.resolve();
  await closing;
});

test('interrupt waits for the active iterator before starting the next child turn', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  const firstGate = runtime.deferNextStream();
  const first = h.owner.send(record, 'first');
  await runtime.waitForPrompts(1);

  await h.owner.interrupt(record);
  await h.owner.send(record, 'second');
  assert.deepEqual(runtime.prompts, ['first']);

  firstGate.resolve();
  await first;
  await runtime.waitForPrompts(2);
  assert.deepEqual(runtime.prompts, ['first', 'second']);
});

test('interrupt rejection publishes an exact child error without failing the parent command', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const runtime = await h.open(record);
  h.events.length = 0;
  const gate = runtime.deferNextInterrupt();
  const interrupting = h.owner.interrupt(record);
  gate.reject(new Error('provider interrupt rejected'));

  await assert.doesNotReject(interrupting);
  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'child.error' &&
        event.parentAppSessionId === record.parentAppSessionId &&
        event.childSessionId === record.childSessionId &&
        event.operation === 'interrupt' &&
        event.code === 'child.interrupt_failed' &&
        event.message === 'provider interrupt rejected',
    ),
    true,
  );
});

test('stale interrupt and turn settlement cannot make a replacement turn idle', async () => {
  for (const kind of ['interrupt', 'settlement'] as const) {
    const record = childRecord('child', 'provider-old');
    const h = createHarness([record]);
    const oldRuntime = await h.open(record);
    let stale: Promise<void>;
    let releaseStale: StreamGate;
    if (kind === 'interrupt') {
      releaseStale = oldRuntime.deferNextInterrupt();
      stale = h.owner.interrupt(record);
    } else {
      releaseStale = oldRuntime.deferNextStream();
      stale = h.owner.send(record, 'old turn');
      await oldRuntime.waitForPrompts(1);
    }

    observe(h, {
      providerSessionId: 'provider-new',
      role: 'worker',
      spawnLink: { kind: 'tool-use', id: `tool-${record.childSessionId}` },
    });
    const replacementRecord = { ...record, providerSessionId: 'provider-new' };
    const replacement = await h.open(
      replacementRecord,
      new FakeFactorySession('provider-new', {}, h.calls),
    );
    const activeGate = replacement.deferNextStream();
    const active = h.owner.send(record, 'replacement turn');
    await replacement.waitForPrompts(1);

    h.sequence.length = 0;
    releaseStale.resolve();
    await stale;
    if (kind === 'settlement') assert.deepEqual(h.sequence, []);
    await h.owner.send(record, 'must queue');
    assert.deepEqual(replacement.prompts, ['replacement turn'], kind);

    activeGate.resolve();
    await active;
  }
});

test('one child cleanup failure cannot block sibling provider close', async () => {
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], { failForgetChild: 'first' });
  await h.open(first);
  await h.open(second);
  h.calls.length = 0;

  await h.owner.closeParent(h.parentId);

  assert.deepEqual(
    h.calls
      .filter((call) => call.target === 'cleanup' && call.method === 'session.close')
      .map((call) => call.args[0])
      .sort(),
    ['provider-first', 'provider-second'],
  );
});

test('live runtime budget queues overflow children instead of reporting them as running', async () => {
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], { maxOpenSessions: 4, maxLiveRuntimes: 1 });
  const releaseFirst = await keepChildBusy(h, first);

  const secondSession = await h.open(second);
  const queued = h.owner.list(h.parentId).find((child) => child.childSessionId === 'second');
  assert.equal(queued?.queued, true);
  assert.notEqual(queued?.status, 'running');
  assert.equal(h.owner.counts().live, 1);
  assert.equal(h.owner.counts().queued, 1);
  assert.equal(
    h.events.some((event) => event.type === 'child.error' && event.code === 'child.open_failed'),
    false,
  );
  assert.equal(
    Object.hasOwn(
      h.history.childSessions(h.parentId).find((child) => child.childSessionId === 'second') ?? {},
      'queued',
    ),
    false,
  );

  await h.owner.send(
    { parentAppSessionId: h.parentId, childSessionId: second.childSessionId },
    'queued send',
  );
  await h.owner.send(
    { parentAppSessionId: h.parentId, childSessionId: second.childSessionId },
    'queued second',
  );

  await releaseFirst();
  for (let i = 0; i < 12 && secondSession.prompts.length < 2; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  assert.equal(h.owner.counts().queued, 0);
  assert.equal(h.owner.counts().live, 1);
  const opened = h.owner.list(h.parentId).find((child) => child.childSessionId === 'second');
  assert.equal(Boolean(opened?.queued), false);
  assert.deepEqual(secondSession.prompts, ['queued send', 'queued second']);
});

test('interrupting a queued child drops its buffered sends and opens nothing until re-prompted', async () => {
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], { maxOpenSessions: 4, maxLiveRuntimes: 1 });
  const releaseFirst = await keepChildBusy(h, first);
  const secondSession = await h.open(second);
  const secondRef = { parentAppSessionId: h.parentId, childSessionId: second.childSessionId };
  await h.owner.send(secondRef, 'cancelled while queued');
  await h.owner.interrupt(secondRef);
  const interrupted = h.owner.list(h.parentId).find((child) => child.childSessionId === 'second');
  assert.equal(h.owner.counts().queued, 0);
  assert.equal(interrupted?.queued, undefined);
  assert.notEqual(interrupted?.status, 'running');

  await releaseFirst();
  assert.deepEqual(secondSession.prompts, []);
  assert.equal(recorded(h, 'runtime', 'loadSession', 'provider-second'), false);

  await h.owner.send(secondRef, 'new prompt');
  await secondSession.waitForPrompts(1);
  assert.deepEqual(secondSession.prompts, ['new prompt']);
});
test('interrupt during in-flight admission delivers nothing', async () => {
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], { maxOpenSessions: 4, maxLiveRuntimes: 1 });
  const releaseFirst = await keepChildBusy(h, first);
  const secondSession = await h.open(second);
  await h.owner.send(
    { parentAppSessionId: h.parentId, childSessionId: second.childSessionId },
    'cancelled during admission',
  );
  const loadGate = h.runtime.deferNextLoad();
  await releaseFirst();
  await h.runtime.waitForLoad('provider-second');
  await h.owner.interrupt({
    parentAppSessionId: h.parentId,
    childSessionId: second.childSessionId,
  });
  loadGate.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const reported = h.owner.list(h.parentId).find((child) => child.childSessionId === 'second');
  assert.deepEqual(secondSession.prompts, []);
  assert.equal(reported?.queued, undefined);
  assert.notEqual(reported?.status, 'running');
  assert.equal(h.owner.counts().queued, 0);
});

test('an open abandoned after its provider loaded leaves no tracked process', async () => {
  // The context-limit lookup fails after the provider loaded: the open throws,
  // closes the provisional session, and never installs a runtime. Nothing will
  // ever call `closeRuntime` for it, so nothing may have been tracked.
  const abandoned = childRecord('abandoned', 'provider-abandoned');
  const healthy = childRecord('healthy', 'provider-healthy');
  const h = createHarness([abandoned, healthy], { failResolveLimitOnce: true });
  h.runtime.processIds.set('provider-abandoned', 811);
  h.runtime.processIds.set('provider-healthy', 822);

  await h.open(abandoned);

  assert.ok(h.sequence.includes('child.error:child.open_failed'));
  assert.deepEqual(
    h.calls.filter((call) => call.method.startsWith('processes.')),
    [],
  );

  // An open that reaches the install point is still tracked, under the parent.
  await h.open(healthy);

  assert.deepEqual(
    h.calls.filter((call) => call.method.startsWith('processes.')).map((call) => call.args),
    [['parent', 822]],
  );
});

test('a settled child idle past the budget releases its provider session', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  h.runtime.processIds.set('provider', 811);
  await h.open(record);
  assert.equal(h.owner.counts().live, 1);

  h.advanceClock(5 * 60_000 - 1);
  await h.owner.retireIdleRuntimes();
  assert.equal(h.owner.counts().live, 1, 'the budget must not expire early');

  h.advanceClock(1);
  await h.owner.retireIdleRuntimes();

  assert.equal(h.owner.counts().live, 0);
  assert.deepEqual(
    h.calls
      .filter((call) => call.method.startsWith('processes.') || call.method === 'session.close')
      .map((call) => [call.method, ...call.args]),
    [
      ['processes.track', 'parent', 811],
      ['processes.adopt', 'parent', 811],
      ['session.close', 'provider'],
      ['processes.untrack', 811],
    ],
  );
  assert.equal(
    h.events.some((event) => event.type === 'session.child' && !event.runtimeAvailable),
    true,
    'the client must learn the runtime is gone',
  );
  assert.equal(
    h.calls.some((call) => call.target === 'protocol' && call.method === 'timeline.status'),
    false,
    'releasing a runtime must not write a row into the Task',
  );
});

test('failed child adoption retains the old provider for retry without closing its replacement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const record = childRecord('child', 'provider');
  let attempts = 0;
  const h = createHarness([record], {
    adoptDescendants: () => Promise.resolve(++attempts > 1),
  });
  h.runtime.processIds.set('provider', 811);
  await h.open(record);
  const oldTarget = h.target(record.childSessionId);

  await h.owner.close(record);

  assert.equal(oldTarget.isCurrent(), false);
  assert.equal(h.owner.counts().live, 0);
  assert.equal(
    h.calls.some((call) => call.method === 'session.close'),
    false,
  );
  assert.equal(
    h.calls.some((call) => call.method === 'processes.untrack'),
    false,
  );

  h.runtime.processIds.set('provider', 822);
  const replacement = await h.open(record);
  h.advanceClock(5_000);
  t.mock.timers.tick(5_000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(attempts, 2);
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'processes.untrack').map((call) => call.args),
    [[811]],
  );
  assert.equal(h.target(record.childSessionId).session, replacement);
  assert.equal(h.owner.counts().live, 1);
  await h.owner.closeParent(h.parentId);
});

test('a workflow that ends says so for the agents that had already finished', () => {
  const h = createHarness([], { parentProvider: 'claude' });
  const agent = { providerSessionId: 'agent', role: 'worker' as const, modelId: 'model' };
  observe(h, { ...agent, status: 'completed', groupRunning: true });
  h.events.length = 0;

  observe(h, { ...agent, status: 'completed', groupRunning: false });

  const last = h.events.findLast((event) => event.type === 'session.child');
  assert.equal(last?.child.status, 'completed');
  assert.equal(last.child.groupRunning, undefined);
});

test('closing a chat reports the agents still working in it as stopped', async () => {
  const h = createHarness([]);
  observe(h, {
    providerSessionId: 'provider-worker',
    role: 'worker',
    status: 'running',
    groupRunning: true,
  });
  h.events.length = 0;

  await h.owner.closeParent(h.parentId);

  const last = h.events.findLast((event) => event.type === 'session.child');
  assert.equal(last?.child.status, 'paused');
  assert.equal(last.child.groupRunning, undefined);
});

test('parent close drains a retired child whose provider close failed', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  h.runtime.processIds.set('provider', 811);
  const runtime = await h.open(record);
  runtime.nextCloseError = new Error('close failed');
  await h.owner.close(record);
  assert.equal(
    h.calls.some((call) => call.method === 'processes.untrack'),
    false,
  );

  await h.owner.closeParent(h.parentId);

  assert.equal(h.calls.filter((call) => call.method === 'session.close').length, 2);
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'processes.untrack').map((call) => call.args),
    [[811]],
  );
});

test('failed retirement keeps its capacity occupied until cleanup admits the next child', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const third = childRecord('third', 'provider-third');
  let canAdopt = false;
  const h = createHarness([first, second, third], {
    maxOpenSessions: 1,
    adoptDescendants: () => Promise.resolve(canAdopt),
  });
  t.after(() => h.owner.shutdown());
  h.runtime.processIds.set('provider-first', 811);
  await h.open(first);
  await h.open(second);
  await h.open(third);

  const loadedProviders = () =>
    h.calls.filter((call) => call.method === 'loadSession').map((call) => call.args[0]);
  assert.deepEqual(loadedProviders(), ['provider-first']);
  assert.equal(h.owner.counts().queued, 2);

  canAdopt = true;
  h.advanceClock(5_000);
  t.mock.timers.tick(5_000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(loadedProviders(), ['provider-first', 'provider-second']);
  assert.equal(h.owner.counts().live, 1);
  assert.equal(h.owner.counts().queued, 1);
});

test('an exited child provider releases queued capacity when adoption cannot succeed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = childRecord('first', 'provider-first');
  const second = childRecord('second', 'provider-second');
  const h = createHarness([first, second], {
    maxOpenSessions: 1,
    adoptDescendants: () => Promise.resolve(false),
  });
  t.after(() => h.owner.shutdown());
  h.runtime.processIds.set('provider-first', 811);
  const provider = await h.open(first);
  await h.open(second);
  assert.equal(h.owner.counts().queued, 1);

  // The exact process exited, but the runtime retains its historical PID.
  const isProcessAlive = h.runtime.isProcessAlive.bind(h.runtime);
  t.mock.method(
    h.runtime,
    'isProcessAlive',
    (session: FactorySession) => session !== provider && isProcessAlive(session),
  );
  h.advanceClock(5_000);
  t.mock.timers.tick(5_000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(
    h.calls.filter((call) => call.method === 'loadSession').map((call) => call.args[0]),
    ['provider-first', 'provider-second'],
  );
  assert.equal(h.owner.counts().live, 1);
  assert.equal(h.owner.counts().queued, 0);
});

test('shutdown drains deferred providers after their parent was removed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  h.runtime.processIds.set('provider', 811);
  const runtime = await h.open(record);
  const close = runtime.close.bind(runtime);
  let attempts = 0;
  t.mock.method(runtime, 'close', async () => {
    if (++attempts < 3) throw new Error('provider close unavailable');
    await close();
  });

  await assert.rejects(h.owner.closeParent(h.parentId), /Could not close every child provider/);
  assert.equal(h.owner.counts().total, 0);
  await h.owner.shutdown();

  assert.equal(attempts, 3);
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'processes.untrack').map((call) => call.args),
    [[811]],
  );
  h.advanceClock(5_000);
  t.mock.timers.tick(5_000);
  assert.equal(attempts, 3);
});

test('parent close waits for pending child adoption without reviving the child', async () => {
  const record = childRecord('child', 'provider');
  let finishAdoption: () => void = () => undefined;
  const h = createHarness([record], {
    adoptDescendants: (isCurrent) =>
      new Promise<boolean>((resolve) => {
        finishAdoption = () => resolve(isCurrent());
      }),
  });
  h.runtime.processIds.set('provider', 811);
  await h.open(record);
  const closing = h.owner.close(record);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const closingParent = h.owner.closeParent(h.parentId);
  finishAdoption();
  await Promise.all([closing, closingParent]);

  assert.equal(h.owner.counts().live, 0);
  assert.equal(h.calls.filter((call) => call.method === 'session.close').length, 1);
  assert.equal(h.calls.filter((call) => call.method === 'processes.untrack').length, 1);
});

test('a child is retired only once its turn settled and its result reached history', async () => {
  const record = childRecord('child', 'provider');
  const working = createHarness([record], { childRuntimeIdleMs: 0 });
  const runtime = await working.open(record);
  const gate = runtime.deferNextStream();
  const sending = working.owner.send(record, 'still working');
  await new Promise<void>((resolve) => setImmediate(resolve));

  await working.owner.retireIdleRuntimes();
  assert.equal(working.owner.counts().live, 1);
  assert.equal(
    recorded(working, 'cleanup', 'session.close'),
    false,
    'a streaming child must keep its provider session',
  );

  gate.resolve();
  await sending;
  await working.owner.retireIdleRuntimes();
  assert.equal(working.owner.counts().live, 0);

  const undelivered = createHarness([record], { childRuntimeIdleMs: 0 });
  await undelivered.open(record);
  // Fail the settlement write once, so the turn's result exists but has not
  // reached history yet.
  const upsert = undelivered.history.upsertChildSession.bind(undelivered.history);
  undelivered.history.upsertChildSession = (child) => {
    const durable = upsert(child);
    if (child.status !== 'paused') return durable;
    undelivered.history.upsertChildSession = upsert;
    return false;
  };
  await undelivered.owner.send(record, 'produce a result');

  await undelivered.owner.retireIdleRuntimes();
  assert.equal(
    undelivered.owner.counts().live,
    1,
    'an undelivered result must hold the runtime open',
  );

  undelivered.owner.retryPendingDurability();
  await undelivered.owner.retireIdleRuntimes();
  assert.equal(undelivered.owner.counts().live, 0);
});

test('child usage accumulates cumulative provider series across reopen and replacement', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record]);
  const usage = (tokensIn: number, tokensOut: number) => ({ tokensIn, tokensOut });
  const tokensUsed = () => h.owner.list(h.parentId)[0]?.tokensUsed;
  await h.open(record);

  assert.equal(h.owner.recordUsage(h.parentId, 'provider', usage(40, 30)), true);
  assert.equal(tokensUsed(), 70);
  await h.owner.close(record);

  await h.open(record, new FakeFactorySession('provider', {}, h.calls));
  assert.equal(h.owner.recordUsage(h.parentId, 'provider', usage(50, 35)), true);
  assert.equal(tokensUsed(), 85);

  observe(h, {
    providerSessionId: 'provider-new',
    role: 'worker',
    spawnLink: record.spawnLink,
    modelId: 'model-default',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await h.open(
    { ...record, providerSessionId: 'provider-new' },
    new FakeFactorySession('provider-new', {}, h.calls),
  );
  assert.equal(h.owner.recordUsage(h.parentId, 'provider-new', usage(10, 5)), true);
  assert.equal(tokensUsed(), 100);
  assert.equal(h.owner.recordUsage(h.parentId, 'provider-new', usage(10, 5)), true);
  assert.equal(tokensUsed(), 100);
  // A late final reading for the retired series still counts what the child
  // spent; a repeat of an already-counted reading adds nothing.
  assert.equal(h.owner.recordUsage(h.parentId, 'provider', usage(46, 40)), true);
  assert.equal(tokensUsed(), 101);
  assert.equal(h.owner.recordUsage(h.parentId, 'provider', usage(46, 40)), true);
  assert.equal(tokensUsed(), 101);
});

test('a retired child reopens with its transcript and a fresh runtime', async () => {
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { childRuntimeIdleMs: 0 });
  await h.open(record);
  await h.owner.retireIdleRuntimes();
  assert.equal(h.owner.counts().live, 0);

  const before = h.calls.length;
  h.runtime.loadQueue.set('provider', [new FakeFactorySession('provider', {}, h.calls)]);
  await h.owner.open({
    type: 'child.open',
    parentAppSessionId: h.parentId,
    childSessionId: record.childSessionId,
    requestId: 'reopen',
  });

  const after = h.calls.slice(before);
  const painted = after.findIndex(
    (call) => call.target === 'protocol' && call.method === 'timeline.loadChildHistory',
  );
  const loaded = after.findIndex(
    (call) => call.target === 'runtime' && call.method === 'loadSession',
  );
  assert.ok(painted >= 0, 'the persisted transcript must be restored');
  assert.ok(loaded > painted, 'history paints before the provider session reloads');
  assert.equal(h.owner.counts().live, 1);
  assert.equal(h.owner.list(h.parentId)[0]?.transcriptAvailable, true);
});

test('opening a child arms the retirement wakeup that later releases it', async () => {
  const idleMs = 77_000;
  const record = childRecord('child', 'provider');
  const h = createHarness([record], { childRuntimeIdleMs: idleMs });
  const scheduled: (() => void)[] = [];
  const realSetTimeout = globalThis.setTimeout;
  Reflect.set(globalThis, 'setTimeout', (fn: () => void, ms: number) => {
    if (ms === idleMs) scheduled.push(fn);
    return { unref: () => undefined };
  });
  try {
    await h.open(record);
  } finally {
    Reflect.set(globalThis, 'setTimeout', realSetTimeout);
  }

  assert.equal(scheduled.length, 1, 'an opened runtime must schedule its own retirement');

  h.advanceClock(idleMs);
  scheduled[0]?.();
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(h.owner.counts().live, 0);
  assert.deepEqual(
    h.calls
      .filter((call) => call.target === 'cleanup' && call.method === 'session.close')
      .map((call) => call.args[0]),
    ['provider'],
  );
});

test('a refused completion wave is retained until acceptance and cancelled on parent close', async () => {
  let accepted = false;
  const h = createHarness([], { acceptAgentWave: () => accepted });
  const observation = {
    parentAppSessionId: h.parentId,
    providerSessionId: 'agent-1',
    role: 'worker' as const,
    modelId: 'model-default',
    transcriptAvailable: false,
    status: 'completed' as const,
  };
  h.owner.admitChildObservation(observation);
  assert.equal(h.calls.filter((call) => call.method === 'agents.waveSettled').length, 1);
  accepted = true;
  h.owner.retryAgentWave(h.parentId);
  h.owner.retryAgentWave(h.parentId);
  h.owner.admitChildObservation(observation);
  assert.equal(h.calls.filter((call) => call.method === 'agents.waveSettled').length, 2);
  accepted = false;
  h.owner.admitChildObservation({ ...observation, status: 'running' });
  h.owner.admitChildObservation(observation);
  const attempts = h.calls.filter((call) => call.method === 'agents.waveSettled').length;
  await h.owner.closeParent(h.parentId);
  accepted = true;
  h.owner.retryAgentWave(h.parentId);
  assert.equal(h.calls.filter((call) => call.method === 'agents.waveSettled').length, attempts);
});

test('a pending sibling blocks a completion wave until it settles', () => {
  const h = createHarness([childRecord('child-a', 'agent-a'), childRecord('child-b', 'agent-b')]);
  const observeAgent = (providerSessionId: string, status: 'pending' | 'running' | 'completed') =>
    observe(h, {
      providerSessionId,
      role: 'worker',
      transcriptAvailable: false,
      status,
    });
  observeAgent('agent-a', 'running');
  observeAgent('agent-b', 'pending');
  observeAgent('agent-a', 'completed');
  assert.equal(h.calls.filter((call) => call.method === 'agents.waveSettled').length, 0);
  observeAgent('agent-b', 'completed');
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'agents.waveSettled').map((call) => call.args),
    [['parent', 'Worker 1:completed,Worker 2:completed']],
  );
});

test('stopping the last agent delivers the results the others finished with', () => {
  const h = createHarness([childRecord('child-a', 'agent-a'), childRecord('child-b', 'agent-b')]);
  const observeAgent = (
    providerSessionId: string,
    status: 'running' | 'paused' | 'completed' | undefined,
  ) => observe(h, { providerSessionId, role: 'worker', status });
  observeAgent('agent-a', 'running');
  observeAgent('agent-b', 'running');
  observeAgent('agent-a', 'completed');
  observeAgent('agent-b', 'paused');
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'agents.waveSettled').map((call) => call.args),
    [['parent', 'Worker 1:completed']],
  );

  // A poll of the stopped agent names it without saying how it stands.
  observeAgent('agent-b', undefined);
  assert.equal(h.owner.list(h.parentId)[1]?.status, 'paused');
});

test('an agent that ends after it was stopped keeps the time it worked', () => {
  const h = createHarness([], { parentProvider: 'claude' });
  const agent = { providerSessionId: 'agent', role: 'worker' as const, modelId: 'model' };
  observe(h, { ...agent, status: 'running' });
  h.advanceClock(5_000);
  observe(h, { ...agent, status: 'paused' });
  const stopped = h.owner.list(h.parentId)[0];
  h.advanceClock(60_000);
  observe(h, { ...agent, status: 'completed' });

  const ended = h.owner.list(h.parentId)[0];
  assert.equal(ended?.status, 'completed');
  assert.deepEqual([ended.startedAt, ended.settledAt], [stopped?.startedAt, stopped?.settledAt]);
});

test('a terminal observation preserves its result preview across deferred delivery', () => {
  let accept = false;
  const h = createHarness([], { acceptAgentWave: () => accept });
  const observation = {
    parentAppSessionId: h.parentId,
    providerSessionId: 'agent-result',
    role: 'worker' as const,
    transcriptAvailable: false,
    modelId: 'model-default',
  };
  h.owner.admitChildObservation({ ...observation, status: 'running' });
  h.owner.admitChildObservation({
    ...observation,
    status: 'completed',
    activity: { preview: 'The race is in the compaction callback.' },
  });
  assert.equal(h.owner.list(h.parentId)[0]?.activity, undefined);
  accept = true;
  h.owner.retryAgentWave(h.parentId);
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'agents.waveSettled').map((call) => call.args),
    [
      ['parent', 'Worker 1:completed', 'The race is in the compaction callback.'],
      ['parent', 'Worker 1:completed', 'The race is in the compaction callback.'],
    ],
  );
});

test('shared-daemon child runtimes track and release background processes under their parent', async () => {
  const worker = childRecord('worker-bg', 'provider-worker-bg');
  const h = createHarness([worker]);
  const session = await h.open(worker);
  // Shared-daemon children have no per-session provider PID; background work
  // arrives via daemon notifications instead.
  session.emitNotification({
    type: 'background_processes_changed',
    capturedAtMs: 100_000,
    processes: [{ id: 'bg-1', pid: 61001, command: 'npm test -- --watch', startedAtMs: 100_000 }],
  });
  assert.deepEqual(
    h.calls
      .filter((call) => call.method.startsWith('processes.'))
      .map((call) => [call.method, ...call.args]),
    [['processes.track', 'parent', 61001]],
  );

  await h.owner.close(worker);
  assert.deepEqual(
    h.calls
      .filter((call) => call.method.startsWith('processes.'))
      .map((call) => [call.method, ...call.args]),
    [
      ['processes.track', 'parent', 61001],
      ['processes.untrack', 61001],
    ],
  );
});

test('inactivity exit preserves queued child messages and delivers them after automatic reopen', async () => {
  const providerId = 'provider-worker-inactivity-queue';
  const worker = childRecord('worker-inactivity-queue', providerId);
  const h = createHarness([worker]);
  const first = await h.open(worker);
  const firstTurnGate = first.deferNextStream();

  // Queue the reopened session that automatic recovery will load after the first exits.
  const reopened = new FakeFactorySession(providerId, { cwd: '/workspace' }, h.calls);
  reopened.queueStreamEvents([assistantTextDelta('reply-2')]);
  reopened.queueStreamEvents([assistantTextDelta('reply-3')]);
  const secondLoaded = h.runtime.waitForLoad(providerId);
  h.runtime.loadQueue.set(providerId, [reopened]);

  const identity = { parentAppSessionId: h.parentId, childSessionId: worker.childSessionId };
  const firstSend = h.owner.send(identity, 'turn-1');
  // Flush microtasks so turn-1 is streaming before queueing follow-ups.
  await Promise.resolve();
  await Promise.resolve();

  await h.owner.send(identity, 'queued-2');
  await h.owner.send(identity, 'queued-3');

  // Simulate daemon session_inactivity mid-turn: mark exited, then fail the stream.
  const timeoutError = new Error('Child timed out after 300s');
  h.runtime.emitProcessExit(first, timeoutError);
  first.nextStreamError = timeoutError;
  firstTurnGate.resolve();
  await firstSend;

  // Automatic recovery reopens the child and drains both queued sends in order.
  await secondLoaded;
  for (let i = 0; i < 40; i += 1) {
    if (reopened.prompts.length === 2 && h.owner.counts().live === 1) break;
    await Promise.resolve();
  }
  assert.deepEqual(first.prompts, ['turn-1']);
  assert.deepEqual(reopened.prompts, ['queued-2', 'queued-3']);
  assert.equal(h.owner.counts().live, 1);
  await h.owner.shutdown();
});

test('explicit close during exited-runtime recovery clears queued sends and prevents reopen', async () => {
  const providerId = 'provider-worker-close-during-recovery';
  const worker = childRecord('worker-close-recovery', providerId);
  const h = createHarness([worker]);
  const first = await h.open(worker);
  const firstTurnGate = first.deferNextStream();

  // Queue an unused replacement session so any erroneous reopen would be immediately visible.
  const reopened = new FakeFactorySession(providerId, { cwd: '/workspace' }, h.calls);
  h.runtime.loadQueue.set(providerId, [reopened]);

  const identity = { parentAppSessionId: h.parentId, childSessionId: worker.childSessionId };
  const firstSend = h.owner.send(identity, 'turn-1');
  await Promise.resolve();
  await Promise.resolve();
  await h.owner.send(identity, 'queued-before-close');

  // Block child.mutationTail on an in-flight settings update so recoverExitedRuntime
  // detaches child.runtime before awaiting cleanup.
  const settingsGate = first.deferNextUpdateSettings();
  const settingsUpdate = h.owner.updateSettings({
    type: 'child.updateSettings',
    ...identity,
    modelId: 'next-model',
  });
  await Promise.resolve();

  const timeoutError = new Error('Child timed out after 300s');
  h.runtime.emitProcessExit(first, timeoutError);
  first.nextStreamError = timeoutError;
  firstTurnGate.resolve();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();

  // Close arrives after recoverExitedRuntime detached child.runtime but before settingsUpdate finishes.
  const closing = h.owner.close(identity);
  settingsGate.resolve();
  await Promise.all([firstSend, settingsUpdate, closing]);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(h.owner.counts().live, 0, 'explicitly closed child must not reopen');
  assert.deepEqual(reopened.prompts, [], 'pre-close queued prompt must not run');
  assert.equal(h.runtime.loadQueue.get(providerId)?.length, 1, 'loadSession must not be called');
  await h.owner.shutdown();
});

test('explicit close while recovery awaits loadSession cancels late install and pre-close send', async () => {
  const providerId = 'provider-worker-close-during-load';
  const worker = childRecord('worker-close-load', providerId);
  const h = createHarness([worker]);
  const first = await h.open(worker);
  const firstTurnGate = first.deferNextStream();

  const lateCalls: RecordedCall[] = [];
  const lateSession = new FakeFactorySession(providerId, { cwd: '/workspace' }, lateCalls);
  h.runtime.loadQueue.set(providerId, [lateSession]);

  const identity = { parentAppSessionId: h.parentId, childSessionId: worker.childSessionId };
  const firstSend = h.owner.send(identity, 'turn-1');
  await Promise.resolve();
  await Promise.resolve();
  await h.owner.send(identity, 'queued-before-exit');

  // Hold the recovery reopen inside loadSession.
  const loadGate = h.runtime.deferNextLoad();
  const timeoutError = new Error('Child timed out after 300s');
  h.runtime.emitProcessExit(first, timeoutError);
  first.nextStreamError = timeoutError;
  firstTurnGate.resolve();
  await firstSend;
  await h.runtime.waitForLoad(providerId);

  // Another send arrives before close and waits on the in-flight open attempt.
  const preCloseSend = h.owner.send(identity, 'waiting-before-close');
  await Promise.resolve();

  // Explicit close runs while loadSession is still pending.
  await h.owner.close(identity);

  // Late loadSession resolves after close returned.
  loadGate.resolve();
  await preCloseSend;
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(h.owner.counts().live, 0, 'late loadSession must not install a replacement runtime');
  assert.equal(
    lateCalls.some((call) => call.method === 'session.close'),
    true,
    'late loadSession must be closed when cancelled',
  );
  assert.deepEqual(lateSession.prompts, [], 'pre-close send must not run after explicit close');
  await h.owner.shutdown();
});

test('explicit close while capacity admission awaits eviction neither reopens closed child nor leaks its slot', async () => {
  const childA = childRecord('worker-cap-a', 'provider-cap-a');
  const childB = childRecord('worker-cap-b', 'provider-cap-b');
  const childC = childRecord('worker-cap-c', 'provider-cap-c');
  const h = createHarness([childA, childB, childC], { maxOpenSessions: 1, maxLiveRuntimes: 1 });
  const sessionA = await h.open(childA);
  const closeAGate = sessionA.deferNextClose();

  const idB = { parentAppSessionId: h.parentId, childSessionId: childB.childSessionId };
  const idC = { parentAppSessionId: h.parentId, childSessionId: childC.childSessionId };

  // Opening B starts evicting A and waits inside A.close().
  const openingB = h.owner.open({ type: 'child.open', ...idB, requestId: 'req-open-b' });
  await closeAGate.entered;

  // Opening C queues while capacity is held by eviction.
  const openingC = h.owner.open({ type: 'child.open', ...idC, requestId: 'req-open-c' });
  await Promise.resolve();

  // Explicitly close B while its admission is still awaiting A.close().
  await h.owner.close(idB);
  closeAGate.resolve();
  await Promise.all([openingB, openingC]);
  for (let i = 0; i < 25; i += 1) await Promise.resolve();

  // B must not have reopened or leaked a reserved slot; C must have been admitted.
  assert.equal(h.owner.counts().live, 1, 'unrelated queued child C must be admitted');
  assert.equal(h.owner.counts().queued, 0, 'no child may stay queued with a leaked slot');
  assert.equal(
    h.events.some(
      (ev) =>
        ev.type === 'child.updated' &&
        ev.access === 'ready' &&
        ev.childSessionId === childC.childSessionId,
    ),
    true,
    'child C should become ready once A finishes closing',
  );
  assert.equal(
    h.events.some(
      (ev) =>
        ((ev.type === 'child.updated' && ev.access === 'ready') || ev.type === 'child.error') &&
        ev.childSessionId === childB.childSessionId,
    ),
    false,
    'closed child B must neither reopen nor emit an error',
  );

  // Closing C must not resurrect B from the queue either.
  await h.owner.close(idC);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  assert.equal(h.owner.counts().live, 0, 'closed child B must not reopen when C closes');
  await h.owner.shutdown();
});
