import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotCommand, BotFileRef, BotHomeSettings } from '@droidex/protocol';
import { Bridge } from '../../lib/bridge';
import { BotClient, BotClientError, getBotClient, type BotClientErrorCode } from './client';
import {
  CODEX_LOGIN,
  FakeBotTransport,
  HOME_SETTINGS,
  makeActivityDetail,
  makeActivityRow,
  makeDecision,
  makeFileRow,
  makeSnapshot,
  openClient,
} from './client.test-fixtures';

function expectClientError(promise: Promise<unknown>, code: BotClientErrorCode): Promise<void> {
  return assert.rejects(
    promise,
    (err: unknown) => err instanceof BotClientError && err.code === code,
  );
}

test('buffers bot.batch events during snapshot load, skips stale seq, and applies consecutive commits atomically', async () => {
  const transport = new FakeBotTransport();
  const client = new BotClient(transport);
  const transitions: number[] = [];
  client.subscribe(() => {
    const seq = client.getState().snapshot?.seq;
    if (seq !== undefined) transitions.push(seq);
  });

  const openPromise = client.open();
  assert.equal(client.getState().status, 'loading');
  assert.equal(client.getState().syncing, true);

  for (const seq of [8, 9]) {
    transport.emitBatch(seq, [{ kind: 'changed', changes: { paused: true } }]);
  }
  const secondRow = makeActivityRow({
    commitmentId: 'c_2',
    title: 'Draft release notes',
    changedAt: 20,
    status: 'running',
  });
  transport.emitBatch(10, [
    { kind: 'changed', changes: { profile: { name: 'Atlas', revision: 2 } } },
    { kind: 'activityChanged', row: secondRow },
    {
      kind: 'homeMessage',
      message: { kind: 'user', id: 'm_10', at: 10, text: 'Ship it', delivery: 'queued' },
    },
    { kind: 'filesChanged', rows: [makeFileRow()] },
  ]);
  transport.emitBatch(11, [
    {
      kind: 'homeMessage',
      message: { kind: 'user', id: 'm_10', at: 10, text: 'Ship it', delivery: 'delivered' },
    },
    {
      kind: 'decisionChanged',
      decision: makeDecision({
        revision: 3,
        state: 'approved',
        settlement: { by: 'user', choice: { kind: 'approve' }, at: 11 },
        result: 'callback-settled',
      }),
    },
  ]);

  transport.replySnapshot('bot.open', { seq: 9 });
  assert.equal((await openPromise).seq, 11);
  assert.equal(client.getState().status, 'ready');
  assert.equal(client.getState().syncing, false);
  assert.equal(client.getState().snapshot?.paused, false);
  assert.equal(client.getState().snapshot?.profile.name, 'Atlas');
  assert.deepEqual(
    client.getState().snapshot?.activity.map((r) => r.commitmentId),
    ['c_2', 'c_1'],
  );
  assert.equal(client.getState().snapshot?.decisions.length, 0);
  const firstMsg = client.getState().homeMessages[0];
  assert.equal(firstMsg?.kind, 'user');
  if (firstMsg?.kind === 'user') assert.equal(firstMsg.delivery, 'delivered');
  assert.equal(client.getState().filesLoaded, true);
  assert.deepEqual(transitions, [11]);

  transport.emitBatch(11, [{ kind: 'changed', changes: { paused: true } }]);
  assert.equal(client.getState().snapshot?.paused, false);

  transport.emitBatch(12, [
    { kind: 'changed', changes: { paused: true } },
    { kind: 'activityRemoved', commitmentId: 'c_2' },
  ]);
  assert.equal(client.getState().snapshot?.seq, 12);
  assert.equal(client.getState().snapshot?.paused, true);
  assert.deepEqual(
    client.getState().snapshot?.activity.map((r) => r.commitmentId),
    ['c_1'],
  );
  assert.deepEqual(transitions, [11, 12]);
  client.dispose();
});

test('refetches snapshot on seq gap, refreshes tracked open activity details, and bounds stalled gap loops', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const untrack = client.trackActivityDetail('c_1');
  const detailPromise = client.readActivity('c_1');
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: transport.lastCommand('bot.activity.read').requestId,
    seq: 9,
    detail: makeActivityDetail({ preview: 'Initial detail.' }),
  });
  assert.equal((await detailPromise).ok, true);

  transport.emitBatch(12, [
    { kind: 'changed', changes: { profile: { name: 'PostGap', revision: 4 } } },
  ]);
  assert.equal(client.getState().snapshot?.seq, 9);
  assert.equal(client.getState().syncing, true);

  transport.replySnapshot('bot.snapshot', {
    seq: 11,
    profile: { name: 'AtEleven', revision: 3 },
    activity: [makeActivityRow({ revision: 5, preview: 'Updated after gap.' })],
  });
  await Promise.resolve();
  assert.equal(client.getState().snapshot?.seq, 12);
  assert.equal(client.getState().snapshot?.profile.name, 'PostGap');

  const refreshDetailCmd = transport.lastCommand('bot.activity.read');
  assert.equal(refreshDetailCmd.commitmentId, 'c_1');
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: refreshDetailCmd.requestId,
    seq: 12,
    detail: makeActivityDetail({
      revision: 5,
      preview: 'Updated after gap.',
      timeline: [{ at: 12, kind: 'status', text: 'Checks re-verified.' }],
    }),
  });
  await Promise.resolve();
  assert.equal(client.getState().activityDetails.c_1?.timeline[0]?.text, 'Checks re-verified.');
  untrack();

  // Stalled server behind gapped seq 20 stops after bounded retries.
  transport.emitBatch(20, [{ kind: 'changed', changes: { paused: true } }]);
  const startCount = transport.sent.filter((c) => c.type === 'bot.snapshot').length;
  let seen = startCount - 1;
  for (let i = 0; i < 6; i += 1) {
    const snapshots = transport.sent.filter((c) => c.type === 'bot.snapshot');
    if (snapshots.length === seen) break;
    seen = snapshots.length;
    transport.replySnapshot('bot.snapshot', { seq: 12 });
    await Promise.resolve();
  }
  assert.equal(seen - startCount + 1, 3);
  assert.equal(client.getState().syncing, false);
  assert.match(client.getState().error ?? '', /sequence gap/i);
  client.dispose();
});

test('handles sidecar reconnect, runtime replacement, offline refusal, and bridge resync cleanly', async () => {
  const { transport, client } = await openClient({
    seq: 9,
    activity: [makeActivityRow({ commitmentId: 'c_1' }), makeActivityRow({ commitmentId: 'c_2' })],
  });
  const untrack1 = client.trackActivityDetail('c_1');
  const untrack2 = client.trackActivityDetail('c_2');

  const orphanedMutation = client.pause();
  transport.triggerReconnect();
  await expectClientError(orphanedMutation, 'disconnected');

  transport.replySnapshot('bot.snapshot', {
    seq: 14,
    activity: [makeActivityRow({ commitmentId: 'c_1' })],
  });
  await Promise.resolve();
  assert.deepEqual(
    transport.sent.filter((c) => c.type === 'bot.activity.read').map((c) => c.commitmentId),
    ['c_1'],
  );

  const pendingBeforeRestart = client.resume();
  const refreshPromise = client.refresh();
  const resentSnapId = transport.lastCommand('bot.snapshot').requestId;
  const snapCountBefore = transport.sent.filter((c) => c.type === 'bot.snapshot').length;
  transport.triggerRuntimeReplaced([resentSnapId]);
  await expectClientError(pendingBeforeRestart, 'runtime-replaced');
  assert.equal(transport.sent.filter((c) => c.type === 'bot.snapshot').length, snapCountBefore);

  transport.replySnapshot('bot.snapshot', { seq: 15 });
  assert.equal((await refreshPromise).seq, 15);

  transport.connected = false;
  const sentBeforeOffline = transport.sent.length;
  await expectClientError(client.pause(), 'disconnected');
  assert.equal(transport.sent.length, sentBeforeOffline);

  transport.connected = true;
  transport.emitRaw({
    type: 'error',
    code: 'bridge.resync_required',
    message: 'Reset.',
    recoverable: true,
  });
  assert.equal(transport.lastCommand('bot.snapshot').type, 'bot.snapshot');

  untrack1();
  untrack2();
  client.dispose();
});

test('validates snapshots, batches, replies, and outgoing commands against @droidex/protocol wire schemas', async () => {
  const transport = new FakeBotTransport();
  const validationErrors: string[] = [];
  const client = new BotClient(transport, {
    onValidationError: (msg) => validationErrors.push(msg),
  });

  await expectClientError(client.sendHomeMessage('   '), 'invalid-command');
  await expectClientError(client.readActivity('Fix the auth test'), 'invalid-command');
  await expectClientError(
    client.updateHomeSettings({
      expectedGeneration: 2,
      expectedRevision: 5,
      changes: { login: { provider: 'codex', droidProfile: 'alt' } },
    }),
    'invalid-command',
  );
  assert.equal(transport.sent.length, 0);

  const badOpen = client.open();
  transport.emitRaw({
    type: 'bot.snapshot',
    requestId: transport.lastCommand('bot.open').requestId,
    snapshot: {
      ...makeSnapshot(),
      decisions: [{ ...makeDecision(), policyRevision: 1, bindingEpoch: 2 }],
    },
  });
  await expectClientError(badOpen, 'invalid-response');
  assert.equal(client.getState().status, 'error');

  const goodOpen = client.open();
  transport.replySnapshot('bot.open', { seq: 9 });
  await goodOpen;

  transport.emitRaw({
    type: 'bot.batch',
    botId: 'bot-1',
    seq: 10,
    events: [{ kind: 'unknownEvent' }],
  });
  assert.equal(client.getState().snapshot?.seq, 9);
  transport.replySnapshot('bot.snapshot', { seq: 10 });
  await Promise.resolve();
  assert.equal(client.getState().snapshot?.seq, 10);

  const badSettings = client.updateHomeSettings({
    expectedGeneration: 2,
    expectedRevision: 5,
    changes: { modelId: 'gpt-6.2-sol' },
  });
  transport.emitRaw({
    type: 'bot.home.settings',
    requestId: transport.lastCommand('bot.home.updateSettings').requestId,
    fields: { modelId: { state: 'applied' } },
  });
  await expectClientError(badSettings, 'invalid-response');
  assert.ok(validationErrors.length >= 3);
  client.dispose();
});

test('handles settings revision conflicts, field-level receipts, and stale actions returning current', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const staleHome = client.updateHomeSettings({
    expectedGeneration: 2,
    expectedRevision: 5,
    changes: { login: { provider: 'claude' }, modelId: 'claude-opus-5-5' },
    interrupt: true,
  });
  transport.replyStale('bot.home.updateSettings', 'Home settings changed.', {
    revision: 6,
    generation: 3,
  });
  assert.deepEqual(await staleHome, {
    ok: false,
    code: 'stale',
    message: 'Home settings changed.',
    current: { revision: 6, generation: 3 },
  });
  assert.equal(client.getState().snapshot?.home.settingsRevision, 5);

  const partialHomePromise = client.updateHomeSettings({
    expectedGeneration: 2,
    expectedRevision: 5,
    changes: { modelId: 'claude-opus-5-5', reasoningEffort: 'max' },
  });
  const confirmed: BotHomeSettings = {
    login: CODEX_LOGIN,
    modelId: 'claude-opus-5-5',
    reasoningEffort: 'high',
  };
  transport.emitReply({
    type: 'bot.home.settings',
    requestId: transport.lastCommand('bot.home.updateSettings').requestId,
    fields: {
      modelId: { state: 'applied' },
      reasoningEffort: { state: 'rejected', reason: 'Effort max is unavailable.' },
    },
    confirmed,
  });
  const partialHome = await partialHomePromise;
  assert.equal(partialHome.ok, true);
  if (partialHome.ok) assert.deepEqual(partialHome.confirmed, confirmed);

  const instrConflict = client.updateInstructions({
    expectedRevision: 3,
    text: 'Keep edits minimal.',
  });
  transport.replyStale('bot.instructions.update', 'Instructions changed.', {
    revision: 4,
    text: 'Prefer tiny diffs.',
  });
  assert.deepEqual(await instrConflict, {
    ok: false,
    code: 'stale',
    message: 'Instructions changed.',
    current: { revision: 4, text: 'Prefer tiny diffs.' },
  });

  const staleStop = client.stopChat({ chat: 'chat-1', epoch: 1 });
  transport.replyStale('bot.chat.stop', 'Chat epoch advanced.', { epoch: 2 });
  assert.deepEqual(await staleStop, {
    ok: false,
    code: 'stale',
    message: 'Chat epoch advanced.',
    current: { epoch: 2 },
  });

  const settlePromise = client.settleDecision({
    decisionId: 'd_1',
    revision: 2,
    choice: { kind: 'approve' },
  });
  transport.emitReply({
    type: 'bot.decision.settled',
    requestId: transport.lastCommand('bot.decision.settle').requestId,
    seq: 10,
    decision: makeDecision({
      revision: 3,
      state: 'approved',
      settlement: { by: 'user', choice: { kind: 'approve' }, at: 10 },
      result: 'callback-settled',
    }),
  });
  const settled = await settlePromise;
  assert.equal(settled.ok, true);
  if (settled.ok) assert.equal(settled.decision.state, 'approved');
  // Direct reply must not advance snapshot.seq ahead of the ordered bot.batch stream.
  assert.equal(client.getState().snapshot?.seq, 9);
  client.dispose();
});

test('handles available, changed, missing, and revoked files cleanly and keeps cached availability in sync', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const workspaceRef: BotFileRef = { kind: 'workspace', outputId: 'o_1', path: '/repo/NOTES.md' };
  const libraryRef: BotFileRef = { kind: 'library', artifactId: 'a1', version: 2 };

  const listPromise = client.listFiles();
  transport.emitReply({
    type: 'bot.files.rows',
    requestId: transport.lastCommand('bot.files.list').requestId,
    seq: 9,
    rows: [
      makeFileRow({ ref: workspaceRef, availability: 'available' }),
      makeFileRow({ ref: libraryRef, title: 'Design spec', availability: 'available' }),
    ],
  });
  assert.equal((await listPromise).ok, true);

  for (const availability of ['revoked', 'missing'] as const) {
    const openPromise = client.openFile(workspaceRef);
    transport.emitReply({
      type: 'bot.files.opened',
      requestId: transport.lastCommand('bot.files.open').requestId,
      ref: workspaceRef,
      availability,
    });
    assert.deepEqual(await openPromise, { ok: true, availability, ref: workspaceRef });
    assert.equal(client.getState().files[0]?.availability, availability);
  }

  const changedPromise = client.openFile(workspaceRef);
  transport.emitReply({
    type: 'bot.files.opened',
    requestId: transport.lastCommand('bot.files.open').requestId,
    ref: workspaceRef,
    availability: 'available',
    path: '/repo/NOTES.md',
    changedSince: true,
  });
  assert.deepEqual(await changedPromise, {
    ok: true,
    availability: 'available',
    ref: workspaceRef,
    path: '/repo/NOTES.md',
    changedSince: true,
  });

  const libOpenPromise = client.openFile(libraryRef);
  transport.emitReply({
    type: 'bot.files.opened',
    requestId: transport.lastCommand('bot.files.open').requestId,
    ref: libraryRef,
    availability: 'available',
  });
  assert.deepEqual(await libOpenPromise, { ok: true, availability: 'available', ref: libraryRef });

  const mismatchPromise = client.openFile(workspaceRef);
  transport.emitReply({
    type: 'bot.files.opened',
    requestId: transport.lastCommand('bot.files.open').requestId,
    ref: libraryRef,
    availability: 'available',
  });
  await expectClientError(mismatchPromise, 'invalid-response');

  const slowList = client.listFiles();
  const slowListId = transport.lastCommand('bot.files.list').requestId;
  transport.emitBatch(10, [
    { kind: 'filesChanged', rows: [makeFileRow({ ref: workspaceRef, availability: 'revoked' })] },
  ]);
  transport.emitReply({
    type: 'bot.files.rows',
    requestId: slowListId,
    seq: 9,
    rows: [makeFileRow({ ref: workspaceRef, availability: 'available' })],
  });
  await slowList;
  assert.equal(client.getState().files[0]?.availability, 'revoked');
  client.dispose();
});

test('covers Home paging with live merges, remaining Bot commands, timeouts, dispose, and singleton accessor', async (t) => {
  const { transport, client } = await openClient({ seq: 9 }, { requestTimeoutMs: 500 });

  const latestPagePromise = client.readHome();
  const latestReqId = transport.lastCommand('bot.home.read').requestId;
  transport.emitBatch(10, [
    {
      kind: 'homeMessage',
      message: { kind: 'bot', id: 'm_3', at: 3, text: 'On it.', segment: 'home-1' },
    },
  ]);
  transport.emitReply({
    type: 'bot.home.page',
    requestId: latestReqId,
    messages: [{ kind: 'user', id: 'm_2', at: 2, text: 'Go', delivery: 'delivered' }],
    nextCursor: 'cursor-1',
  });
  await latestPagePromise;
  assert.deepEqual(
    client.getState().homeMessages.map((m) => m.id),
    ['m_2', 'm_3'],
  );

  const olderPagePromise = client.readHome({ before: 'cursor-1' });
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [
      { kind: 'divider', id: 'm_1', at: 1, segment: 'home-1', settings: HOME_SETTINGS },
      { kind: 'user', id: 'm_2', at: 2, text: 'Go', delivery: 'delivered' },
    ],
  });
  await olderPagePromise;
  assert.deepEqual(
    client.getState().homeMessages.map((m) => m.id),
    ['m_1', 'm_2', 'm_3'],
  );

  const queuedPromise = client.sendHomeMessage('  keep\n    indentation');
  transport.emitReply({
    type: 'bot.home.queued',
    requestId: transport.lastCommand('bot.home.send').requestId,
    messageId: 'm_4',
  });
  assert.deepEqual(await queuedPromise, { ok: true, messageId: 'm_4' });

  const actListPromise = client.listActivity({ status: ['needs-user'] });
  transport.emitReply({
    type: 'bot.activity.rows',
    requestId: transport.lastCommand('bot.activity.list').requestId,
    seq: 10,
    rows: [makeActivityRow()],
  });
  assert.equal((await actListPromise).ok, true);

  const resultCommands: [BotCommand['type'], Promise<unknown>][] = [
    ['bot.home.stop', client.stopHome()],
    [
      'bot.profile.update',
      client.updateProfile({ expectedRevision: 1, changes: { name: 'Scout', personality: null } }),
    ],
    [
      'bot.delegation.update',
      client.updateDelegation({
        expectedRevision: 1,
        delegation: {
          logins: [{ login: CODEX_LOGIN, enabled: true }],
          pins: [],
          depthModels: [],
          workspaces: ['/repo'],
          unmetered: false,
          extraUsage: false,
          claudeShell: false,
          quotaShare: 85,
        },
      }),
    ],
    [
      'bot.rules.update',
      client.updateRules({ expectedRevision: 1, rules: [{ gate: 'deploy', text: 'Staging.' }] }),
    ],
    ['bot.commitment.cancel', client.cancelCommitment({ commitmentId: 'c_1', revision: 4 })],
    ['bot.commitment.pause', client.pauseCommitment({ commitmentId: 'c_1', revision: 4 })],
    ['bot.commitment.resume', client.resumeCommitment({ commitmentId: 'c_1', revision: 4 })],
    [
      'bot.commitment.steer',
      client.steerCommitment({ commitmentId: 'c_1', revision: 4, text: 'Focus on auth.' }),
    ],
  ];
  for (const [type, promise] of resultCommands) {
    transport.emitReply({
      type: 'bot.result',
      requestId: transport.lastCommand(type).requestId,
      ok: true,
      seq: 10,
    });
    assert.deepEqual(await promise, { ok: true, seq: 10 });
  }

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const timedOut = client.pause();
    t.mock.timers.tick(500);
    await expectClientError(timedOut, 'timeout');
  } finally {
    t.mock.timers.reset();
  }

  const pendingAtDispose = client.resume();
  client.dispose();
  await expectClientError(pendingAtDispose, 'disposed');
  assert.equal(transport.listenerCount(), 0);
  assert.throws(
    () => client.open(),
    (err: unknown) => err instanceof BotClientError && err.code === 'disposed',
  );
  assert.equal(getBotClient(), getBotClient());
});

test('works end-to-end over the real Bridge transport across events.batch and sidecar replacement', async () => {
  class FakeSocket {
    static readonly OPEN = 1;
    static instances: FakeSocket[] = [];
    readyState = 0;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      FakeSocket.instances.push(this);
    }
    send(value: string): void {
      this.sent.push(value);
    }
    open(): void {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    }
    receive(payload: unknown): void {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
    close(): void {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const prev = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  const reconnectQueue: (() => void)[] = [];
  Object.assign(globalThis, { window: { droidex: {} }, WebSocket: FakeSocket });

  try {
    const realBridge = new Bridge(
      async () => ({ port: 4110, token: 'tok' }),
      (cb) => reconnectQueue.push(cb),
    );
    const client = new BotClient(realBridge);
    await realBridge.start();
    const ws1 = FakeSocket.instances.at(-1)!;
    ws1.open();

    const openPromise = client.open();
    const openCmd = JSON.parse(ws1.sent.at(-1)!) as { type: string; requestId: string };
    assert.equal(openCmd.type, 'bot.open');
    ws1.receive({
      type: 'bot.snapshot',
      requestId: openCmd.requestId,
      snapshot: makeSnapshot({ seq: 9 }),
    });
    assert.equal((await openPromise).seq, 9);

    ws1.receive({
      type: 'events.batch',
      generation: 'g1',
      firstSeq: 1,
      lastSeq: 1,
      events: [
        {
          seq: 1,
          event: {
            type: 'bot.batch',
            botId: 'bot-1',
            seq: 10,
            events: [{ kind: 'changed', changes: { paused: true } }],
          },
        },
      ],
    });
    assert.equal(client.getState().snapshot?.seq, 10);
    assert.equal(client.getState().snapshot?.paused, true);

    const inflightResume = client.resume();
    ws1.close();
    reconnectQueue.shift()?.();
    await Promise.resolve();
    const ws2 = FakeSocket.instances.at(-1)!;
    ws2.open();
    await expectClientError(inflightResume, 'disconnected');

    const resyncCmd = JSON.parse(ws2.sent.at(-1)!) as { type: string; requestId: string };
    assert.equal(resyncCmd.type, 'bot.snapshot');
    ws2.receive({
      type: 'bridge.snapshot',
      generation: 'g2',
      lastSeq: 0,
      reason: 'generation_changed',
      snapshot: {
        runtime: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
        sessions: [],
        children: [],
        processes: {},
        persistence: { durable: true, hadUnflushedWork: false },
        interrupted: [],
      },
    });
    assert.equal(ws2.sent.length, 1);

    ws2.receive({
      type: 'bot.snapshot',
      requestId: resyncCmd.requestId,
      snapshot: makeSnapshot({ seq: 12, paused: false }),
    });
    await Promise.resolve();
    assert.equal(client.getState().snapshot?.seq, 12);
    assert.equal(client.getState().snapshot?.paused, false);
    client.dispose();
  } finally {
    Object.assign(globalThis, prev);
  }
});
