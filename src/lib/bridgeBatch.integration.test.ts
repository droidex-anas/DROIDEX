import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

import { Bridge } from './bridge';
import { initialState, reducer } from '../hooks/useStore';
import { adaptEvent } from '../hooks/storeEvents';
import type { ServerEvent, ServerEventBatch } from '@droidex/protocol';

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((event?: { code: number }) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  closeArgs: [number | undefined, string | undefined] | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(value: string): void {
    this.sent.push(value);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  message(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }

  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999))
      throw new DOMException('Invalid WebSocket close code.', 'InvalidAccessError');
    this.closeArgs = [code, reason];
    this.readyState = 3;
    this.onclose?.();
  }

  closedByServer(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function batch(
  generation: string,
  firstSeq: number,
  lastSeq: number,
  events: ServerEvent[],
): ServerEventBatch {
  return {
    type: 'events.batch',
    generation,
    firstSeq,
    lastSeq,
    events: events.map((event, index) => ({ seq: firstSeq + index, event })),
  };
}

const RUNTIME = { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false } as const;
const CONNECTED: ServerEvent = { type: 'connection', status: 'connected' };

function snapshotMessage(generation: string, lastSeq: number, reason: string, snapshot = {}) {
  return {
    type: 'bridge.snapshot',
    generation,
    lastSeq,
    reason,
    snapshot: {
      runtime: RUNTIME,
      sessions: [],
      children: [],
      processes: {},
      persistence: { durable: true, hadUnflushedWork: false },
      interrupted: [],
      approvals: [],
      questions: [],
      ...snapshot,
    },
  };
}

// The page ID is random per page; the rest of the URL is the contract.
function withoutPageId(url: string): string {
  const parsed = new URL(url);
  assert.match(parsed.searchParams.get('pageId') ?? '', /^[0-9a-f-]{36}$/);
  parsed.searchParams.delete('pageId');
  return parsed.toString().replace('/?', '?');
}

let previousGlobals: { window: Window & typeof globalThis; WebSocket: typeof WebSocket };

beforeEach(() => {
  previousGlobals = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  FakeWebSocket.instances = [];
  Object.assign(globalThis, { window: { droidex: {} }, WebSocket: FakeWebSocket });
});

afterEach(() => {
  Object.assign(globalThis, previousGlobals);
});

/** Starts a bridge on a fake socket, records every published event, and opens the socket. */
async function startBridge() {
  const reconnects: Array<() => void> = [];
  const bridge = new Bridge(
    async () => ({ port: 43120, token: 'test-token' }),
    (callback) => reconnects.push(callback),
  );
  const seen: ServerEvent[] = [];
  bridge.subscribe((event) => seen.push(event));
  await bridge.start();
  const socket = required(FakeWebSocket.instances.at(-1));
  socket.open();
  /** Runs the scheduled reconnect and returns the replacement socket. */
  const reconnect = async () => {
    reconnects.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    return required(FakeWebSocket.instances.at(-1));
  };
  const seenTypes = () => seen.map((event) => event.type);
  return { bridge, socket, seen, seenTypes, reconnect };
}

test('a full offline queue flushes whole and in order on the next socket', async () => {
  // The sidecar admits strictly more frames than this (MAX_EARLY_COMMANDS
  // in sidecar/src/bridgeServer.ts), so a full flush is never a flood.
  const QUEUE_CAP = 256;
  const { bridge, socket: first, reconnect } = await startBridge();
  first.close();
  for (let index = 0; index < QUEUE_CAP; index += 1)
    bridge.send({ type: 'session.interrupt', appSessionId: `app-${String(index)}` });

  const second = await reconnect();
  second.open();
  assert.deepEqual(
    second.sent.map(interruptedSession),
    Array.from({ length: QUEUE_CAP }, (_, index) => `app-${String(index)}`),
  );

  // A queue already at the cap refuses what comes next rather than evicting
  // what is already in it: a queued Stop outranks a newer status request.
  second.close();
  const warnings: string[] = [];
  const previousWarn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    for (let index = 0; index < QUEUE_CAP; index += 1)
      assert.equal(
        bridge.send({ type: 'session.interrupt', appSessionId: `late-${String(index)}` }),
        true,
      );
    // Refused, not thrown: a send from a render or an effect may not unmount the
    // React root because the runtime happens to be down.
    assert.equal(bridge.send({ type: 'runtime.status' }), false);
    assert.equal(bridge.send({ type: 'env.detect' }), false);
  } finally {
    console.warn = previousWarn;
  }
  // Once per full queue, not once per refusal, and it names what it refused.
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /holding 256 commands; refused runtime\.status/);

  const third = await reconnect();
  third.open();
  const flushed = third.sent.map(interruptedSession);
  assert.equal(flushed.length, QUEUE_CAP);
  assert.equal(flushed.at(0), 'late-0');
  assert.equal(flushed.at(-1), `late-${String(QUEUE_CAP - 1)}`);
});

function interruptedSession(sent: string): string {
  return (JSON.parse(sent) as { appSessionId: string }).appSessionId;
}

function commandType(sent: string): string {
  return (JSON.parse(sent) as { type: string }).type;
}

function resumeCursor(socket: FakeWebSocket) {
  const params = new URL(socket.url).searchParams;
  return { generation: params.get('resumeGeneration'), seq: params.get('resumeSeq') };
}

test('bridge refreshes sidecar identity before reconnecting', async () => {
  const reconnects: Array<() => void> = [];
  const bridgeInfos = [
    { port: 43001, token: 'first-token' },
    { port: 43002, token: 'second-token' },
  ];
  const bridge = new Bridge(
    async () => {
      const info = bridgeInfos.shift();
      assert.ok(info);
      return info;
    },
    (callback) => reconnects.push(callback),
  );

  await bridge.start();
  const first = FakeWebSocket.instances.at(-1);
  assert.ok(first);
  assert.equal(
    withoutPageId(first.url),
    'ws://127.0.0.1:43001?token=first-token&bridgeProtocol=16',
  );
  assert.equal(bridge.sendIfConnected({ type: 'runtime.status' }), false);
  assert.deepEqual(first.sent, []);
  first.close();
  assert.equal(reconnects.length, 1);

  reconnects.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  const second = FakeWebSocket.instances.at(-1);
  assert.ok(second);
  assert.equal(
    withoutPageId(second.url),
    'ws://127.0.0.1:43002?token=second-token&bridgeProtocol=16',
  );
  second.open();
  assert.equal(bridge.sendIfConnected({ type: 'runtime.status' }), true);
  assert.deepEqual(
    second.sent.map((command) => JSON.parse(command)),
    [{ type: 'runtime.status' }],
  );
});

test('[R1] Renderer command round trip', async () => {
  const baselineAdoptions: unknown[][] = [];
  Object.assign(globalThis, {
    window: {
      droidex: {
        bridgeInfo: async () => ({ port: 43123, token: 'r1-token' }),
        gitAdoptTurnBaseline: async (...args: unknown[]) => {
          baselineAdoptions.push(args);
          return { ok: true };
        },
      },
    },
  });
  const {
    createSession,
    interruptVisibleSession,
    loadChildHistory,
    openChild,
    reanchorSessionsForWorktreeRemoval,
    updateChildSettings,
  } = await import('./commands.js');
  const { bridge } = await import('./bridge.js');
  const seen: ServerEvent[] = [];
  const unsubscribe = bridge.subscribe((event) => seen.push(event));

  createSession({
    clientRef: 'r1-create',
    title: 'R1',
    goal: 'hello',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    autonomy: 'low',
  });
  updateChildSettings({
    parentAppSessionId: 'r1',
    childSessionId: 'worker-r1',
    modelId: 'model-r1',
    reasoningEffort: 'high',
  });
  openChild('r1', 'validator-r1', 'open-validator-r1');
  loadChildHistory('r1', 'validator-r1', 'cursor-r1', 240);
  interruptVisibleSession('r1', 'worker-r1');
  interruptVisibleSession('r1');
  await bridge.start();
  const socket = required(FakeWebSocket.instances.at(-1));
  let seq = 0;
  const deliver = (event: ServerEvent) => {
    seq += 1;
    socket.message(batch('test-generation', seq, seq, [event]));
  };

  assert.equal(withoutPageId(socket.url), 'ws://127.0.0.1:43123?token=r1-token&bridgeProtocol=16');
  assert.deepEqual(socket.sent, []);
  socket.open();
  assert.equal(socket.sent.length, 6);
  assert.deepEqual(JSON.parse(socket.sent[0]), {
    type: 'session.create',
    clientRef: 'r1-create',
    title: 'R1',
    goal: 'hello',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    autonomy: 'low',
  });
  assert.deepEqual(JSON.parse(socket.sent[1]), {
    type: 'child.updateSettings',
    parentAppSessionId: 'r1',
    childSessionId: 'worker-r1',
    modelId: 'model-r1',
    reasoningEffort: 'high',
  });
  assert.deepEqual(JSON.parse(socket.sent[2]), {
    type: 'child.open',
    parentAppSessionId: 'r1',
    childSessionId: 'validator-r1',
    requestId: 'open-validator-r1',
  });
  assert.deepEqual(JSON.parse(socket.sent[3]), {
    type: 'child.loadHistory',
    parentAppSessionId: 'r1',
    childSessionId: 'validator-r1',
    cursor: 'cursor-r1',
    limit: 240,
  });
  assert.deepEqual(JSON.parse(socket.sent[4]), {
    type: 'child.interrupt',
    parentAppSessionId: 'r1',
    childSessionId: 'worker-r1',
  });
  assert.deepEqual(JSON.parse(socket.sent[5]), {
    type: 'session.interrupt',
    appSessionId: 'r1',
  });
  const reanchoring = reanchorSessionsForWorktreeRemoval('/repo/.worktrees/feature', '/repo');
  const reanchorCommand = JSON.parse(socket.sent[6] ?? '') as {
    type: string;
    requestId: string;
    fromCwd: string;
    toCwd: string;
  };
  assert.deepEqual(reanchorCommand, {
    type: 'sessions.reanchorCwd',
    requestId: reanchorCommand.requestId,
    fromCwd: '/repo/.worktrees/feature',
    toCwd: '/repo',
  });
  deliver({
    type: 'sessions.cwdReanchored',
    requestId: reanchorCommand.requestId,
    ok: true,
    count: 2,
  });
  assert.equal(await reanchoring, 2);
  const session = {
    appSessionId: 'r1',
    providerSessionId: 'provider-r1',
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'R1',
    goal: 'hello',
    cwd: '/repo',
    autonomy: 'low',
    phase: 'intake',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 0,
    updatedAt: 0,
  } as const;

  deliver({ type: 'session.created', clientRef: 'r1-create', session });
  assert.deepEqual(baselineAdoptions, [['/repo', 'r1-create', 'r1']]);
  assert.equal(seen.length, 2);
  unsubscribe();
  deliver({ type: 'session.updated', session });
  assert.equal(seen.length, 2);
  assert.equal(FakeWebSocket.instances.length, 1);
});

test('bridge publishes one server batch while preserving per-event subscribers', async () => {
  const { bridge, socket, seenTypes } = await startBridge();
  const batches: string[][] = [];
  bridge.subscribeBatch((events) => batches.push(events.map((event) => event.type)));
  socket.message(
    batch('generation-1', 1, 2, [CONNECTED, { type: 'runtime.updated', status: RUNTIME }]),
  );

  assert.deepEqual(seenTypes(), ['connection', 'runtime.updated']);
  assert.deepEqual(batches, [['connection', 'runtime.updated']]);
});

test('bridge accepts direct command errors but ignores unbatched events', async () => {
  const { bridge, socket } = await startBridge();
  const batches: string[][] = [];
  bridge.subscribeBatch((events) => batches.push(events.map((event) => event.type)));
  socket.message(CONNECTED);
  socket.message({ type: 'error', message: 'Invalid JSON command' });
  assert.deepEqual(batches, [['error']]);
});

test('reconnect carries the last fully applied generation and sequence', async () => {
  const { socket: first, reconnect } = await startBridge();
  first.message(batch('generation-1', 1, 1, [CONNECTED]));
  first.close();

  const second = await reconnect();
  const url = new URL(second.url);
  const pageId = new URL(first.url).searchParams.get('pageId');
  assert.equal(url.searchParams.get('bridgeProtocol'), '16');
  assert.ok(pageId);
  assert.equal(url.searchParams.get('pageId'), pageId);
  assert.deepEqual(resumeCursor(second), { generation: 'generation-1', seq: '1' });
});

test('every readmitted socket reports a reconnection, and the first one does not', async () => {
  const reconnected: number[] = [];
  const { bridge, socket: first, seenTypes, reconnect } = await startBridge();
  // Subscribed after the first socket opened, the way a lazily started feature
  // subscribes: the count below is what a reconnect alone adds.
  const stop = bridge.onReconnected(() => {
    reconnected.push(reconnected.length + 1);
    // A listener's command goes out on the socket that was just readmitted, not
    // into the offline queue; the sidecar holds it until admission finishes.
    assert.equal(bridge.sendIfConnected({ type: 'runtime.status' }), true);
  });
  first.message(batch('generation-1', 1, 1, [CONNECTED]));
  assert.deepEqual(reconnected, []);
  first.close();

  // An ordinary resume the sidecar answers by replaying: no snapshot, no reset,
  // and no connection event of its own.
  const second = await reconnect();
  assert.deepEqual(resumeCursor(second), { generation: 'generation-1', seq: '1' });
  second.open();
  assert.deepEqual(reconnected, [1]);
  assert.deepEqual(second.sent.map(commandType), ['runtime.status']);
  second.message(batch('generation-1', 2, 2, [{ type: 'history.persistenceRecovered' }]));
  assert.deepEqual(seenTypes(), ['connection', 'history.persistenceRecovered']);

  second.close();
  const third = await reconnect();
  third.open();
  assert.deepEqual(reconnected, [1, 2]);

  stop();
  third.close();
  const fourth = await reconnect();
  fourth.open();
  assert.deepEqual(reconnected, [1, 2]);
});

test('coalesced sequence gaps inside one batch advance the resume cursor safely', async () => {
  const { socket: first, seenTypes, reconnect } = await startBridge();
  first.message({
    type: 'events.batch',
    generation: 'generation-1',
    firstSeq: 1,
    lastSeq: 3,
    events: [{ seq: 3, event: CONNECTED }],
  });

  assert.deepEqual(seenTypes(), ['connection']);
  assert.equal(first.closeArgs, null);
  first.close();
  assert.deepEqual(resumeCursor(await reconnect()), { generation: 'generation-1', seq: '3' });
});

test('a generation-changed snapshot restores the cursor without a hard resync error', async () => {
  const { bridge, socket: first, seenTypes, reconnect } = await startBridge();
  // The store drops pending setting changes here: the process that would have
  // answered them is gone.
  const eventsWhenReplaced: string[][] = [];
  bridge.subscribeRuntimeReplaced(() => eventsWhenReplaced.push(seenTypes()));
  first.message(snapshotMessage('generation-2', 42, 'generation_changed'));

  assert.deepEqual(eventsWhenReplaced, [[]]);
  assert.deepEqual(seenTypes(), [
    'connection',
    'runtime.updated',
    'sessions.processes',
    'history.persistenceRecovered',
  ]);
  first.close();
  assert.deepEqual(resumeCursor(await reconnect()), { generation: 'generation-2', seq: '42' });
});

test('late messages from a replaced socket are ignored', async () => {
  const { socket: first, seenTypes, reconnect } = await startBridge();
  first.close();
  const second = await reconnect();
  second.open();

  first.message(batch('generation-1', 1, 1, [CONNECTED]));
  second.message(batch('generation-1', 1, 1, [CONNECTED]));
  assert.deepEqual(seenTypes(), ['connection']);
});

test('recovery snapshots replace process lists, including sessions that disappeared', async () => {
  const { bridge, socket } = await startBridge();
  // A snapshot from the same sidecar abandons nothing; one from a new one does.
  let replaced = 0;
  bridge.subscribeRuntimeReplaced(() => {
    replaced += 1;
  });
  let state = initialState;
  bridge.subscribe((event) => {
    const action = adaptEvent(event);
    if (action) state = reducer(state, action);
  });
  const process = {
    pid: 123,
    name: 'vite',
    command: 'node vite.js',
    originCommand: 'npm run dev',
    ports: [5173],
    startedAt: 1,
  };
  socket.message(
    batch('generation-1', 1, 1, [
      { type: 'session.processes', appSessionId: 'closed-session', processes: [process] },
    ]),
  );
  assert.deepEqual(state.agentProcesses, { 'closed-session': [process] });
  socket.message(
    snapshotMessage('generation-1', 42, 'replay_unavailable', {
      processes: { 'live-session': [process] },
    }),
  );
  assert.deepEqual(state.agentProcesses, { 'live-session': [process] });
  assert.equal(replaced, 0);
  socket.message(snapshotMessage('generation-2', 42, 'generation_changed'));
  assert.deepEqual(state.agentProcesses, {});
  assert.equal(replaced, 1);
});

test('a recovery snapshot leaves exactly the approvals and questions still waiting', async () => {
  const { bridge, socket } = await startBridge();
  let state = initialState;
  bridge.subscribeBatch((events, fromSnapshot) => {
    if (fromSnapshot) state = reducer(state, { type: 'BRIDGE_SNAPSHOT' });
    for (const event of events) {
      const action = adaptEvent(event);
      if (action) state = reducer(state, action);
    }
  });
  const approval = (requestId: string) => ({
    appSessionId: 'chat-1',
    requestId,
    kind: 'exec' as const,
    title: 'Run command',
    detail: 'gh pr merge 947 --merge',
    canAlwaysAllow: false,
    raw: null,
  });
  const question = { appSessionId: 'chat-1', requestId: 'question-1', questions: [] };
  socket.message(
    batch('generation-1', 1, 2, [
      { type: 'approval.requested', request: approval('answered elsewhere') },
      { type: 'approval.requested', request: approval('seen') },
    ]),
  );
  socket.message(
    snapshotMessage('generation-1', 42, 'replay_unavailable', {
      approvals: [approval('seen'), approval('missed')],
      questions: [question],
    }),
  );
  assert.deepEqual(state.pendingPermissions, { 'chat-1': [approval('seen'), approval('missed')] });
  assert.deepEqual(state.pendingQuestions, { 'chat-1': [question] });
});

test('duplicate replay batches are ignored and sequence gaps reconnect', async () => {
  const { socket, seenTypes, reconnect } = await startBridge();
  const first = batch('generation-1', 1, 1, [CONNECTED]);
  socket.message(first);
  socket.message(first);
  assert.deepEqual(seenTypes(), ['connection']);

  socket.message(batch('generation-1', 3, 3, [CONNECTED]));
  assert.deepEqual(seenTypes(), ['connection']);
  assert.deepEqual(resumeCursor(await reconnect()), { generation: 'generation-1', seq: '1' });
});

test('malformed batches reset the cursor and reconnect without publishing payloads', async () => {
  const { socket: first, seen, reconnect } = await startBridge();
  first.message({
    type: 'events.batch',
    generation: 'generation-1',
    firstSeq: 1,
    lastSeq: 1,
    events: null,
  });

  assert.ok(first.closeArgs);
  assert.deepEqual(seen, [
    {
      type: 'error',
      code: 'bridge.resync_required',
      message: 'The agent runtime sent a malformed event batch. Reconnecting with a fresh cursor.',
      recoverable: true,
    },
  ]);
  assert.deepEqual(resumeCursor(await reconnect()), { generation: null, seq: null });
});

test('a mixed batch preserves valid events and advances past an invalid last event', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { bridge, socket, seen, reconnect } = await startBridge();
  const batches: ServerEvent[][] = [];
  bridge.subscribeBatch((events) => batches.push([...events]));
  const runtime: ServerEvent = { type: 'runtime.updated', status: RUNTIME };
  socket.message({
    type: 'events.batch',
    generation: 'generation-1',
    firstSeq: 1,
    lastSeq: 4,
    events: [
      { seq: 1, event: CONNECTED },
      { seq: 2, event: { type: 'projects.snapshot', projects: [{ secret: 'private payload' }] } },
      { seq: 3, event: runtime },
      { seq: 4, event: { type: 'session.updated' } },
    ],
  });

  assert.equal(socket.closeArgs, null);
  assert.deepEqual(seen, [CONNECTED, runtime]);
  assert.deepEqual(batches, [[CONNECTED, runtime]]);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [
      ['Dropped bridge event: isServerEvent check failed', { type: 'projects.snapshot', seq: 2 }],
      ['Dropped bridge event: isServerEvent check failed', { type: 'session.updated', seq: 4 }],
    ],
  );
  socket.message(batch('generation-1', 5, 5, [CONNECTED]));
  assert.equal(socket.closeArgs, null);
  assert.deepEqual(seen, [CONNECTED, runtime, CONNECTED]);
  socket.close();
  assert.deepEqual(resumeCursor(await reconnect()), { generation: 'generation-1', seq: '5' });
});

test('empty reset generations cannot replace a valid resume cursor', async () => {
  const { socket: first, seenTypes, reconnect } = await startBridge();
  first.message(batch('generation-1', 1, 1, [CONNECTED]));
  first.message({ type: 'bridge.reset', generation: '', lastSeq: 1, reason: 'invalid_resume' });

  first.close();
  assert.deepEqual(resumeCursor(await reconnect()), { generation: 'generation-1', seq: '1' });
  assert.deepEqual(seenTypes(), ['connection']);
});

test('snapshot storage failures reach clients without an earlier error event', async () => {
  const { socket, seen, seenTypes } = await startBridge();
  socket.message(
    snapshotMessage('generation-9', 8, 'generation_changed', {
      persistence: {
        durable: false,
        hadUnflushedWork: true,
        message: 'Previous process had unflushed history.',
      },
    }),
  );
  socket.message(batch('generation-9', 8, 8, [CONNECTED]));
  socket.message(batch('generation-9', 9, 9, [CONNECTED]));

  assert.deepEqual(seenTypes(), [
    'connection',
    'runtime.updated',
    'sessions.processes',
    'history.persistenceRecovered',
    'error',
    'connection',
  ]);
  assert.deepEqual(
    seen.flatMap((event) => (event.type === 'error' ? [event.code] : [])),
    ['history.unflushed_work'],
  );
  socket.message(
    snapshotMessage('generation-10', 0, 'generation_changed', {
      persistence: {
        durable: false,
        hadUnflushedWork: false,
        unavailableReason: 'Cannot open history.',
      },
    }),
  );
  const unavailable = seen.find(
    (event) => event.type === 'error' && event.code === 'history.unavailable',
  );
  assert.ok(unavailable);
  assert.equal(unavailable.type, 'error');
  if (unavailable.type === 'error') assert.match(unavailable.message, /Cannot open history/);
  const repairInstructions =
    'Search storage is corrupt. Quit DROIDEX, back up storage, then repair.';
  socket.message(
    snapshotMessage('generation-11', 0, 'generation_changed', {
      persistence: {
        durable: true,
        hadUnflushedWork: false,
        searchUnavailableReason: repairInstructions,
      },
    }),
  );
  const searchUnavailable = seen.find(
    (event) => event.type === 'error' && event.code === 'history.search_unavailable',
  );
  assert.ok(searchUnavailable);
  if (searchUnavailable.type === 'error') {
    assert.ok(searchUnavailable.message.includes(repairInstructions));
  }
});

test('bridge stops reconnecting and reports why when the sidecar refuses its protocol', async () => {
  const { socket, seen, reconnect } = await startBridge();

  socket.closedByServer(1002);

  assert.equal(await reconnect(), socket);
  const last = seen.at(-1);
  assert.ok(last?.type === 'connection' && last.status === 'error');
  assert.match(last.message ?? '', /Update DROIDEX on your laptop/);
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected fake socket');
  return value;
}
