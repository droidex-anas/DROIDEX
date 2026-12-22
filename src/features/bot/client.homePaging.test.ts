import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotHomeMessage } from '@droidex/protocol';
import { flush, openClient } from './client.test-fixtures';

const PAGE = 50;

test('Home pages back through everything it missed when a resync page does not reach its cache', async () => {
  const { transport, client } = await openClient({ seq: 9 });
  /** Messages `m_1` to `m_<count>`, paged as the sidecar pages them. */
  let count = 50;
  const replyPage = () => {
    const { requestId, before } = transport.lastCommand('bot.home.read');
    const end = before === undefined ? count : Number(before.slice(2)) - 1;
    const start = Math.max(0, end - PAGE);
    const messages = Array.from({ length: end - start }, (_, index): BotHomeMessage => {
      const at = start + index + 1;
      return { kind: 'bot', id: `m_${String(at)}`, at, text: 'Hi', segment: 'home-1' };
    });
    transport.emitReply({
      type: 'bot.home.page',
      requestId,
      messages,
      ...(start > 0 && { nextCursor: `m_${String(start + 1)}` }),
    });
  };
  const positions = () => client.getState().homeMessages.map(({ at }) => at);
  const upTo = (last: number, first = 1) =>
    Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const resync = async () => {
    transport.triggerReconnect();
    transport.replySnapshot('bot.snapshot', { seq: 9 });
    await flush();
    replyPage();
    await flush();
  };

  const opened = client.readHome();
  replyPage();
  await opened;
  assert.deepEqual(positions(), upTo(50));

  // Missing only a few keeps what is loaded.
  count = 60;
  await resync();
  assert.deepEqual(positions(), upTo(60));
  assert.equal(client.getState().homeNextCursor, undefined);

  count = 121;
  await resync();
  assert.deepEqual(positions(), upTo(121, 72));
  for (;;) {
    const before = client.getState().homeNextCursor;
    if (before === undefined) break;
    const older = client.readHome({ before });
    replyPage();
    await older;
  }
  assert.deepEqual(positions(), upTo(121));
  client.dispose();
});
