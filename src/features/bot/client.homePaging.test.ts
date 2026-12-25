import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotHomeMessage } from '@droidex/protocol';
import { flush, openClient } from './client.test-fixtures';

const PAGE = 50;

/** Messages `m_1` to `m_<count>`, paged as the sidecar pages them. */
async function pagedHome(count: number) {
  const { transport, client } = await openClient({ seq: 9 });
  const home = { count };
  const message = (at: number): BotHomeMessage => ({
    kind: 'user',
    id: `m_${String(at)}`,
    at,
    text: 'Hi',
    delivery: 'delivered',
  });
  const replyPage = () => {
    const { requestId, before } = transport.lastCommand('bot.home.read');
    const end = before === undefined ? home.count : Number(before.slice(2)) - 1;
    const start = Math.max(0, end - PAGE);
    transport.emitReply({
      type: 'bot.home.page',
      requestId,
      messages: Array.from({ length: end - start }, (_, index) => message(start + index + 1)),
      ...(start > 0 && { nextCursor: `m_${String(start + 1)}` }),
    });
  };
  const readPage = async (before?: string) => {
    const read = client.readHome(before === undefined ? undefined : { before });
    replyPage();
    await read;
  };
  const readAllOlder = async () => {
    for (;;) {
      const before = client.getState().homeNextCursor;
      if (before === undefined) return;
      await readPage(before);
    }
  };
  const deliver = (seq: number, ats: number[]) => {
    transport.emitBatch(
      seq,
      ats.map((at) => ({ kind: 'homeMessage', message: message(at) })),
    );
  };
  /** Reconnects, leaving the newest page to be answered. `held` updates arrive before the snapshot. */
  const reconnect = async (held: number[] = []) => {
    transport.triggerReconnect();
    if (held.length > 0) deliver(10, held);
    transport.replySnapshot('bot.snapshot', { seq: 9 });
    await flush();
  };
  const positions = () => client.getState().homeMessages.map(({ at }) => at);
  await readPage();
  return {
    transport,
    client,
    home,
    deliver,
    replyPage,
    readAllOlder,
    reconnect,
    positions,
  };
}

const upTo = (last: number, first = 1) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

test('Home pages back through everything it missed when a resync page does not reach its cache', async () => {
  const { client, home, replyPage, readAllOlder, reconnect, positions } = await pagedHome(50);
  const resync = async () => {
    await reconnect();
    replyPage();
    await flush();
  };
  assert.deepEqual(positions(), upTo(50));

  // Missing only a few keeps what is loaded.
  home.count = 60;
  await resync();
  assert.deepEqual(positions(), upTo(60));
  assert.equal(client.getState().homeNextCursor, undefined);

  home.count = 121;
  await resync();
  assert.deepEqual(positions(), upTo(121, 72));
  await readAllOlder();
  assert.deepEqual(positions(), upTo(121));
  client.dispose();
});

test('a delivery update for a message on an unread older page keeps Home in order', async () => {
  const { client, home, deliver, replyPage, readAllOlder, reconnect, positions } =
    await pagedHome(50);
  home.count = 111;
  await reconnect();
  // During the read: 40 was cached, 55 never was, 111 is on the page and 112 is new.
  deliver(10, [40, 55, 111, 112]);
  replyPage();
  await flush();
  assert.deepEqual(positions(), upTo(112, 62));

  // While 12 to 61 are still unread.
  deliver(11, [41]);
  assert.deepEqual(positions(), upTo(112, 62));

  await readAllOlder();
  assert.deepEqual(positions(), upTo(112));
  client.dispose();
});

for (const cached of [50, 0]) {
  test(`an update held during a resync does not hide what was missed after ${String(cached)} cached messages`, async () => {
    const { client, home, replyPage, readAllOlder, reconnect, positions } = await pagedHome(cached);
    home.count = 111;
    // 62 is the oldest message on the page that follows, and was never cached.
    await reconnect([55, 62]);
    replyPage();
    await flush();
    assert.deepEqual(positions(), upTo(111, 62));
    await readAllOlder();
    assert.deepEqual(positions(), upTo(111));
    client.dispose();
  });
}

test('a message shown during a resync read that then fails does not hide what was missed before it', async () => {
  const { transport, client, home, replyPage, readAllOlder, reconnect, deliver, positions } =
    await pagedHome(50);
  await reconnect();
  deliver(10, [62]);
  // The connection drops again before the newest page is answered.
  home.count = 111;
  transport.triggerReconnect();
  transport.replySnapshot('bot.snapshot', { seq: 10 });
  await flush();
  replyPage();
  await flush();
  await readAllOlder();
  assert.deepEqual(positions(), upTo(111));
  client.dispose();
});
