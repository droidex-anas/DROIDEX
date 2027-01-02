import assert from 'node:assert/strict';
import test from 'node:test';
import { createSdkMcpServer, tool } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { createCanvasMcpServer } from '../../canvas/canvasMcpServer.js';
import { CanvasScopes } from '../../canvas/canvasScopes.js';
import { CanvasTurns } from '../../canvas/canvasTurnContext.js';
import type { PermissionOutcome } from '@droidex/protocol';
import type { ProviderApprovalRequest } from '../interactions.js';
import type { AppServerClient } from './appServer.js';
import { OpenPrompts } from './codexApprovals.js';
import { CodexSession } from './codexSession.js';
import { CodexToolBridge } from './codexTools.js';

const kitBuildsUnavailable = () => Promise.reject(new Error('Kit builds unavailable'));

function harness() {
  let calls = 0;
  let outcome: PermissionOutcome = 'proceed_once';
  let threadId = 'thread-one';
  const turnId = 'turn-one';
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
  const bridge = new CodexToolBridge([server, canvas], {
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
    { serverName: 'droidex-sessions', toolName: 'session_send', input: { sessionId: 'chat-two' } },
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
