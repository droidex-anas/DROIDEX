import assert from 'node:assert/strict';
import test from 'node:test';
import { CanvasScopes } from './canvas/canvasScopes.js';
import { CanvasTurns } from './canvas/canvasTurnContext.js';
import type { PermissionOutcome, TranscriptEvent } from '@droidex/protocol';
import type { ProviderQuestionAnswers } from './providers/interactions.js';
import {
  SessionCompaction,
  type AutomaticCompactionTarget,
  type ChildAutomaticCompactionTarget,
  type CompactionResourceKey,
  type PrimaryAutomaticCompactionTarget,
  type SessionCompactionDependencies,
} from './SessionCompaction.js';
import { SessionEventFlow } from './SessionEventFlow.js';
import type { LiveSession } from './SessionLifecycle.js';
import { createCompactionTestLiveSession } from './testing/compactionTestSupport.js';
import {
  FakeFactoryRuntime,
  FakeFactorySession,
  type RecordedCall,
} from './testing/fakeFactoryRuntime.js';

interface ObservedTimer {
  callback: () => void;
  clears: number;
  delay: number;
  timer: ReturnType<typeof setTimeout>;
}

interface Harness {
  calls: RecordedCall[];
  compaction: SessionCompaction;
  generations: Map<string, number>;
  runtime: FakeFactoryRuntime;
  targets: Map<string, AutomaticCompactionTarget>;
  trace: string[];
}

interface ChildTestState {
  session: FakeFactorySession;
  autoCompacting: boolean;
  parentGeneration: number;
  runtimeGeneration: number;
  turnGeneration: number;
  configurationGeneration: number;
}

function createHarness(
  options: {
    failContextOnce?: boolean;
    failTimelineOnce?: boolean;
    onPrimaryNotification?: SessionCompactionDependencies['onPrimaryNotification'];
  } = {},
): Harness {
  const calls: RecordedCall[] = [];
  const generations = new Map<string, number>();
  const targets = new Map<string, AutomaticCompactionTarget>();
  const trace: string[] = [];
  const runtime = new FakeFactoryRuntime(calls);
  const compaction = new SessionCompaction({
    registry: {
      getLive: () => undefined,
      getCanonicalSummary: () => undefined,
      hasPersistedSession: () => false,
      replaceProvider: async () => undefined,
      updateSummary: () => undefined,
    },
    context: {
      recordCompaction: (target) => {
        if (options.failContextOnce) {
          options.failContextOnce = false;
          throw new Error('context persistence failed');
        }
        const id = targetId(target);
        generations.set(id, (generations.get(id) ?? 0) + 1);
        trace.push(`record:${id}`);
      },
      refresh: (target) => {
        trace.push(`refresh:${targetId(target)}`);
        return Promise.resolve();
      },
      preserveUsage: () => undefined,
    },
    timeline: {
      appendCompaction: (_appSessionId, removedCount, sourceSessionId) => {
        if (options.failTimelineOnce) {
          options.failTimelineOnce = false;
          throw new Error('timeline persistence failed');
        }
        trace.push(`compaction:${sourceSessionId}:${String(removedCount)}`);
      },
      appendStatus: (_appSessionId, text, _compactType, sourceSessionId) => {
        trace.push(`status:${sourceSessionId}:${text}`);
      },
    },
    runtime,
    canvasTurns: new CanvasTurns(new CanvasScopes(), () => null),
    agentProcesses: {
      track: () => undefined,
      untrack: () => undefined,
      adoptDescendantsAsRoots: () => Promise.resolve(true),
    },
    interactionsFor: () => ({
      requestApproval: () => new Promise<PermissionOutcome>(() => undefined),
      requestQuestion: () => new Promise<ProviderQuestionAnswers>(() => undefined),
      cancelPending: () => undefined,
      isActive: () => true,
    }),
    emitError: () => undefined,
    isShutdownStarted: () => false,
    getFactoryDefaults: () => Promise.resolve({}),
    maxContextTokensForModel: () => undefined,
    resolveAutomaticTarget: (key) => targets.get(resourceId(key)),
    settleAutomatic: (settlement) => {
      const resolved = targets.get(resourceId(settlement));
      const id =
        settlement.kind === 'primary'
          ? `p:${settlement.appSessionId}`
          : `c:${settlement.parentAppSessionId}/${settlement.childSessionId}`;
      const active =
        settlement.kind === 'primary'
          ? resolved?.kind === 'primary'
            ? resolved.liveSession.autoCompacting
            : undefined
          : resolved?.kind === 'child'
            ? resolved.isAutoCompacting()
            : undefined;
      trace.push(`settle:${id}:active=${String(active)}`);
    },
    onPrimaryNotification: options.onPrimaryNotification ?? (() => undefined),
    observeProviderClosure: () => undefined,
  });
  return { calls, compaction, generations, runtime, targets, trace };
}

function addPrimary(
  h: Harness,
  appSessionId: string,
): {
  live: LiveSession;
  session: FakeFactorySession;
  target: PrimaryAutomaticCompactionTarget;
  setCurrent(value: boolean): void;
} {
  const session = new FakeFactorySession(`${appSessionId}-backend`, {}, h.calls);
  const live = createCompactionTestLiveSession(appSessionId, session, h.runtime);
  let current = true;
  const target: PrimaryAutomaticCompactionTarget = {
    kind: 'primary',
    appSessionId,
    providerSessionId: session.sessionId,
    sourceSessionId: appSessionId,
    session,
    liveSession: live,
    isCurrent: () => current && !live.turn.closeMode && live.droid === session,
  };
  h.targets.set(resourceId({ kind: 'primary', appSessionId }), target);
  return { live, session, target, setCurrent: (value) => (current = value) };
}

function addChild(
  h: Harness,
  parentAppSessionId: string,
  childSessionId: string,
): {
  child: ChildTestState;
  parent: LiveSession;
  target: ChildAutomaticCompactionTarget;
  setCurrent(value: boolean): void;
} {
  const parentSession = new FakeFactorySession(`${parentAppSessionId}-backend`, {}, h.calls);
  const parent = createCompactionTestLiveSession(parentAppSessionId, parentSession, h.runtime);
  const session = new FakeFactorySession(`${parentAppSessionId}-child-backend`, {}, h.calls);
  const child: ChildTestState = {
    session,
    autoCompacting: false,
    parentGeneration: 1,
    runtimeGeneration: 1,
    turnGeneration: 1,
    configurationGeneration: 1,
  };
  let current = true;
  const snapshot = {
    parentGeneration: child.parentGeneration,
    runtimeGeneration: child.runtimeGeneration,
    turnGeneration: child.turnGeneration,
    configurationGeneration: child.configurationGeneration,
  };
  const target: ChildAutomaticCompactionTarget = {
    kind: 'child',
    appSessionId: parentAppSessionId,
    parentAppSessionId,
    childSessionId,
    providerSessionId: session.sessionId,
    sourceSessionId: session.sessionId,
    session,
    role: 'worker',
    ...snapshot,
    isAutoCompacting: () => child.autoCompacting,
    setAutoCompacting: (active) => {
      child.autoCompacting = active;
    },
    isStreaming: () => false,
    isCurrent: () =>
      current &&
      !parent.turn.closeMode &&
      child.session === session &&
      child.parentGeneration === snapshot.parentGeneration &&
      child.runtimeGeneration === snapshot.runtimeGeneration &&
      child.turnGeneration === snapshot.turnGeneration &&
      child.configurationGeneration === snapshot.configurationGeneration,
  };
  h.targets.set(resourceId(target), target);
  return { child, parent, target, setCurrent: (value) => (current = value) };
}

function observeTimers(trace: string[]) {
  type TimerCallback = (...args: unknown[]) => void;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const records: ObservedTimer[] = [];
  Reflect.set(
    globalThis,
    'setTimeout',
    (callback: TimerCallback, delay = 0, ...args: unknown[]) => {
      const timer = originalSetTimeout(callback, delay, ...args);
      const record = {
        callback: () => callback(...args),
        clears: 0,
        delay,
        timer,
      };
      records.push(record);
      trace.push(`watchdog:arm:${String(delay)}`);
      return timer;
    },
  );
  Reflect.set(globalThis, 'clearTimeout', (timer: ReturnType<typeof setTimeout> | undefined) => {
    const record = records.find((candidate) => candidate.timer === timer);
    if (record) {
      record.clears += 1;
      trace.push(`watchdog:clear:${String(record.delay)}`);
    }
    originalClearTimeout(timer);
  });
  return {
    records,
    fire: (record: ObservedTimer) => {
      originalClearTimeout(record.timer);
      if (record.clears === 0) record.callback();
    },
    restore: () => {
      for (const record of records) originalClearTimeout(record.timer);
      Reflect.set(globalThis, 'setTimeout', originalSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', originalClearTimeout);
    },
  };
}

test(
  'idle and summary-less completions cannot finish compaction, and a duplicate completion stays effect-free',
  { concurrency: false },
  (t) => {
    const h = createHarness();
    const timers = observeTimers(h.trace);
    t.after(() => {
      h.compaction.clearAll();
      timers.restore();
    });
    const child = addChild(h, 'parent', 'worker');
    h.compaction.handleChildNotification(child.target, startedNotification());
    const firstStart = timers.records.at(-1);
    assert.ok(firstStart);
    h.trace.length = 0;
    h.compaction.handleChildNotification(child.target, startedNotification());
    assert.equal(firstStart.clears, 1);
    assert.deepEqual(h.trace, [
      'watchdog:clear:300000',
      'watchdog:arm:300000',
      'status:worker:Compacting conversation...',
    ]);
    h.trace.length = 0;

    assert.equal(h.compaction.handleChildNotification(child.target, idleNotification()), false);
    assert.equal(child.child.autoCompacting, true);
    assert.deepEqual(h.trace, []);
    // A completion without a summaryId is effect-free.
    assert.equal(h.compaction.handleChildNotification(child.target, anonymousCompletion()), true);
    assert.equal(child.child.autoCompacting, true);
    assert.deepEqual(h.trace, []);
    assert.equal(h.compaction.handleChildNotification(child.target, completedNotification()), true);
    assert.equal(child.child.autoCompacting, false);
    assert.deepEqual(h.trace, [
      'watchdog:clear:300000',
      'settle:c:parent/worker:active=false',
      'compaction:worker:12',
      'record:c:parent/worker',
      'refresh:c:parent/worker',
    ]);

    h.trace.length = 0;
    assert.equal(h.compaction.handleChildNotification(child.target, completedNotification()), true);
    assert.deepEqual(h.trace, []);

    h.compaction.handleChildNotification(child.target, startedNotification());
    h.trace.length = 0;
    h.compaction.cancel(child.target);
    assert.equal(child.child.autoCompacting, false);
    assert.deepEqual(h.trace, ['watchdog:clear:300000']);

    h.trace.length = 0;
    child.setCurrent(false);
    h.compaction.clearAll();
    assert.equal(h.compaction.handleChildNotification(child.target, startedNotification()), false);
    assert.deepEqual(h.trace, []);
  },
);

test('session_compacted is authoritative when the start notification was missed', () => {
  const h = createHarness();
  const primary = addPrimary(h, 'app-1');
  primary.live.turn.beginTypedTurn();
  h.compaction.subscribePrimary(primary.target);
  h.trace.length = 0;

  primary.session.emitNotification(completedNotification('summary-without-start'));

  assert.equal(primary.live.autoCompacting, false);
  assert.deepEqual(h.trace, ['compaction:app-1:12', 'record:p:app-1', 'refresh:p:app-1']);
});

test('a bare Droid PR auto-fix notification appends one primary status row', () => {
  const rows: TranscriptEvent[] = [];
  const eventFlow = new SessionEventFlow({
    appendTranscript: (event) => rows.push(event),
    flushTranscript: () => undefined,
    applySideEffects: () => undefined,
    resolveChildScope: () => undefined,
    recordUsage: () => undefined,
  });
  const h = createHarness({
    onPrimaryNotification: (target, note) => {
      eventFlow.applyNotification(target.appSessionId, target.providerSessionId, 'primary', note);
    },
  });
  const primary = addPrimary(h, 'app-1');
  h.compaction.subscribePrimary(primary.target);

  const url = 'https://github.com/owner/repo/pull/12';
  const text = [
    '<factory-pr-autofix>',
    'PR #12: Merged',
    `- PR: ${url}`,
    '</factory-pr-autofix>',
  ].join('\n');
  primary.session.emitNotification({
    type: 'create_message',
    message: {
      id: 'pr-autofix:merged-12',
      role: 'user',
      content: [{ type: 'text', text }],
      createdAt: 1000,
      updatedAt: 1000,
    },
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.role, 'primary');
  assert.equal(rows[0]?.kind, 'status');
  assert.deepEqual(rows[0]?.pullRequestUpdate, { url, number: 12, change: 'merged' });
});

test('completed summaries dedupe per resource until the closed resource releases them', () => {
  const h = createHarness();
  const primary = addPrimary(h, 'app-1');
  const child = addChild(h, 'app-1', 'worker-1');

  h.compaction.handleChildNotification(child.target, completedNotification());
  h.compaction.handleChildNotification(child.target, completedNotification());
  assert.equal(h.generations.get('c:app-1/worker-1'), 1);
  // A newer summary records once more; replaying the older one stays deduplicated.
  h.compaction.handleChildNotification(child.target, completedNotification('summary-2'));
  h.compaction.handleChildNotification(child.target, completedNotification('summary-1'));
  assert.equal(h.generations.get('c:app-1/worker-1'), 2);

  h.compaction.subscribePrimary(primary.target);
  primary.session.emitNotification(completedNotification());
  primary.session.emitNotification(completedNotification());
  assert.equal(h.generations.get('p:app-1'), 1);

  h.compaction.forgetChild({ parentAppSessionId: 'app-1', childSessionId: 'worker-1' });
  h.compaction.forgetSession('app-1');
  h.compaction.handleChildNotification(child.target, completedNotification());
  primary.session.emitNotification(completedNotification());

  assert.equal(h.generations.get('c:app-1/worker-1'), 3);
  assert.equal(h.generations.get('p:app-1'), 2);
});

test('automatic completion retries synchronous lifecycle persistence before deduping', () => {
  for (const failure of ['failTimelineOnce', 'failContextOnce'] as const) {
    const h = createHarness({ [failure]: true });
    const child = addChild(h, 'parent', failure);

    assert.throws(
      () => h.compaction.handleChildNotification(child.target, completedNotification()),
      /persistence failed/,
    );
    h.compaction.handleChildNotification(child.target, completedNotification());
    h.compaction.handleChildNotification(child.target, completedNotification());

    assert.equal(h.generations.get(`c:parent/${failure}`), 1);
    assert.equal(h.trace.filter((entry) => entry === `compaction:${failure}:12`).length, 1);
  }
});

test(
  'post-turn tightening, expiry, and clearAll settle only the current target',
  { concurrency: false },
  (t) => {
    const h = createHarness();
    const timers = observeTimers(h.trace);
    t.after(() => {
      h.compaction.clearAll();
      timers.restore();
    });
    const primary = addPrimary(h, 'app-1');
    h.compaction.subscribePrimary(primary.target);
    primary.session.emitNotification(startedNotification());
    h.trace.length = 0;

    h.compaction.afterTurn(primary.target);
    const tightened = timers.records.at(-1);
    assert.ok(tightened);
    assert.equal(tightened.delay, 60_000);
    h.trace.length = 0;
    timers.fire(tightened);
    assert.equal(primary.live.autoCompacting, false);
    assert.deepEqual(h.trace, ['settle:p:app-1:active=false']);

    primary.session.emitNotification(startedNotification());
    const stale = timers.records.at(-1);
    assert.ok(stale);
    h.compaction.clearAll();
    h.trace.length = 0;
    timers.fire(stale);
    assert.equal(primary.live.autoCompacting, true);
    assert.deepEqual(h.trace, []);
  },
);

test(
  'same childSessionId under two parents keeps watchdogs and generations independent',
  { concurrency: false },
  (t) => {
    const h = createHarness();
    const timers = observeTimers(h.trace);
    t.after(() => {
      h.compaction.clearAll();
      timers.restore();
    });
    const childA = addChild(h, 'parent-a', 'shared-child');
    const childB = addChild(h, 'parent-b', 'shared-child');
    h.compaction.handleChildNotification(childA.target, startedNotification());
    h.compaction.handleChildNotification(childB.target, startedNotification());
    const [timerA, timerB] = timers.records;
    assert.ok(timerA);
    assert.ok(timerB);

    h.compaction.cancel(childA.target);
    assert.deepEqual([childA.child.autoCompacting, childB.child.autoCompacting], [false, true]);

    h.compaction.handleChildNotification(childA.target, startedNotification());
    h.compaction.handleChildNotification(childA.target, completedNotification());
    assert.equal(h.generations.get('c:parent-a/shared-child'), 1);
    assert.equal(h.generations.get('c:parent-b/shared-child'), undefined);
    assert.equal(childB.child.autoCompacting, true);

    h.trace.length = 0;
    timers.fire(timerB);
    assert.equal(childB.child.autoCompacting, false);
    assert.deepEqual(h.trace, ['settle:c:parent-b/shared-child:active=false']);
  },
);

function targetId(
  target:
    | { appSessionId: string }
    | { appSessionId: string; parentAppSessionId: string; childSessionId: string },
): string {
  return 'parentAppSessionId' in target
    ? `c:${target.parentAppSessionId}/${target.childSessionId}`
    : `p:${target.appSessionId}`;
}

function resourceId(key: CompactionResourceKey): string {
  return key.kind === 'primary'
    ? `p:${key.appSessionId}`
    : `c:${key.parentAppSessionId}/${key.childSessionId}`;
}

function startedNotification(): Record<string, unknown> {
  return {
    params: {
      notification: {
        type: 'droid_working_state_changed',
        newState: 'compacting_conversation',
      },
    },
  };
}

function completedNotification(summaryId = 'summary-1'): Record<string, unknown> {
  return {
    params: {
      notification: { type: 'session_compacted', summaryId, removedCount: 12 },
    },
  };
}

function anonymousCompletion(): Record<string, unknown> {
  return {
    params: {
      notification: { type: 'session_compacted', removedCount: 12 },
    },
  };
}

function idleNotification(): Record<string, unknown> {
  return {
    params: {
      notification: { type: 'droid_working_state_changed', newState: 'idle' },
    },
  };
}
