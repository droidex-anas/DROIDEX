import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  BRIDGE_PROTOCOL_VERSION,
  type BotCommand,
  type BotReply,
  type BotServerEvent,
  type ServerEventBatch,
} from '@droidex/protocol';
import {
  botCommandSchema,
  botReplyTable,
  isServerEvent,
  serverWireMessage,
} from '@droidex/protocol/wire';
import { WebSocket } from 'ws';
import { assertValidBridgeCommand } from '../bridgeCommandValidation.js';
import { startBridgeServer } from '../bridgeServer.js';
import { createBotCommandHandler } from './bridge.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { createWaiter, setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

type Batch = Extract<BotServerEvent, { type: 'bot.batch' }>;
type Input = BotCommand extends infer Command
  ? Command extends BotCommand
    ? Omit<Command, 'requestId'>
    : never
  : never;

const noNativeRequests = {
  pendingApprovals: () => [],
  respondToApproval: () => Promise.resolve(false),
  isQuestionPending: () => false,
  answerQuestion: () => Promise.resolve(false),
  userChat: () => undefined,
  note: () => undefined,
  appQuestion: () => undefined,
  followUser: () => undefined,
};

const REMINDER = {
  watchId: 'w_stretch',
  kind: 'time',
  reason: 'Stretch',
  state: 'active',
  createdAt: 1,
} as const;

/** Bot behind the production bridge server, with one running writer on commitment c_1. */
async function bridgedBot(t: TestContext) {
  const h = await setupWatchHarness(t, undefined, true);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.runtime.stop();
  const service = await BotService.open(
    h.dir,
    (batch) => {
      server.broadcast(batch);
      h.progressed();
    },
    h.limits as never,
  );
  const runtime = new BotRuntime(service, h.host.host, undefined, noNativeRequests);
  const { handle } = createBotCommandHandler(
    async () => {
      await runtime.start();
      return { runtime, service };
    },
    () => false,
  );
  const server = startBridgeServer({
    requestedPort: 0,
    token: 'token',
    onCommand: async (command, _page, reply) => {
      assert.ok(reply);
      reply(await handle(command as BotCommand));
    },
  });
  await server.ready;
  t.after(async () => {
    runtime.stop();
    await server.close();
    await service.idle();
  });

  let sent = 0;
  /** A window: its replies by request id and the Bot batches it was sent, each checked as the renderer does. */
  const connect = async (resume?: { generation: string; lastSeq: number }) => {
    const { progressed, waitFor } = createWaiter();
    const replies = new Map<string, unknown>();
    const batches: Batch[] = [];
    const cursor = { generation: '', lastSeq: 0 };
    const query = resume
      ? `&resumeGeneration=${resume.generation}&resumeSeq=${String(resume.lastSeq)}`
      : '';
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(server.port)}?token=token&bridgeProtocol=${String(BRIDGE_PROTOCOL_VERSION)}${query}`,
    );
    t.after(() => {
      socket.terminate();
    });
    socket.on('message', (raw: Buffer) => {
      const wire: unknown = JSON.parse(raw.toString());
      const message = serverWireMessage(wire);
      assert.ok(message, `The renderer would drop ${raw.toString().slice(0, 200)}`);
      if (message.type === 'events.batch') {
        for (const { event } of (message as ServerEventBatch).events) {
          assert.ok(isServerEvent(event));
          if (event.type === 'bot.batch') batches.push(event);
        }
        Object.assign(cursor, { generation: message.generation, lastSeq: message.lastSeq });
      } else if ('requestId' in message && message.requestId) {
        replies.set(message.requestId, message);
      }
      progressed();
    });
    await new Promise((resolve) => socket.once('open', resolve));
    const send = async (input: Input | object, requestId = `r${String((sent += 1))}`) => {
      replies.delete(requestId);
      socket.send(JSON.stringify({ ...input, requestId }));
      await waitFor(() => replies.has(requestId));
      return replies.get(requestId) as BotReply;
    };
    return { socket, batches, cursor, send, waitFor };
  };
  /** Lets the Home turn a message started end, so no write outlives the test. */
  const quiet = async () => {
    await h.waitFor(() => !service.snapshot().home.busy);
    await service.idle();
  };
  return { ...h, service, runtime, connect, quiet };
}

/** Answers commands on a stopped runtime, which delivers nothing, so every queued message stays countable. */
function handlerWithoutDelivery(service: BotService, host: BotHomeHost) {
  const runtime = new BotRuntime(service, host, undefined, noNativeRequests);
  runtime.stop();
  return createBotCommandHandler(
    () => Promise.resolve({ runtime, service }),
    () => false,
  ).handle;
}

test('every bot.* command is answered over the bridge, and the commits behind them arrive as consecutive batches', async (t) => {
  const h = await bridgedBot(t);
  const window = await h.connect();
  const answered = new Set<string>();
  const ask = async <Type extends BotReply['type']>(input: Input, expected: Type) => {
    const reply = await window.send(input);
    assert.equal(reply.type, expected, JSON.stringify(reply));
    answered.add(input.type);
    return reply as Extract<BotReply, { type: Type }>;
  };
  const commit = async (input: Input) => {
    const reply = await ask(input, 'bot.result');
    assert.ok(reply.ok, JSON.stringify(reply));
  };
  const revision = () => h.runtime.commitment('c_1').detail.revision;

  const { snapshot } = await ask({ type: 'bot.open' }, 'bot.snapshot');
  assert.deepEqual(
    snapshot.activity.map(({ commitmentId }) => commitmentId),
    ['c_1'],
  );
  await ask({ type: 'bot.snapshot' }, 'bot.snapshot');
  const { messageId } = await ask({ type: 'bot.home.send', text: 'Status?' }, 'bot.home.queued');
  const page = await ask({ type: 'bot.home.read' }, 'bot.home.page');
  assert.ok(page.messages.some((message) => message.kind === 'user' && message.id === messageId));
  const unsent = await ask({ type: 'bot.home.withdraw', messageId: 'm_none' }, 'bot.result');
  assert.equal(!unsent.ok && unsent.code, 'not-found');
  await commit({ type: 'bot.home.stop' });
  await h.service.recordHomeReply(snapshot.home.activeAppSessionId ?? '', 'All quiet.');
  const said = h.runtime.homeMessages().messages.at(-1)?.id ?? '';
  await commit({ type: 'bot.home.react', messageId: said, reaction: '👍' });
  const settings = await ask(
    {
      type: 'bot.home.updateSettings',
      expectedGeneration: snapshot.home.generation,
      expectedRevision: snapshot.home.settingsRevision,
      changes: { modelId: 'gpt-unlisted' },
    },
    'bot.home.settings',
  );
  assert.equal(settings.fields.modelId?.state, 'rejected');
  const { rows } = await ask(
    { type: 'bot.activity.list', status: ['paused'] },
    'bot.activity.rows',
  );
  assert.deepEqual(rows, []);
  const { detail } = await ask(
    { type: 'bot.activity.read', commitmentId: 'c_1' },
    'bot.activity.detail',
  );
  const [writer] = detail.children;
  assert.equal(writer.chat, WRITER_CHAT);
  await ask({ type: 'bot.chat.read', chat: writer.chat }, 'bot.chat.page');
  const refused = await ask(
    {
      type: 'bot.chat.updateSettings',
      chat: writer.chat,
      epoch: writer.epoch,
      expectedRevision: writer.settingsRevision,
      changes: { modelId: 'gpt-unlisted' },
    },
    'bot.chat.settings',
  );
  assert.equal(refused.fields.modelId?.state, 'rejected');
  await ask({ type: 'bot.files.list' }, 'bot.files.rows');
  await commit({ type: 'bot.profile.update', expectedRevision: 0, changes: { name: 'Scout' } });
  await commit({ type: 'bot.instructions.update', expectedRevision: 0, text: 'Small PRs.' });
  await commit({ type: 'bot.memory.update', expectedRevision: 0, items: [{ text: 'Night owl.' }] });
  await h.service.setTimeWatch({ ...REMINDER, at: Date.now() + 60_000 });
  await commit({ type: 'bot.reminder.cancel', reminderId: REMINDER.watchId });
  const { revision: expectedRevision, ...delegation } = snapshot.delegation;
  await commit({
    type: 'bot.delegation.update',
    expectedRevision,
    delegation: { ...delegation, quotaShare: 50 },
  });
  await commit({
    type: 'bot.rules.update',
    expectedRevision: 0,
    rules: [{ gate: 'deploy', text: 'Staging only.' }],
  });
  await commit({ type: 'bot.pause' });
  await commit({ type: 'bot.resume' });
  await commit({ type: 'bot.restart' });
  await commit({ type: 'bot.commitment.pause', commitmentId: 'c_1', revision: revision() });
  await commit({ type: 'bot.commitment.resume', commitmentId: 'c_1', revision: revision() });
  await commit({
    type: 'bot.commitment.steer',
    commitmentId: 'c_1',
    revision: revision(),
    text: 'Keep the API as it is.',
  });
  await h.service.openDecision({
    id: 'd_base',
    commitmentId: 'c_1',
    subject: { kind: 'user-choice', question: 'Which base?', options: ['main', 'next'] },
  });
  const { decision } = await ask(
    {
      type: 'bot.decision.settle',
      decisionId: 'd_base',
      revision: 0,
      choice: { kind: 'option', option: 'main' },
    },
    'bot.decision.settled',
  );
  assert.equal(decision.state, 'approved');
  await commit({ type: 'bot.chat.stop', chat: WRITER_CHAT, epoch: 1 });
  const unrecorded = await ask(
    { type: 'bot.files.open', ref: { kind: 'library', artifactId: 'a_1', version: 1 } },
    'bot.result',
  );
  assert.equal(!unrecorded.ok && unrecorded.code, 'not-found');
  await commit({ type: 'bot.commitment.cancel', commitmentId: 'c_1', revision: revision() });

  assert.deepEqual(
    [...answered].sort(),
    botCommandSchema.options.map(({ shape }) => shape.type.value).sort(),
  );
  const { seq } = h.service.snapshot();
  await window.waitFor(() => window.batches.at(-1)?.seq === seq);
  const first = window.batches[0]?.seq ?? 0;
  assert.deepEqual(
    window.batches.map((batch) => batch.seq),
    window.batches.map((_, index) => first + index),
  );
});

test('a repeated request gets its first reply without running again, and a reused id is refused', async (t) => {
  const h = await bridgedBot(t);
  const window = await h.connect();
  const message = { type: 'bot.home.send', text: 'Ship it' } as const;
  const [first, repeated] = [
    await window.send(message, 'same'),
    await window.send(message, 'same'),
  ];
  assert.equal(first.type, 'bot.home.queued');
  assert.deepEqual(repeated, first);
  const { messages } = h.runtime.homeMessages();
  assert.equal(messages.filter(({ kind }) => kind === 'user').length, 1);

  const reused = await window.send({ type: 'bot.pause' }, 'same');
  assert.equal(reused.type === 'bot.result' && !reused.ok && reused.code, 'refused');
  assert.equal(h.service.snapshot().paused, false);
  await h.quiet();
});

test('a message sent again after its reply was forgotten or Bot restarted is not queued twice', async (t) => {
  const h = await bridgedBot(t);
  h.runtime.stop();
  const { revision } = h.runtime.commitment('c_1').detail;
  const send = { type: 'bot.home.send', requestId: 'send', text: 'Ship it' } as const;
  const steer = {
    type: 'bot.commitment.steer',
    requestId: 'steer',
    commitmentId: 'c_1',
    revision,
    text: 'Keep the API as it is.',
  } as const;
  const handlerFor = (service: BotService) => handlerWithoutDelivery(service, h.host.host);
  const userMessages = (service: BotService) =>
    service.readRecord().conversation.filter(({ kind }) => kind === 'user').length;

  const handle = handlerFor(h.service);
  const first = await handle(send);
  assert.equal(first.type, 'bot.home.queued');
  await handle(steer);
  for (let read = 0; read < 128; read += 1)
    await handle({ type: 'bot.home.read', requestId: `read-${String(read)}` });
  assert.deepEqual(await handle(send), first);
  await handle(steer);
  assert.equal(userMessages(h.service), 2);

  const reopened = await BotService.open(h.dir, () => undefined);
  const afterRestart = handlerFor(reopened);
  assert.deepEqual(await afterRestart(send), first);
  await afterRestart(steer);
  assert.equal(userMessages(reopened), 2);
  assert.equal(reopened.readRecord().home.queued.length, 2);

  const changed = await handlerFor(reopened)({ ...send, text: 'Do not ship it' });
  assert.equal(changed.type === 'bot.result' && !changed.ok && changed.code, 'refused');
  assert.equal(userMessages(reopened), 2);
});

test('a steer sent again after a restart succeeds though its commitment changed, and cannot steer another', async (t) => {
  const h = await bridgedBot(t);
  h.runtime.stop();
  // A fresh handler remembers no request, so only the saved receipt can answer a repeat.
  const handlerFor = (service: BotService) => handlerWithoutDelivery(service, h.host.host);
  const steer = {
    type: 'bot.commitment.steer',
    requestId: 'steer',
    commitmentId: 'c_1',
    revision: h.runtime.commitment('c_1').detail.revision,
    text: 'Keep the API as it is.',
  } as const;
  const [first] = h.service.readRecord().commitments;
  assert.ok(first);
  await h.service.createCommitment(
    { actionId: 'second', fingerprint: 'second' },
    { ...first, commitmentId: 'c_2' },
  );
  const sent = await handlerFor(h.service)(steer);
  assert.ok(sent.type === 'bot.result' && sent.ok);
  await h.runtime.cancelCommitment('c_1', h.runtime.commitment('c_1').detail.revision);

  const reopened = await BotService.open(h.dir, () => undefined);
  const { seq } = reopened.snapshot();
  const repeated = await handlerFor(reopened)(steer);
  assert.deepEqual(repeated, { type: 'bot.result', requestId: 'steer', ok: true, seq });

  const other = await handlerFor(reopened)({ ...steer, commitmentId: 'c_2', revision: 0 });
  assert.equal(other.type === 'bot.result' && !other.ok && other.code, 'refused');
  assert.equal(reopened.readRecord().home.queued.length, 1);
});

test('a Pause or Resume sent again after a restart does not undo the newer one', async (t) => {
  const h = await bridgedBot(t);
  h.runtime.stop();
  // A fresh handler remembers no request, so only the saved receipt can answer a repeat.
  const send = async (service: BotService, type: 'bot.pause' | 'bot.resume', requestId: string) => {
    const reply = await handlerWithoutDelivery(service, h.host.host)({ type, requestId });
    assert.ok(reply.type === 'bot.result' && reply.ok, JSON.stringify(reply));
    return service.snapshot().paused;
  };
  assert.equal(await send(h.service, 'bot.pause', 'p1'), true);
  // It found Bot already paused, and its repeat must still not pause Bot later.
  assert.equal(await send(h.service, 'bot.pause', 'p2'), true);
  assert.equal(await send(h.service, 'bot.resume', 'r1'), false);
  assert.equal(await send(h.service, 'bot.pause', 'p2'), false);
  assert.equal(await send(h.service, 'bot.pause', 'p3'), true);

  const reopened = await BotService.open(h.dir, () => undefined);
  assert.equal(await send(reopened, 'bot.resume', 'r1'), true);
  assert.equal(await send(reopened, 'bot.resume', 'r2'), false);
});

test('no command sent again after a restart changes what Bot saved', async (t) => {
  const h = await bridgedBot(t);
  await h.runtime.open();
  h.runtime.stop();
  await h.service.openDecision({
    id: 'd_base',
    commitmentId: 'c_1',
    subject: { kind: 'user-choice', question: 'Which base?', options: ['main', 'next'] },
  });
  await h.service.recordHomeReply(h.homeId, 'All quiet.');
  await h.service.setTimeWatch({ ...REMINDER, at: Date.now() + 60_000 });
  const { home, delegation, profile, instructions, memory, rules, conversation } =
    h.service.readRecord();
  const messageId = conversation.at(-1)?.id ?? '';
  const { revision: expectedRevision, ...grants } = delegation;
  const revision = () => h.runtime.commitment('c_1').detail.revision;
  const commitment = () => ({ commitmentId: 'c_1', revision: revision() });
  // Built one at a time, so each carries the revision that is current when it is sent.
  const inputs: (() => Input)[] = [
    () => ({ type: 'bot.open' }),
    () => ({ type: 'bot.home.send', text: 'Ship it' }),
    () => ({ type: 'bot.home.stop' }),
    () => ({ type: 'bot.home.react', messageId, reaction: '👍' }),
    () => ({ type: 'bot.reminder.cancel', reminderId: REMINDER.watchId }),
    () => ({
      type: 'bot.memory.update',
      expectedRevision: memory.revision,
      items: [{ text: 'Night owl.' }],
    }),
    () => ({
      type: 'bot.home.updateSettings',
      expectedGeneration: home.generation,
      expectedRevision: home.settingsRevision,
      changes: { modelId: 'unlisted' },
    }),
    () => ({
      type: 'bot.profile.update',
      expectedRevision: profile.revision,
      changes: { name: 'Scout' },
    }),
    () => ({
      type: 'bot.instructions.update',
      expectedRevision: instructions.revision,
      text: 'Small PRs.',
    }),
    () => ({
      type: 'bot.delegation.update',
      expectedRevision,
      delegation: { ...grants, quotaShare: 50 },
    }),
    () => ({
      type: 'bot.rules.update',
      expectedRevision: rules.revision,
      rules: [{ gate: 'deploy', text: 'Staging only.' }],
    }),
    () => ({ type: 'bot.pause' }),
    () => ({ type: 'bot.resume' }),
    () => ({ type: 'bot.restart' }),
    () => ({
      type: 'bot.decision.settle',
      decisionId: 'd_base',
      revision: 0,
      choice: { kind: 'option', option: 'main' },
    }),
    () => ({ type: 'bot.commitment.steer', ...commitment(), text: 'Keep the API as it is.' }),
    () => ({ type: 'bot.commitment.pause', ...commitment() }),
    () => ({ type: 'bot.commitment.resume', ...commitment() }),
    () => ({ type: 'bot.chat.stop', chat: WRITER_CHAT, epoch: 1 }),
    () => ({ type: 'bot.commitment.cancel', ...commitment() }),
  ];
  const sent: BotCommand[] = [];
  for (const [index, input] of inputs.entries()) {
    const command = { ...input(), requestId: `once-${String(index)}` } as BotCommand;
    const reply = await handlerWithoutDelivery(h.service, h.host.host)(command);
    assert.ok(reply.type !== 'bot.result' || reply.ok, `${command.type} ${JSON.stringify(reply)}`);
    sent.push(command);
  }

  const reopened = await BotService.open(h.dir, () => undefined);
  const saved = reopened.readRecord();
  for (const command of sent) {
    await handlerWithoutDelivery(reopened, h.host.host)(command);
    assert.deepEqual(reopened.readRecord(), saved, command.type);
  }
});

test('once shutdown starts new commands are refused, and the admitted ones finish first', async (t) => {
  const h = await bridgedBot(t);
  let shuttingDown = false;
  let finishStart: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    finishStart = resolve;
  });
  const commands = createBotCommandHandler(
    () => started.then(() => h),
    () => shuttingDown,
  );
  const admitted = commands.handle({ type: 'bot.pause', requestId: 'admitted' });
  shuttingDown = true;
  const settled = commands.settled().then(() => h.service.snapshot().paused);

  const refusal = commands.handle({ type: 'bot.resume', requestId: 'late' });
  finishStart();
  const late = await refusal;
  assert.equal(late.type === 'bot.result' && !late.ok && late.code, 'unavailable');
  assert.equal(await settled, true);
  const reply = await admitted;
  assert.ok(reply.type === 'bot.result' && reply.ok);
  assert.equal(await commands.handle({ type: 'bot.pause', requestId: 'admitted' }), reply);
});

test('a commit made while the window is away reaches it whole and once after it reconnects', async (t) => {
  const h = await bridgedBot(t);
  const before = await h.connect();
  await before.send({ type: 'bot.open' });
  await before.send({ type: 'bot.pause' });
  await before.waitFor(() => before.batches.at(-1)?.seq === h.service.snapshot().seq);
  const seen = h.service.snapshot().seq;
  before.socket.terminate();

  // One commit that changes the queue, the conversation and the commitment together.
  const { revision } = h.runtime.commitment('c_1').detail;
  await h.runtime.steerCommitment('c_1', revision, 'Stop at the first failure.');

  const after = await h.connect(before.cursor);
  await after.waitFor(() => after.batches.length > 0);
  const [batch] = after.batches;
  assert.equal(batch?.seq, seen + 1);
  assert.deepEqual(batch.events.map(({ kind }) => kind).sort(), [
    'activityChanged',
    'changed',
    'homeMessage',
  ]);
  const reply = await after.send({ type: 'bot.snapshot' });
  assert.equal(reply.type === 'bot.snapshot' && reply.snapshot.seq >= batch.seq, true);
  await h.quiet();
});

test('a stale command returns what is current, and a malformed one never reaches Bot', async (t) => {
  const h = await bridgedBot(t);
  const window = await h.connect();
  const { revision } = h.runtime.commitment('c_1').detail;
  const stale = await window.send({
    type: 'bot.commitment.pause',
    commitmentId: 'c_1',
    revision: revision + 5,
  });
  assert.deepEqual(stale, {
    type: 'bot.result',
    requestId: 'r1',
    ok: false,
    code: 'stale',
    message: 'The Bot record has changed. Read it and retry.',
    current: { revision },
  });

  const { seq } = h.service.snapshot();
  const malformed: unknown = await window.send({
    type: 'bot.commitment.cancel',
    commitmentId: 'nope',
    revision,
  });
  assert.deepEqual(malformed, {
    type: 'error',
    message: 'Invalid bot.commitment.cancel command: check commitmentId.',
    requestId: 'r2',
  });
  assert.equal(h.service.snapshot().seq, seq);
  await assert.rejects(
    assertValidBridgeCommand({ type: 'bot.pause', requestId: 'r', extra: true }),
    /Invalid bot\.pause command/,
  );
  await assert.rejects(
    assertValidBridgeCommand({ type: 'bot.unknown', requestId: 'r' }),
    /Invalid bot\.unknown command/,
  );
});

test('a Bot that cannot start answers unavailable, and the next request tries again', async () => {
  let starts = 0;
  const { handle } = createBotCommandHandler(
    () => {
      starts += 1;
      return Promise.reject(new Error(`No store, try ${String(starts)}`));
    },
    () => false,
  );
  for (const requestId of ['a', 'b']) {
    const reply = await handle({ type: 'bot.open', requestId });
    assert.ok(botReplyTable['bot.result'].safeParse(reply).success);
    assert.equal(reply.type === 'bot.result' && !reply.ok && reply.code, 'unavailable');
  }
  assert.equal(starts, 2);
});
