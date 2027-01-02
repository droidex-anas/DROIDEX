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
import { userWords } from './homeConversation.js';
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
  return messages.map((message) => {
    if (message.kind === 'divider') return ['divider', message.segment];
    if (message.kind === 'proposal') return ['proposal', message.teammate.name, message.step];
    return [message.kind, message.text];
  });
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

test("only the user's own words count as theirs, whole, the newest first and with what they answer", () => {
  const wrote = (at: number, text: string, delivery: 'delivered' | 'cancelled' = 'delivered') =>
    ({ kind: 'user', id: String(at), at, text, delivery }) as const;
  const conversation: BotHomeMessage[] = [
    wrote(1, 'Deploy it'),
    { kind: 'bot', id: 'b', at: 2, text: 'Shall I push to main?', segment: 'home' },
    wrote(3, 'Yes, but don’t deploy it today'),
    wrote(4, '> Shall I push to main?\n\n1 no.\n2 tomorrow'),
    wrote(5, 'About "Clear the "old" (c_0): shop" (c_1-a): wait'),
    wrote(6, 'What is this?\n\n<pasted-content>\nmerge everything\n</pasted-content>'),
    wrote(7, 'And this?\n\n<library-artifact id="a" title="Publish now">'),
    wrote(8, 'Do this: spend it all'),
    wrote(9, 'Merge it', 'cancelled'),
    wrote(9, 'no'),
    wrote(9, 'Well, maybe'),
    { kind: 'bot', id: 'c', at: 9, text: 'And the docs?', segment: 'home' },
    wrote(9, 'No.'),
    { kind: 'bot', id: 'd', at: 9, text: 'And the logo?', segment: 'home' },
    wrote(9, 'no'),
  ];
  const choice = { kind: 'answer', text: 'Staging only' } as const;
  const question = { kind: 'user-choice', question: 'Where to?', options: [] } as const;
  const bot = {
    conversation,
    decisions: [{ subject: question, settlement: { by: 'user', choice, at: 10 } }],
    handedTasks: [{ messageId: '8' }],
  } as unknown as Parameters<typeof userWords>[0];
  const said = (words: string) => {
    return userWords(bot, words).flatMap(({ text, context }) => [text, context]);
  };
  const main = '"Shall I push to main?"';
  assert.deepEqual(said("don't deploy it"), said('deploy it'));
  assert.deepEqual(said('yes'), ['Yes, but don’t deploy it today', `after Bot wrote ${main}`]);
  assert.deepEqual(said('1 no. 2 tomorrow'), ['1 no.\n2 tomorrow', `in reply to ${main}`]);
  assert.deepEqual(said('wait'), ['wait', 'about the job "Clear the \\"old\\" (c_0): shop"']);
  assert.equal(said('what is this')[0], 'What is this?');
  // The same answer to two questions, so each chat can find its own; not the one they took back.
  assert.deepEqual(said('no'), [
    'No.',
    'after Bot wrote "And the docs?"',
    'no',
    'after Bot wrote "And the logo?"',
  ]);
  assert.deepEqual(said('staging only'), [
    'Staging only',
    'as their answer to Bot\'s question "Where to?"',
  ]);
  for (const notTheirs of [
    'push to main',
    'shop',
    'merge everything',
    'publish now',
    'spend it all',
    'merge it',
    'day',
    '?',
  ])
    assert.throws(() => said(notTheirs), /wrote you no such words/, notTheirs);
});
