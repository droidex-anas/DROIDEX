import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DroidRuntime, createInitializeSessionParams } from './DroidRuntime.js';
import { HistoryIndex } from './history.js';
import { FakeFactorySession } from './testing/fakeFactoryRuntime.js';
import { DroidProviderSession } from './providers/droid/DroidProviderSession.js';
import type { DroidStreamEvent } from '@factory/droid-sdk';
import { ReasoningEffort } from '@factory/droid-sdk/node';

// Writes a valid AES-256-GCM sealed CLI login under `home/.factory/` so tests
// exercising CLI-login auth do not depend on the host machine's keychain.
function writeTestDroidLogin(home: string, accessToken = 'test-cli-token', orgId = 'test-org') {
  const factoryDir = join(home, '.factory');
  mkdirSync(factoryDir, { recursive: true });
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const payload = JSON.stringify({
    access_token: accessToken,
    active_organization_id: orgId,
  });
  const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  writeFileSync(join(factoryDir, 'auth.v2.key'), key.toString('base64'));
  writeFileSync(
    join(factoryDir, 'auth.v2.file'),
    `${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`,
  );
}

// Answers daemon.authenticate and rejects load_session the way Droid answers
// load_session for a session it will not open.
const SESSION_NOT_FOUND_DAEMON = `
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const request = JSON.parse(raw);
  if (request.method === 'daemon.authenticate') {
    process.send(JSON.stringify({
      jsonrpc: request.jsonrpc,
      factoryApiVersion: request.factoryApiVersion,
      type: 'response',
      id: request.id,
      result: { userId: 'test-user', orgId: 'test-org' },
    }));
    return;
  }
  process.send(JSON.stringify({
    jsonrpc: request.jsonrpc,
    factoryApiVersion: request.factoryApiVersion,
    type: 'response',
    id: request.id,
    error: { code: -32004, message: 'Session not found' },
  }));
});
`;

// Settings writes release the late loop; interrupts deliberately emit no idle
// notice, as Droid does when it is already idle with an undelivered command.
const STEER_DAEMON = `
const write = (value) => process.send(JSON.stringify(value));
let activeSessionId = 'steer-session';
const notify = (notification) => write({
  jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
  method: 'daemon.session_notification', params: { sessionId: activeSessionId, notification },
});
const state = (newState) => notify({ type: 'droid_working_state_changed', newState });
const text = (textDelta) => notify({ type: 'assistant_text_delta', messageId: 'answer', blockIndex: 0, textDelta });
const usage = (inputTokens, outputTokens) => {
  latestUsage = { inputTokens, outputTokens, cacheReadTokens: 0, cacheCreationTokens: 0, thinkingTokens: 0 };
  notify({ type: 'session_token_usage_changed', sessionId: activeSessionId, tokenUsage: latestUsage });
};
let heldMessage;
let heldReply;
let mainTurnId;
let holdCompletionForReply = false;
let latestUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, thinkingTokens: 0 };
const completeTurn = (reason = 'completed') => {
  if (!mainTurnId || (reason === 'completed' && holdCompletionForReply)) return;
  notify({ type: 'agent_turn_completed', reason, turnId: mainTurnId, tokenUsage: latestUsage, durationMs: 1, turnAssistantMessageCount: 1 });
};
const deliver = ({ messageId, prompt }) => {
  const message = () => notify({
    type: 'create_message',
    message: {
      id: messageId, role: 'user', createdAt: 0, updatedAt: 0,
      content: [{ type: 'text', text: prompt }],
    },
  });
  // Droid can show the message while still idle, a moment before its reply
  // loop starts.
  if (prompt === 'idle-gap') {
    holdCompletionForReply = true;
    message();
    setTimeout(() => deliver({ messageId: 'shown', prompt: 'reply' }), 50);
    return;
  }
  state('streaming_assistant_message');
  if (prompt !== 'reply') message();
  notify({ type: 'tool_result', messageId: 'tool-message', toolUseId: 'task', content: 'done', isError: false });
  text('tail');
  usage(20, 10);
  if (prompt === 'reply') {
    holdCompletionForReply = false;
    completeTurn();
  }
};
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const request = JSON.parse(raw);
  const envelope = {
    jsonrpc: request.jsonrpc, factoryApiVersion: request.factoryApiVersion,
    type: 'response', id: request.id,
  };
  const reply = (result) => write({ ...envelope, result });
  if (request.method === 'daemon.authenticate') {
    reply({ userId: 'test-user', orgId: 'test-org' });
  } else if (request.method === 'daemon.initialize_session') {
    activeSessionId = request.params.sessionId || 'steer-session';
    reply({ sessionId: activeSessionId, session: { messages: [] }, settings: { modelId: 'test-model', reasoningEffort: 'medium' } });
  } else if (request.method === 'daemon.add_user_message') {
    const { text: prompt, messageId } = request.params;
    if (request.params.queuePlacement !== 'end_of_turn') throw new Error('steer must use the SDK end-of-turn default');
    if (prompt === 'reject') {
      state('idle');
      completeTurn();
      write({ ...envelope, error: { code: -32603, message: 'steer rejected' } });
      return;
    }
    if (!messageId?.startsWith('droidex-steer-')) {
      mainTurnId = messageId;
      reply({});
      state('streaming_assistant_message');
      text('main');
      notify({ type: 'tool_call', toolUse: { type: 'tool_use', id: 'task', name: 'Task', input: {} } });
      usage(10, 5);
      return;
    }
    state('idle');
    if (prompt === 'held' || prompt === 'held-rpc') {
      heldMessage = { messageId, prompt };
      if (prompt === 'held-rpc') heldReply = reply;
      else reply({});
      return;
    }
    if (prompt === 'delivered-rejected') {
      deliver({ messageId, prompt });
      write({ ...envelope, error: { code: -32603, message: 'steer rejected after delivery' } });
      return;
    }
    reply({});
    if (prompt === 'discard') {
      completeTurn();
      notify({ type: 'queued_messages_discarded', text: prompt });
      return;
    }
    deliver({ messageId, prompt });
  } else if (request.method === 'daemon.resolve_queued_user_message') {
    const matches =
      request.params.action === 'delete' &&
      heldMessage &&
      heldMessage.messageId === request.params.requestId;
    if (matches) {
      const removedId = heldMessage.messageId;
      heldMessage = undefined;
      notify({
        type: 'user_message_settled',
        requestId: removedId,
        turnId: removedId,
        cause: 'deleted',
      });
      reply({ removed: true });
    } else {
      reply({ removed: false });
    }
  } else if (request.method === 'daemon.update_session_settings') {
    if (request.params.modelId === 'deliver-held') {
      deliver(heldMessage);
      heldMessage = undefined;
    } else {
      if (request.params.reasoningEffort === 'low') completeTurn();
      state('idle');
    }
    if (request.params.modelId === 'release-rpc') {
      heldReply?.({});
      heldReply = undefined;
    }
    reply({});
  } else {
    if (request.method === 'daemon.interrupt_session' || request.method === 'daemon.close_session')
      completeTurn('cancelled');
    reply(request.method === 'daemon.close_session' ? { accepted: true } : {});
  }
});
`;

test('isolates concurrent Alt launches and resumes without charging the Main API key, sharing one daemon per profile', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake daemon is a shebang script');
  const dir = mkdtempSync(join(tmpdir(), 'droid-runtime-profiles-'));
  const altHome = join(dir, 'alt');
  writeTestDroidLogin(altHome, 'alt-cli-token', 'alt-org');
  const logPath = join(dir, 'launches.jsonl');
  const daemon = join(dir, 'droid');
  writeFileSync(
    daemon,
    `#!${process.execPath}\n
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('1.39.0'); process.exit(0); }
fs.appendFileSync(process.env.HOME + '/starts', '.');
// Droid renews its login before it says it is ready.
const renewal = process.env.HOME + '/renewal';
if (fs.existsSync(renewal)) fs.cpSync(renewal, process.env.HOME, { recursive: true });
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const request = JSON.parse(raw);
  if (request.method === 'daemon.authenticate') {
    process.send(JSON.stringify({
      jsonrpc: request.jsonrpc, factoryApiVersion: request.factoryApiVersion,
      type: 'response', id: request.id,
      result: { userId: 'test-user', orgId: 'test-org' },
    }));
    return;
  }
  if (request.method === 'daemon.load_session_page') {
    process.send(JSON.stringify({
      jsonrpc: request.jsonrpc, factoryApiVersion: request.factoryApiVersion,
      type: 'response', id: request.id,
      error: { code: -32601, message: 'Method not found' },
    }));
    return;
  }
  const launch = request.method === 'daemon.initialize_session' || request.method === 'daemon.load_session';
  if (launch) fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
    pid: process.pid,
    home: process.env.HOME,
    method: request.method,
    hasMainKey: process.env.FACTORY_API_KEY === 'test-main-key',
    leakedOptIn: process.env.DROIDEX_ALT_HOME !== undefined,
  }) + '\\n');
  const result = launch ? {
    sessionId: request.params.sessionId ?? 'profile-' + process.pid,
    session: { messages: [] }, settings: { modelId: 'test-model', reasoningEffort: 'medium' },
  } : request.method === 'daemon.get_default_settings' ? {
    newSessionModelId: 'offered',
    droidCoreModelFallback: 'offered',
    availableModels: ['offered', 'turned-off'].map((id) => ({
      id, displayName: process.env.HOME, shortDisplayName: String(process.pid), modelProvider: 'factory',
      supportedReasoningEfforts: ['medium'], defaultReasoningEffort: 'medium',
      ...(id === 'turned-off' && { disabled: true, disabledReason: 'Organization policy' }),
    })),
  } : request.method === 'daemon.list_terminals' ? { terminals: [] } : { accepted: true };
  process.send(JSON.stringify({ jsonrpc: request.jsonrpc,
    factoryApiVersion: request.factoryApiVersion, type: 'response', id: request.id, result }));
});
`,
  );
  chmodSync(daemon, 0o755);
  const previous = {
    DROID_PATH: process.env.DROID_PATH,
    DROIDEX_ALT_HOME: process.env.DROIDEX_ALT_HOME,
    DROIDEX_ALT2_HOME: process.env.DROIDEX_ALT2_HOME,
    FACTORY_API_KEY: process.env.FACTORY_API_KEY,
  };
  process.env.DROID_PATH = daemon;
  process.env.DROIDEX_ALT_HOME = altHome;
  process.env.DROIDEX_ALT2_HOME = join(dir, 'alt2');
  const expired = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
  const expiredToken = `header.${expired}.signature`;
  writeTestDroidLogin(join(dir, 'alt2'), expiredToken, 'alt2-org');
  process.env.FACTORY_API_KEY = 'test-inherited-key';
  const mainHome = process.env.HOME;
  const runtime = new DroidRuntime('test-main-key');
  const sessions: Awaited<ReturnType<DroidRuntime['createSession']>>[] = [];
  try {
    const [main, mainTwo, alt] = await Promise.all([
      runtime.createSession({ cwd: dir, interactionMode: 'auto' }),
      runtime.createSession({ cwd: dir, interactionMode: 'auto' }),
      runtime.createSession({ cwd: dir, interactionMode: 'auto', droidProfile: 'alt' }),
    ]);
    sessions.push(main, mainTwo, alt);
    assert.equal(runtime.factoryApiKey(main), 'test-main-key');
    assert.equal(runtime.factoryApiKey(alt), undefined);
    sessions.push(await runtime.loadSession(alt.sessionId, { cwd: dir, droidProfile: 'alt' }));
    await assert.rejects(
      runtime.createSession({ cwd: dir, interactionMode: 'auto', droidProfile: 'alt2' }),
      /login has expired/,
    );
    // Every reader shares one try at a login Droid cannot renew, and none repeats it.
    const starts = () => readFileSync(join(dir, 'alt2', 'starts'), 'utf8').length;
    const chatStarts = starts();
    for (let round = 0; round < 2; round += 1)
      for (const read of await Promise.allSettled([
        runtime.readLogin('alt2'),
        runtime.readLogin('alt2'),
      ]))
        assert.equal(read.status, 'rejected');
    assert.equal(starts() - chatStarts, 1);
    const launches = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            pid: number;
            home: string;
            method: string;
            hasMainKey: boolean;
            leakedOptIn: boolean;
          },
      );
    const altLaunches = launches.filter((launch) => launch.home === altHome);
    assert.equal(altLaunches.length, 2);
    assert.equal(altLaunches[0]?.pid, altLaunches[1]?.pid, 'Alt sessions must share one daemon');
    assert.deepEqual(
      altLaunches.map(({ home, method, hasMainKey, leakedOptIn }) => ({
        home,
        method,
        hasMainKey,
        leakedOptIn,
      })),
      [
        {
          home: altHome,
          method: 'daemon.initialize_session',
          hasMainKey: false,
          leakedOptIn: false,
        },
        {
          home: altHome,
          method: 'daemon.load_session',
          hasMainKey: false,
          leakedOptIn: false,
        },
      ],
    );
    const mainLaunches = launches.filter((launch) => launch.home === mainHome);
    assert.equal(mainLaunches.length, 2);
    assert.equal(mainLaunches[0]?.pid, mainLaunches[1]?.pid, 'Main sessions must share one daemon');
    assert.notEqual(mainLaunches[0]?.pid, altLaunches[0]?.pid, 'Main and Alt must stay isolated');
    assert.equal(mainLaunches[0]?.hasMainKey, true);

    // Models come from a daemon of their own, kept until the stored login changes.
    const { models, ...defaults } = await runtime.readLoginModels('alt');
    assert.deepEqual(
      models.map(({ id, displayName }) => [id, displayName]),
      [['offered', altHome]],
    );
    assert.deepEqual(defaults, { defaultModelId: 'offered', defaultCoreModelId: 'offered' });
    const listedBy = async () =>
      Number((await runtime.readLoginModels('alt')).models[0]?.shortDisplayName);
    const first = await listedBy();
    assert.equal(first, Number(models[0]?.shortDisplayName));
    assert.notEqual(first, altLaunches[0]?.pid);
    writeTestDroidLogin(altHome, 'alt-cli-token', 'another-org');
    const second = await listedBy();
    assert.notEqual(second, first);
    // A token that ran out is renewed, not refused.
    writeTestDroidLogin(altHome, expiredToken, 'another-org');
    writeTestDroidLogin(join(altHome, 'renewal'), 'renewed-token', 'another-org');
    const third = await listedBy();
    assert.equal((await runtime.readLogin('alt')).accessToken, 'renewed-token');
    await t.waitFor(
      () => {
        for (const pid of [first, second, third]) assert.throws(() => process.kill(pid, 0));
      },
      { timeout: 10_000 },
    );
    assert.ok(runtime.isProcessAlive(alt), 'The chat daemon must stay open');
    assert.equal(process.env.HOME, mainHome);
    assert.equal(process.env.FACTORY_API_KEY, 'test-inherited-key');
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    await runtime.shutdown();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty connect clears the initial key before later main sessions spawn', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake daemon is a shebang script');
  const dir = mkdtempSync(join(tmpdir(), 'droid-runtime-clear-key-'));
  const fakeHome = join(dir, 'home');
  writeTestDroidLogin(fakeHome);
  const logPath = join(dir, 'launches.jsonl');
  const daemon = join(dir, 'droid');
  writeFileSync(
    daemon,
    `#!${process.execPath}

const fs = require('node:fs');
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const request = JSON.parse(raw);
  if (request.method === 'daemon.authenticate') {
    process.send(JSON.stringify({
      jsonrpc: request.jsonrpc, factoryApiVersion: request.factoryApiVersion,
      type: 'response', id: request.id,
      result: { userId: 'test-user', orgId: 'test-org' },
    }));
    return;
  }
  if (request.method === 'daemon.initialize_session') fs.appendFileSync(${JSON.stringify(logPath)},
    JSON.stringify({ pid: process.pid, hasMainKey: process.env.FACTORY_API_KEY === 'test-main-key' }) + '\\n');
  process.send(JSON.stringify({ jsonrpc: request.jsonrpc,
    factoryApiVersion: request.factoryApiVersion, type: 'response', id: request.id,
    result: request.method === 'daemon.initialize_session' ? {
      sessionId: request.params.sessionId ?? 'clear-' + process.pid,
      session: { messages: [] }, settings: { modelId: 'test-model', reasoningEffort: 'medium' },
    } : request.method === 'daemon.close_session' ? { accepted: true } : {} }));
});
`,
  );
  chmodSync(daemon, 0o755);
  const previousPath = process.env.DROID_PATH;
  const previousHome = process.env.HOME;
  process.env.DROID_PATH = daemon;
  process.env.HOME = fakeHome;
  const runtime = new DroidRuntime('test-main-key');
  const sessions: Awaited<ReturnType<DroidRuntime['createSession']>>[] = [];
  try {
    sessions.push(await runtime.createSession({ cwd: dir, interactionMode: 'auto' }));
    runtime.connect('');
    sessions.push(await runtime.createSession({ cwd: dir, interactionMode: 'auto' }));
    const launches = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { pid: number; hasMainKey: boolean });
    assert.deepEqual(
      launches.map(({ hasMainKey }) => ({ hasMainKey })),
      [{ hasMainKey: true }, { hasMainKey: false }],
    );
    assert.notEqual(launches[0]?.pid, launches[1]?.pid);
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    await runtime.shutdown();
    if (previousPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousPath;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Droid steer preserves delivery, tail completion, and interrupt ordering', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake daemon is a shebang script');
  const dir = mkdtempSync(join(tmpdir(), 'droid-runtime-steer-'));
  const previousPath = process.env.DROID_PATH;
  const daemon = join(dir, 'droid');
  writeFileSync(daemon, `#!${process.execPath}\n${STEER_DAEMON}`);
  chmodSync(daemon, 0o755);
  process.env.DROID_PATH = daemon;
  const runtime = new DroidRuntime('test-steer-key');
  const droid = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
  const provider = new DroidProviderSession('app-session', droid, runtime);
  const events: DroidStreamEvent[] = [];
  const start = () => runtime.streamTurn(droid, 'main', { includePartialMessages: true });
  const readUntil = async (
    stream: AsyncGenerator<DroidStreamEvent>,
    matches: (event: DroidStreamEvent) => boolean,
  ) => {
    while (true) {
      const next = await stream.next();
      assert.equal(next.done, false);
      if (next.done) return;
      events.push(next.value);
      assert.notEqual(next.value.type, 'result');
      if (matches(next.value)) return;
    }
  };
  const readText = (stream: AsyncGenerator<DroidStreamEvent>, text: string) =>
    readUntil(stream, (event) => event.type === 'assistant_text_delta' && event.text === text);
  const readIdle = (stream: AsyncGenerator<DroidStreamEvent>) =>
    readUntil(stream, (event) => event.type === 'working_state_changed' && event.state === 'idle');
  const finish = async (stream: AsyncGenerator<DroidStreamEvent>) => {
    await droid.updateSettings({ reasoningEffort: ReasoningEffort.Low });
    for await (const event of stream) events.push(event);
  };
  try {
    await t.test(
      'buffers an early late loop and preserves main tool names and cumulative usage',
      async () => {
        const stream = start();
        await readText(stream, 'main');
        const delivered = runtime.steer(droid, 'late', 'late');
        await readText(stream, 'tail');
        assert.equal(await delivered, true);
        assert.equal(events.filter((event) => event.type === 'user').length, 1);
        assert.ok(
          events.some((event) => event.type === 'tool_result' && event.toolName === 'Task'),
        );
        await finish(stream);
        assert.equal(events.filter((event) => event.type === 'result').length, 1);
        assert.equal(events.at(-1)?.type, 'result');
        const result = events.at(-1);
        assert.ok(result?.type === 'result');
        assert.equal(result.text, 'tail');
        assert.equal(result.turnCount, 1);
        assert.equal(result.tokenUsage?.inputTokens, 20);
        assert.equal(result.tokenUsage?.outputTokens, 10);
        assert.equal(await runtime.steer(droid, 'after settlement', 'after settlement'), false);
      },
    );

    await t.test(
      'a steer shown before its loop starts keeps the turn open for its reply',
      async () => {
        const stream = start();
        await readText(stream, 'main');
        const delivered = runtime.steer(droid, 'idle-gap', 'idle-gap');
        await readText(stream, 'tail');
        assert.equal(await delivered, true);
        await finish(stream);
        assert.equal(events.at(-1)?.type, 'result');
      },
    );

    await t.test('RPC rejection cannot override confirmed delivery', async () => {
      const stream = start();
      await readText(stream, 'main');
      const delivered = runtime.steer(droid, 'delivered-rejected', 'delivered-rejected');
      await readText(stream, 'tail');
      assert.equal(await delivered, true);
      await finish(stream);
    });

    await t.test(
      'a steer Droid delivers while an interrupt is in flight stays delivered',
      async () => {
        const stream = start();
        await readText(stream, 'main');
        const pending = runtime.steer(droid, 'held-rpc', 'held-rpc');
        await readIdle(stream);
        let acknowledge = () => {};
        const acknowledgement = new Promise<void>((resolve) => {
          acknowledge = resolve;
        });
        const interrupt = t.mock.method(droid, 'interrupt', () => acknowledgement);
        const tail = (async () => {
          for await (const event of stream) events.push(event);
        })();
        try {
          const stopping = provider.interrupt();
          await droid.updateSettings({ modelId: 'deliver-held' });
          acknowledge();
          await stopping;
          assert.equal(await pending, true);
          await droid.updateSettings({ reasoningEffort: ReasoningEffort.Low });
          await tail;
          assert.equal(events.at(-1)?.type, 'result');
          await droid.updateSettings({ modelId: 'release-rpc' });
        } finally {
          acknowledge();
          interrupt.mock.restore();
        }
      },
    );

    await t.test(
      'slash candidates use ordinary delivery; rejection, discard, Stop and close release waiters',
      async () => {
        // Withdrawing a held steer deletes it on the daemon and settles steer() as 'withdrawn'.
        {
          const waiting = runtime.streamTurn(droid, 'hold', { includePartialMessages: true });
          let first = await waiting.next();
          while (first.value?.type !== 'assistant_text_delta') {
            assert.equal(first.done, false);
            first = await waiting.next();
          }
          const pending = provider.steer('held', undefined, 'withdraw-me');
          await readIdle(waiting);
          assert.equal(await provider.withdrawSteer('unknown-steer'), false);
          assert.equal(await provider.withdrawSteer('withdraw-me'), true);
          assert.equal(await pending, 'withdrawn');
          for await (const event of waiting) {
            assert.ok(
              event.type === 'tool_call_delta' ||
                event.type === 'token_usage_update' ||
                event.type === 'working_state_changed' ||
                event.type === 'result',
            );
          }
        }
        for (const ending of ['reject', 'discard', 'stop', 'close'] as const) {
          const waiting = start();
          let first = await waiting.next();
          while (first.value?.type !== 'assistant_text_delta') {
            assert.equal(first.done, false);
            first = await waiting.next();
          }
          for (const text of ['  /command'])
            assert.equal(await runtime.steer(droid, text, text), false);
          const pending = runtime.steer(
            droid,
            ending === 'stop' || ending === 'close' ? 'held' : ending,
            ending,
          );
          if (ending === 'reject' || ending === 'discard') assert.equal(await pending, false);
          else {
            // The main idle arrives before this read. The tail has no more notices.
            await readIdle(waiting);
            if (ending === 'stop') await provider.interrupt();
            else await provider.close();
            assert.equal(await pending, false);
          }
          let settled = false;
          for await (const event of waiting) {
            if (event.type === 'result') settled = true;
            assert.ok(
              event.type === 'tool_call_delta' ||
                event.type === 'token_usage_update' ||
                event.type === 'working_state_changed' ||
                event.type === 'result',
            );
          }
          assert.equal(settled, ending !== 'close');
        }
      },
    );
  } finally {
    await provider.close();
    await runtime.shutdown();
    if (previousPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('names the owning organization when Droid refuses a session file it has on disk', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake daemon is a shebang script');
  const dir = mkdtempSync(join(tmpdir(), 'droid-runtime-org-'));
  const previous = {
    droidPath: process.env.DROID_PATH,
    historyDir: process.env.DROIDEX_HISTORY_DIR,
  };
  const daemon = join(dir, 'droid');
  writeFileSync(daemon, `#!${process.execPath}\n${SESSION_NOT_FOUND_DAEMON}`);
  chmodSync(daemon, 0o755);
  process.env.DROID_PATH = daemon;
  process.env.DROIDEX_HISTORY_DIR = join(dir, 'history');
  const sessionPath = join(dir, 'other-org.jsonl');
  writeFileSync(
    sessionPath,
    `${JSON.stringify({ type: 'session_start', id: 'other-org', organizationId: 'org-before' })}\n`,
  );
  const index = new HistoryIndex();
  const runtime = new DroidRuntime('test-org-key');
  try {
    index.applySessionFileReconciliation({
      previousRevision: 0,
      revision: 1,
      changed: 1,
      upserts: [
        {
          providerSessionId: 'other-org',
          path: sessionPath,
          birthtimeMs: 1,
          mtimeMs: 1,
          sizeBytes: 1,
          settingsMtimeMs: null,
          summary: null,
        },
      ],
      removedProviderSessionIds: [],
    });

    await assert.rejects(runtime.loadSession('other-org'), /organization org-before/);
    await assert.rejects(runtime.loadSession('not-on-disk'), /Session not found/i);
  } finally {
    await runtime.shutdown();
    index.close();
    for (const [key, value] of [
      ['DROID_PATH', previous.droidPath],
      ['DROIDEX_HISTORY_DIR', previous.historyDir],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('passes compaction settings, including the current-model sentinel, when initializing a session', () => {
  const params = createInitializeSessionParams({
    cwd: '/tmp/project',
    interactionMode: 'auto',
    modelId: 'main-model',
    compactionModel: 'summary-model',
    compactionTokenLimit: 400_000,
  });

  assert.equal(params.compactionModel, 'summary-model');
  assert.equal(params.compactionTokenLimit, 400_000);

  const sentinel = createInitializeSessionParams({
    cwd: '/tmp/project',
    interactionMode: 'auto',
    modelId: 'main-model',
    compactionModel: 'current-model',
  });
  assert.equal(sentinel.compactionModel, 'current-model');
});

test('session systemPrompt and systemPromptAppend are appended to the Droid preset, never replacing it', () => {
  const params = createInitializeSessionParams({
    cwd: '/tmp/project',
    interactionMode: 'auto',
    systemPrompt: 'Lead the project.',
  });
  assert.deepEqual(params.systemPrompt, {
    type: 'preset',
    preset: 'droid',
    append: 'Lead the project.',
  });
  const combined = createInitializeSessionParams({
    cwd: '/tmp/project',
    interactionMode: 'auto',
    systemPrompt: 'Lead the project.',
    systemPromptAppend: 'Internal Design context.',
  });
  assert.deepEqual(combined.systemPrompt, {
    type: 'preset',
    preset: 'droid',
    append: 'Lead the project.\n\nInternal Design context.',
  });
  assert.equal(
    'systemPrompt' in
      createInitializeSessionParams({ cwd: '/tmp/project', interactionMode: 'auto' }),
    false,
  );
});

test('edits-only uses native Off so commands still reach the permission callback', () => {
  for (const [autonomyLevel, expected] of [
    ['off', 'off'],
    ['low', 'off'],
    ['medium', 'medium'],
    ['high', 'high'],
  ] as const) {
    const params = createInitializeSessionParams({
      cwd: '/tmp/project',
      interactionMode: 'auto',
      autonomyLevel,
    });
    assert.equal(params.autonomyLevel, expected);
  }
});

test('readContextBreakdown is best effort and uses no private RPC fallback', async () => {
  const session = new FakeFactorySession('backend', {}, []);
  const runtime = new DroidRuntime();
  assert.equal(await runtime.readContextBreakdown(session), undefined);
});
