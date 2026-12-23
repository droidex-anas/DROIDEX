import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerEvent, TranscriptEvent } from '@droidex/protocol';
import { loadOpenTranscriptWindow } from './history.js';
import { PrimaryTurnState } from './PrimaryTurnState.js';
import { runPrimaryTurn, type PrimaryTurnDependencies } from './providers/primaryTurn.js';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';
import {
  deliverScheduledMessage,
  reconcileDelivery,
  reconcileDeliveryFromJsonl,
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

  const summary = sessionSummary({
    appSessionId: 'bot-home-1',
    provider: 'codex',
    botTools: 'reader-1',
  });
  const emitted: ServerEvent[] = [];
  const timeline = createTimeline(summary, emitted);
  const transcript = new ProviderTranscriptFile(summary.appSessionId, () => summary);
  timeline.useTranscript(summary.appSessionId, transcript);

  let persistedBeforeDispatch: TranscriptEvent[] = [];
  let lastWords: string | undefined;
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
        const { events } = await loadOpenTranscriptWindow(summary.appSessionId, transcript.path);
        persistedBeforeDispatch = events;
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
          lastWords = ownership?.reportReply;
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
  // Bot hears what its child said last.
  assert.equal(lastWords, 'Checked.');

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

  // Simulate restart reading only the persisted transcript file; UI replay ignores delivery_accepted.
  const { events: restarted } = await loadOpenTranscriptWindow(
    summary.appSessionId,
    transcript.path,
  );
  assert.deepEqual(
    restarted.map((row) => [row.author ?? 'assistant', row.text]),
    [
      ['user', 'Check CI'],
      ['assistant', 'Checked.'],
    ],
  );
  const reconciled: DeliveryReconciliation = await reconcileDelivery(
    transcript.path,
    'del-before-dispatch',
  );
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

  // Across restart: reconcile all three identical-text deliveries strictly by correlated deliveryId.
  assert.equal(await reconcileDelivery(transcript.path, 'del-1'), 'delivered');
  assert.equal(await reconcileDelivery(transcript.path, 'del-2'), 'not-delivered');
  // del-3 proves persistence before dispatch, NOT provider acceptance -> remains unknown (never duplicated).
  assert.equal(await reconcileDelivery(transcript.path, 'del-3'), 'unknown');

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
    if ((await reconcileDelivery(transcript.path, id)) === 'not-delivered') {
      resent.push(id);
      const retry = await send(id);
      assert.equal(retry.status, 'accepted');
      if (retry.status === 'accepted') await retry.settled;
    }
  }
  assert.deepEqual(resent, ['del-2']);
  await freshTimeline.releaseTranscript(summary.appSessionId);

  // After del-2 finishes, del-3's earlier persisted row still must NOT borrow del-2's reply.
  assert.equal(await reconcileDelivery(freshTranscript.path, 'del-1'), 'delivered');
  assert.equal(await reconcileDelivery(freshTranscript.path, 'del-2'), 'delivered');
  assert.equal(await reconcileDelivery(freshTranscript.path, 'del-3'), 'unknown');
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
  assert.deepEqual(outcomes, ['stopped']);
});

test('deliveryId turns fail closed before dispatch when no durable transcript exists (Droid) or prompt write fails', async () => {
  for (const mode of ['no-transcript', 'write-error'] as const) {
    const summary = sessionSummary({
      appSessionId: `bot-${mode}`,
      provider: mode === 'no-transcript' ? 'droid' : 'codex',
    });
    const emitted: ServerEvent[] = [];
    const timeline = createTimeline(summary, emitted);
    if (mode === 'write-error') {
      timeline.useTranscript(summary.appSessionId, {
        path: '/nonexistent/transcript.jsonl',
        appendPrompt: () => Promise.reject(new Error('EACCES: read-only disk')),
        append: () => undefined,
        flush: () => Promise.resolve(),
        written: () => Promise.resolve(),
        openEvents: () => [],
        read: () => Promise.resolve(''),
      });
    }
    const streamed: string[] = [];
    const liveSession = {
      summary,
      turn: new PrimaryTurnState(),
      session: {
        isClosed: false,
        // eslint-disable-next-line require-yield -- fail-closed turn must never dispatch
        stream: async function* (prompt: string) {
          streamed.push(prompt);
        },
      },
    } as unknown as LiveSession;
    const turnDeps: PrimaryTurnDependencies = {
      eventFlow: { beginTurn: () => undefined, apply: () => undefined },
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
      'Must persist before dispatch',
      () => true,
      `del-${mode}`,
    );

    assert.equal(receipt.status, 'unavailable', mode);
    assert.deepEqual(streamed, [], mode);
    assert.deepEqual(emitted, [], mode);
  }
});

test('unrelated provider output after a persist-only delivery never turns unknown into delivered, and full-file reconciliation handles deep transcripts and corrupt lines', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-delivery-correlated-'));
  const previousHome = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = dir;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previousHome;
    await rm(dir, { recursive: true, force: true });
  });

  const summary = sessionSummary({ appSessionId: 'bot-correlated', provider: 'codex' });
  const transcript = new ProviderTranscriptFile(summary.appSessionId, () => summary);

  // Accepted early delivery followed by >25 subsequent turns so it falls outside a bounded tail.
  await transcript.appendPrompt('Early check', false, 'del-early');
  await transcript.appendDeliveryAccepted('del-early');
  for (let i = 0; i < 30; i += 1) {
    await transcript.appendPrompt(`Turn ${String(i)}`);
    transcript.append({
      id: `a-${String(i)}`,
      appSessionId: summary.appSessionId,
      sourceSessionId: summary.appSessionId,
      role: 'primary',
      ts: Date.now() + i,
      kind: 'text',
      text: `Reply ${String(i)}`,
    });
    await transcript.flush();
  }

  // Persist-only delivery followed immediately by unrelated assistant/delegated/continueTurn rows.
  await transcript.appendPrompt('Ambiguous check', false, 'del-unacked');
  transcript.append({
    id: 'unrelated-delegated',
    appSessionId: summary.appSessionId,
    sourceSessionId: summary.appSessionId,
    role: 'primary',
    ts: Date.now() + 100,
    kind: 'text',
    text: 'Delegated output from an unrelated turn',
  });
  await transcript.flush();

  // Bounded tail drops del-early, but full-file reconciliation still finds it as delivered.
  const read = (cursor?: string, limit = 10) =>
    loadOpenTranscriptWindow(summary.appSessionId, transcript.path, { cursor, limit });
  const { events: boundedTail, olderCursor } = await read();
  assert.equal(
    boundedTail.some((row) => row.deliveryId === 'del-early'),
    false,
  );
  const older = await read(olderCursor, 100);
  assert.equal(older.events.at(0)?.deliveryId, 'del-early');
  assert.equal(await reconcileDelivery(transcript.path, 'del-early'), 'delivered');
  // Unrelated assistant output without delivery_accepted keeps del-unacked unknown.
  assert.equal(await reconcileDelivery(transcript.path, 'del-unacked'), 'unknown');
  // Missing deliveryId on a clean file is not-delivered; a corrupt truncated line fails closed to unknown.
  assert.equal(await reconcileDelivery(transcript.path, 'del-never-written'), 'not-delivered');
  const raw = await transcript.read();
  assert.equal(
    reconcileDeliveryFromJsonl(
      `${raw}\n{"type":"message","deliveryId":"del-trun`,
      'del-never-written',
    ),
    'unknown',
  );
});

test('a Stop that finishes during prompt persistence cancels a deliveryId turn instead of returning busy', async () => {
  let finishWrite: () => void = () => undefined;
  let stops = 0;
  const streamed: string[] = [];
  const summary = sessionSummary({ appSessionId: 'app-stop-persist', provider: 'codex' });
  const liveSession = {
    summary,
    turn: new PrimaryTurnState(),
    session: {
      isClosed: false,
      // eslint-disable-next-line require-yield -- must never reach stream
      stream: async function* (prompt: string) {
        streamed.push(prompt);
      },
    },
  } as unknown as LiveSession;
  const turnDeps: PrimaryTurnDependencies = {
    eventFlow: { beginTurn: () => undefined, apply: () => undefined },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline: {
      canRecordDelivery: () => true,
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

  const pending = deliverScheduledMessage(
    {
      dependencies: lifecycleDeps,
      canResume: () => true,
      makeRoom: () => Promise.resolve(false),
      resume: () => Promise.resolve(liveSession),
      stopCount: () => stops,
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
    'deliver me',
    () => true,
    'del-stop-persist',
  );
  await new Promise((resolve) => setImmediate(resolve));
  // Simulate interrupt() starting and finishing while prompt write is still pending.
  stops += 1;
  liveSession.turn.requestStop();
  liveSession.turn.clearStop();
  finishWrite();

  assert.deepEqual(await pending, { status: 'cancelled' });
  assert.deepEqual(streamed, []);
});

test('reconcileDelivery returns unknown when the transcript file is missing (ENOENT)', async () => {
  const missingPath = join(tmpdir(), 'droidex-missing-transcript-never-exists', 'missing.jsonl');
  assert.equal(await reconcileDelivery(missingPath, 'del-missing-file'), 'unknown');
});

test('a Stop that wins while prompt append is pending and rejects returns cancelled instead of unavailable', async () => {
  let rejectWrite: (error: Error) => void = () => undefined;
  let stops = 0;
  const streamed: string[] = [];
  const summary = sessionSummary({ appSessionId: 'app-stop-reject', provider: 'codex' });
  const liveSession = {
    summary,
    turn: new PrimaryTurnState(),
    session: {
      isClosed: false,
      // eslint-disable-next-line require-yield -- must never reach stream
      stream: async function* (prompt: string) {
        streamed.push(prompt);
      },
    },
  } as unknown as LiveSession;
  const turnDeps: PrimaryTurnDependencies = {
    eventFlow: { beginTurn: () => undefined, apply: () => undefined },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline: {
      canRecordDelivery: () => true,
      recordPrompt: () => new Promise<void>((_resolve, reject) => (rejectWrite = reject)),
      announcePrompt: () => new Promise<void>((_resolve, reject) => (rejectWrite = reject)),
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

  const pending = deliverScheduledMessage(
    {
      dependencies: lifecycleDeps,
      canResume: () => true,
      makeRoom: () => Promise.resolve(false),
      resume: () => Promise.resolve(liveSession),
      stopCount: () => stops,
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
    'deliver me',
    () => true,
    'del-stop-reject',
  );
  await new Promise((resolve) => setImmediate(resolve));
  stops += 1;
  liveSession.turn.requestStop();
  liveSession.turn.clearStop();
  rejectWrite(new Error('transcript closed on stop'));

  assert.deepEqual(await pending, { status: 'cancelled' });
  assert.deepEqual(streamed, []);
});
