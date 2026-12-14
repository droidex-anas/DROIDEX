import { createInteractionsHarness } from '../../testing/sessionInteractionsSupport.js';
import { deferred } from '../../testing/deferred.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { CodexEventMapper, mcpServerStatus } from './codexEvents.js';
import { OpenPrompts } from './codexApprovals.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import type { SteerOutcome } from '../session.js';
import { CodexSession } from './codexSession.js';
import { codexSession, fakeClient } from './codexTestSupport.js';
import { DESIGN_SESSION_GUIDANCE } from '../../canvas/designSessionGuidance.js';

// Exactly what `codex app-server` sends for a server whose command is missing.
const FAILED = {
  threadId: 'thread-1',
  name: 'broken_probe',
  status: 'failed',
  error:
    'MCP client for `broken_probe` failed to start: MCP startup failed: No such file or directory (os error 2)',
  failureReason: null,
};

type Notifications = ReturnType<typeof fakeClient>['notifications'];

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function echoSteer(notifications: Notifications, clientUserMessageId: unknown) {
  notifications.get('item/started')?.({
    threadId: 'thread-1',
    item: { type: 'userMessage', clientId: clientUserMessageId },
  });
}

function agentDelta(notifications: Notifications, itemId: string, delta: string) {
  notifications.get('item/agentMessage/delta')?.({ threadId: 'thread-1', itemId, delta });
}

function completeTurn(notifications: Notifications, id: string, status = 'completed') {
  notifications.get('turn/completed')?.({ threadId: 'thread-1', turn: { id, status } });
}

function outstandingTurnStart() {
  let releaseStart: (response: { turn: { id: string } }) => void = () => undefined;
  const startReply = new Promise<{ turn: { id: string } }>((resolve) => {
    releaseStart = resolve;
  });
  const { client, notifications, endProcess } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return startReply;
    if (method === 'turn/steer') {
      echoSteer(notifications, params.clientUserMessageId);
    }
    return undefined;
  });
  return { session: codexSession(client, 'app-1'), notifications, endProcess, releaseStart };
}

test('Design guidance uses Codex developer instructions on creation and resume without changing user input', async () => {
  for (const resumeId of [undefined, 'thread-1']) {
    const opened: Record<string, unknown>[] = [];
    let turnInput: unknown;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { client, notifications } = fakeClient((method, params) => {
      if (method === 'config/read') return { config: { developer_instructions: null } };
      if (method === 'thread/start' || method === 'thread/resume') {
        opened.push(params);
        return { thread: { id: 'thread-1' }, model: 'model' };
      }
      if (method !== 'turn/start') return undefined;
      turnInput = params.input;
      markStarted();
      return { turn: { id: 'turn-1' } };
    });
    const session = new CodexSession({
      appSessionId: 'design-app',
      client,
      cwd: '/workspace',
      autonomy: 'low',
      sessionPurpose: 'design',
      model: {},
      interactions: {
        requestApproval: () => Promise.reject(new Error('unused')),
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    });
    try {
      await session.open(resumeId);
      assert.equal(opened[0].developerInstructions, DESIGN_SESSION_GUIDANCE);
      assert.equal('baseInstructions' in opened[0], false);
      await session.setModel({ modelId: 'another-model' });
      const stream = session.stream('Create a settings frame');
      const next = stream.next();
      await started;
      assert.deepEqual(turnInput, [{ type: 'text', text: 'Create a settings frame' }]);
      completeTurn(notifications, 'turn-1');
      const result = await next;
      assert.equal(result.done, false);
      assert.deepEqual(result.value, { done: true });
      assert.equal((await stream.next()).done, true);
    } finally {
      await session.close();
    }
  }
});

test('failed MCP servers are reported once, together, when every server has settled', () => {
  const mapper = new CodexEventMapper('app-1');
  const update = (name: string, status: string) =>
    mapper.mcpStatusEvents(mcpServerStatus({ ...FAILED, name, status })!);

  assert.deepEqual(mcpServerStatus(FAILED), { name: 'broken_probe', status: 'failed' });
  assert.deepEqual(update('figma', 'starting'), []);
  assert.deepEqual(update('broken_probe', 'starting'), []);
  assert.deepEqual(update('docs', 'starting'), []);
  assert.deepEqual(update('figma', 'failed'), []);
  assert.deepEqual(update('docs', 'ready'), []);

  const rows = update('broken_probe', 'failed');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].transcript?.kind, 'status');
  assert.equal(rows[0].transcript?.isError, undefined);
  assert.equal(rows[0].transcript?.transient, undefined);
  assert.equal(rows[0].transcript?.text, 'Some MCP servers didn’t start: figma, broken_probe.');

  // The same server failing again is the same fact, not a second row.
  assert.deepEqual(update('figma', 'failed'), []);
  assert.equal(update('late', 'failed')[0].transcript?.text, 'An MCP server didn’t start: late.');
});

test('Codex function outputs retain their tool identity and screenshot without inventing a call', () => {
  const mapper = new CodexEventMapper('app-1');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]).toString('base64');
  const events = mapper.map('item/completed', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    item: {
      type: 'functionCallOutput',
      id: 'computer-output',
      name: 'js',
      namespace: 'mcp__cua_repl',
      output: [
        { type: 'input_text', text: 'Screenshot of the viewport.' },
        { type: 'input_image', image_url: `data:image/jpeg;base64,${jpeg}` },
      ],
    },
  });
  assert.equal(events.length, 1);
  const output = events[0].transcript;
  assert.equal(output?.kind, 'tool_result');
  assert.equal(output?.appSessionId, 'app-1');
  assert.equal(output?.toolUseId, 'computer-output');
  assert.equal(output?.toolName, 'computer_use');
  assert.equal(output?.text, 'Screenshot of the viewport.');
  assert.match(output?.images?.[0] ?? '', /tool-[0-9a-f]{32}\.jpg$/);
  assert.equal(output?.isError, false);
  assert.ok(!JSON.stringify(events).includes(jpeg));
  const wrapper = mapper.map('item/completed', {
    item: {
      type: 'functionCallOutput',
      id: 'wrapper-output',
      name: 'exec',
      namespace: 'functions',
      output: 'wrapper complete',
    },
  });
  assert.equal(wrapper[0]?.transcript?.toolName, 'functions.exec');
  assert.deepEqual(
    mapper.map('item/completed', {
      item: { type: 'functionCallOutput', id: 'bad', name: 'exec', namespace: null, output: {} },
    }),
    [],
  );
});

test('a Codex computer-use plugin call is named computer use, whatever server runs it', () => {
  const mapper = new CodexEventMapper('app-1');
  const call = (id: string, server: string, pluginId: string | null) =>
    mapper.map('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        type: 'mcpToolCall',
        id,
        server,
        tool: 'js',
        status: 'inProgress',
        arguments: { code: 'await cua.getState();' },
        pluginId,
        result: null,
        error: null,
      },
    })[0]?.transcript?.toolName;
  assert.equal(
    call('computer', 'renamed_repl', 'unified-computer-use@openai-bundled'),
    'computer_use',
  );
  assert.equal(call('other', 'cua_repl', null), 'mcp__cua_repl__js');
});

// The servers start before the session's first turn, so the row has to survive
// the wait and reach the transcript that turn opens.
test('a server that failed before the first turn is still reported in it', async () => {
  const { client, notifications } = fakeClient((method) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return { turn: { id: 'turn-1' } };
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  await session.open();
  notifications.get('mcpServer/startupStatus/updated')?.(FAILED);

  const events = session.stream('hello');
  const first = await events.next();
  assert.ok(!first.done, 'the turn ended without reporting the failed server');
  assert.equal(first.value.transcript?.kind, 'status');
  assert.match(first.value.transcript?.text ?? '', /broken_probe/);
  await events.return(undefined);
});

test('Codex steers wait for delivery and the RPC reply, and a new turn starts a fresh queue', async (t) => {
  const steers: Record<string, unknown>[] = [];
  // Codex never answers the first steer's request.
  const firstRequest = new Promise<void>(() => undefined);
  const { client, notifications } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method !== 'turn/steer') return undefined;
    steers.push(params);
    return steers.length === 1 ? firstRequest : undefined;
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-1' } });

  const first = session.steer('first', undefined, 'first');
  const second = session.steer('second', undefined, 'second');
  await tick();
  assert.equal(steers.length, 1, 'the second request must wait for the first steer');
  assert.equal(steers[0].expectedTurnId, 'turn-1');

  echoSteer(notifications, steers[0].clientUserMessageId);
  assert.equal(await first, true);
  await tick();
  assert.equal(steers.length, 1, 'an early delivery must still wait for the RPC reply');

  notifications.get('error')?.({
    threadId: 'thread-1',
    error: { message: 'Turn failed' },
    willRetry: false,
  });
  void session.steer('after failure', undefined, 'after failure');
  await tick();
  assert.equal(steers.length, 1, 'a reset must invalidate its target');

  completeTurn(notifications, 'turn-1');
  assert.equal(await second, false, 'a queued steer must not follow a replacement turn');
  notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-2' } });
  const third = session.steer('third', undefined, 'third');
  const fourth = session.steer('fourth', undefined, 'fourth');
  await tick();
  // The first steer's reply never came; it named turn-1 and cannot hold turn-2 back.
  assert.equal(steers.length, 2, 'a new turn must not wait for a reply from the last one');
  assert.equal(steers[1].expectedTurnId, 'turn-2');
  assert.deepEqual(steers[1].input, [{ type: 'text', text: 'third' }]);
  echoSteer(notifications, steers[1].clientUserMessageId);
  assert.equal(await third, true);
  await tick();
  assert.equal(steers.length, 3);
  assert.equal(steers[2].expectedTurnId, 'turn-2');
  echoSteer(notifications, steers[2].clientUserMessageId);
  assert.equal(await fourth, true);
});

test('a delegated turn completing preserves the active typed turn steer queue', async (t) => {
  const steers: Record<string, unknown>[] = [];
  let releaseFirstRequest: () => void = () => undefined;
  const firstRequest = new Promise<void>((resolve) => {
    releaseFirstRequest = resolve;
  });
  const { client, notifications } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return { turn: { id: 'typed-turn' } };
    if (method !== 'turn/steer') return undefined;
    steers.push(params);
    return steers.length === 1 ? firstRequest : undefined;
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  const events = session.stream('hello');
  t.after(() => events.return(undefined));
  const firstEvent = events.next();
  agentDelta(notifications, 'answer', 'Working');
  await firstEvent;

  const first = session.steer('first', undefined, 'first');
  await tick();
  assert.equal(steers.length, 1);
  assert.equal(steers[0].expectedTurnId, 'typed-turn');
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'delegated-turn' },
  });
  completeTurn(notifications, 'delegated-turn');
  const second = session.steer('second', undefined, 'second');
  await tick();
  assert.equal(steers.length, 1, 'delegated completion must not release the typed queue');

  echoSteer(notifications, steers[0].clientUserMessageId);
  // The typed stream must consume the echo before delivery is acknowledged.
  const nextEvent = events.next();
  assert.equal(await first, true, 'delegated completion must not drop a typed steer');
  await tick();
  assert.equal(steers.length, 1, 'the second steer must still wait for the first RPC reply');
  releaseFirstRequest();
  await tick();
  assert.equal(steers.length, 2);
  assert.equal(steers[1].expectedTurnId, 'typed-turn');
  echoSteer(notifications, steers[1].clientUserMessageId);
  assert.equal(await second, true);
  completeTurn(notifications, 'typed-turn');
  await nextEvent;
});

test('process closure preserves a steer echoed while the turn start reply is outstanding', async (t) => {
  const { session, notifications, endProcess, releaseStart } = outstandingTurnStart();
  await session.open();
  const events = session.stream('hello');
  const firstEvent = events.next();
  t.after(async () => {
    releaseStart({ turn: { id: 'typed-turn' } });
    await session.close();
    await Promise.allSettled([firstEvent]);
    await events.return(undefined);
  });
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'typed-turn' },
  });
  const delivered = session.steer('follow up', undefined, 'follow up');
  await tick();
  assert.equal(await Promise.race([delivered, Promise.resolve('pending')]), 'pending');

  const failure = new Error('Codex process exited');
  endProcess(failure);
  assert.equal(await delivered, true, 'an echoed steer must not be resent after resume');
  releaseStart({ turn: { id: 'typed-turn' } });
  await assert.rejects(firstEvent, failure);
});

test('a delegated steer waits for an earlier typed echo awaiting the turn start reply', async (t) => {
  const { session, notifications, releaseStart } = outstandingTurnStart();
  await session.open();
  const events = session.stream('hello');
  const firstEvent = events.next();
  t.after(async () => {
    releaseStart({ turn: { id: 'typed-turn' } });
    await session.close();
    await firstEvent;
    await events.return(undefined);
  });
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'typed-turn' },
  });
  const acknowledgements: { text: string; delivered: SteerOutcome }[] = [];
  const first = session.steer('first', undefined, 'first').then((delivered) => {
    acknowledgements.push({ text: 'first', delivered });
  });
  await tick();
  completeTurn(notifications, 'typed-turn');
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'delegated-turn' },
  });
  const second = session.steer('second', undefined, 'second').then((delivered) => {
    acknowledgements.push({ text: 'second', delivered });
  });
  await tick();
  assert.deepEqual(acknowledgements, [], 'the delegated echo must wait for the typed echo');

  releaseStart({ turn: { id: 'typed-turn' } });
  await firstEvent;
  await Promise.all([first, second]);
  assert.deepEqual(acknowledgements, [
    { text: 'first', delivered: true },
    { text: 'second', delivered: true },
  ]);
});

test('close leaves a consumed Codex steer echo unconfirmed', async () => {
  for (const completeFirst of [false, true]) {
    const { client, notifications } = fakeClient((method, params) => {
      if (method === 'thread/start') return { thread: { id: 'thread-1' } };
      if (method === 'turn/start') {
        agentDelta(notifications, 'message-1', 'before the steer');
        return { turn: { id: 'turn-1' } };
      }
      if (method === 'turn/steer') {
        echoSteer(notifications, params.clientUserMessageId);
      }
      return undefined;
    });
    const session = codexSession(client, 'app-1');
    await session.open();
    const events = session.stream('hello');
    assert.equal((await events.next()).value?.transcript?.text, 'before the steer');
    const delivered = session.steer('follow up', undefined, 'follow up');
    await tick();
    if (completeFirst) {
      completeTurn(notifications, 'turn-1');
      assert.equal(await Promise.race([delivered, Promise.resolve('pending')]), 'pending');
    }

    await session.close();
    assert.equal(await delivered, 'unconfirmed', `completeFirst ${completeFirst}`);
    await events.return(undefined);
  }
});

test('a delegated turn starting preserves the typed turn accepted Stop', async (t) => {
  const steers: Record<string, unknown>[] = [];
  const { client, notifications } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return { turn: { id: 'typed-turn' } };
    if (method === 'turn/steer') {
      steers.push(params);
      echoSteer(notifications, params.clientUserMessageId);
    }
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  const events = session.stream('hello');
  t.after(() => events.return(undefined));
  const firstEvent = events.next();
  agentDelta(notifications, 'answer', 'Working');
  await firstEvent;

  await session.interrupt();
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'delegated-turn' },
  });
  assert.equal(await session.steer('after Stop', undefined, 'after Stop'), false);
  assert.equal(steers.length, 0, 'the accepted typed Stop must still block steering');
});

test('a delegated turn fatal error preserves the typed stream and steer queue', async (t) => {
  const steers: Record<string, unknown>[] = [];
  const { client, notifications } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return { turn: { id: 'typed-turn' } };
    if (method === 'turn/steer') steers.push(params);
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  const events = session.stream('hello');
  t.after(() => events.return(undefined));
  const firstEvent = events.next();
  agentDelta(notifications, 'answer', 'Working');
  await firstEvent;

  const first = session.steer('first', undefined, 'first');
  const second = session.steer('second', undefined, 'second');
  await tick();
  assert.equal(steers.length, 1);
  notifications.get('turn/started')?.({
    threadId: 'thread-1',
    turn: { id: 'delegated-turn' },
  });
  notifications.get('error')?.({
    threadId: 'thread-1',
    turnId: 'delegated-turn',
    error: { message: 'Spoken request failed' },
    willRetry: false,
  });
  assert.equal((await events.next()).value?.transcript?.text, 'Spoken request failed');
  echoSteer(notifications, steers[0].clientUserMessageId);
  // The typed stream must consume the echo before delivery is acknowledged.
  const nextEvent = events.next();
  assert.equal(await first, true, 'the delegated error must not drop the typed steer');
  await tick();
  assert.equal(steers.length, 2);
  assert.equal(steers[1].expectedTurnId, 'typed-turn');
  echoSteer(notifications, steers[1].clientUserMessageId);
  assert.equal(await second, true);

  completeTurn(notifications, 'typed-turn');
  const next = await nextEvent;
  const remaining = next.done ? [] : [next.value];
  for await (const event of events) remaining.push(event);
  assert.ok(
    remaining.some((event) => event.done),
    'the typed stream must complete normally',
  );
});

test('a refused Stop reopens steering only when no Stop was accepted for that turn', async (t) => {
  let releaseTurn: (response: { turn: { id: string } }) => void = () => undefined;
  const turnStart = new Promise<{ turn: { id: string } }>((resolve) => {
    releaseTurn = resolve;
  });
  let interrupts = 0;
  const { client, notifications } = fakeClient((method, params) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return turnStart;
    if (method === 'turn/steer') {
      echoSteer(notifications, params.clientUserMessageId);
    }
    if (method === 'turn/interrupt') {
      interrupts += 1;
      if (interrupts === 1 || interrupts === 3) throw new Error('Stop refused');
    }
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open();
  const events = session.stream('hello');
  const first = events.next();
  await session.interrupt();
  releaseTurn({ turn: { id: 'turn-1' } });
  await first;
  const next = events.next();

  assert.equal(
    await session.steer('after refusal', undefined, 'after refusal'),
    true,
    'a refused early Stop restores steering',
  );

  await session.interrupt();
  await assert.rejects(session.interrupt(), /Stop refused/);
  assert.equal(
    await session.steer('after duplicate', undefined, 'after duplicate'),
    false,
    'the accepted Stop still owns the turn',
  );
  completeTurn(notifications, 'turn-1', 'interrupted');
  await next;
  await events.return(undefined);
});

test('High Auto-fix denies additional Codex permissions even during Stop', async (t) => {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('app');
  live.summary.autonomy = 'high';
  live.turn = { typedTurn: { identity: Symbol(), reportReply: '', autoFix: true } };
  const interactions = h.interactions.interactionsFor({ id: 'app' });
  const interrupt = deferred();
  const { client, requests, notifications } = fakeClient((method) => {
    if (method === 'turn/interrupt') return interrupt.promise;
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'turn/start') return { turn: { id: 'turn-1' } };
  });
  const session = new CodexSession({
    appSessionId: 'app',
    client,
    cwd: '/tmp',
    autonomy: 'high',
    model: {},
    interactions,
  });
  t.after(() => session.close());
  await session.open();
  const events = session.stream('Fix CI', undefined, true);
  const first = events.next();
  agentDelta(notifications, 'answer', 'Working');
  await first;
  const approve = requests.get('item/permissions/requestApproval');
  assert.ok(approve);
  const check = async (permissions: Record<string, unknown>) => {
    const request = { threadId: 'thread-1', turnId: 'turn-1', itemId: 'access', permissions };
    assert.deepEqual(await approve(request), { permissions: {}, scope: 'turn' });
    assert.equal(interactions.requiresApprovalReview?.('other', request), true);
  };
  await check({ network: { enabled: true } });
  const stopping = session.interrupt();
  await check({ fileSystem: { write: ['/outside'] } });
  interrupt.resolve();
  await stopping;
  completeTurn(notifications, 'turn-1', 'interrupted');
  await events.return(undefined);
});

function promptHarness() {
  const h = createInteractionsHarness();
  h.addLiveSession('app');
  const { client, requests, notifications } = fakeClient(() => undefined);
  const prompts = new OpenPrompts('app', h.interactions.interactionsFor({ id: 'app' }));
  prompts.register(
    client,
    () => undefined,
    () => false,
    () => false,
  );
  const elicit = requests.get('mcpServer/elicitation/request');
  assert.ok(elicit);
  return { h, elicit, requests, notifications };
}

test('Codex checks renderer selection count and item lengths before accepting a form', async () => {
  const { h, elicit } = promptHarness();
  const tags = {
    type: 'array',
    minItems: 2,
    maxItems: 2,
    items: { type: 'string', minLength: 2, maxLength: 3 },
  };
  const valid = ['ab', 'abc'];
  for (const selected of [['ab'], ['ab', 'abc', 'cd'], ['a', 'ab'], ['ab', 'abcd'], valid]) {
    const pending = elicit({
      mode: 'form',
      message: 'Tags',
      requestedSchema: { type: 'object', properties: { tags }, required: ['tags'] },
    });
    const event = h.emitted.at(-1);
    assert.ok(event?.type === 'question.requested');
    await h.interactions.handle({
      type: 'question.respond',
      appSessionId: 'app',
      requestId: event.question.requestId,
      cancelled: false,
      answers: [{ index: 0, question: 'tags', selected }],
    });
    assert.deepEqual(
      await pending,
      selected === valid
        ? { action: 'accept', content: { tags: selected }, _meta: null }
        : { action: 'cancel', content: null, _meta: null },
    );
  }
});

test('Codex resolves only the named prompt and ignores echoes after an answer', async () => {
  const { h, elicit, requests, notifications } = promptHarness();
  const approve = requests.get('item/permissions/requestApproval');
  const resolved = notifications.get('serverRequest/resolved');
  assert.ok(approve && resolved);
  const form = {
    mode: 'form',
    message: 'Continue?',
    requestedSchema: { type: 'object', properties: {} },
  };
  const first = elicit(form, 1);
  const second = elicit(form, '1');
  const permission = approve({ permissions: { network: { enabled: true } } }, 3);
  const questions = h.emitted.filter((e) => e.type === 'question.requested');
  resolved({ requestId: 1 });
  assert.deepEqual(await first, { action: 'cancel', content: null, _meta: null });
  assert.ok(h.interactions.isQuestionPending('app', questions[1].question.requestId));
  assert.ok(h.interactions.hasPendingApproval('app'));
  h.interactions.respondToQuestion('app', questions[1].question.requestId, false, [
    { index: 0, question: 'Continue?', selected: ['Continue'] },
  ]);
  assert.deepEqual(await second, { action: 'accept', content: {}, _meta: null });
  resolved({ requestId: '1' });
  assert.ok(h.interactions.hasPendingApproval('app'));
  resolved({ requestId: 3 });
  assert.deepEqual(await permission, { permissions: {}, scope: 'turn' });
  assert.equal(h.interactions.hasPending('app'), false);
  assert.equal(h.emitted.filter((e) => e.type === 'interaction.cancelled').length, 2);
});

test('Codex grants only the requested permissions for the current turn unless review intervenes', async () => {
  const { client, requests } = fakeClient(() => undefined);
  let review = false;
  const permissions = { fileSystem: { read: ['/docs'], write: null }, network: { enabled: true } };
  const prompts = new OpenPrompts('app', {
    isActive: () => true,
    requiresApprovalReview: () => review,
    requestApproval: async ({ request }) => {
      assert.equal(request.canAlwaysAllow, false);
      assert.deepEqual(JSON.parse(request.detail), permissions);
      return 'refuse';
    },
    requestQuestion: async () => ({
      cancelled: false,
      answers: [{ index: 0, question: 'Link?', selected: ['Decline'] }],
    }),
    cancelPending: () => undefined,
  });
  prompts.register(
    client,
    () => undefined,
    () => true,
    () => false,
  );
  const approve = requests.get('item/permissions/requestApproval');
  const elicit = requests.get('mcpServer/elicitation/request');
  assert.ok(approve && elicit);
  assert.deepEqual(await approve({ permissions }), { permissions, scope: 'turn' });
  review = true;
  assert.deepEqual(await approve({ permissions }), { permissions: {}, scope: 'turn' });
  assert.deepEqual(await elicit({ mode: 'url', message: 'Link?', url: 'https://example.org' }), {
    action: 'cancel',
    content: null,
    _meta: null,
  });
});

test('Codex approvals retain file diffs and questions retain answer arrays', async () => {
  const mapper = new CodexEventMapper('app');
  const changes = [{ path: '/workspace/a.ts', kind: { type: 'update' }, diff: '-old\n+new' }];
  mapper.map('item/started', {
    item: { type: 'fileChange', id: 'edit', changes, status: 'inProgress' },
  });
  assert.equal(mapper.toolDetail('edit')?.diff, '-old\n+new');
  mapper.map('item/fileChange/patchUpdated', {
    itemId: 'edit',
    changes: [{ ...changes[0], diff: '-old\n+updated' }],
  });
  const { client, requests: handlers } = fakeClient(() => undefined);
  const approvals: ProviderApprovalRequest[] = [];
  const prompts = new OpenPrompts('app', {
    requestApproval: async (approval) => {
      approvals.push(approval);
      return 'refuse';
    },
    requestQuestion: async (questions) => {
      assert.deepEqual(questions, [
        {
          index: 0,
          question: 'Pick features',
          header: 'Features',
          multiSelect: true,
          options: [{ label: 'Search', description: 'Find records' }],
        },
      ]);
      return {
        cancelled: false,
        answers: [
          {
            index: 0,
            question: 'Pick features',
            selected: ['Search', 'Export'],
            custom: 'Offline',
          },
        ],
      };
    },
    isActive: () => true,
    cancelPending: () => undefined,
  });
  prompts.register(
    client,
    (id) => mapper.toolDetail(id),
    () => false,
    () => false,
  );
  const approve = handlers.get('item/fileChange/requestApproval');
  assert.ok(approve);
  assert.deepEqual(await approve({ itemId: 'edit', reason: 'Update the file' }), {
    decision: 'decline',
  });
  assert.equal(approvals[0].request.detail, '/workspace/a.ts');
  assert.equal(approvals[0].request.title, 'Update the file');
  assert.equal(approvals[0].request.diff, '-old\n+updated');
  mapper.map('item/started', {
    item: {
      type: 'fileChange',
      id: 'delete',
      changes: [{ path: '/outside', kind: { type: 'delete' }, diff: 'old' }],
      status: 'inProgress',
    },
  });
  await approve({ itemId: 'delete' });
  assert.deepEqual(approvals[1].request.raw, {
    itemId: 'delete',
    changes: [{ path: '/outside', kind: { type: 'delete' } }],
  });
  // A file Codex adds arrives as bare content; the card is given diff lines.
  mapper.map('item/started', {
    item: {
      type: 'fileChange',
      id: 'add',
      changes: [{ path: '/workspace/new.txt', kind: { type: 'add' }, diff: 'hello\nthere\n' }],
      status: 'inProgress',
    },
  });
  assert.equal(mapper.toolDetail('add')?.diff, '@@ -0,0 +1,2 @@\n+hello\n+there');
  assert.equal(approvals[0].request.canAlwaysAllow, true);
  assert.match(approvals[0].request.requestId, /^req-/);
  const ask = handlers.get('item/tool/requestUserInput');
  assert.ok(ask);
  assert.deepEqual(
    await ask({
      questions: [
        {
          id: 'features',
          question: 'Pick features',
          header: 'Features',
          multiSelect: true,
          options: [{ label: 'Search', description: 'Find records' }],
        },
      ],
    }),
    { answers: { features: { answers: ['Search', 'Export', 'Offline'] } } },
  );
});

test('thread start, resume and every turn carry the requested service tier including explicit off', async () => {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const { client, notifications } = fakeClient((method, params) => {
    // The model and effort travel separately; only the tier is under test here.
    if (
      method === 'app/list' ||
      method === 'account/rateLimits/read' ||
      method === 'thread/settings/update' ||
      method === 'config/read'
    )
      return undefined;
    requests.push({ method, params });
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: 'thread-fast' }, model: 'model' };
    if (method === 'turn/start') {
      notifications.get('turn/completed')?.({
        threadId: 'thread-fast',
        turn: { id: 'turn-fast', status: 'completed' },
      });
      return { turn: { id: 'turn-fast' } };
    }
    throw new Error(`Unexpected request: ${method}`);
  });
  const session = codexSession(client, 'app-fast');
  await session.open();
  await session.setModel({ fastMode: true });
  await session.open('thread-fast');
  for await (const event of session.stream('first')) assert.equal(event.done, true);
  await session.setModel({ reasoningEffort: 'high' });
  for await (const event of session.stream('second')) assert.equal(event.done, true);
  await session.setModel({ fastMode: false });
  for await (const event of session.stream('third')) assert.equal(event.done, true);
  await session.open('thread-fast');
  assert.deepEqual(
    requests.map(({ method, params }) => [method, params.serviceTier]),
    [
      ['thread/start', 'default'],
      ['thread/resume', 'priority'],
      ['turn/start', 'priority'],
      ['turn/start', 'priority'],
      ['turn/start', 'default'],
      ['thread/resume', 'default'],
    ],
  );
});
