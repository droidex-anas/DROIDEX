import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerEvent, TranscriptEvent } from '@droidex/protocol';
import { loadOpenTranscriptTail } from './history.js';
import { PrimaryTurnState } from './PrimaryTurnState.js';
import { runPrimaryTurn, type PrimaryTurnDependencies } from './providers/primaryTurn.js';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';
import {
  deliverScheduledMessage,
  reconcileDelivery,
  type DeliveryReconciliation,
} from './sessionAutomationDelivery.js';
import type { LiveSession, SessionLifecycleDependencies } from './SessionLifecycle.js';
import { SessionTimeline } from './SessionTimeline.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

function createTimeline(summary: ReturnType<typeof sessionSummary>, emitted: ServerEvent[]) {
  return new SessionTimeline({
    registry: {
      resolveSummary: (id) => (id === summary.appSessionId ? summary : undefined),
      getLive: () => undefined,
    },
    history: { recordEvent: () => undefined },
    getChildSessions: () => [],
    emit: (event) => emitted.push(event),
    emitError: (error) => emitted.push({ type: 'error', ...error }),
    streamingCoalesceMs: 0,
  });
}

test('deliveryId is persisted on the user transcript row before runtime dispatch and survives restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-delivery-receipt-'));
  const previousHome = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = dir;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previousHome;
    await rm(dir, { recursive: true, force: true });
  });

  const summary = sessionSummary({ appSessionId: 'bot-home-1', provider: 'codex' });
  const emitted: ServerEvent[] = [];
  const timeline = createTimeline(summary, emitted);
  const transcript = new ProviderTranscriptFile(summary.appSessionId, () => summary);
  timeline.useTranscript(summary.appSessionId, transcript);

  let persistedBeforeDispatch: TranscriptEvent[] = [];
  const liveSession = {
    summary,
    turn: new PrimaryTurnState(),
    session: {
      isClosed: false,
      stream: async function* (
        _prompt: string,
        _mentions: unknown,
        _autoFix: unknown,
        canSend?: () => boolean,
      ) {
        assert.equal(canSend?.(), true);
        // Read directly from disk at the instant the provider runtime receives the prompt.
        persistedBeforeDispatch = await loadOpenTranscriptTail(
          summary.appSessionId,
          transcript.path,
          20,
        );
        yield {
          transcript: {
            id: 'reply-1',
            appSessionId: summary.appSessionId,
            sourceSessionId: summary.appSessionId,
            role: 'primary',
            ts: Date.now(),
            kind: 'text',
            text: 'Checked.',
          },
        };
        yield { done: true };
      },
    },
  } as unknown as LiveSession;

  const turnDeps: PrimaryTurnDependencies = {
    eventFlow: {
      beginTurn: () => undefined,
      apply: (_appId, _sourceId, _role, normalized) => {
        if (normalized.transcript) timeline.append(normalized.transcript);
      },
    },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline,
    contextTarget: () => undefined,
    isCurrent: () => true,
    applyDesignToolPolicy: () => Promise.resolve(true),
    updateSummary: () => undefined,
    emitError: () => undefined,
  };

  const lifecycleDeps = {
    isShutdownStarted: () => false,
    registry: {
      getCanonicalSummary: (id: string) => (id === summary.appSessionId ? summary : undefined),
      getLive: (id: string) => (id === summary.appSessionId ? liveSession : undefined),
    },
    applyPendingSessionSettings: () => Promise.resolve(true),
    hasPendingInteractions: () => false,
    hasActiveSettingsChanges: () => false,
  } as unknown as SessionLifecycleDependencies;

  const receipt = await deliverScheduledMessage(
    {
      dependencies: lifecycleDeps,
      canResume: () => true,
      makeRoom: () => Promise.resolve(false),
      resume: () => Promise.resolve(liveSession),
      start: async (_id, text, delivery, deliveryId) => {
        const ownership = liveSession.turn.beginTypedTurn();
        try {
          await runPrimaryTurn(turnDeps, liveSession, {
            prompt: text,
            announce: true,
            delivery,
            deliveryId,
            refuseTurn: () => false,
          });
        } finally {
          liveSession.turn.endTypedTurn(ownership);
          liveSession.turn.settle();
        }
      },
    },
    summary.appSessionId,
    'Check CI',
    () => true,
    'del-before-dispatch',
  );

  assert.equal(receipt.status, 'accepted');
  if (receipt.status === 'accepted') await receipt.settled;
  await timeline.releaseTranscript(summary.appSessionId);

  // The user row with deliveryId was already persisted on disk before the runtime yielded anything.
  assert.equal(persistedBeforeDispatch.length, 1);
  assert.equal(persistedBeforeDispatch[0]?.author, 'user');
  assert.equal(persistedBeforeDispatch[0]?.deliveryId, 'del-before-dispatch');
  assert.ok(
    emitted.some(
      (event) =>
        event.type === 'event.appended' &&
        event.event.author === 'user' &&
        event.event.deliveryId === 'del-before-dispatch',
    ),
  );

  // Simulate restart with a fresh timeline reading only the persisted transcript file.
  const restarted = await loadOpenTranscriptTail(summary.appSessionId, transcript.path, 20);
  const reconciled: DeliveryReconciliation = reconcileDelivery(restarted, 'del-before-dispatch');
  assert.equal(reconciled, 'delivered');
});

test('two identical-text deliveries reconcile strictly by deliveryId: only known non-delivery is resent, never ambiguous or accepted turns', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-delivery-reconcile-'));
  const previousHome = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = dir;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previousHome;
    await rm(dir, { recursive: true, force: true });
  });

  const summary = sessionSummary({ appSessionId: 'bot-home-2', provider: 'codex' });
  const timeline = createTimeline(summary, []);
  const transcript = new ProviderTranscriptFile(summary.appSessionId, () => summary);
  timeline.useTranscript(summary.appSessionId, transcript);

  let mode: 'respond' | 'crash-after-persist' = 'respond';
  const dispatched: string[] = [];
  const liveSession = {
    summary,
    turn: new PrimaryTurnState(),
    session: {
      isClosed: false,
      stream: async function* (
        prompt: string,
        _mentions: unknown,
        _autoFix: unknown,
        canSend?: () => boolean,
      ) {
        if (!canSend?.()) return;
        dispatched.push(prompt);
        if (mode === 'crash-after-persist') {
          throw new Error('connection dropped before acknowledgement');
        }
        yield {
          transcript: {
            id: `reply-${String(dispatched.length)}`,
            appSessionId: summary.appSessionId,
            sourceSessionId: summary.appSessionId,
            role: 'primary',
            ts: Date.now(),
            kind: 'text',
            text: `Reply ${String(dispatched.length)}`,
          },
        };
        yield { done: true };
      },
    },
  } as unknown as LiveSession;

  const turnDeps: PrimaryTurnDependencies = {
    eventFlow: {
      beginTurn: () => undefined,
      apply: (_appId, _sourceId, _role, normalized) => {
        if (normalized.transcript) timeline.append(normalized.transcript);
      },
    },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline,
    contextTarget: () => undefined,
    isCurrent: () => true,
    applyDesignToolPolicy: () => Promise.resolve(true),
    updateSummary: () => undefined,
    emitError: () => undefined,
  };

  const lifecycleDeps = {
    isShutdownStarted: () => false,
    registry: {
      getCanonicalSummary: (id: string) => (id === summary.appSessionId ? summary : undefined),
      getLive: (id: string) => (id === summary.appSessionId ? liveSession : undefined),
    },
    applyPendingSessionSettings: () => Promise.resolve(true),
    hasPendingInteractions: () => false,
    hasActiveSettingsChanges: () => false,
  } as unknown as SessionLifecycleDependencies;

  const send = (deliveryId: string, text = 'Run checks') =>
    deliverScheduledMessage(
      {
        dependencies: lifecycleDeps,
        canResume: () => true,
        makeRoom: () => Promise.resolve(false),
        resume: () => Promise.resolve(liveSession),
        start: async (_id, prompt, delivery, idForDelivery) => {
          const ownership = liveSession.turn.beginTypedTurn();
          try {
            await runPrimaryTurn(turnDeps, liveSession, {
              prompt,
              announce: true,
              delivery,
              deliveryId: idForDelivery,
              refuseTurn: () => false,
            });
          } finally {
            liveSession.turn.endTypedTurn(ownership);
            liveSession.turn.settle();
          }
        },
      },
      summary.appSessionId,
      text,
      () => true,
      deliveryId,
    );

  // Delivery 1 succeeds with identical text "Run checks".
  const first = await send('del-1');
  assert.equal(first.status, 'accepted');
  if (first.status === 'accepted') await first.settled;

  // Delivery 2 has the exact same text, but is lost before persistence (e.g., sidecar crash before write).
  // Delivery 3 has the exact same text, is persisted before dispatch, then loses the connection before ack.
  mode = 'crash-after-persist';
  const third = await send('del-3');
  assert.equal(third.status, 'unknown');
  await timeline.releaseTranscript(summary.appSessionId);

  // Across restart: reconcile all three identical-text deliveries strictly by deliveryId.
  const replayed = await loadOpenTranscriptTail(summary.appSessionId, transcript.path, 50);
  assert.equal(reconcileDelivery(replayed, 'del-1'), 'delivered');
  assert.equal(reconcileDelivery(replayed, 'del-2'), 'not-delivered');
  // del-3 proves persistence before dispatch, NOT provider acceptance -> remains unknown (never duplicated).
  assert.equal(reconcileDelivery(replayed, 'del-3'), 'unknown');

  // Retry only known non-delivery (`not-delivered`); never resend accepted (`del-1`) or ambiguous (`del-3`).
  mode = 'respond';
  const freshTimeline = createTimeline(summary, []);
  const freshTranscript = new ProviderTranscriptFile(summary.appSessionId, () => summary);
  freshTimeline.useTranscript(summary.appSessionId, freshTranscript);
  turnDeps.timeline = freshTimeline;
  turnDeps.eventFlow = {
    beginTurn: () => undefined,
    apply: (_appId, _sourceId, _role, normalized) => {
      if (normalized.transcript) freshTimeline.append(normalized.transcript);
    },
  };

  const resent: string[] = [];
  for (const id of ['del-1', 'del-2', 'del-3']) {
    if (reconcileDelivery(replayed, id) === 'not-delivered') {
      resent.push(id);
      const retry = await send(id);
      assert.equal(retry.status, 'accepted');
      if (retry.status === 'accepted') await retry.settled;
    }
  }
  assert.deepEqual(resent, ['del-2']);
  await freshTimeline.releaseTranscript(summary.appSessionId);

  // After del-2 finishes, del-3's earlier persisted row still must NOT borrow del-2's reply.
  const afterRetry = await loadOpenTranscriptTail(summary.appSessionId, freshTranscript.path, 50);
  assert.equal(reconcileDelivery(afterRetry, 'del-1'), 'delivered');
  assert.equal(reconcileDelivery(afterRetry, 'del-2'), 'delivered');
  assert.equal(reconcileDelivery(afterRetry, 'del-3'), 'unknown');
});

test('a Stop during prompt persistence declines a deliveryId turn instead of reporting accepted', async () => {
  let finishWrite: () => void = () => undefined;
  const streamed: string[] = [];
  const outcomes: string[] = [];
  const liveSession = {
    summary: { appSessionId: 'app-stop' },
    turn: new PrimaryTurnState(),
    session: {
      isClosed: false,
      // eslint-disable-next-line require-yield -- must never reach stream
      stream: async function* (prompt: string) {
        streamed.push(prompt);
      },
    },
  } as unknown as LiveSession;
  const dependencies: PrimaryTurnDependencies = {
    eventFlow: { beginTurn: () => undefined, apply: () => undefined },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline: {
      recordPrompt: () => new Promise<void>((resolve) => (finishWrite = resolve)),
      announcePrompt: () => new Promise<void>((resolve) => (finishWrite = resolve)),
      settleStreaming: () => Promise.resolve(),
      appendStatus: () => undefined,
      appendError: () => undefined,
    },
    contextTarget: () => undefined,
    isCurrent: () => true,
    applyDesignToolPolicy: () => Promise.resolve(true),
    updateSummary: () => undefined,
    emitError: () => undefined,
  };

  const turn = runPrimaryTurn(dependencies, liveSession, {
    prompt: 'deliver me',
    announce: true,
    deliveryId: 'del-stopped',
    refuseTurn: () => false,
    delivery: {
      deliveryId: 'del-stopped',
      isCurrent: () => true,
      accepted: () => outcomes.push('accepted'),
      declined: (reason) => outcomes.push(reason),
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  liveSession.turn.requestStop();
  finishWrite();
  await turn;

  assert.deepEqual(streamed, []);
  assert.deepEqual(outcomes, ['stale']);
});
