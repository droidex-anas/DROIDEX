import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotFileRef } from '@droidex/protocol';
import { Bridge } from '../../lib/bridge';
import { BotClient, BotClientError, type BotClientErrorCode } from './client';
import {
  FakeBotTransport,
  FakeSocket,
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

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function sentCount(transport: FakeBotTransport, type: string): number {
  return transport.sent.filter((command) => command.type === type).length;
}

test('applies batches buffered during snapshot load in one commit and drops stale ones', async () => {
  const transport = new FakeBotTransport();
  const client = new BotClient(transport);
  const committedSeqs: number[] = [];
  client.subscribe(() => {
    const seq = client.getState().snapshot?.seq;
    if (seq !== undefined) committedSeqs.push(seq);
  });

  const opened = client.open();
  transport.emitBatch(9, [{ kind: 'changed', changes: { paused: true } }]);
  transport.emitBatch(10, [
    { kind: 'changed', changes: { profile: { name: 'Atlas', revision: 2 } } },
    { kind: 'filesChanged', rows: [makeFileRow()] },
  ]);
  transport.emitBatch(11, [
    { kind: 'activityChanged', row: makeActivityRow({ commitmentId: 'c_2', changedAt: 20 }) },
  ]);
  transport.replySnapshot('bot.open', { seq: 9 });

  assert.equal((await opened).seq, 11);
  const { snapshot, filesLoaded } = client.getState();
  assert.equal(snapshot?.paused, false);
  assert.equal(snapshot?.profile.name, 'Atlas');
  assert.deepEqual(
    snapshot?.activity.map((row) => row.commitmentId),
    ['c_2', 'c_1'],
  );
  assert.equal(filesLoaded, true);
  assert.deepEqual(committedSeqs, [11]);

  transport.emitBatch(11, [{ kind: 'changed', changes: { paused: true } }]);
  assert.equal(client.getState().snapshot?.paused, false);
  client.dispose();
});

const resyncTriggers: Record<string, (transport: FakeBotTransport) => void> = {
  'A seq gap': (transport) => {
    transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);
  },
  'A reconnect': (transport) => {
    transport.triggerReconnect();
  },
};

for (const [trigger, causeResync] of Object.entries(resyncTriggers)) {
  test(`${trigger} refetches the snapshot and refreshes loaded Home, Files and open Activity`, async () => {
    const { transport, client } = await openClient({ seq: 9 });
    const home = client.readHome();
    transport.emitReply({
      type: 'bot.home.page',
      requestId: transport.lastCommand('bot.home.read').requestId,
      messages: [{ kind: 'user', id: 'm_1', at: 1, text: 'Go', delivery: 'delivered' }],
    });
    const files = client.listFiles();
    transport.emitReply({
      type: 'bot.files.rows',
      requestId: transport.lastCommand('bot.files.list').requestId,
      seq: 9,
      rows: [makeFileRow()],
    });
    client.trackActivityDetail('c_1');
    const detail = client.readActivity('c_1');
    transport.emitReply({
      type: 'bot.activity.detail',
      requestId: transport.lastCommand('bot.activity.read').requestId,
      seq: 9,
      detail: makeActivityDetail(),
    });
    await Promise.all([home, files, detail]);

    causeResync(transport);
    transport.replySnapshot('bot.snapshot', { seq: 11 });
    await flush();

    assert.equal(sentCount(transport, 'bot.home.read'), 2);
    assert.equal(sentCount(transport, 'bot.files.list'), 2);
    assert.equal(sentCount(transport, 'bot.activity.read'), 2);
    transport.emitReply({
      type: 'bot.home.page',
      requestId: transport.lastCommand('bot.home.read').requestId,
      messages: [
        { kind: 'user', id: 'm_1', at: 1, text: 'Go', delivery: 'delivered' },
        { kind: 'bot', id: 'm_missed', at: 10, text: 'Done.', segment: 'home-1' },
      ],
    });
    transport.emitReply({
      type: 'bot.files.rows',
      requestId: transport.lastCommand('bot.files.list').requestId,
      seq: 11,
      rows: [makeFileRow({ availability: 'revoked' })],
    });
    transport.emitReply({
      type: 'bot.activity.detail',
      requestId: transport.lastCommand('bot.activity.read').requestId,
      seq: 11,
      detail: makeActivityDetail({ preview: 'Re-verified after resync.' }),
    });
    await flush();

    const state = client.getState();
    assert.deepEqual(
      state.homeMessages.map((message) => message.id),
      ['m_1', 'm_missed'],
    );
    assert.equal(state.files[0]?.availability, 'revoked');
    assert.equal(state.activityDetails.c_1?.preview, 'Re-verified after resync.');
    client.dispose();
  });
}

test('a reconnect fails requests the old socket carried, and offline mutations are refused unsent', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const orphaned = client.pause();
  transport.triggerReconnect();
  await expectClientError(orphaned, 'disconnected');
  assert.equal(sentCount(transport, 'bot.snapshot'), 1);

  transport.connected = false;
  const sentBefore = transport.sent.length;
  await expectClientError(client.resume(), 'disconnected');
  assert.equal(transport.sent.length, sentBefore);
  client.dispose();
});

test('stops refetching after a bounded number of snapshots that never close a seq gap', async () => {
  const { transport, client } = await openClient({ seq: 12 });
  transport.emitBatch(20, [{ kind: 'changed', changes: { paused: true } }]);
  for (let attempt = 0; attempt < 5 && client.getState().syncing; attempt += 1) {
    transport.replySnapshot('bot.snapshot', { seq: 12 });
    await flush();
  }
  assert.equal(sentCount(transport, 'bot.snapshot'), 3);
  assert.equal(client.getState().syncing, false);
  assert.equal(client.getState().snapshot?.seq, 12);
  assert.match(client.getState().error ?? '', /sequence gap/i);
  client.dispose();
});

test('background Home refresh preserves loaded older pages and homeNextCursor across reconnect', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const latest = client.readHome();
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [{ kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'queued' }],
    nextCursor: 'cursor-1',
  });
  await latest;

  const older = client.readHome({ before: 'cursor-1' });
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [{ kind: 'user', id: 'm_1', at: 1, text: 'First', delivery: 'delivered' }],
    nextCursor: 'cursor-0',
  });
  await older;

  transport.triggerReconnect();
  transport.replySnapshot('bot.snapshot', { seq: 11 });
  await flush();

  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [
      { kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'delivered' },
      { kind: 'bot', id: 'm_3', at: 3, text: 'Missed while offline.', segment: 'home-1' },
    ],
    nextCursor: 'cursor-1',
  });
  await flush();

  const state = client.getState();
  assert.deepEqual(
    state.homeMessages.map((message) => message.id),
    ['m_1', 'm_2', 'm_3'],
  );
  assert.equal(
    state.homeMessages[1]?.kind === 'user' ? state.homeMessages[1].delivery : undefined,
    'delivered',
  );
  assert.equal(state.homeNextCursor, 'cursor-0');
  client.dispose();
});

test('older Home pagination started before a seq gap is ignored and retried against the recovered state', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const latest = client.readHome();
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [{ kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'delivered' }],
    nextCursor: 'cursor-1',
  });
  await latest;

  const staleOlder = client.readHome({ before: 'cursor-1' });
  const staleRequestId = transport.lastCommand('bot.home.read').requestId;

  transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);
  transport.emitReply({
    type: 'bot.home.page',
    requestId: staleRequestId,
    messages: [{ kind: 'user', id: 'm_1', at: 1, text: 'First', delivery: 'queued' }],
    nextCursor: 'cursor-0',
  });
  await staleOlder;

  assert.deepEqual(
    client.getState().homeMessages.map((message) => message.id),
    ['m_2'],
  );
  assert.equal(client.getState().homeNextCursor, 'cursor-1');

  transport.replySnapshot('bot.snapshot', { seq: 12 });
  await flush();

  const homeCommands = transport.sent.filter((command) => command.type === 'bot.home.read');
  const recoveredLatest = homeCommands.at(-2);
  const recoveredOlder = homeCommands.at(-1);
  assert.equal(recoveredLatest?.before, undefined);
  assert.equal(recoveredOlder?.before, 'cursor-1');

  assert.ok(recoveredLatest);
  assert.ok(recoveredOlder);
  transport.emitReply({
    type: 'bot.home.page',
    requestId: recoveredLatest.requestId,
    messages: [
      { kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'delivered' },
      { kind: 'bot', id: 'm_3', at: 3, text: 'Recovered.', segment: 'home-1' },
    ],
    nextCursor: 'cursor-1',
  });
  transport.emitReply({
    type: 'bot.home.page',
    requestId: recoveredOlder.requestId,
    messages: [{ kind: 'user', id: 'm_1', at: 1, text: 'First', delivery: 'delivered' }],
    nextCursor: 'cursor-0',
  });
  await flush();

  const state = client.getState();
  assert.deepEqual(
    state.homeMessages.map((message) => message.id),
    ['m_1', 'm_2', 'm_3'],
  );
  assert.equal(
    state.homeMessages[0]?.kind === 'user' ? state.homeMessages[0].delivery : undefined,
    'delivered',
  );
  assert.equal(state.homeNextCursor, 'cursor-0');

  const lateOlder = client.readHome({ before: 'cursor-0' });
  const lateRequestId = transport.lastCommand('bot.home.read').requestId;
  transport.emitBatch(15, [{ kind: 'changed', changes: { paused: false } }]);
  transport.replySnapshot('bot.snapshot', { seq: 15 });
  await flush();

  const retryOlder = transport.sent
    .filter((command) => command.type === 'bot.home.read' && command.before === 'cursor-0')
    .at(-1);
  assert.ok(retryOlder);
  assert.notEqual(retryOlder.requestId, lateRequestId);

  transport.emitReply({
    type: 'bot.home.page',
    requestId: lateRequestId,
    messages: [{ kind: 'user', id: 'm_0', at: 0, text: 'Zero', delivery: 'queued' }],
    nextCursor: 'cursor-stale',
  });
  await lateOlder;

  assert.deepEqual(
    client.getState().homeMessages.map((message) => message.id),
    ['m_1', 'm_2', 'm_3'],
  );
  assert.equal(client.getState().homeNextCursor, 'cursor-0');

  transport.emitReply({
    type: 'bot.home.page',
    requestId: retryOlder.requestId,
    messages: [{ kind: 'user', id: 'm_0', at: 0, text: 'Zero', delivery: 'delivered' }],
  });
  await flush();

  assert.deepEqual(
    client.getState().homeMessages.map((message) => message.id),
    ['m_0', 'm_1', 'm_2', 'm_3'],
  );
  assert.equal(
    client.getState().homeMessages[0]?.kind === 'user'
      ? client.getState().homeMessages[0].delivery
      : undefined,
    'delivered',
  );
  assert.equal(client.getState().homeNextCursor, undefined);
  client.dispose();
});

test('a second seq gap after an older Home retry and final page complete does not retry or restore a satisfied cursor', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const user = (
    id: string,
    at: number,
    text: string,
    delivery: 'queued' | 'delivered' = 'delivered',
  ) => ({ kind: 'user', id, at, text, delivery }) as const;
  const bot = (id: string, at: number, text: string) =>
    ({ kind: 'bot', id, at, text, segment: 'home-1' }) as const;
  const replyPage = (
    requestId: string,
    messages: (ReturnType<typeof user> | ReturnType<typeof bot>)[],
    nextCursor?: string,
  ) =>
    transport.emitReply(
      nextCursor === undefined
        ? { type: 'bot.home.page', requestId, messages }
        : { type: 'bot.home.page', requestId, messages, nextCursor },
    );

  const latest = client.readHome();
  replyPage(
    transport.lastCommand('bot.home.read').requestId,
    [user('m_2', 2, 'Second')],
    'cursor-1',
  );
  await latest;

  // Leave the original older-page request pending across both sequence gaps.
  const originalOlder = client.readHome({ before: 'cursor-1' });
  const originalRequestId = transport.lastCommand('bot.home.read').requestId;

  transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);
  transport.replySnapshot('bot.snapshot', { seq: 12 });
  await flush();

  const readsAfterGap1 = transport.sent.filter((command) => command.type === 'bot.home.read');
  const recoveredLatest1 = readsAfterGap1.at(-2);
  const recoveredOlder1 = readsAfterGap1.at(-1);
  assert.equal(recoveredLatest1?.before, undefined);
  assert.equal(recoveredOlder1?.before, 'cursor-1');
  assert.notEqual(recoveredOlder1?.requestId, originalRequestId);
  assert.ok(recoveredLatest1 && recoveredOlder1);

  replyPage(
    recoveredLatest1.requestId,
    [user('m_2', 2, 'Second'), bot('m_3', 3, 'Gap 1')],
    'cursor-1',
  );
  replyPage(recoveredOlder1.requestId, [user('m_1', 1, 'First')], 'cursor-0');
  await flush();
  assert.equal(client.getState().homeNextCursor, 'cursor-0');

  const finalPage = client.readHome({ before: 'cursor-0' });
  replyPage(transport.lastCommand('bot.home.read').requestId, [user('m_0', 0, 'Zero')]);
  await finalPage;
  assert.equal(client.getState().homeNextCursor, undefined);

  const homeReadsBeforeGap2 = sentCount(transport, 'bot.home.read');
  transport.emitBatch(15, [{ kind: 'changed', changes: { paused: false } }]);
  transport.replySnapshot('bot.snapshot', { seq: 15 });
  await flush();

  const readsAfterGap2 = transport.sent
    .filter((command) => command.type === 'bot.home.read')
    .slice(homeReadsBeforeGap2);
  assert.equal(readsAfterGap2.length, 1);
  assert.equal(readsAfterGap2[0]?.before, undefined);

  replyPage(
    readsAfterGap2[0].requestId,
    [user('m_2', 2, 'Second'), bot('m_3', 3, 'Gap 1'), bot('m_4', 4, 'Gap 2')],
    'cursor-1',
  );
  await flush();

  // Neither the unresolved original request nor a stale-cursor call may restore a cursor.
  replyPage(originalRequestId, [user('m_1', 1, 'First', 'queued')], 'cursor-0');
  await originalOlder;
  const staleCursorRead = client.readHome({ before: 'cursor-1' });
  replyPage(
    transport.lastCommand('bot.home.read').requestId,
    [user('m_1', 1, 'First')],
    'cursor-0',
  );
  await staleCursorRead;

  assert.deepEqual(
    client.getState().homeMessages.map((message) => message.id),
    ['m_0', 'm_1', 'm_2', 'm_3', 'm_4'],
  );
  assert.equal(client.getState().homeNextCursor, undefined);
  client.dispose();
});

test('a live update to an older Home message during refresh updates it in place without resetting pagination', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const latest = client.readHome();
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [{ kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'queued' }],
    nextCursor: 'cursor-1',
  });
  await latest;

  const older = client.readHome({ before: 'cursor-1' });
  transport.emitReply({
    type: 'bot.home.page',
    requestId: transport.lastCommand('bot.home.read').requestId,
    messages: [{ kind: 'user', id: 'm_1', at: 1, text: 'First', delivery: 'queued' }],
    nextCursor: 'cursor-0',
  });
  await older;

  transport.triggerReconnect();
  transport.replySnapshot('bot.snapshot', { seq: 11 });
  await flush();

  const refreshRequestId = transport.lastCommand('bot.home.read').requestId;
  transport.emitBatch(12, [
    {
      kind: 'homeMessage',
      message: { kind: 'user', id: 'm_1', at: 1, text: 'First', delivery: 'delivered' },
    },
    {
      kind: 'homeMessage',
      message: { kind: 'bot', id: 'm_4', at: 4, text: 'Live tail.', segment: 'home-1' },
    },
  ]);

  transport.emitReply({
    type: 'bot.home.page',
    requestId: refreshRequestId,
    messages: [
      { kind: 'user', id: 'm_2', at: 2, text: 'Second', delivery: 'delivered' },
      { kind: 'bot', id: 'm_3', at: 3, text: 'Missed while offline.', segment: 'home-1' },
    ],
    nextCursor: 'cursor-1',
  });
  await flush();

  const state = client.getState();
  assert.deepEqual(
    state.homeMessages.map((message) => message.id),
    ['m_1', 'm_2', 'm_3', 'm_4'],
  );
  assert.equal(
    state.homeMessages[0]?.kind === 'user' ? state.homeMessages[0].delivery : undefined,
    'delivered',
  );
  assert.equal(
    state.homeMessages[1]?.kind === 'user' ? state.homeMessages[1].delivery : undefined,
    'delivered',
  );
  assert.equal(state.homeNextCursor, 'cursor-0');
  client.dispose();
});

test('a first Files read started before a seq gap cannot install stale rows and is refetched on recovery', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const staleRead = client.listFiles();
  const staleRequestId = transport.lastCommand('bot.files.list').requestId;

  transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);
  transport.replySnapshot('bot.snapshot', { seq: 12 });
  await flush();

  assert.equal(sentCount(transport, 'bot.files.list'), 2);
  const freshRequestId = transport.lastCommand('bot.files.list').requestId;

  transport.emitReply({
    type: 'bot.files.rows',
    requestId: staleRequestId,
    seq: 9,
    rows: [makeFileRow({ title: 'Stale pre-gap file' })],
  });
  await staleRead;

  assert.equal(client.getState().filesLoaded, false);
  assert.deepEqual(client.getState().files, []);

  transport.emitReply({
    type: 'bot.files.rows',
    requestId: freshRequestId,
    seq: 12,
    rows: [makeFileRow({ title: 'Fresh post-gap file', availability: 'revoked' })],
  });
  await flush();

  assert.equal(client.getState().filesLoaded, true);
  assert.equal(client.getState().files[0]?.title, 'Fresh post-gap file');
  assert.equal(client.getState().files[0]?.availability, 'revoked');
  client.dispose();
});

test('a first Files read that finishes while a resync snapshot is in flight stays uncached until recovery refetches', async () => {
  const { transport, client } = await openClient({ seq: 9 });

  const staleRead = client.listFiles();
  const staleRequestId = transport.lastCommand('bot.files.list').requestId;

  transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);
  transport.emitReply({
    type: 'bot.files.rows',
    requestId: staleRequestId,
    seq: 9,
    rows: [makeFileRow({ title: 'Stale during resync' })],
  });
  await staleRead;

  assert.equal(client.getState().filesLoaded, false);
  assert.deepEqual(client.getState().files, []);

  transport.replySnapshot('bot.snapshot', { seq: 12 });
  await flush();

  assert.equal(sentCount(transport, 'bot.files.list'), 2);
  transport.emitReply({
    type: 'bot.files.rows',
    requestId: transport.lastCommand('bot.files.list').requestId,
    seq: 12,
    rows: [makeFileRow({ title: 'Recovered file' })],
  });
  await flush();

  assert.equal(client.getState().filesLoaded, true);
  assert.equal(client.getState().files[0]?.title, 'Recovered file');
  client.dispose();
});

test('snapshot and Activity detail both keep only open and deferred decisions', async () => {
  const { transport, client } = await openClient({
    seq: 9,
    decisions: [makeDecision(), makeDecision({ id: 'd_2', state: 'deferred' })],
  });
  client.trackActivityDetail('c_1');
  const detail = client.readActivity('c_1');
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: transport.lastCommand('bot.activity.read').requestId,
    seq: 9,
    detail: makeActivityDetail({
      decisions: [
        makeDecision(),
        makeDecision({ id: 'd_2', state: 'deferred' }),
        makeDecision({
          id: 'd_3',
          state: 'approved',
          settlement: { by: 'user', choice: { kind: 'approve' }, at: 8 },
          result: 'callback-settled',
        }),
      ],
    }),
  });
  const detailResult = await detail;
  assert.equal(detailResult.ok, true);
  assert.deepEqual(
    detailResult.detail.decisions.map(({ id, state }) => ({ id, state })),
    [
      { id: 'd_1', state: 'open' },
      { id: 'd_2', state: 'deferred' },
    ],
  );

  assert.deepEqual(
    client.getState().activityDetails.c_1?.decisions.map(({ id, state }) => ({ id, state })),
    [
      { id: 'd_1', state: 'open' },
      { id: 'd_2', state: 'deferred' },
    ],
  );

  transport.emitBatch(10, [
    {
      kind: 'decisionChanged',
      decision: makeDecision({
        revision: 3,
        state: 'settling',
        settlement: { by: 'user', choice: { kind: 'approve' }, at: 10 },
      }),
    },
  ]);

  assert.deepEqual(
    client.getState().snapshot?.decisions.map(({ id, state }) => ({ id, state })),
    [{ id: 'd_2', state: 'deferred' }],
  );
  assert.deepEqual(
    client.getState().activityDetails.c_1?.decisions.map(({ id, state }) => ({ id, state })),
    [{ id: 'd_2', state: 'deferred' }],
  );

  transport.emitBatch(11, [
    {
      kind: 'decisionChanged',
      decision: makeDecision({
        id: 'd_2',
        revision: 3,
        state: 'denied',
        settlement: { by: 'user', choice: { kind: 'deny' }, at: 11 },
        result: 'callback-settled',
      }),
    },
  ]);

  assert.deepEqual(client.getState().snapshot?.decisions, []);
  assert.deepEqual(client.getState().activityDetails.c_1?.decisions, []);
  client.dispose();
});

test('a late Activity detail reply behind the current seq cannot restore a decision settled by a newer batch', async () => {
  const { transport, client } = await openClient({
    seq: 11,
    decisions: [makeDecision({ id: 'd_1', revision: 2, state: 'open' })],
  });
  client.trackActivityDetail('c_1');

  const refresh = client.readActivity('c_1');
  const readRequestId = transport.lastCommand('bot.activity.read').requestId;

  const updatedRow = makeActivityRow({ revision: 4, status: 'running', preview: 'Settling.' });
  delete updatedRow.blocker;
  transport.emitBatch(12, [
    {
      kind: 'decisionChanged',
      decision: makeDecision({
        id: 'd_1',
        revision: 3,
        state: 'settling',
        settlement: { by: 'user', choice: { kind: 'approve' }, at: 12 },
      }),
    },
    { kind: 'activityChanged', row: updatedRow },
  ]);

  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: readRequestId,
    seq: 11,
    detail: makeActivityDetail({
      decisions: [makeDecision({ id: 'd_1', revision: 2, state: 'open' })],
    }),
  });
  const outcome = await refresh;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.seq, 12);
  assert.deepEqual(outcome.detail.decisions, []);
  assert.equal(outcome.detail.status, 'running');
  assert.equal(outcome.detail.blocker, undefined);

  const detail = client.getState().activityDetails.c_1;
  assert.ok(detail);
  assert.deepEqual(detail.decisions, []);
  assert.equal(detail.status, 'running');
  assert.equal(detail.blocker, undefined);
  client.dispose();
});

test('invalidated or removed Activity detail reads return an explicit failure instead of obsolete decisions', async () => {
  const { transport, client } = await openClient({
    seq: 9,
    decisions: [makeDecision({ id: 'd_1', revision: 2, state: 'open' })],
  });

  const duringResync = client.readActivity('c_1');
  const duringResyncId = transport.lastCommand('bot.activity.read').requestId;
  const afterResync = client.readActivity('c_1');
  const afterResyncId = transport.lastCommand('bot.activity.read').requestId;

  transport.emitBatch(12, [{ kind: 'changed', changes: { paused: true } }]);

  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: duringResyncId,
    seq: 9,
    detail: makeActivityDetail({
      decisions: [makeDecision({ id: 'd_1', revision: 2, state: 'open' })],
    }),
  });
  const duringResult = await duringResync;
  assert.equal(duringResult.ok, false);
  assert.equal(duringResult.code, 'stale');
  assert.equal(client.getState().activityDetails.c_1, undefined);

  transport.replySnapshot('bot.snapshot', { seq: 12, decisions: [] });
  await flush();

  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: afterResyncId,
    seq: 9,
    detail: makeActivityDetail({
      decisions: [makeDecision({ id: 'd_1', revision: 2, state: 'open' })],
    }),
  });
  const afterResult = await afterResync;
  assert.equal(afterResult.ok, false);
  assert.equal(afterResult.code, 'stale');
  assert.equal(client.getState().activityDetails.c_1, undefined);

  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: transport.lastCommand('bot.activity.read').requestId,
    seq: 12,
    detail: makeActivityDetail({ decisions: [] }),
  });
  await flush();
  assert.deepEqual(client.getState().activityDetails.c_1?.decisions, []);

  const removedRead = client.readActivity('c_1');
  const removedReadId = transport.lastCommand('bot.activity.read').requestId;
  transport.emitBatch(13, [{ kind: 'activityRemoved', commitmentId: 'c_1' }]);
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: removedReadId,
    seq: 12,
    detail: makeActivityDetail({ decisions: [makeDecision()] }),
  });
  const removedResult = await removedRead;
  assert.equal(removedResult.ok, false);
  assert.equal(removedResult.code, 'not-found');
  assert.equal(client.getState().activityDetails.c_1, undefined);
  client.dispose();
});

test('a settings conflict returns the current revision without touching the snapshot', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const update = client.updateHomeSettings({
    expectedGeneration: 2,
    expectedRevision: 5,
    changes: { modelId: 'claude-opus-5-5' },
  });
  transport.replyStale('bot.home.updateSettings', 'Home settings changed.', {
    revision: 6,
    generation: 3,
  });
  assert.deepEqual(await update, {
    ok: false,
    code: 'stale',
    message: 'Home settings changed.',
    current: { revision: 6, generation: 3 },
  });
  assert.equal(client.getState().snapshot?.home.settingsRevision, 5);
  client.dispose();
});

test('opening a revoked file updates its cached row, and a reply for another file is rejected', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const ref: BotFileRef = { kind: 'workspace', outputId: 'o_1', path: '/repo/NOTES.md' };
  const list = client.listFiles();
  transport.emitReply({
    type: 'bot.files.rows',
    requestId: transport.lastCommand('bot.files.list').requestId,
    seq: 9,
    rows: [makeFileRow({ ref })],
  });
  await list;

  const revoked = client.openFile(ref);
  transport.emitReply({
    type: 'bot.files.opened',
    requestId: transport.lastCommand('bot.files.open').requestId,
    ref,
    availability: 'revoked',
  });
  assert.deepEqual(await revoked, { ok: true, availability: 'revoked', ref });
  assert.equal(client.getState().files[0]?.availability, 'revoked');

  const mismatched = client.openFile(ref);
  transport.emitReply({
    type: 'bot.files.opened',
    requestId: transport.lastCommand('bot.files.open').requestId,
    ref: { kind: 'library', artifactId: 'a1', version: 2 },
    availability: 'available',
  });
  await expectClientError(mismatched, 'invalid-response');
  client.dispose();
});

test('refuses an invalid outgoing command without sending it', async () => {
  const transport = new FakeBotTransport();
  const client = new BotClient(transport);
  await expectClientError(client.sendHomeMessage('   '), 'invalid-command');
  assert.equal(transport.sent.length, 0);
  client.dispose();
});

test('over the real Bridge, a malformed reply fails its request at once and a request sent before the first answer survives a runtime replacement', async () => {
  const requestIdOf = (socket: FakeSocket, type: string): string => {
    const raw = socket.sent.find((value) => (JSON.parse(value) as { type: string }).type === type);
    assert.ok(raw, `${type} was not sent`);
    return (JSON.parse(raw) as { requestId: string }).requestId;
  };

  const previous = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  Object.assign(globalThis, { window: { droidex: {} }, WebSocket: FakeSocket });
  try {
    const bridge = new Bridge(
      async () => ({ port: 4120, token: 'tok' }),
      () => undefined,
    );
    const client = new BotClient(bridge, { requestTimeoutMs: 1_000 });
    await bridge.start();
    const socket = FakeSocket.instances.at(-1);
    assert.ok(socket);
    socket.open();

    const opened = client.open();
    const paused = client.pause();
    socket.receive({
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
    socket.receive({
      type: 'bot.result',
      requestId: requestIdOf(socket, 'bot.pause'),
      ok: true,
      seq: 10,
    });
    assert.deepEqual(await paused, { ok: true, seq: 10 });
    socket.receive({
      type: 'bot.snapshot',
      requestId: requestIdOf(socket, 'bot.open'),
      snapshot: makeSnapshot({ seq: 10 }),
    });
    assert.equal((await opened).seq, 10);

    const queued = client.sendHomeMessage('Ship it');
    socket.receive({ type: 'bot.home.queued', requestId: requestIdOf(socket, 'bot.home.send') });
    await expectClientError(queued, 'invalid-response');
    client.dispose();
  } finally {
    Object.assign(globalThis, previous);
  }
});
