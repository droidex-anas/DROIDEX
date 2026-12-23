import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  flush,
  makeActivityDetail,
  makeSnapshot,
  openClient,
  sentCount,
} from './client.test-fixtures';

const row = (id: string, ts: number, patch: Partial<TranscriptEvent> = {}): TranscriptEvent => ({
  id,
  appSessionId: 'chat-1',
  sourceSessionId: 'primary',
  role: 'primary',
  kind: 'text',
  ts,
  text: id,
  ...patch,
});
const { home } = makeSnapshot();
const texts = (rows: readonly TranscriptEvent[] = []) => rows.map(({ text }) => text);

test('Home shows its turn as it happens, and each finished message takes the place of its rows', async () => {
  const { transport, client } = await openClient({ seq: 9, home: { ...home, busy: true } });
  const live = (id: string, ts: number, patch?: Partial<TranscriptEvent>, chat = 'home-1') => {
    transport.emit({ type: 'bot.chat.live', chat, row: row(id, ts, patch) });
  };
  const shown = () => client.getState().homeLive.map(({ kind, text }) => text ?? kind);
  live('Fix it', 1, { author: 'user' });
  live('A child talking', 1, {}, 'chat-1');
  live('m1', 2, { text: 'On ', textUpdate: { messageId: 'm1', kind: 'delta' } });
  live('m2', 3, { text: 'it. ', textUpdate: { messageId: 'm1', kind: 'delta' } });
  live('t1', 4, { kind: 'tool_call', text: undefined, toolName: 'route', toolUseId: 't1' });
  assert.deepEqual(shown(), ['On it. ', 'tool_call']);

  const message = { kind: 'bot', id: 'm_9', at: 5, text: 'On it.', segment: 'home-1' } as const;
  transport.emitBatch(10, [{ kind: 'homeMessage', message }]);
  assert.deepEqual(shown(), ['tool_call']);

  // A reaction to an earlier message ends nothing, though Home says the same again.
  live('m3', 6, { text: 'On it.', textUpdate: { messageId: 'm3', kind: 'delta' } });
  const reacted = { ...message, reaction: '👍' };
  transport.emitBatch(11, [{ kind: 'homeMessage', message: reacted }]);
  assert.deepEqual(shown(), ['tool_call', 'On it.']);
  transport.emitBatch(12, [{ kind: 'changed', changes: { home: { ...home, busy: false } } }]);
  assert.deepEqual(shown(), []);
  client.dispose();
});

test('opening Bot in the middle of a Home turn shows what the turn did so far', async () => {
  const { transport, client } = await openClient({ seq: 9, home: { ...home, busy: true } });
  transport.emit({
    type: 'bot.chat.live',
    chat: 'home-1',
    row: row('t2', 5, { kind: 'tool_call' }),
  });
  const { requestId, chat } = transport.lastCommand('bot.chat.read');
  const rows = [
    row('Earlier', 1),
    row('Fix it', 2, { author: 'user' }),
    row('On it.', 3),
    row('t1', 4, { kind: 'tool_call' }),
  ];
  transport.emitReply({ type: 'bot.chat.page', requestId, chat, rows, nextCursor: 'older' });
  await flush();
  const ids = client.getState().homeLive.map(({ id }) => id);
  assert.deepEqual([chat, ids], ['home-1', ['On it.', 't1', 't2']]);
  client.dispose();
});

test('an open chat grows as it works, pages back, and never joins pages over a gap', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const reply = (rows: TranscriptEvent[], nextCursor?: string) => {
    const { requestId } = transport.lastCommand('bot.chat.read');
    transport.emitReply({ type: 'bot.chat.page', requestId, chat: 'chat-1', rows, nextCursor });
    return flush();
  };
  const chat = () => client.getState().chats['chat-1'];
  const release = client.trackChat('chat-1');
  void client.readChat('chat-1');
  transport.emit({ type: 'bot.chat.live', chat: 'chat-1', row: row('c', 3) });
  await reply([row('b', 2), row('c', 3)], 'older');
  assert.deepEqual(texts(chat().rows), ['b', 'c']);
  void client.readChat('chat-1', { before: 'older' });
  await reply([row('a', 1)]);
  assert.deepEqual([texts(chat().rows), chat().nextCursor], [['a', 'b', 'c'], undefined]);

  // What came while the connection was down is read again, and joins what is shown.
  transport.triggerReconnect();
  transport.replySnapshot('bot.snapshot');
  await flush();
  await reply([row('c', 3), row('d', 4)], 'before-c');
  assert.deepEqual([texts(chat().rows), chat().nextCursor], [['a', 'b', 'c', 'd'], undefined]);
  // A row that came after the gap joins nothing before it.
  transport.triggerReconnect();
  transport.emit({ type: 'bot.chat.live', chat: 'chat-1', row: row('y', 10) });
  transport.replySnapshot('bot.snapshot');
  await flush();
  await reply([row('x', 9), row('y', 10)], 'before-x');
  assert.deepEqual([texts(chat().rows), chat().nextCursor], [['x', 'y'], 'before-x']);

  release();
  assert.equal(Object.hasOwn(client.getState().chats, 'chat-1'), false);
  transport.triggerReconnect();
  transport.replySnapshot('bot.snapshot');
  await flush();
  assert.equal(sentCount(transport, 'bot.chat.read'), 4);
  client.dispose();
});

test('a child in an open detail shows as running or idle as its turns begin and end', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  const read = client.readActivity('c_1');
  const { requestId } = transport.lastCommand('bot.activity.read');
  const detail = makeActivityDetail();
  transport.emitReply({ type: 'bot.activity.detail', requestId, seq: 9, detail });
  await read;
  const state = () => client.getState().activityDetails.c_1.children[0]?.state;
  for (const streaming of [true, false]) {
    transport.emit({ type: 'bot.chat.live', chat: 'chat-1', streaming });
    assert.equal(state(), streaming ? 'running' : 'idle');
  }
  client.dispose();
});
