import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { WebSocket } from 'ws';

import { assertValidInteractionResponse } from './interactionResponses.js';
import { startBridgeServer } from './bridgeServer.js';
import { emptyRuntimeSnapshot } from './runtimeSnapshot.js';
import {
  BRIDGE_PROTOCOL_VERSION,
  type BridgeRuntimeSnapshot,
  type BridgeSnapshotMessage,
  type ClientCommand,
  type ServerEvent,
  type ServerEventBatch,
} from '@droidex/protocol';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';

interface Harness {
  port: number;
  token: string;
  broadcast(event: ServerEvent): void;
  close(): Promise<void>;
}

/** A bridge server on a free port, closed when the test ends. */
async function bridgeServer(
  t: TestContext,
  onCommand: (command: ClientCommand) => Promise<void> = async () => undefined,
  getSnapshot?: Parameters<typeof startBridgeServer>[0]['getSnapshot'],
  getProfileUsage?: () => Promise<unknown> | unknown,
  childHistory?: Pick<
    Parameters<typeof startBridgeServer>[0],
    'onChildHistoryWatch' | 'onChildHistoryDisconnect'
  >,
): Promise<Harness> {
  const token = 'test-token';
  const server = startBridgeServer({
    requestedPort: 0,
    token,
    onCommand,
    ...(getSnapshot ? { getSnapshot } : {}),
    ...(getProfileUsage ? { getProfileUsage } : {}),
    ...childHistory,
  });
  await server.ready;
  t.after(() => server.close());
  return {
    port: server.port,
    token,
    broadcast: server.broadcast,
    close: () => server.close(),
  };
}

test('profile usage is available only through the authenticated local route', async (t) => {
  const profile = usageSnapshot();
  const harness = await bridgeServer(t, undefined, undefined, () => ({
    ...profile,
    sourcePath: '/private/log.jsonl',
  }));
  const url = `http://127.0.0.1:${String(harness.port)}/profile/usage`;

  assert.equal((await fetch(url)).status, 401);
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${harness.token}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), profile);
});

function usageSnapshot() {
  return {
    sync: {
      status: 'ready',
      sources: { jsonl: 'ready', openCode: 'ready', droid: 'ready' },
    },
    lifetimeTokens: 42,
    peakDayTokens: 42,
    sessions: 1,
    currentStreak: 1,
    longestStreak: 1,
    trackingSince: 1,
    mostUsedHarness: 'codex',
    days: [
      {
        date: '2026-10-14',
        tokens: 42,
        events: 1,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    harnesses: [
      {
        id: 'codex',
        name: 'Codex',
        sessions: 1,
        turns: 1,
        events: 1,
        tokens: 42,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    models: [
      {
        id: 'gpt-6',
        name: 'gpt-6',
        sessions: 1,
        turns: 1,
        events: 1,
        tokens: 42,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    totals: {
      events: 1,
      inputTokens: 40,
      outputTokens: 2,
      cacheWriteTokens: null,
      cacheReadTokens: null,
      reasoningTokens: null,
      providerCostMicrousd: null,
      estimatedCostMicrousd: null,
      tokensComplete: true,
    },
    coverage: { inputTokens: { known: 1, events: 1 } },
    timeZone: 'UTC',
  };
}

/** The bridge socket URL with a valid token and the current protocol, plus `query`. */
function bridgeUrl(harness: Harness, query = ''): string {
  return `ws://127.0.0.1:${String(harness.port)}?token=${harness.token}&bridgeProtocol=${String(BRIDGE_PROTOCOL_VERSION)}${query}`;
}

/** An open bridge socket recording every message it receives, closed when the test ends. */
async function connect(t: TestContext, harness: Harness, query = '') {
  const received: string[] = [];
  const socket = new WebSocket(bridgeUrl(harness, query));
  socket.on('message', (raw) => received.push(String(raw)));
  t.after(() => closeSocket(socket));
  await socketOpen(socket);
  return { socket, received };
}

function resumeQuery(batch: ServerEventBatch): string {
  return `&resumeGeneration=${encodeURIComponent(batch.generation)}&resumeSeq=${String(batch.lastSeq)}`;
}

test('only Electron main can submit a validated Canvas image import', async (t) => {
  const imports: string[] = [];
  const owned = (digest: string) =>
    ({ assetId: digest, mediaType: 'image/png', byteLength: 1, width: 1, height: 1 }) as const;
  const server = startBridgeServer({
    requestedPort: 0,
    token: 'renderer-token',
    canvasImages: {
      secret: 'main-only-secret',
      importImage: async (request) => {
        imports.push(request.filePath);
        return owned(request.digest);
      },
      importKitImage: async (request) => {
        imports.push(`kit:${request.filePath}`);
        return owned(request.digest);
      },
    },
    onCommand: async () => undefined,
  });
  await server.ready;
  t.after(() => server.close());
  const url = `http://127.0.0.1:${String(server.port)}/canvas/import-image`;
  const chosen = { filePath: '/chosen/image.png', digest: 'a'.repeat(64), width: 1, height: 1 };
  const request = { canvasId: 'canvas-one', ...chosen };
  const send = (body: object, secret: string, to = url) =>
    fetch(to, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-canvas-secret': secret },
      body: JSON.stringify(body),
    });

  assert.equal((await send(request, 'renderer-token')).status, 401);
  const invalid = await send({ ...request, width: 9000 }, 'main-only-secret');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), {
    code: 'invalid_input',
    message: 'The image could not be imported. Choose it again.',
  });
  assert.deepEqual(imports, []);
  assert.equal((await send(request, 'main-only-secret')).status, 200);
  assert.deepEqual(imports, ['/chosen/image.png']);

  // The kit store has no canvas to name.
  const kitUrl = url.replace('/import-image', '/import-kit-image');
  assert.equal((await send(chosen, 'renderer-token', kitUrl)).status, 401);
  assert.equal((await send(request, 'main-only-secret', kitUrl)).status, 400);
  assert.equal((await send(chosen, 'main-only-secret', kitUrl)).status, 200);
  assert.deepEqual(imports, ['/chosen/image.png', 'kit:/chosen/image.png']);
});

test('voice ownership moves only on a successful start, and only the owner can stop', async (t) => {
  const commands: string[] = [];
  const harness = await bridgeServer(t, async (command) => {
    if (command.type === 'voice.start') {
      commands.push(`start:${command.attempt}`);
      if (command.attempt === 'failed') throw new Error('failed start');
    }
    if (command.type === 'voice.stop') commands.push('stop');
  });
  const { socket: first } = await connect(t, harness, '&pageId=page-one');
  const { socket: second } = await connect(t, harness, '&pageId=page-two');
  const send = async (socket: WebSocket, command: object, expected: string) => {
    socket.send(JSON.stringify(command));
    await waitFor(() => commands.includes(expected));
  };
  await send(
    first,
    { type: 'voice.start', appSessionId: 'chat-one', attempt: 'first' },
    'start:first',
  );
  // A start that fails leaves the first page the owner, so its stop is refused.
  await send(
    second,
    { type: 'voice.start', appSessionId: 'chat-one', attempt: 'failed' },
    'start:failed',
  );
  second.send(JSON.stringify({ type: 'voice.stop', appSessionId: 'chat-one' }));
  await send(
    second,
    { type: 'voice.start', appSessionId: 'chat-one', attempt: 'second' },
    'start:second',
  );
  // The second page owns the call now: the first page's late stop is refused.
  first.send(JSON.stringify({ type: 'voice.stop', appSessionId: 'chat-one' }));
  await send(second, { type: 'voice.stop', appSessionId: 'chat-one' }, 'stop');
  assert.deepEqual(commands, ['start:first', 'start:failed', 'start:second', 'stop']);
});

test('a browser design prompt may carry provider mentions across the bridge', async (t) => {
  const commands: ClientCommand[] = [];
  const harness = await bridgeServer(t, async (command) => {
    commands.push(command);
  });
  const { socket } = await connect(t, harness);
  const command: ClientCommand = {
    type: 'browser.design.sendPrompt',
    appSessionId: 'app-one',
    instruction: 'restyle the panel',
    references: [],
    mentions: [{ kind: 'skill', name: 'review', path: '/skills/review' }],
  };

  socket.send(JSON.stringify(command));
  await waitFor(() => commands.length === 1);
  assert.deepEqual(commands, [command]);
});

test('orphan voice cleanup publishes a closed state', async (t) => {
  const stops: string[] = [];
  let started = false;
  const harness = await bridgeServer(t, async (command) => {
    if (command.type === 'voice.start') started = true;
    if (command.type === 'voice.stop') stops.push(command.appSessionId);
  });
  const owner = new WebSocket(bridgeUrl(harness, '&pageId=page-one'));
  await socketOpen(owner);
  const { socket: observer } = await connect(t, harness, '&pageId=page-two');
  owner.send(JSON.stringify({ type: 'voice.start', appSessionId: 'chat-one', attempt: 'first' }));
  await waitFor(() => started);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await closeSocket(owner);
  let event: ServerEvent | undefined;
  observer.on('message', (raw) => {
    const batch = JSON.parse(String(raw)) as ServerEventBatch;
    event ??= batch.events.find((entry) => entry.event.type === 'voice.state')?.event;
  });
  // The server sees the close, stops the call and broadcasts over real I/O, so
  // fake time moves in small steps, past the reclaim window, until it arrives.
  for (let step = 0; step < 400 && !event; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(100);
  }
  assert.deepEqual(event, { type: 'voice.state', appSessionId: 'chat-one', status: 'closed' });
  assert.deepEqual(stops, ['chat-one']);
});

test('broadcast after close is dropped instead of throwing', async (t) => {
  const harness = await bridgeServer(t);
  await harness.close();
  assert.doesNotThrow(() => harness.broadcast({ type: 'connection', status: 'connected' }));
});

test('child history watches validate their target and release the owning connection', async (t) => {
  const watches: { owner: object; command: ClientCommand }[] = [];
  const disconnected: object[] = [];
  const commands: ClientCommand[] = [];
  const harness = await bridgeServer(
    t,
    async (command) => void commands.push(command),
    undefined,
    undefined,
    {
      onChildHistoryWatch: (owner, command) => watches.push({ owner, command }),
      onChildHistoryDisconnect: (owner) => disconnected.push(owner),
    },
  );
  const first = await connect(t, harness);
  const second = await connect(t, harness);
  const watch = {
    type: 'child.watchHistory',
    requestId: 'watch-a',
    target: { parentAppSessionId: 'parent-a', childSessionId: 'child-a', limit: 240 },
  };
  first.socket.send(JSON.stringify(watch));
  await waitFor(() => watches.length === 1 || commands.length > 0);
  assert.equal(watches.length, 1);
  assert.equal(commands.length, 0);
  assert.deepEqual(watches[0].command, watch);
  second.socket.send(JSON.stringify({ ...watch, requestId: 'watch-b' }));
  await waitFor(() => watches.length === 2);
  assert.notEqual(watches[0].owner, watches[1].owner);

  first.socket.send(JSON.stringify({ ...watch, target: { ...watch.target, limit: -1 } }));
  await waitFor(() => first.received.length > 0);
  assert.equal(JSON.parse(first.received.at(-1)!).type, 'error');
  assert.equal(watches.length, 2);
  first.socket.send(
    JSON.stringify({ type: 'child.watchHistory', requestId: 'watch-a', target: null }),
  );
  await waitFor(() => watches.length === 3);
  assert.equal(watches[2].owner, watches[0].owner);
  await closeSocket(first.socket);
  await waitFor(() => disconnected.length > 0);
  assert.deepEqual(disconnected, [watches[0].owner]);
  assert.equal(second.socket.readyState, WebSocket.OPEN);
});

test("a command's failure reaches its window with the command's requestId", async (t) => {
  const harness = await bridgeServer(t, () => Promise.reject(new Error('The chat is busy.')));
  const { socket, received } = await connect(t, harness);
  socket.send(
    JSON.stringify({ type: 'needsYou.settle', requestId: 'settle-1', itemId: 7, decision: 'deny' }),
  );
  await waitFor(() => received.length > 0);
  assert.deepEqual(JSON.parse(received[0]), {
    type: 'error',
    message: 'The chat is busy.',
    requestId: 'settle-1',
  });
});

test('the socket handshake rejects a wrong token and stale bridge protocols', async (t) => {
  const harness = await bridgeServer(t);
  const wrongToken = new WebSocket(`ws://127.0.0.1:${String(harness.port)}?token=wrong`);
  assert.equal(await socketCloseCode(wrongToken), 1008);
  for (const protocol of ['', '&bridgeProtocol=13']) {
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(harness.port)}?token=${harness.token}${protocol}`,
    );
    assert.equal(await socketCloseCode(socket), 1002);
  }
});

test('batch-capable client receives one ordered event envelope', async (t) => {
  const harness = await bridgeServer(t);
  const { received } = await connect(t, harness);

  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });
  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });
  await waitFor(() => received.length === 1);

  const batch = JSON.parse(received[0] ?? '') as ServerEventBatch;
  assert.equal(batch.type, 'events.batch');
  assert.equal(batch.firstSeq, 1);
  assert.equal(batch.lastSeq, 2);
  assert.deepEqual(
    batch.events.map((entry) => entry.event.type),
    ['mission.progress', 'mission.progress'],
  );
});

test('same-process reconnect replays batches after the acknowledged sequence', async (t) => {
  const harness = await bridgeServer(t);
  const first = await connect(t, harness);
  harness.broadcast({ type: 'connection', status: 'connected' });
  await waitFor(() => first.received.length === 1);
  const acknowledged = JSON.parse(first.received[0] ?? '') as ServerEventBatch;
  await closeSocket(first.socket);

  harness.broadcast({
    type: 'runtime.updated',
    status: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
  });

  const { received: replayed } = await connect(t, harness, resumeQuery(acknowledged));
  await waitFor(() => replayed.length === 1);
  const batch = JSON.parse(replayed[0] ?? '') as ServerEventBatch;
  assert.equal(batch.firstSeq, acknowledged.lastSeq + 1);
  assert.equal(batch.events[0]?.event.type, 'runtime.updated');
});

test('resume reset flushes pending sequences before admitting the client', async (t) => {
  const harness = await bridgeServer(t);
  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });

  const { received } = await connect(t, harness, '&resumeSeq=999');
  await waitFor(() => received.length === 1);
  const reset = JSON.parse(received[0] ?? '') as {
    type: string;
    generation: string;
    lastSeq: number;
    reason: string;
  };
  assert.equal(reset.type, 'bridge.reset');
  assert.equal(typeof reset.generation, 'string');
  assert.equal(reset.lastSeq, 1);
  assert.equal(reset.reason, 'invalid_resume');

  harness.broadcast({ type: 'connection', status: 'connected' });
  await waitFor(() => received.length === 2);
  const boundary = JSON.parse(received[1] ?? '') as ServerEventBatch;
  assert.equal(boundary.type, 'events.batch');
  assert.equal(boundary.firstSeq, 2);
  assert.equal(boundary.lastSeq, 2);
});

test('an oversized batch resets a reconnect cursor instead of replaying the payload', async (t) => {
  const harness = await bridgeServer(t);
  const first = await connect(t, harness);
  const firstClosed = socketCloseCode(first.socket);
  harness.broadcast({ type: 'connection', status: 'connected' });
  await waitFor(() => first.received.length === 1);
  const acknowledged = JSON.parse(first.received[0] ?? '') as ServerEventBatch;
  harness.broadcast({ type: 'error', message: 'x'.repeat(8 * 1024 * 1024) });
  assert.equal(await firstClosed, 1006);

  const { received: resumed } = await connect(t, harness, resumeQuery(acknowledged));
  await waitFor(() => resumed.length === 1);
  const snapshot = JSON.parse(resumed[0] ?? '') as {
    type: string;
    lastSeq: number;
    reason: string;
  };
  assert.equal(snapshot.type, 'bridge.snapshot');
  assert.equal(snapshot.lastSeq, 2);
  assert.equal(snapshot.reason, 'replay_unavailable');

  harness.broadcast({ type: 'connection', status: 'connected' });
  await waitFor(() => resumed.length === 2);
  const next = JSON.parse(resumed[1] ?? '') as ServerEventBatch;
  assert.equal(next.firstSeq, 3);
  assert.equal(next.lastSeq, 3);
});

test('a generation change sends a snapshot, delivered before later broadcasts and commands', async (t) => {
  let releaseSnapshot: ((snapshot: BridgeRuntimeSnapshot) => void) | undefined;
  const commands: string[] = [];
  const harness = await bridgeServer(
    t,
    async (command) => {
      commands.push(command.type);
    },
    () =>
      new Promise<BridgeRuntimeSnapshot>((resolve) => {
        releaseSnapshot = resolve;
      }),
  );
  const received: string[] = [];
  const socket = new WebSocket(bridgeUrl(harness, '&resumeGeneration=old-generation&resumeSeq=1'));
  socket.on('message', (raw) => received.push(String(raw)));
  t.after(() => closeSocket(socket));
  await waitFor(() => releaseSnapshot !== undefined);
  // A command the renderer sends while the snapshot is still being read.
  socket.send(JSON.stringify({ type: 'voice.stop', appSessionId: 'chat-one' }));
  // The server answers a ping only after reading the frames before it.
  await new Promise((resolve) => {
    socket.once('pong', resolve);
    socket.ping();
  });
  harness.broadcast({ type: 'connection', status: 'connected' });
  releaseSnapshot?.(emptyRuntimeSnapshot());
  await waitFor(() => received.length >= 2);
  const first = JSON.parse(received[0] ?? '') as { type: string; reason: string };
  assert.equal(first.type, 'bridge.snapshot');
  assert.equal(first.reason, 'generation_changed');
  const batch = JSON.parse(received[1] ?? '') as ServerEventBatch;
  assert.equal(batch.type, 'events.batch');
  assert.equal(batch.firstSeq, 1);
  await waitFor(() => commands.length > 0);
  assert.deepEqual(commands, ['voice.stop']);
});

test('a page that just loaded is told what still waits on the user, ahead of later events', async (t) => {
  const waiting: BridgeRuntimeSnapshot = {
    ...emptyRuntimeSnapshot(),
    questions: [{ appSessionId: 'chat-one', requestId: 'question-1', questions: [] }],
  };
  const reasons: string[] = [];
  const harness = await bridgeServer(t, undefined, (reason) => {
    reasons.push(reason);
    return waiting;
  });
  // Asked before this page existed, so it is outside what the page is sent.
  harness.broadcast({ type: 'connection', status: 'connected' });

  const { received } = await connect(t, harness, '&pageId=page-one');
  await waitFor(() => received.length === 1);
  harness.broadcast({ type: 'connection', status: 'connected' });
  await waitFor(() => received.length === 2);

  assert.deepEqual(reasons, ['no_cursor']);
  const first = JSON.parse(received[0] ?? '') as BridgeSnapshotMessage;
  assert.equal(first.type, 'bridge.snapshot');
  assert.deepEqual(first.snapshot.questions, waiting.questions);
  const next = JSON.parse(received[1] ?? '') as ServerEventBatch;
  assert.equal(next.firstSeq, first.lastSeq + 1);
});

test('health and perf metrics require the bridge token, and event-loop sampling arms only on demand', async (t) => {
  hotPathMetrics.disable();
  t.after(() => hotPathMetrics.disable());
  const harness = await bridgeServer(t);
  const base = `http://127.0.0.1:${String(harness.port)}`;
  const health = async () => {
    const response = await fetch(`${base}/health?token=${harness.token}`);
    assert.equal(response.status, 200);
    return (await response.json()) as {
      ok: boolean;
      generation: string;
      lastSeq: number;
      eventLoopDelayMs: number;
    };
  };
  assert.equal((await fetch(`${base}/health`)).status, 401);
  assert.equal((await fetch(`${base}/health?token=test-tokem`)).status, 401);
  assert.equal((await fetch(`${base}/perf/metrics`)).status, 401);
  const before = await health();
  assert.equal(before.ok, true);
  assert.equal(typeof before.generation, 'string');
  assert.equal(typeof before.lastSeq, 'number');
  assert.equal(before.eventLoopDelayMs, 0);

  const idle = await fetch(`${base}/perf/metrics?token=${harness.token}`);
  assert.equal(idle.status, 200);
  const idleBody = (await idle.json()) as {
    pid: number;
    counters: Record<string, number>;
    eventLoop: { meanMs: number } | null;
  };
  assert.equal(typeof idleBody.pid, 'number');
  assert.ok(idleBody.counters);
  assert.equal(idleBody.eventLoop, null);

  const armed = await fetch(`${base}/perf/metrics?token=${harness.token}&eventLoop=1`);
  const armedBody = (await armed.json()) as { eventLoop: { meanMs: number } | null };
  assert.ok(armedBody.eventLoop !== null);
  assert.ok(Number.isFinite(armedBody.eventLoop.meanMs));

  // Arming sampling does not change /health liveness.
  const after = await health();
  assert.equal(after.ok, true);
  assert.equal(typeof after.eventLoopDelayMs, 'number');
});

test('interaction responses require correlation and structured answers at the command boundary', () => {
  const approval = {
    type: 'approval.respond',
    appSessionId: 'app',
    requestId: 'approval',
    outcome: 'refuse',
  };
  assert.doesNotThrow(() => assertValidInteractionResponse(approval));
  assert.throws(() => assertValidInteractionResponse({ ...approval, requestId: '' }), /requestId/);
  assert.throws(
    () => assertValidInteractionResponse({ ...approval, outcome: 'unknown' }),
    /Unsupported permission outcome/,
  );
  const question = {
    type: 'question.respond',
    appSessionId: 'app',
    requestId: 'question',
    cancelled: false,
    answers: [{ index: 0, question: 'Choose', selected: ['A', 'B'], custom: 'C' }],
  };
  assert.doesNotThrow(() => assertValidInteractionResponse(question));
  for (const answer of [
    { index: 0, question: 'Choose', answer: 'A' },
    { ...question.answers[0], selected: [42] },
  ]) {
    assert.throws(
      () => assertValidInteractionResponse({ ...question, answers: [answer] }),
      /structured answers/,
    );
  }
});

test('fast mode rejects non-booleans before command dispatch', async (t) => {
  let commands = 0;
  const harness = await bridgeServer(t, async () => {
    commands += 1;
  });
  const { socket } = await connect(t, harness);
  for (const type of ['session.create', 'session.updateSettings']) {
    for (const fastMode of [null, 'true', 1, {}]) {
      const received = new Promise<string>((resolve) =>
        socket.once('message', (raw) => resolve(String(raw))),
      );
      socket.send(JSON.stringify({ type, fastMode }));
      assert.match(await received, /fastMode must be a boolean/);
    }
  }
  assert.equal(commands, 0);
  socket.send(
    JSON.stringify({ type: 'session.updateSettings', appSessionId: 'app', fastMode: false }),
  );
  await waitFor(() => commands === 1);
});

test('a command sent while a slow resume is admitting still reaches the sidecar', async (t) => {
  const commands: ClientCommand[] = [];
  const release = deferred();
  const harness = await bridgeServer(
    t,
    async (command) => {
      commands.push(command);
    },
    async () => {
      // A runtime snapshot that takes its time is all it takes: the renderer
      // flushes its queue the moment its socket opens, long before this resolves.
      await release.promise;
      return emptyRuntimeSnapshot();
    },
  );
  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });

  // A cursor from another generation, so admission goes through the snapshot.
  const socket = new WebSocket(bridgeUrl(harness, '&resumeGeneration=gone&resumeSeq=0'));
  t.after(() => closeSocket(socket));
  await socketOpen(socket);
  socket.send(JSON.stringify({ type: 'canvas.subscribe', requestId: 'req-1', canvasId: 'cv_01' }));
  // Nothing is admitted yet, so nothing has been dispatched either.
  await waitFor(() => true);
  assert.equal(commands.length, 0);

  release.resolve();
  await waitFor(() => commands.length === 1);
  assert.deepEqual(commands.at(0), {
    type: 'canvas.subscribe',
    requestId: 'req-1',
    canvasId: 'cv_01',
  });

  // Admission is over; the socket carries commands directly from here.
  socket.send(JSON.stringify({ type: 'runtime.status' }));
  await waitFor(() => commands.length === 2);
  assert.equal(commands.at(1)?.type, 'runtime.status');
});

test('a full renderer queue flushed into a slow admission arrives whole and in order', async (t) => {
  // The renderer's own cap (MAX_QUEUED_COMMANDS in src/lib/bridge.ts). The
  // server must admit a full flush of it, so this is the coupling between them.
  const RENDERER_QUEUE_CAP = 256;
  const arrived: string[] = [];
  const release = deferred();
  const harness = await bridgeServer(
    t,
    async (command) => {
      if (command.type === 'session.interrupt') arrived.push(command.appSessionId);
    },
    async () => {
      await release.promise;
      return emptyRuntimeSnapshot();
    },
  );
  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });

  // What a reconnect sends live once its queue is flushed: re-watching each
  // canvas a pane has open, which arrives in the same admission window.
  const LIVE_ON_RECONNECT = 8;
  const total = RENDERER_QUEUE_CAP + LIVE_ON_RECONNECT;

  const socket = new WebSocket(bridgeUrl(harness, '&resumeGeneration=gone&resumeSeq=0'));
  t.after(() => closeSocket(socket));
  await socketOpen(socket);
  for (let index = 0; index < total; index += 1)
    socket.send(
      JSON.stringify({ type: 'session.interrupt', appSessionId: `app-${String(index)}` }),
    );

  // Released only once every frame is on the wire and the server has had turns
  // to read it, so all of them are held rather than arriving after admission.
  await waitFor(() => socket.bufferedAmount === 0);
  await yieldTurns();
  release.resolve();
  await waitFor(() => arrived.length === total);
  assert.deepEqual(
    arrived,
    Array.from({ length: total }, (_, index) => `app-${String(index)}`),
  );
  assert.equal(socket.readyState, WebSocket.OPEN);
});

test('a client that floods a slow admission is closed as a policy violation', async (t) => {
  const release = deferred();
  const harness = await bridgeServer(t, undefined, async () => {
    await release.promise;
    return emptyRuntimeSnapshot();
  });
  harness.broadcast({ type: 'mission.progress', appSessionId: 'app', entries: [] });

  const socket = new WebSocket(bridgeUrl(harness, '&resumeGeneration=gone&resumeSeq=0'));
  t.after(() => closeSocket(socket));
  await socketOpen(socket);
  const closed = socketCloseCode(socket);
  // More than any renderer can hold plus the live commands a reconnect sends.
  for (let index = 0; index < 400; index += 1)
    socket.send(JSON.stringify({ type: 'runtime.status' }));
  await waitFor(() => socket.bufferedAmount === 0);
  await yieldTurns();

  // 1008 is a policy violation, not an invitation to retry the same flood.
  assert.equal(await closed, 1008);
  release.resolve();
});

/** Event-loop turns, so a socket the server owns can read what was just sent. */
async function yieldTurns(turns = 5): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1)
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test('commands from one socket dispatch in receive order across Canvas validation', async (t) => {
  const commands: ClientCommand[] = [];
  const harness = await bridgeServer(t, async (command) => {
    commands.push(command);
  });
  const { socket } = await connect(t, harness);

  socket.send(
    JSON.stringify({
      type: 'session.send',
      appSessionId: 'chat-one',
      text: 'continue',
      canvasContext: {
        designs: [{ designId: 'dsg_hey', revisionId: null }],
        elements: [],
        designSystem: { id: 'droidex', version: 1, mode: 'light' },
      },
    }),
  );
  socket.send(JSON.stringify({ type: 'session.interrupt', appSessionId: 'chat-one' }));

  await waitFor(() => commands.length === 2);
  assert.deepEqual(
    commands.map((command) => command.type),
    ['session.send', 'session.interrupt'],
  );
});

test('a malformed pinned Canvas context is refused with its stable code and nothing else', async (t) => {
  const commands: ClientCommand[] = [];
  const harness = await bridgeServer(t, async (command) => {
    commands.push(command);
  });
  const { socket, received } = await connect(t, harness);
  const send = (canvasContext: unknown) => {
    socket.send(
      JSON.stringify({ type: 'session.send', appSessionId: 'chat-one', text: 'hi', canvasContext }),
    );
  };

  send({ designs: [{ designId: '../etc', revisionId: null }], elements: [], designSystem: null });
  await waitFor(() => received.length > 0);
  const refusal = JSON.parse(received[0]) as { type: string; code?: string; message: string };
  assert.equal(refusal.type, 'error');
  assert.equal(refusal.code, 'canvas.invalid_input');
  // The first refinement message, never the payload (spec §8).
  assert.match(refusal.message, /^A Canvas identifier is 1 to \d+ characters/);
  assert.equal(refusal.message.includes('../etc'), false);
  assert.equal(commands.length, 0);

  // A well-formed context reaches the session layer beside the prompt text.
  const designSystem = { id: 'droidex', version: 1, mode: 'light' };
  send({ designs: [{ designId: 'dsg_hey', revisionId: null }], elements: [], designSystem });
  await waitFor(() => commands.length > 0);
  const [command] = commands;
  assert.ok(command.type === 'session.send');
  assert.deepEqual(command.canvasContext?.designs, [{ designId: 'dsg_hey', revisionId: null }]);
  assert.equal(command.text, 'hi');
});

test('session creation validates Canvas intent before admitting the command', async (t) => {
  const commands: ClientCommand[] = [];
  const harness = await bridgeServer(t, async (command) => {
    commands.push(command);
  });
  const { socket } = await connect(t, harness);
  for (const canvas of [
    null,
    { canvasId: null },
    { canvasId: '../outside', mutationId: 'm' },
    { canvasId: null, mutationId: 'x'.repeat(129) },
    { canvasId: null, mutationId: 'm', name: 'x'.repeat(121) },
    { canvasId: null, mutationId: 'm', name: 'bad\u0000name' },
  ]) {
    const received = new Promise<string>((resolve) =>
      socket.once('message', (raw) => resolve(String(raw))),
    );
    socket.send(JSON.stringify({ type: 'session.create', clientRef: 'design', canvas }));
    const refusal = JSON.parse(await received);
    assert.equal(refusal.type, 'error');
    assert.equal(refusal.code, 'canvas.invalid_input');
  }
  assert.equal(commands.length, 0);
  socket.send(
    JSON.stringify({
      type: 'session.create',
      canvas: { canvasId: null, mutationId: 'create-1', name: ' Pricing ' },
    }),
  );
  await waitFor(() => commands.length === 1);
  const [command] = commands;
  assert.ok(command.type === 'session.create');
  assert.deepEqual(command.canvas, { canvasId: null, mutationId: 'create-1', name: 'Pricing' });
});

function socketOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
}

function closeSocket(socket: WebSocket, timeoutMs = 2_000): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket close timed out')), timeoutMs);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.close();
  });
}

function socketCloseCode(socket: WebSocket, timeoutMs = 2_000): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket close timed out')), timeoutMs);
    socket.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error('waitFor timed out'));
    }, timeoutMs);
    const interval = setInterval(() => {
      if (predicate()) {
        finish();
        resolve();
      }
    }, 10);
  });
}
