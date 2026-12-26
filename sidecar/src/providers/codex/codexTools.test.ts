import assert from 'node:assert/strict';
import test from 'node:test';
import { createSdkMcpServer, tool } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { createCanvasMcpServer } from '../../canvas/canvasMcpServer.js';
import { CanvasScopes } from '../../canvas/canvasScopes.js';
import { CanvasTurns } from '../../canvas/canvasTurnContext.js';
import type { PermissionOutcome, ServerEvent } from '@droidex/protocol';
import { SessionInteractions } from '../../SessionInteractions.js';
import { sessionSummary } from '../../testing/sessionSummaryFixture.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import type { AppServerClient } from './appServer.js';
import { OpenPrompts } from './codexApprovals.js';
import { CodexEventMapper } from './codexEvents.js';
import { CodexSession } from './codexSession.js';
import { CodexToolBridge, withoutTupleItems } from './codexTools.js';

const kitBuildsUnavailable = () => Promise.reject(new Error('Kit builds unavailable'));

function harness() {
  let calls = 0;
  let outcome: PermissionOutcome = 'proceed_once';
  let threadId = 'thread-one';
  let turnId = 'turn-one';
  let live = true;
  const approvals: ProviderApprovalRequest[] = [];
  const server = createSdkMcpServer({
    name: 'droidex-sessions',
    tools: [
      tool('session_send', 'Message a chat.', { sessionId: z.string() }, (input) => {
        calls += 1;
        return { content: [{ type: 'text', text: JSON.stringify(input) }] };
      }),
    ],
  });
  const automations = createSdkMcpServer({
    name: 'droidex-automations',
    tools: [
      tool('automation_list', 'List automations.', {}, () => 'No automations.'),
      tool('automation_snapshot', 'Show an automation.', {}, () => ({
        content: [
          { type: 'text', text: '{"ok":true}' },
          { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
        ],
      })),
    ],
  });
  const canvas = createCanvasMcpServer(
    () => Promise.reject(new Error('Canvas storage unavailable')),
    new CanvasTurns(new CanvasScopes(), () => null),
    () => Promise.reject(new Error('Canvas capture unavailable')),
    { check: kitBuildsUnavailable },
    () => 'chat-one',
    () => null,
    () => Promise.reject(new Error('Image import unavailable')),
  );
  const interactions = {
    requestApproval: async (approval: ProviderApprovalRequest) => {
      approvals.push(approval);
      return outcome;
    },
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => live,
    cancelPending: () => {},
  };
  const bridge = new CodexToolBridge([server, automations, canvas], {
    appSessionId: 'chat-one',
    interactions: interactions,
    threadId: () => threadId,
    turnId: () => turnId,
    isLive: () => live,
    prompts: new OpenPrompts('chat-one', interactions),
  });
  return {
    bridge,
    approvals,
    calls: () => calls,
    deny: () => {
      outcome = 'cancel';
    },
    close: () => {
      live = false;
    },
    switchThread: () => {
      threadId = 'thread-two';
    },
    endTurn: () => {
      turnId = 'turn-two';
    },
  };
}

const send = {
  threadId: 'thread-one',
  turnId: 'turn-one',
  namespace: 'droidex_sessions',
  tool: 'session_send',
  arguments: { sessionId: 'chat-two' },
};

type BridgeInteractions = ConstructorParameters<typeof CodexToolBridge>[1]['interactions'];

/** A bridge over one counting session_send tool, with the given interactions. */
function sendBridge(
  interactions: BridgeInteractions,
  options: { turnId?: () => string; isLive?: () => boolean; prompts?: OpenPrompts } = {},
) {
  let calls = 0;
  const bridge = new CodexToolBridge(
    [
      createSdkMcpServer({
        name: 'droidex-sessions',
        tools: [
          tool('session_send', 'Message a chat.', { sessionId: z.string() }, () => {
            calls += 1;
            return 'started';
          }),
        ],
      }),
    ],
    {
      appSessionId: 'chat-one',
      interactions,
      threadId: () => 'thread-one',
      turnId: options.turnId ?? (() => 'turn-one'),
      isLive: options.isLive ?? (() => true),
      prompts: options.prompts ?? new OpenPrompts('chat-one', interactions),
    },
  );
  return { bridge, calls: () => calls };
}

test('declares valid deferred namespaces and JSON Schemas once per bridge', () => {
  const { bridge } = harness();
  assert.deepEqual(
    bridge.declarations.map((entry) => entry.name),
    ['droidex_sessions', 'droidex_automations', 'droidex_canvas'],
  );
  for (const namespace of bridge.declarations) {
    assert.match(namespace.name, /^[a-zA-Z0-9_-]+$/);
    for (const declared of namespace.tools) {
      assert.match(declared.name, /^[a-zA-Z0-9_-]+$/);
      assert.equal(declared.deferLoading, true);
      assert.match(JSON.stringify(declared.inputSchema), /"type":"object"/);
    }
  }
  assert.match(
    JSON.stringify(bridge.declarations[0].tools[0].inputSchema),
    /"required":\["sessionId"\]/,
  );
});

test('every declared schema gives items as one schema, as Codex requires', () => {
  const { bridge } = harness();
  const tupleItems: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray((node as { items?: unknown }).items)) tupleItems.push(path);
    for (const [key, value] of Object.entries(node)) walk(value, `${path}/${key}`);
  };
  for (const namespace of bridge.declarations)
    for (const declared of namespace.tools) walk(declared.inputSchema, declared.name);
  assert.deepEqual(tupleItems, []);
});

test('a tuple keeps its length and its entries become one item schema', () => {
  const size = { type: 'number', minimum: 0 };
  const flag = { type: 'boolean' };
  assert.deepEqual(
    withoutTupleItems({ type: 'array', minItems: 4, maxItems: 4, items: [size, size, size, size] }),
    { type: 'array', minItems: 4, maxItems: 4, items: size },
  );
  assert.deepEqual(withoutTupleItems({ type: 'array', items: [size, flag] }), {
    type: 'array',
    items: { anyOf: [size, flag] },
  });
});

test('a Canvas call from a settled Codex turn is refused before approval or dispatch', async () => {
  const h = harness();
  const invalid = await h.bridge.call(1, {
    threadId: 'thread-one',
    turnId: 'turn-one',
    namespace: 'droidex_canvas',
    tool: 'canvas_read',
    arguments: { unexpected: 'secret' },
  });
  assert.equal(invalid.success, false);
  const [invalidReply] = invalid.contentItems;
  assert.ok(invalidReply?.type === 'inputText');
  assert.match(invalidReply.text, /invalid_input/);
  h.endTurn();
  const result = await h.bridge.call(2, {
    threadId: 'thread-one',
    turnId: 'turn-one',
    namespace: 'droidex_canvas',
    tool: 'canvas_read',
    arguments: {},
  });
  assert.equal(result.success, false);
  assert.equal(h.approvals.length, 0);
  const [reply] = result.contentItems;
  assert.ok(reply?.type === 'inputText');
  assert.match(reply.text, /no longer active/);
});

test('Codex rejects two in-app servers with the same dynamic namespace', () => {
  const servers = ['droidex-canvas', 'droidex_canvas'].map((name) =>
    createSdkMcpServer({ name, tools: [tool('canvas_read', 'Read.', {}, () => '{}')] }),
  );
  const interactions = {
    requestApproval: async () => 'cancel' as const,
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => undefined,
  };
  assert.throws(
    () =>
      new CodexToolBridge(servers, {
        appSessionId: 'chat-one',
        interactions,
        threadId: () => 'thread-one',
        turnId: () => 'turn-one',
        isLive: () => true,
        prompts: new OpenPrompts('chat-one', interactions),
      }),
    /namespace collision/,
  );
});

test('a new Codex thread declares its tools and a resumed thread keeps its stored catalog', async () => {
  const sent: { method: string; params: unknown }[] = [];
  const client = {
    onNotification: () => {},
    onRequest: () => {},
    onClose: () => {},
    onUnsupportedRequest: () => {},
    request: async (method: string, params: unknown) => {
      sent.push({ method, params });
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: 'thread-one' }, model: 'codex-model' };
      if (method === 'config/read')
        return { config: { developer_instructions: 'Workspace guidance.' } };
      if (method === 'skills/list') return { data: [] };
      if (method === 'plugin/installed') return { marketplaces: [] };
      if (method === 'app/list') return { data: [], nextCursor: null };
      return {};
    },
    close: async () => {},
  } as unknown as AppServerClient;
  const interactions = {
    requestApproval: async () => 'cancel' as const,
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => {},
  };
  const input = {
    appSessionId: 'chat-one',
    client,
    cwd: '/workspace',
    autonomy: 'low' as const,
    model: {},
    interactions,
    inAppMcpServers: [
      createSdkMcpServer({
        name: 'droidex-sessions',
        tools: [tool('session_list', 'List chats.', {}, () => '[]')],
      }),
      createSdkMcpServer({
        name: 'droidex-project',
        tools: [tool('list_agents', 'List workers.', {}, () => 'No workers.')],
      }),
      createCanvasMcpServer(
        () => Promise.reject(new Error('Canvas storage unavailable')),
        new CanvasTurns(new CanvasScopes(), () => null),
        () => Promise.reject(new Error('Canvas capture unavailable')),
        { check: kitBuildsUnavailable },
        () => 'chat-one',
        () => null,
        () => Promise.reject(new Error('Image import unavailable')),
      ),
    ],
  };
  const fresh = new CodexSession(input);
  await fresh.open();
  const start = sent.find((entry) => entry.method === 'thread/start');
  assert.deepEqual(
    (
      start?.params as { dynamicTools: { name: string; tools: { deferLoading: boolean }[] }[] }
    ).dynamicTools.map((namespace) => ({
      name: namespace.name,
      deferred: namespace.tools.every((tool) => tool.deferLoading),
    })),
    [
      { name: 'droidex_sessions', deferred: true },
      { name: 'droidex_project', deferred: false },
      { name: 'droidex_canvas', deferred: true },
    ],
  );
  assert.equal(fresh.canvasTools, 'v2');
  // The folder's own developer instructions stay, ahead of what DROIDEX adds.
  const instructions = (start?.params as { developerInstructions: string }).developerInstructions;
  assert.ok(instructions.startsWith('Workspace guidance.\n\n'));
  const resumed = new CodexSession(input);
  await resumed.open('thread-one');
  const resume = sent.find((entry) => entry.method === 'thread/resume');
  assert.equal('dynamicTools' in (resume?.params as object), false);
  // Only the stored summary knows what the resumed thread started with.
  assert.equal(resumed.canvasTools, undefined);
  // A resumed thread may hold an earlier DROIDEX's tools, which Codex cannot replace.
  const resumedInstructions = (resume?.params as { developerInstructions: string })
    .developerInstructions;
  assert.ok(resumedInstructions.startsWith(instructions));
  assert.match(resumedInstructions, /earlier DROIDEX.*new chat/);
  assert.doesNotMatch(instructions, /earlier DROIDEX/);
  await fresh.close();
  await resumed.close();
});

test('Codex refuses extra chat fields before approval instead of stripping them', async () => {
  const state = harness();
  assert.deepEqual(
    await state.bridge.call(3, { ...send, arguments: { ...send.arguments, autonomy: 'high' } }),
    {
      success: false,
      contentItems: [{ type: 'inputText', text: 'autonomy: omit this field.' }],
    },
  );
  assert.deepEqual(state.approvals, []);
  assert.equal(state.calls(), 0);
});

test('a known tool runs through approval; unknown tools, other threads, and denials never reach the handler', async () => {
  const state = harness();
  assert.equal((await state.bridge.call(4, { ...send, namespace: 'other' })).success, false);
  assert.equal((await state.bridge.call(5, { ...send, tool: 'other' })).success, false);
  assert.equal((await state.bridge.call(6, { ...send, threadId: 'other' })).success, false);
  assert.equal(state.approvals.length, 0);

  assert.deepEqual(await state.bridge.call(7, send), {
    contentItems: [{ type: 'inputText', text: '{"sessionId":"chat-two"}' }],
    success: true,
  });
  assert.equal(state.calls(), 1);
  assert.equal(state.approvals[0].signature, 'mcp::droidex-sessions::session_send::chat-two');
  assert.deepEqual(state.approvals[0].mcpTools, [
    { serverName: 'droidex-sessions', toolName: 'session_send' },
  ]);

  state.deny();
  assert.deepEqual(await state.bridge.call(8, send), {
    contentItems: [{ type: 'inputText', text: 'The user declined this tool.' }],
    success: false,
  });
  assert.equal(state.calls(), 1);
  state.switchThread();
  assert.equal((await state.bridge.call(9, send)).success, false);
  state.close();
});

test('a Project call may leave its arguments out but never sends a list or a scalar', async () => {
  const inputs: unknown[] = [];
  const interactions = {
    requestApproval: async () => 'proceed_once' as const,
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => {},
  };
  const bridge = new CodexToolBridge(
    [
      createSdkMcpServer({
        name: 'droidex-project',
        tools: [
          tool('list_agents', 'List workers.', {}, (input) => {
            inputs.push(input);
            return 'No workers.';
          }),
        ],
      }),
    ],
    {
      appSessionId: 'chat-one',
      interactions,
      threadId: () => 'thread-one',
      turnId: () => 'turn-one',
      isLive: () => true,
      prompts: new OpenPrompts('chat-one', interactions),
    },
  );
  const list = { threadId: 'thread-one', turnId: 'turn-one', namespace: 'droidex_project' };
  assert.equal((await bridge.call(10, { ...list, tool: 'list_agents' })).success, true);
  for (const value of [[], 'all', 3, null]) {
    const refused = await bridge.call(11, { ...list, tool: 'list_agents', arguments: value });
    assert.deepEqual(refused, {
      contentItems: [{ type: 'inputText', text: 'Invalid tool arguments: expected an object.' }],
      success: false,
    });
  }
  assert.deepEqual(inputs, [{}]);
});
test('an image a tool returns reaches Codex as an input image beside its text', async () => {
  const state = harness();
  assert.deepEqual(
    await state.bridge.call(12, {
      ...send,
      namespace: 'droidex_automations',
      tool: 'automation_snapshot',
      arguments: {},
    }),
    {
      contentItems: [
        { type: 'inputText', text: '{"ok":true}' },
        { type: 'inputImage', imageUrl: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
      success: true,
    },
  );
});

test('turn settlement cancels a dynamic-tool approval and refuses a late allow', async () => {
  let resolveApproval: ((outcome: PermissionOutcome) => void) | undefined;
  let activeTurn = 'turn-one';
  let cancellations = 0;
  const interactions = {
    requestApproval: () =>
      new Promise<PermissionOutcome>((resolve) => {
        resolveApproval = resolve;
      }),
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => {
      cancellations += 1;
      resolveApproval?.('cancel');
    },
  };
  const prompts = new OpenPrompts('chat-one', interactions);
  const { bridge, calls } = sendBridge(interactions, { turnId: () => activeTurn, prompts });

  const pending = bridge.call(13, send);
  assert.ok(resolveApproval);
  activeTurn = 'turn-two';
  prompts.cancel();
  resolveApproval('proceed_once');
  assert.equal((await pending).success, false);
  assert.equal(cancellations, 1);
  assert.equal(calls(), 0);
  assert.equal((await bridge.call(14, send)).success, false);
});

test('a tool that is running hears that its turn was stopped', async () => {
  const interactions = {
    requestApproval: async (): Promise<PermissionOutcome> => 'proceed_once',
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => {},
  };
  const prompts = new OpenPrompts('chat-one', interactions);
  let started: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const server = createSdkMcpServer({ name: 'droidex-my-pages', tools: [] });
  server.tools.push({
    name: 'list_pages',
    description: '',
    inputSchema: {},
    handler: (_: unknown, signal?: AbortSignal) =>
      new Promise<string>((resolve) => {
        signal?.addEventListener('abort', () => {
          resolve('stopped');
        });
        started();
      }),
  });
  const bridge = new CodexToolBridge([server], {
    appSessionId: 'chat-one',
    interactions,
    threadId: () => 'thread-one',
    turnId: () => 'turn-one',
    isLive: () => true,
    prompts,
  });
  const call = bridge.call(1, {
    ...send,
    namespace: 'droidex_my_pages',
    tool: 'list_pages',
    arguments: {},
  });
  await running;
  prompts.cancelThread('thread-one');
  assert.deepEqual((await call).contentItems, [{ type: 'inputText', text: 'stopped' }]);
});

test('a tool is refused after a pending approval when the chat closes, and before approval after', async () => {
  let active = true;
  let resolveApproval: ((outcome: PermissionOutcome) => void) | undefined;
  let approvals = 0;
  const interactions = {
    requestApproval: () => {
      approvals += 1;
      return new Promise<PermissionOutcome>((resolve) => {
        resolveApproval = resolve;
      });
    },
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => active,
    cancelPending: () => {},
  };
  const { bridge, calls } = sendBridge(interactions, { isLive: () => active });
  const pending = bridge.call(15, send);
  assert.ok(resolveApproval);
  active = false;
  resolveApproval('proceed_once');
  assert.equal((await pending).success, false);
  assert.equal((await bridge.call(16, send)).success, false);
  assert.equal(approvals, 1);
  assert.equal(calls(), 0);
});

test('below High, DROIDEX asks before a send and a denial never runs it', async () => {
  const events: ServerEvent[] = [];
  const liveSession = {
    summary: sessionSummary({ appSessionId: 'chat-one', provider: 'codex' }),
    session: {
      get autonomy() {
        return liveSession.summary.autonomy;
      },
    },
  };
  const interactions = new SessionInteractions({
    getLiveSession: () => liveSession,
    updateSummary: () => {},
    setProviderSpecMode: async () => {},
    setAutonomy: async () => true,
    emit: (event) => {
      events.push(event);
    },
    emitError: () => {},
    recordOutcome: () => {},
    sendAnswer: () => {},
  });
  const { bridge, calls } = sendBridge(interactions.interactionsFor({ id: 'chat-one' }));
  const pending = bridge.call(17, send);
  const request = events.find((event) => event.type === 'approval.requested');
  assert.equal(request?.type, 'approval.requested');
  if (request?.type !== 'approval.requested') return;
  assert.equal(request.request.kind, 'mcp');
  await interactions.respondToApproval('chat-one', request.request.requestId, 'cancel');
  assert.equal((await pending).success, false);
  assert.equal(calls(), 0);
});

test('maps dynamic tool items to the existing DROIDEX MCP transcript rows', () => {
  const mapper = new CodexEventMapper('chat-one');
  const item = {
    type: 'dynamicToolCall',
    id: 'call-one',
    namespace: 'droidex_sessions',
    tool: 'session_send',
    arguments: { sessionId: 'chat-two' },
    status: 'inProgress',
    contentItems: null,
    success: null,
  };
  const started = mapper.map('item/started', { item });
  assert.equal(started[0].transcript?.toolName, 'mcp__droidex-sessions__session_send');
  assert.deepEqual(started[0].transcript?.toolArgs, { sessionId: 'chat-two' });
  const completed = mapper.map('item/completed', {
    item: {
      ...item,
      status: 'completed',
      success: true,
      contentItems: [{ type: 'inputText', text: 'Thread started.' }],
    },
  });
  assert.equal(completed[0].transcript?.text, 'Thread started.');
  assert.equal(completed[0].transcript?.isError, false);
});

test('a Stop sent before the turn has an id still refuses that turn its tools', async () => {
  const requestHandlers = new Map<string, (params: unknown) => unknown>();
  let releaseTurn: (value: unknown) => void = () => {};
  const sent: string[] = [];
  const client = {
    onNotification: () => {},
    onRequest: (method: string, handler: (params: unknown) => unknown) => {
      requestHandlers.set(method, handler);
    },
    onClose: () => {},
    onUnsupportedRequest: () => {},
    request: async (method: string) => {
      sent.push(method);
      if (method === 'thread/start') return { thread: { id: 'thread-one' }, model: 'codex-model' };
      if (method === 'config/read') return { config: {} };
      if (method === 'turn/start') return await new Promise((resolve) => (releaseTurn = resolve));
      if (method === 'skills/list') return { data: [] };
      if (method === 'plugin/installed') return { marketplaces: [] };
      if (method === 'app/list') return { data: [], nextCursor: null };
      return {};
    },
    close: async () => {},
  } as unknown as AppServerClient;
  let ran = 0;
  const session = new CodexSession({
    appSessionId: 'chat-one',
    client,
    cwd: '/workspace',
    autonomy: 'high',
    model: {},
    interactions: {
      requestApproval: async () => 'proceed_once',
      requestQuestion: async () => ({ cancelled: true, answers: [] }),
      isActive: () => true,
      cancelPending: () => {},
    },
    inAppMcpServers: [
      createSdkMcpServer({
        name: 'droidex-sessions',
        tools: [
          tool('session_list', 'List chats.', {}, () => {
            ran += 1;
            return '[]';
          }),
        ],
      }),
    ],
  });
  await session.open();
  const turn = session.stream('List my chats.');
  const first = turn.next();
  await new Promise((resolve) => setImmediate(resolve));
  await session.interrupt();
  releaseTurn({ turn: { id: 'turn-one' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent.includes('turn/interrupt'));

  const reply = (await requestHandlers.get('item/tool/call')?.({
    threadId: 'thread-one',
    turnId: 'turn-one',
    callId: 'call-one',
    namespace: 'droidex_sessions',
    tool: 'session_list',
    arguments: {},
  })) as { success: boolean };
  assert.equal(reply.success, false);
  assert.equal(ran, 0);
  void first;
  await session.close();
});
