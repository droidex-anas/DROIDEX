import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  BOT_MEMORY_ITEM_LIMIT,
  type BotEvent,
  type BotHomeMessage,
  type TranscriptEvent,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { homeGuidance } from './botGuidance.js';
import { botToolSet } from './botMcpServer.js';
import { createBotCommandHandler } from './bridge.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { summary } from '../testing/sessionLifecycleHarness.js';
import { createWaiter, fakeHost } from './watchesTestSupport.js';

/** Bot on a host whose Home turns run until the test ends them. */
async function talking(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-talk-'));
  const { progressed, waitFor } = createWaiter();
  const events: BotEvent[] = [];
  const open = () =>
    BotService.open(directory, (batch) => {
      events.push(...batch.events);
      progressed();
    });
  const service = await open();
  const ends: (() => void)[] = [];
  const { host, delivered } = fakeHost(progressed, {
    deliverSettle: () => new Promise<void>((end) => ends.push(end)),
  });
  const runtime = new BotRuntime(service, host);
  t.after(async () => {
    runtime.stop();
    for (const end of ends.splice(0)) end();
    await runtime.settled();
    await service.idle();
    await rm(directory, { recursive: true, force: true });
  });
  const { home } = await runtime.open();
  const segment = home.activeAppSessionId;
  assert.ok(segment);
  // Its first turn opens the session and ends at once, so later ones are held open.
  await runtime.send('Hello');
  await waitFor(() => delivered.length === 1 && !service.snapshot().home.busy);

  const endTurn = () => {
    const bot = { sessionPurpose: 'bot' as const, botTools: botToolSet('home') };
    runtime.observe({
      type: 'session.updated',
      session: summary(segment, segment, { ...bot, streaming: false }),
    });
    ends.shift()?.();
  };
  let rows = 0;
  const say = (row: Partial<TranscriptEvent>, appSessionId = segment) => {
    runtime.observe({
      type: 'event.appended',
      event: {
        id: `e${String((rows += 1))}`,
        appSessionId,
        sourceSessionId: appSessionId,
        role: 'primary',
        ts: rows,
        kind: 'text',
        ...row,
      },
    });
  };
  return { service, runtime, host, delivered, events, open, segment, say, endTurn, waitFor };
}

function spoken(messages: readonly BotHomeMessage[]) {
  return messages.map((message) =>
    message.kind === 'divider' ? ['divider', message.segment] : [message.kind, message.text],
  );
}

test('Home streams become whole messages in the conversation, which survives a restart', async (t) => {
  const h = await talking(t);
  await h.runtime.send('Fix the auth test');
  await h.waitFor(() => h.delivered.length === 2);
  const update = (messageId: string, text: string, kind: 'delta' | 'snapshot' = 'delta') => ({
    text,
    textUpdate: { messageId, kind },
  });
  h.say({ author: 'user', text: 'Fix the auth test' });
  h.say(update('m1', 'On '));
  h.say(update('m1', 'it.'));
  h.say({ kind: 'tool_call', toolName: 'item_save' });
  h.say(update('m2', 'Do'));
  h.say(update('m2', 'Done.', 'snapshot'));
  h.say({ kind: 'tool_call', toolName: 'item_list' });
  h.say(update('m3', 'NO_'));
  h.say(update('m3', 'MESSAGE'));
  h.say({ text: 'A child talking.' }, 'some-child');
  h.endTurn();
  await h.waitFor(() => !h.service.snapshot().home.busy);
  await h.service.idle();

  const { messages } = h.runtime.homeMessages();
  assert.deepEqual(spoken(messages), [
    ['divider', h.segment],
    ['user', 'Hello'],
    ['user', 'Fix the auth test'],
    ['bot', 'On it.'],
    ['bot', 'Done.'],
  ]);
  const deliveries = h.events.flatMap((event) =>
    event.kind === 'homeMessage' &&
    event.message.kind === 'user' &&
    event.message.text === 'Fix the auth test'
      ? [event.message.delivery]
      : [],
  );
  assert.deepEqual(deliveries, ['queued', 'delivered']);
  const sent = messages.find((message) => message.kind === 'user' && message.text !== 'Hello');
  assert.ok(sent?.kind === 'user' && sent.readAt !== undefined && sent.readAt >= sent.at);

  const reopened = await h.open();
  assert.deepEqual(new BotRuntime(reopened, h.host).homeMessages().messages, messages);
});

test('Bot and the user react to each other, and a reaction taken back in time is never heard', async (t) => {
  const h = await talking(t);
  const { handlers } = h.runtime.serve(h.segment, 'home');
  const reactions = () =>
    h.runtime
      .homeMessages()
      .messages.flatMap((message) => ('reaction' in message ? [message.reaction] : []));
  await h.runtime.send('Thanks!');
  await h.waitFor(() => h.delivered.length === 2);
  await assert.rejects(Promise.resolve(handlers.react?.({ emoji: 'nice' })), /one emoji/);
  await handlers.react?.({ emoji: '❤️' });
  h.say({ text: 'Shall I draft the notes too?' });
  h.endTurn();
  await h.waitFor(() => !h.service.snapshot().home.busy);

  const id = h.runtime.homeMessages().messages.at(-1)?.id ?? '';
  await h.service.reactToBot(id, '👎');
  await h.service.reactToBot(id, null);
  assert.deepEqual(h.service.readRecord().inbox, []);
  await h.service.reactToBot(id, '👍');
  assert.deepEqual(reactions(), ['❤️', '👍']);
  await assert.rejects(Promise.resolve(handlers.react?.({ emoji: '👀' })), /answers no message/);
  await assert.rejects(h.service.reactToBot('gone', '👍'), { code: 'not-found' });
  await h.runtime.send('And tag it');
  await h.waitFor(() => h.delivered.length === 3);
  assert.match(
    h.delivered[2].prompt,
    /reacted 👍 to your message "Shall I draft the notes too\?"[\s\S]*And tag it$/,
  );
  h.endTurn();
});

test('what Bot remembers leads every later Home, and the user has the last word on it', async (t) => {
  const h = await talking(t);
  const { handlers } = h.runtime.serve(h.segment, 'home');
  const { id } = (await handlers.memory_save?.({ text: 'Likes short answers.' })) as { id: string };
  await handlers.memory_save?.({ id, text: 'Likes short, blunt answers.' });
  const guide = () => homeGuidance(h.service.readRecord());
  assert.match(guide(), /Likes short, blunt answers\./);
  assert.doesNotMatch(guide(), /Likes short answers\./);
  await h.runtime.send('Hi');
  await h.waitFor(() => h.delivered.length === 2);
  assert.equal(h.delivered[1].prompt, 'Hi');
  h.endTurn();

  await h.runtime.send('Hi again');
  await h.waitFor(() => h.delivered.length === 3);
  const { memory } = h.service.snapshot();
  await h.service.updateMemory(memory.revision, [{ id, text: 'Likes long answers.' }]);
  await assert.rejects(
    Promise.resolve(handlers.memory_save?.({ id, text: 'Likes no answers.' })),
    /user edited your memory/,
  );
  h.endTurn();
  await h.runtime.send('And again');
  await h.waitFor(() => h.delivered.length === 4);
  assert.match(h.delivered[3].prompt, /Likes long answers/);
  await assert.rejects(h.service.updateMemory(memory.revision, []), { code: 'stale' });

  const full = Array.from({ length: 24 }, (_, index) => ({
    text: String(index).padEnd(BOT_MEMORY_ITEM_LIMIT, '.'),
  }));
  await h.service.updateMemory(memory.revision + 1, full);
  await assert.rejects(Promise.resolve(handlers.memory_save?.({ text: 'More' })), /memory is full/);
  h.endTurn();
});

test('Home says which messages its turn is for, until its first words in it', async (t) => {
  const h = await talking(t);
  const answering = () => h.service.snapshot().home.answering;
  const first = await h.runtime.send('Is the build green?');
  await h.waitFor(() => h.delivered.length === 2);
  const followUps = [
    await h.runtime.send('Also check the open PRs.'),
    await h.runtime.send('All.'),
  ];
  assert.deepEqual(answering(), [first]);
  h.say({ text: 'It is green.' });
  h.endTurn();
  await h.waitFor(() => h.delivered.length === 3);
  assert.deepEqual(answering(), followUps);
  h.say({ text: 'None are open.' });
  h.say({ kind: 'tool_call', toolName: 'Bash' });
  await h.waitFor(() => answering() === undefined);
  assert.equal(h.service.snapshot().home.busy, true);
  h.endTurn();
});

test('a message sent while Home works goes into that turn, and is read once the model has it', async (t) => {
  const h = await talking(t);
  const steers: { text: string; settle: (outcome: 'taken' | 'declined') => void }[] = [];
  h.host.steer = (_id, text) =>
    new Promise((settle) => {
      steers.push({ text, settle });
    });
  const handedOver = async (count: number) => {
    await h.waitFor(() => h.service.readRecord().delivery?.steered === true);
    while (steers.length < count) await new Promise(setImmediate);
  };
  const readState = (id: string) => {
    const message = h.runtime.homeMessages().messages.find((one) => one.id === id);
    return message?.kind === 'user' && message.delivery;
  };
  await h.runtime.send('Is the build green?');
  await h.waitFor(() => h.delivered.length === 2);
  h.say({ text: 'Looking.' });
  const second = await h.runtime.send('Also check the open PRs.');
  await handedOver(1);
  assert.deepEqual([steers[0].text, readState(second)], ['Also check the open PRs.', 'queued']);
  // Its turn has it, so it is no longer among those the user can take back.
  assert.deepEqual(h.service.snapshot().home.queued, []);
  steers[0].settle('taken');
  await h.waitFor(() => readState(second) === 'delivered');
  assert.deepEqual(h.service.snapshot().home.answering, [second]);
  assert.equal(h.service.snapshot().home.busy, true);

  const third = await h.runtime.send('/review');
  await handedOver(2);
  steers[1].settle('declined');
  await h.waitFor(() => h.service.readRecord().delivery === undefined);
  assert.equal(readState(third), 'queued');
  h.endTurn();
  await h.waitFor(() => h.delivered.length === 3 && readState(third) === 'delivered');
  assert.equal(h.delivered[2].prompt, '/review');
  assert.equal(steers.length, 2);
  h.endTurn();
});

test('a message is taken back only while Home has not been given it', async (t) => {
  const h = await talking(t);
  const given = await h.runtime.send('Fix the auth test');
  await h.waitFor(() => h.delivered.length === 2);
  const queued = await h.runtime.send('Also bump the version');
  await h.service.withdrawHomeMessage(queued);
  await h.service.withdrawHomeMessage(queued);
  await assert.rejects(h.service.withdrawHomeMessage(given), { code: 'refused' });
  h.endTurn();
  await h.waitFor(() => !h.service.snapshot().home.busy);
  assert.equal(h.delivered.length, 2);
  const last = h.runtime.homeMessages().messages.at(-1);
  assert.equal(last?.kind === 'user' && last.delivery, 'cancelled');
});

test('a Home turn that failed says why and goes on by itself later, or at once with the user', async (t) => {
  const h = await talking(t);
  const limit = { window: 'five_hour', resetsAt: Date.now() + 3_600_000 };
  const summaryOf = h.host.summary;
  t.mock.method(h.host, 'summary', (id: string) => ({ ...summaryOf(id), usageLimit: limit }));
  await h.runtime.send('Fix the auth test');
  await h.waitFor(() => h.delivered.length === 2);
  const reason = 'You have used your session limit.';
  h.runtime.chatTurnEnded(h.segment, '', reason);
  h.endTurn();
  await h.waitFor(() => !h.service.snapshot().home.busy);

  assert.deepEqual(h.service.snapshot().home.waiting, {
    what: 'updates',
    reason,
    until: limit.resetsAt,
  });
  const notice = h.runtime.homeMessages().messages.at(-1);
  assert.deepEqual(notice?.kind === 'notice' && [notice.text, notice.limit], [reason, limit]);
  assert.equal(h.delivered.length, 2);

  await h.runtime.send('Try again');
  await h.waitFor(() => h.delivered.length === 3);
  assert.match(h.delivered[2].prompt, /Your last turn failed[\s\S]*Try again/);
  h.runtime.chatTurnEnded(h.segment, 'Done.');
  h.endTurn();
  await h.waitFor(() => h.service.snapshot().home.waiting === undefined);
});

test('older pages join the newest without a gap or a repeat, and an unknown cursor is refused', async (t) => {
  const h = await talking(t);
  for (let index = 0; index < 60; index += 1)
    await h.service.recordHomeReply(h.segment, `Reply ${String(index)}`);
  const newest = h.runtime.homeMessages();
  assert.ok(newest.nextCursor);
  const older = h.runtime.homeMessages(newest.nextCursor);
  assert.equal(older.nextCursor, undefined);
  assert.deepEqual([...older.messages, ...newest.messages], h.service.readRecord().conversation);
  assert.throws(() => h.runtime.homeMessages('gone'), { code: 'not-found' });
});

test('Stop ends only a running Home turn', async (t) => {
  const h = await talking(t);
  const interrupted: string[] = [];
  h.host.interrupt = (id) => {
    interrupted.push(id);
    h.endTurn();
    return Promise.resolve();
  };
  await h.runtime.stopHome();
  assert.deepEqual(interrupted, []);

  await h.runtime.send('Rewrite everything');
  await h.runtime.stopHome();
  assert.deepEqual(interrupted, [h.segment]);
  await h.waitFor(() => !h.service.snapshot().home.busy);
});

test('Stop leaves alone a turn that began after it, though both share one drain', async (t) => {
  const h = await talking(t);
  const interrupted: string[] = [];
  h.host.interrupt = (id) => {
    interrupted.push(id);
    return Promise.resolve();
  };
  const { deliver } = h.host;
  let accept: (receipt: AutomationDeliveryReceipt) => void = () => undefined;
  const handedOver = new Promise<void>((resolve) => {
    h.host.deliver = () => {
      h.host.deliver = deliver;
      resolve();
      return new Promise((settle) => {
        accept = settle;
      });
    };
  });
  await h.runtime.send('First');
  await handedOver;
  const stopped = h.runtime.stopHome();
  await h.runtime.send('Second');
  accept({ status: 'accepted', settled: Promise.resolve() });
  await stopped;

  assert.match(h.delivered.at(-1)?.prompt ?? '', /Second/);
  assert.equal(h.service.snapshot().home.busy, true);
  assert.deepEqual(interrupted, []);
});

test('Stop sent again after its reply was forgotten or Bot restarted leaves later turns alone', async (t) => {
  const h = await talking(t);
  const interrupted: string[] = [];
  h.host.interrupt = () => {
    interrupted.push(h.delivered.at(-1)?.prompt ?? '');
    h.endTurn();
    return Promise.resolve();
  };
  const stop = { type: 'bot.home.stop', requestId: 'stop' } as const;
  const handlerFor = (runtime: BotRuntime, service: BotService) =>
    createBotCommandHandler(
      () => Promise.resolve({ runtime, service }),
      () => false,
    ).handle;
  const handle = handlerFor(h.runtime, h.service);

  await h.runtime.send('First');
  await h.waitFor(() => h.delivered.length === 2);
  await h.runtime.send('Second');
  await handle(stop);
  await h.waitFor(() => h.delivered.length === 3);
  for (let read = 0; read < 128; read += 1)
    await handle({ type: 'bot.home.read', requestId: `read-${String(read)}` });
  const repeated = await handle(stop);
  assert.ok(repeated.type === 'bot.result' && repeated.ok);
  assert.deepEqual(interrupted, ['First']);

  h.endTurn();
  await h.waitFor(() => !h.service.snapshot().home.busy);
  h.runtime.stop();
  await h.service.idle();
  const reopened = await h.open();
  const restarted = new BotRuntime(reopened, h.host);
  t.after(() => {
    restarted.stop();
  });
  await restarted.start();
  await restarted.send('Third');
  await h.waitFor(() => h.delivered.length === 4);
  await handlerFor(restarted, reopened)(stop);
  assert.deepEqual(interrupted, ['First']);
  h.endTurn();
  await h.waitFor(() => !reopened.snapshot().home.busy);
  await reopened.idle();
});

test('what Home was saying when its session closed is saved, and stays out of its next reply', async (t) => {
  const h = await talking(t);
  await h.runtime.send('Explain the failure');
  await h.waitFor(() => h.delivered.length === 2);
  h.say({ text: 'The lock is' });
  h.runtime.observe({ type: 'session.closed', appSessionId: 'some-child' });
  h.say({ text: ' never' });
  h.runtime.observe({ type: 'session.closed', appSessionId: h.segment });
  h.say({ text: 'Released now.' });
  h.endTurn();
  await h.service.idle();

  const reopened = await h.open();
  assert.deepEqual(spoken(reopened.readRecord().conversation).slice(-2), [
    ['bot', 'The lock is never'],
    ['bot', 'Released now.'],
  ]);
});

test('a recovery that failed runs again at the next start', async (t) => {
  const h = await talking(t);
  const known = t.mock.fn(() => Promise.resolve());
  known.mock.mockImplementationOnce(() => Promise.reject(new Error('History is unavailable.')));
  const runtime = new BotRuntime(await h.open(), { ...h.host, whenSessionsKnown: known });
  t.after(() => {
    runtime.stop();
  });
  await assert.rejects(runtime.start(), /History is unavailable/);
  await runtime.start();
  assert.equal(known.mock.callCount(), 2);
});
