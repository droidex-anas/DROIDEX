import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type FakeBotTransport,
  flush,
  makeActivityDetail,
  makeActivityRow,
  makeDecision,
  openClient,
  sentCount,
} from './client.test-fixtures';

const replyDetail = (
  transport: FakeBotTransport,
  requestId: string,
  seq: number,
  timeline: string[],
) => {
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId,
    seq,
    detail: makeActivityDetail({
      timeline: timeline.map((text, at) => ({ at, kind: 'report', text })),
    }),
  });
};

test('an open Activity detail is read again when its commitment changes, once per missed change', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const reads = () => sentCount(transport, 'bot.activity.read');
  const lastRead = () => transport.lastCommand('bot.activity.read').requestId;
  const changed = (seq: number, commitmentId = 'c_1') => {
    transport.emitBatch(seq, [{ kind: 'activityChanged', row: makeActivityRow({ commitmentId }) }]);
  };
  const timeline = () => client.getState().activityDetails.c_1?.timeline.map(({ text }) => text);
  const release = client.trackActivityDetail('c_1');
  const opened = client.readActivity('c_1');

  // Changes during a read never supersede it; together they cost one more read.
  changed(10);
  changed(11);
  assert.equal(reads(), 1);
  replyDetail(transport, lastRead(), 9, ['Started']);
  assert.equal((await opened).ok, true);
  assert.deepEqual(timeline(), ['Started']);
  await flush();
  assert.equal(reads(), 2);

  // This reply is ahead of the batch that carries the same change, so nothing is read again.
  replyDetail(transport, lastRead(), 12, ['Started', 'Reported']);
  await flush();
  changed(12);
  await flush();
  assert.deepEqual(timeline(), ['Started', 'Reported']);
  assert.equal(reads(), 2);

  changed(13, 'c_2');
  assert.equal(reads(), 2);
  changed(14);
  assert.equal(reads(), 3);
  replyDetail(transport, lastRead(), 14, ['Started', 'Reported', 'Merged']);
  await flush();
  assert.deepEqual(timeline(), ['Started', 'Reported', 'Merged']);

  release();
  changed(15);
  await flush();
  assert.equal(reads(), 3);
  client.dispose();
});

test('a failed or late re-read of an open detail neither loops nor replaces newer content', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const reads = () => sentCount(transport, 'bot.activity.read');
  const lastRead = () => transport.lastCommand('bot.activity.read').requestId;
  client.trackActivityDetail('c_1');
  transport.emitBatch(10, [{ kind: 'activityChanged', row: makeActivityRow() }]);
  const automatic = lastRead();
  const asked = client.readActivity('c_1');
  replyDetail(transport, lastRead(), 10, ['Newest']);
  assert.equal((await asked).ok, true);
  replyDetail(transport, automatic, 10, ['Late']);
  await flush();
  assert.deepEqual(
    client.getState().activityDetails.c_1?.timeline.map(({ text }) => text),
    ['Newest'],
  );
  assert.equal(reads(), 2);

  transport.emitBatch(11, [{ kind: 'activityChanged', row: makeActivityRow() }]);
  transport.emitReply({
    type: 'bot.result',
    requestId: lastRead(),
    ok: false,
    code: 'unavailable',
    message: 'Bot is unavailable.',
  });
  await flush();
  assert.equal(reads(), 3);

  // Disposing while a re-read is in flight sends nothing more.
  transport.emitBatch(12, [{ kind: 'activityChanged', row: makeActivityRow() }]);
  transport.emitBatch(13, [{ kind: 'activityChanged', row: makeActivityRow() }]);
  client.dispose();
  await flush();
  assert.equal(reads(), 4);
});

test('a batch the open detail is already past changes the row but not the detail', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const read = client.readActivity('c_1');
  transport.emitReply({
    type: 'bot.activity.detail',
    requestId: transport.lastCommand('bot.activity.read').requestId,
    seq: 11,
    detail: makeActivityDetail({ revision: 6, title: 'Newest title', decisions: [] }),
  });
  assert.equal((await read).ok, true);
  const detail = () => client.getState().activityDetails.c_1;

  transport.emitBatch(10, [
    { kind: 'activityChanged', row: makeActivityRow({ revision: 5, title: 'Older title' }) },
    { kind: 'decisionChanged', decision: makeDecision() },
  ]);
  assert.equal(client.getState().snapshot?.activity[0]?.title, 'Older title');
  assert.equal(detail()?.title, 'Newest title');
  assert.equal(detail()?.revision, 6);
  assert.deepEqual(detail()?.decisions, []);

  transport.emitBatch(11, [
    { kind: 'activityChanged', row: makeActivityRow({ revision: 6, title: 'Newest title' }) },
  ]);
  transport.emitBatch(12, [
    { kind: 'activityChanged', row: makeActivityRow({ revision: 7, title: 'Later title' }) },
  ]);
  assert.equal(detail()?.title, 'Later title');
  client.dispose();
});
