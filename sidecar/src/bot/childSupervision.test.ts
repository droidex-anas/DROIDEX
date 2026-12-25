import assert from 'node:assert/strict';
import test from 'node:test';
import { READER_CHAT, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

test('Home hears once of a child that stopped without a report, and reads what it left', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch);
  const heard = (text: RegExp) => h.host.delivered.filter(({ prompt }) => text.test(prompt));
  const read = (chat: string) =>
    h.served.handlers.chat_read?.({ chat }) as Promise<Record<string, unknown>>;

  // Its own agents still work, so its turn is not the end.
  h.runtime.chatTurnEnded(WRITER_CHAT, 'Waiting for my agents.');
  h.host.host.isWorking = () => false;
  h.host.host.readLatest = () => Promise.resolve({ lastReply: 'I think it works.' });
  // Progress is no answer to what Bot asked for.
  await h.runtime
    .serve(WRITER_CHAT, 'writer')
    .handlers.report?.({ status: 'working', summary: 'Half done.', next: 'Tests.' });
  h.runtime.chatTurnEnded(WRITER_CHAT, 'I think it works.');
  h.runtime.chatTurnEnded(WRITER_CHAT, 'I think it works.');
  await h.waitFor(() => heard(/without saying it is done/).length > 0);
  assert.match(heard(/without saying it is done/)[0].prompt, /I think it works\./);

  // One that asked is waiting for Home, which already has the question.
  await h.runtime
    .serve(READER_CHAT, 'reader')
    .handlers.ask?.({ question: 'Which head should I review?' });
  h.runtime.chatTurnEnded(READER_CHAT, 'I asked.');
  await h.waitFor(() => heard(/Which head/).length > 0);
  await h.service.idle();
  assert.equal(heard(/without saying it is done/).length, 1);

  const writer = await read(WRITER_CHAT);
  assert.equal(writer.state, 'idle');
  assert.equal(writer.lastReply, 'I think it works.');
  assert.match(JSON.stringify(writer.lastReport), /Half done/);
  assert.match(JSON.stringify(writer.checkout), /"commits":\d/);
  const reader = await read(READER_CHAT);
  assert.equal(reader.state, 'waiting');
  assert.match(JSON.stringify(reader.openQuestion), /Which head/);
});

test('a commitment that nothing moves comes back to Home once per standstill', async (t) => {
  const h = await setupWatchHarness(t);
  const standstill = () => h.service.readRecord().commitments[0]?.standstill;
  const told = () =>
    h.service.readRecord().inbox.filter(({ text }) => text.startsWith('Nothing is under way'));
  const later = () => h.service.fireDue(Date.now() + 60 * 60_000);

  await h.service.fireDue(Date.now());
  assert.deepEqual(told(), []);
  await later();
  const [notice] = told();
  assert.equal(notice.commitmentId, 'c_1');
  await later();
  assert.deepEqual(told(), [notice]);

  // So does a chat of the user's that Bot follows for it.
  const watch = { reason: 'The site needs it.', commitmentId: 'c_1' };
  await h.service.watchChat('chat-of-mine', watch);
  await h.service.fireDue((standstill()?.since ?? 0) + 59 * 60_000);
  assert.equal(standstill()?.told, undefined);
  await h.service.fireDue((standstill()?.since ?? 0) + 61 * 60_000);
  assert.match(h.service.readRecord().inbox.at(-1)?.text ?? '', /chat-of-mine/);

  // A child at work gets an hour. Any word of it starts the next one.
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const { since = 0, delivery } = standstill() ?? {};
  assert.ok(delivery);
  await h.service.fireDue(since + 59 * 60_000);
  assert.equal(standstill()?.told, undefined);
  await h.service.fireDue(since + 61 * 60_000);
  assert.match(h.service.readRecord().inbox.at(-1)?.text ?? '', /without a word/);
  assert.ok(standstill()?.told);
});

test('a browser the user gives back or closes is told to Home once, as its own or a child’s', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const { activeAppSessionId: home = '' } = h.service.snapshot().home;
  const told = () =>
    h.service
      .readRecord()
      .inbox.filter(({ key }) => key?.startsWith('browser:'))
      .map(({ key, commitmentId }) => [key, commitmentId]);
  const page = (appSessionId: string, userControl: boolean) => {
    const state = {
      browserSessionId: `b-${appSessionId}`,
      appSessionId,
      userControl,
      url: 'https://example.com/',
      viewport: { width: 900, height: 700, deviceScaleFactor: 2 },
      viewportMode: 'fit' as const,
      scroll: { x: 0, y: 0 },
    };
    h.runtime.observe({ type: 'browser.updated', state });
  };

  for (const chat of [home, WRITER_CHAT, 'a-chat-of-the-user']) {
    page(chat, false);
    page(chat, true);
  }
  await h.service.idle();
  assert.deepEqual(told(), []);

  page('a-chat-of-the-user', false);
  page(WRITER_CHAT, false);
  page(WRITER_CHAT, false);
  h.runtime.observe({ type: 'browser.closed', appSessionId: home });
  await h.waitFor(() => told().length === 2);
  assert.deepEqual(told(), [
    [`browser:${WRITER_CHAT}`, 'c_1'],
    [`browser:${home}`, undefined],
  ]);
});
