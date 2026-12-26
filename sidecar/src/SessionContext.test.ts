import { PrimaryTurnState } from './PrimaryTurnState.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ContextStatsAccuracy, ReasoningEffort } from '@factory/droid-sdk';

import { requireDroidSession } from './providers/droid/DroidProviderSession.js';
import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import {
  SessionContext,
  type ChildOperationTarget,
  type LiveOperationTarget,
} from './SessionContext.js';
import type { LiveSession } from './SessionLifecycle.js';
import { SessionRegistry } from './SessionRegistry.js';
import {
  fakeProviderSession,
  FakeFactoryRuntime,
  FakeFactorySession,
  type RecordedCall,
} from './testing/fakeFactoryRuntime.js';
import { FakeHistoryIndex } from './testing/historyCharacterizationSupport.js';

interface Harness {
  calls: RecordedCall[];
  events: ServerEvent[];
  runtime: FakeFactoryRuntime;
  history: FakeHistoryIndex;
  registry: SessionRegistry<LiveSession>;
  context: SessionContext;
  contextWindowNotes: [string, number][];
}

function createHarness(): Harness {
  const calls: RecordedCall[] = [];
  const events: ServerEvent[] = [];
  const contextWindowNotes: [string, number][] = [];
  const runtime = new FakeFactoryRuntime(calls);
  const history = new FakeHistoryIndex(calls);
  const registry = new SessionRegistry<LiveSession>({
    history,
    loadOrdinarySessions: () => [],
    loadMissionControlSessions: () => [],
    projectSummary: (value) => ({ ...value }),
    onSummaryUpdated: (session) => {
      events.push({ type: 'session.updated', session });
    },
    now: () => 10,
  });
  const context = new SessionContext({
    registry,
    runtime,
    emit: (event) => events.push(event),
    maxContextTokensForSummary: (value) => value.maxContextTokens,
    noteContextWindow: (modelId, contextWindowTokens) => {
      contextWindowNotes.push([modelId, contextWindowTokens]);
    },
  });
  return { calls, events, runtime, history, registry, context, contextWindowNotes };
}

async function registerLive(
  h: Harness,
  appSessionId: string,
  providerSessionId = appSessionId,
): Promise<{ live: LiveSession; session: FakeFactorySession }> {
  const session = new FakeFactorySession(providerSessionId, {}, h.calls);
  const live: LiveSession = {
    summary: summary(appSessionId, providerSessionId),
    session: fakeProviderSession(appSessionId, session),
    droid: session,
    turn: new PrimaryTurnState(),
    autoCompacting: false,
    mcpServers: [],
    mcpConfigs: [],
  };
  await h.registry.register(live);
  return { live, session };
}

function addChild(
  h: Harness,
  parent: LiveSession,
  childSessionId: string,
  providerSessionId: string,
): {
  child: { session: FakeFactorySession };
  session: FakeFactorySession;
  target: ChildOperationTarget;
} {
  const session = new FakeFactorySession(providerSessionId, {}, h.calls);
  const child = { session };
  let children = childRuntimes.get(parent);
  if (!children) {
    children = new Map();
    childRuntimes.set(parent, children);
  }
  children.set(childSessionId, child);
  const target: ChildOperationTarget = {
    appSessionId: parent.summary.appSessionId,
    parentAppSessionId: parent.summary.appSessionId,
    childSessionId,
    providerSessionId,
    sourceSessionId: childSessionId,
    session,
    role: 'worker',
    isCurrent: () =>
      !parent.turn.closeMode &&
      h.registry.getLive(parent.summary.appSessionId) === parent &&
      childRuntimes.get(parent)?.get(childSessionId) === child &&
      child.session === session,
  };
  return { child, session, target };
}

const childRuntimes = new WeakMap<LiveSession, Map<string, { session: FakeFactorySession }>>();

function primaryTarget(h: Harness, live: LiveSession): LiveOperationTarget {
  const providerSession = live.session;
  return {
    appSessionId: live.summary.appSessionId,
    providerSessionId: providerSession.providerSessionId,
    sourceSessionId: live.summary.appSessionId,
    session: requireDroidSession(providerSession),
    isCurrent: () =>
      !live.turn.closeMode &&
      h.registry.getLive(live.summary.appSessionId) === live &&
      live.session === providerSession,
  };
}

function stats(
  used: number,
  remaining: number,
  limit: number,
  accuracy = ContextStatsAccuracy.Estimated,
) {
  return { used, remaining, limit, accuracy, updatedAt: '2026-01-01T00:00:00.000Z' };
}

function contextEvents(h: Harness) {
  return h.events.filter((event) => event.type === 'context.updated');
}

test('identical usage readings publish once, unless their write failed', async () => {
  const h = createHarness();
  const { live } = await registerLive(h, 'app-1');
  live.summary.maxContextTokens = 1_000;
  const usage = { tokensIn: 10, tokensOut: 3, contextTokens: 800 };

  h.context.recordUsage('app-1', 'app-1', usage);
  const publishedCount = h.events.length;
  h.context.recordUsage('app-1', 'app-1', usage);

  assert.ok(publishedCount > 0);
  assert.equal(h.events.length, publishedCount);

  h.context.recordUsage('app-1', 'app-1', { ...usage, contextTokens: 820 });
  assert.ok(h.events.length > publishedCount);
  assert.equal(live.summary.contextTokens, 820);

  // A reading whose write failed keeps live telemetry and is not deduplicated
  // away: the identical retry persists it.
  const persistedBefore = h.history.summaryPatchesAndHidden().patches.get('app-1');
  h.history.nextSyncError = new Error('disk unavailable');
  const unsaved = { tokensIn: 12, tokensOut: 4, contextTokens: 80 };
  assert.doesNotThrow(() => h.context.recordUsage('app-1', 'app-1', unsaved));
  assert.equal(live.summary.tokensIn, 12);
  assert.equal(live.summary.contextTokens, 80);
  assert.equal(h.events.at(-1)?.type, 'session.updated');
  assert.deepEqual(h.history.summaryPatchesAndHidden().patches.get('app-1'), persistedBefore);

  h.context.recordUsage('app-1', 'app-1', unsaved);
  assert.equal(h.history.summaryPatchesAndHidden().patches.get('app-1')?.tokensIn, 12);
  assert.equal(h.history.summaryPatchesAndHidden().patches.get('app-1')?.contextTokens, 80);
});

test('cumulative provider estimates rebase after restored in-place compactions', async () => {
  const h = createHarness();
  const { live, session } = await registerLive(h, 'app-1');
  live.summary.autoCompactions = 5;
  session.nextContextStats = stats(397_000, 0, 196_608);
  h.runtime.contextBreakdowns.set('app-1', {
    modelId: 'model-default',
    contextBudget: 100_000,
    usedTokens: 397_000,
    freeTokens: 0,
    categories: [{ name: 'Messages', tokens: 380_000, colorKey: 'messages' }],
  });

  await h.context.refresh(primaryTarget(h, live));

  const reset = contextEvents(h).at(-1)?.stats;
  assert.equal(reset?.used, 0);
  assert.equal(reset?.remaining, 196_608);
  assert.equal(reset?.breakdown, undefined);
  assert.equal(live.summary.contextTokens, 0);

  session.nextContextStats = {
    ...session.nextContextStats,
    used: 409_000,
  };
  await h.context.refresh(primaryTarget(h, live));

  const advanced = contextEvents(h).at(-1)?.stats;
  assert.equal(advanced?.used, 12_000);
  assert.equal(advanced?.remaining, 184_608);
});

test('child identities scope snapshots, pollers, and compaction generations by parent', async (t) => {
  const h = createHarness();
  const parentA = (await registerLive(h, 'parent-a')).live;
  const parentB = (await registerLive(h, 'parent-b')).live;
  const childA = addChild(h, parentA, 'same-child', 'backend-a');
  const childB = addChild(h, parentB, 'same-child', 'backend-b');
  t.after(() => h.context.clearAll());

  h.context.recordCompaction(childA.target);
  h.context.startPolling(childA.target);
  h.context.startPolling(childB.target);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const childEvents = contextEvents(h).filter((event) => event.sourceSessionId === 'same-child');
  assert.equal(
    childEvents.find((event) => event.parentAppSessionId === 'parent-a')?.stats.compactions,
    1,
  );
  assert.equal(
    childEvents.find((event) => event.parentAppSessionId === 'parent-b')?.stats.compactions,
    0,
  );
  assert.equal(childA.session.contextStatsCalls, 1);
  assert.equal(childB.session.contextStatsCalls, 1);
  assert.equal(childA.target.childSessionId, 'same-child');
  assert.equal(childA.target.providerSessionId, 'backend-a');

  h.context.recordCompaction(primaryTarget(h, parentA));
  assert.equal(parentA.summary.autoCompactions, 1);
  assert.equal(parentB.summary.autoCompactions, undefined);
});

test('a refresh in flight across a primary compaction never republishes stale stats', async () => {
  const h = createHarness();
  const { live, session } = await registerLive(h, 'app-1');
  session.nextContextStats = stats(900, 100, 1_000, ContextStatsAccuracy.Exact);
  const gate = session.deferNextContextStats();
  const inFlight = h.context.refresh(primaryTarget(h, live));

  h.context.recordCompaction(primaryTarget(h, live));
  assert.equal(live.summary.contextTokens, 0);
  assert.equal(live.summary.autoCompactions, 1);

  gate.resolve();
  await inFlight;
  assert.equal(contextEvents(h).length, 0);
  assert.equal(live.summary.contextTokens, 0);
});

test('a refresh from an earlier turn cannot overwrite newer context stats', async () => {
  const h = createHarness();
  const { live, session } = await registerLive(h, 'app-1');
  let resolveOld!: (value: Awaited<ReturnType<typeof session.getContextStats>>) => void;
  let calls = 0;
  session.getContextStats = async () => {
    calls += 1;
    if (calls === 1)
      return await new Promise<Awaited<ReturnType<typeof session.getContextStats>>>((resolve) => {
        resolveOld = resolve;
      });
    return {
      used: 300,
      remaining: 700,
      limit: 1_000,
      accuracy: ContextStatsAccuracy.Estimated,
      updatedAt: '2026-01-01T00:00:01.000Z',
    };
  };

  const oldRefresh = h.context.refresh(primaryTarget(h, live));
  h.context.beginTurn('app-1');
  await h.context.refresh(primaryTarget(h, live));
  resolveOld({
    used: 100,
    remaining: 900,
    limit: 1_000,
    accuracy: ContextStatsAccuracy.Estimated,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  await oldRefresh;

  assert.equal(live.summary.contextTokens, 300);
  assert.equal(contextEvents(h).at(-1)?.stats.used, 300);
});

test('an older compaction retry cannot roll back a newer generation', async () => {
  const h = createHarness();
  const { live } = await registerLive(h, 'app-1');
  h.history.nextSyncError = new Error('disk unavailable');

  assert.throws(
    () => h.context.recordCompaction(primaryTarget(h, live), 'summary-1'),
    /disk unavailable/,
  );
  h.context.recordCompaction(primaryTarget(h, live), 'summary-2');
  h.context.recordCompaction(primaryTarget(h, live), 'summary-1');

  assert.equal(live.summary.autoCompactions, 2);
  assert.equal(live.summary.contextTokens, 0);
});

test('queued pre-compaction exact usage cannot undo the reset before a new turn', async () => {
  const h = createHarness();
  const { live, session } = await registerLive(h, 'app-1');
  h.context.recordCompaction(primaryTarget(h, live));

  h.context.recordUsage('app-1', 'app-1', { tokensIn: 10, tokensOut: 5, contextTokens: 800 });
  assert.equal(live.summary.tokensIn, 10);
  assert.equal(live.summary.tokensOut, 5);
  assert.equal(live.summary.contextTokens, 0);
  assert.equal(contextEvents(h).length, 0);

  session.nextContextStats = stats(120, 880, 1_000);
  await h.context.refresh(primaryTarget(h, live));
  assert.equal(contextEvents(h).at(-1)?.stats.used, 120);
  assert.equal(live.summary.contextTokens, 120);

  // A late pre-compaction usage event must NOT resurrect the old meter, even
  // though the provider reading has already confirmed the reset. The guard
  // persists until the next turn boundary, so contextTokens stays at the
  // provider reading's 120 (not the stale 800 from the usage event).
  h.context.recordUsage('app-1', 'app-1', { tokensIn: 11, tokensOut: 6, contextTokens: 800 });
  assert.equal(live.summary.tokensIn, 11);
  assert.equal(live.summary.tokensOut, 6);
  assert.equal(live.summary.contextTokens, 120);

  // The new turn begins: the guard is cleared, and post-compaction usage
  // events now apply their context fields normally.
  h.context.beginTurn('app-1');
  h.context.recordUsage('app-1', 'app-1', { tokensIn: 12, tokensOut: 6, contextTokens: 200 });
  assert.equal(live.summary.contextTokens, 200);
});

test('polling pauses while hidden, and polling and cleanup are idempotent and reset child generation state', async (t) => {
  const h = createHarness();
  const { live, session } = await registerLive(h, 'app-1', 'backend-1');
  const { target: childTarget } = addChild(h, live, 'logical-child', 'backend-child');
  const target = primaryTarget(h, live);
  t.after(() => h.context.clearAll());

  h.context.startPolling(target);
  h.context.startPolling(target);
  await Promise.resolve();
  assert.equal(session.contextStatsCalls, 1);
  h.context.stopPolling(target);
  h.context.stopPolling(target);
  h.context.startPolling(target);
  await Promise.resolve();
  assert.equal(session.contextStatsCalls, 2);
  h.context.setBackgroundWork('hidden', 'app-1', ['app-1']);
  assert.equal(h.context.pollerCounts().active, 0);
  await h.context.refresh(target);
  assert.equal(session.contextStatsCalls, 3);
  h.context.setBackgroundWork('interactive', 'app-1', ['app-1']);
  assert.equal(h.context.pollerCounts().active, 1);

  h.context.recordCompaction(childTarget);
  h.context.stopSession(live);
  h.context.stopPolling(childTarget);
  h.context.forgetChild({
    parentAppSessionId: 'app-1',
    childSessionId: 'logical-child',
  });
  h.context.forgetSession(live);
  h.events.length = 0;
  await h.context.refresh(childTarget);
  assert.equal(contextEvents(h).at(-1)?.stats.compactions, 0);
});

test('a stale child runtime cannot stop its replacement poller', async (t) => {
  const h = createHarness();
  const parent = (await registerLive(h, 'parent')).live;
  const stale = addChild(h, parent, 'child', 'provider-old');
  t.after(() => h.context.clearAll());

  h.context.startPolling(stale.target);
  h.context.stopPolling(stale.target);
  const replacement = addChild(h, parent, 'child', 'provider-new');
  h.context.startPolling(replacement.target);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(replacement.session.contextStatsCalls, 1);

  h.context.stopPolling(stale.target);
  h.context.startPolling(replacement.target);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(replacement.session.contextStatsCalls, 1);
});

test('late refreshes after close or clearAll are inert', async () => {
  const h = createHarness();
  const first = await registerLive(h, 'first');
  const firstGate = first.session.deferNextContextStats();
  const afterClose = h.context.refresh(primaryTarget(h, first.live));
  first.live.turn.beginClose('discard-pending');
  firstGate.resolve();
  await afterClose;
  assert.equal(contextEvents(h).length, 0);

  const second = await registerLive(h, 'second');
  const secondGate = second.session.deferNextContextStats();
  const afterClear = h.context.refresh(primaryTarget(h, second.live));
  h.context.clearAll();
  secondGate.resolve();
  await afterClear;
  assert.equal(contextEvents(h).length, 0);

  const parent = (await registerLive(h, 'parent')).live;
  const original = addChild(h, parent, 'logical-child', 'child-backend');
  const childGate = original.session.deferNextContextStats();
  const afterReplacement = h.context.refresh(original.target);
  addChild(h, parent, 'logical-child', 'replacement-backend');
  childGate.resolve();
  await afterReplacement;
  assert.equal(contextEvents(h).length, 0);

  const adopted = addChild(h, parent, 'adopted-child', 'old-backend');
  const adoptionGate = adopted.session.deferNextContextStats();
  const afterAdoption = h.context.refresh(adopted.target);
  adopted.child.session = new FakeFactorySession('new-backend', {}, h.calls);
  adoptionGate.resolve();
  await afterAdoption;
  assert.equal(contextEvents(h).length, 0);
});

function summary(appSessionId: string, providerSessionId: string): SessionSummary {
  return {
    appSessionId,
    providerSessionId,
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
    maxContextTokens: 1_000,
    createdAt: 1,
    updatedAt: 1,
  };
}

test('same-model chats retain independent windows and publish limit-only updates', async () => {
  const h = createHarness();
  const first = (await registerLive(h, 'small')).live;
  const second = (await registerLive(h, 'large')).live;
  first.summary.provider = second.summary.provider = 'claude';
  first.summary.modelId = second.summary.modelId = 'sonnet';
  const reading = { tokensIn: 10, tokensOut: 5, contextTokens: 15 };
  h.context.recordUsage('small', 'small', { ...reading, maxContextTokens: 200000 });
  h.context.recordUsage('large', 'large', { ...reading, maxContextTokens: 1000000 });
  assert.equal(first.summary.maxContextTokens, 200000);
  assert.equal(second.summary.maxContextTokens, 1000000);
  const count = h.events.length;
  h.context.recordUsage('small', 'small', { ...reading, maxContextTokens: 1000000 });
  assert.equal(first.summary.maxContextTokens, 1000000);
  assert.ok(h.events.length > count);
  const afterLimit = h.events.length;
  h.context.recordUsage('small', 'small', { ...reading, maxContextTokens: 1000000 });
  assert.equal(h.events.length, afterLimit);
  assert.deepEqual(h.contextWindowNotes, []);
  h.context.invalidateWindow('small');
  h.registry.updateSummary('small', { maxContextTokens: undefined });
  const contextEvents = h.events.filter((event) => event.type === 'context.updated').length;
  h.context.recordUsage('small', 'small', { ...reading, contextTokens: 20 });
  assert.equal(first.summary.maxContextTokens, undefined);
  assert.equal(h.events.filter((event) => event.type === 'context.updated').length, contextEvents);
});
