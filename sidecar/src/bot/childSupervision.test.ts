import assert from 'node:assert/strict';
import test from 'node:test';
import { QuietChildren } from './childQuiet.js';
import { READER_CHAT, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

test('Home hears once of a child that stopped without a report, and reads what it left', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  await h.saveSecondJob();
  await h.reserveChild(READER_CHAT, 'review', h.readerBranch, 'c_2');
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

  await h.service.fireDue(Date.now() + 16 * 60_000, () => false);
  assert.match(h.service.readRecord().inbox.at(-1)?.text ?? '', /still waits for your answer/);
});

test('Home hears of a child whose turn was cut off, and not of one a message is about to wake', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const told = () => h.service.readRecord().inbox.filter(({ text }) => /is not working/.test(text));
  const message = { actionId: 'chat_message:1', fingerprint: '1' };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = async () => {
    h.runtime.observe({ type: 'session.closed', appSessionId: WRITER_CHAT });
    t.mock.timers.tick(2 * 60_000);
    await h.service.idle();
  };

  await quiet();
  assert.equal(told().length, 0, 'it still works');
  h.host.host.isWorking = () => false;
  await h.service.reserveEffect(message, { chat: WRITER_CHAT });
  await quiet();
  assert.equal(told().length, 0, 'its next turn is on its way');
  await h.service.recordEffect(message, 'queued', 'not-delivered');
  await quiet();
  await quiet();
  assert.equal(told().length, 1);
});

test('Home hears once of a child at work that nothing comes from', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const told = () => h.service.readRecord().inbox.filter(({ text }) => /no step and no/.test(text));
  let isWorking = true;
  t.mock.timers.enable({ apis: ['setInterval'] });
  const quiet = new QuietChildren(h.service, () => isWorking);
  t.after(() => {
    quiet.stop();
  });
  const pass = async (minutes: number) => {
    t.mock.timers.tick(minutes * 60_000);
    await h.service.idle();
  };

  await pass(14);
  quiet.heard(WRITER_CHAT);
  await pass(14);
  assert.equal(told().length, 0, 'it showed a step in between');
  isWorking = false;
  await pass(5);
  isWorking = true;
  await pass(14);
  assert.equal(told().length, 0, 'its turn ended in between');
  await pass(1);
  await pass(30);
  assert.equal(told().length, 1);
  assert.match(told()[0].text, /chat_message and when now/);
});

test('a commitment that nothing moves comes back to Home, each time after a longer wait', async (t) => {
  const h = await setupWatchHarness(t);
  const standstill = () => h.service.readRecord().commitments[0]?.standstill;
  const told = () =>
    h.service.readRecord().inbox.filter(({ text }) => text.startsWith('Nothing is under way'));

  await h.service.fireDue(Date.now(), () => true);
  assert.deepEqual(told(), []);
  const start = standstill()?.since ?? 0;
  await h.service.fireDue(start + 16 * 60_000, () => true);
  const [first] = told();
  assert.equal(first.commitmentId, 'c_1');
  await h.service.fireDue(start + 45 * 60_000, () => true);
  assert.deepEqual(told(), [first]);
  await h.service.fireDue(start + 47 * 60_000, () => true);
  assert.notEqual(told()[0].id, first.id);

  // So does a chat of the user's that Bot follows for it.
  const watch = { reason: 'The site needs it.', commitmentId: 'c_1' };
  await h.service.watchChat('chat-of-mine', watch);
  await h.service.fireDue((standstill()?.since ?? 0) + 59 * 60_000, () => true);
  assert.equal(standstill()?.told, undefined);
  await h.service.fireDue((standstill()?.since ?? 0) + 61 * 60_000, () => true);
  assert.match(h.service.readRecord().inbox.at(-1)?.text ?? '', /chat-of-mine/);

  // A child at work gets an hour. Any word of it starts the next one.
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const { since = 0, delivery } = standstill() ?? {};
  assert.ok(delivery);
  await h.service.fireDue(since + 59 * 60_000, () => true);
  assert.equal(standstill()?.told, undefined);
  await h.service.fireDue(since + 61 * 60_000, () => true);
  assert.match(
    h.service.readRecord().inbox.at(-1)?.text ?? '',
    /still working and has said nothing/,
  );
  assert.ok(standstill()?.told);
});

test('a card the user leaves unanswered brings Home back to move the rest', async (t) => {
  const h = await setupWatchHarness(t);
  await h.service.openDecision({
    id: 'd_1',
    commitmentId: 'c_1',
    subject: { kind: 'user-choice', question: 'Which name?', options: ['A', 'B'] },
  });
  const told = () => h.service.readRecord().inbox.map(({ text }) => text);
  const { since = 0 } = h.service.readRecord().commitments[0].standstill ?? {};
  // A look that Home set for the morning is no reason to stand still until then.
  const [watchId, reason, at] = ['w_1', 'See how it went.', since + 8 * 60 * 60_000];
  await h.service.setTimeWatch({
    kind: 'time',
    createdAt: since,
    watchId,
    reason,
    at,
    commitmentId: 'c_1',
    state: 'active',
  });
  await h.service.fireDue(since + 14 * 60_000, () => true);
  assert.deepEqual(told(), []);
  await h.service.fireDue(since + 16 * 60_000, () => true);
  assert.match(told()[0], /not answered for 15 min[^]*Which name\?[^]*Go on without them/);

  // One at work moves it, so it gets its hour first.
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  assert.ok(h.service.readRecord().commitments[0].standstill?.delivery);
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
