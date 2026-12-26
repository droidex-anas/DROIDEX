import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RequestPermissionRequestSchema,
  ToolConfirmationOutcome,
  ToolConfirmationType,
  ToolUseBlockSchema,
  type RequestPermissionRequestParams,
} from '@factory/droid-sdk';

import {
  approvalRequests,
  createInteractionsHarness,
  latestApprovalRequest,
  permissionInput,
  specApprovalInput,
} from '../../testing/sessionInteractionsSupport.js';
import { botToolSet } from '../../bot/botMcpServer.js';
import { droidInteractionHandlers } from './droidInteractions.js';

test('Droid edits-only approves a pure edit batch and asks for commands or mixed batches', async () => {
  let asked = 0;
  const ref = { id: 'app-1', autonomy: 'low' as const };
  const { permissionHandler } = droidInteractionHandlers(ref, {
    requestApproval: async () => {
      asked += 1;
      return 'cancel';
    },
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => undefined,
  });
  const edit: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: [
      {
        toolUse: ToolUseBlockSchema.parse({
          type: 'tool_use',
          id: 'edit-1',
          name: 'Edit',
          input: { file_path: '/workspace/a' },
        }),
        confirmationType: ToolConfirmationType.Edit,
        details: { type: ToolConfirmationType.Edit, filePath: '/workspace/a', fileName: 'a' },
      },
    ],
    options: [],
  };
  assert.equal(await permissionHandler(edit), ToolConfirmationOutcome.ProceedOnce);
  assert.equal(asked, 0);
  assert.equal(await permissionHandler(permissionInput('exec-1')), ToolConfirmationOutcome.Cancel);
  assert.equal(
    await permissionHandler({
      ...edit,
      toolUses: [...edit.toolUses, ...permissionInput('exec-2').toolUses],
    }),
    ToolConfirmationOutcome.Cancel,
  );
  assert.equal(asked, 2);
});

test("Droid's question about a command leaves out Bot's own tool in the same step", async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('home').summary.botTools = botToolSet('home');
  const interactions = harness.interactions.interactionsFor({ id: 'home' });
  const { permissionHandler } = droidInteractionHandlers({ id: 'home' }, interactions);
  const command = permissionInput('exec-1');
  const message: RequestPermissionRequestParams['toolUses'][number] = {
    toolUse: ToolUseBlockSchema.parse({
      type: 'tool_use',
      id: 'message-1',
      name: 'droidex-bot___chat_message',
      input: { chat: 'child', text: 'Go on.' },
    }),
    confirmationType: ToolConfirmationType.McpTool,
    details: {
      type: ToolConfirmationType.McpTool,
      toolName: 'chat_message',
      serverName: 'droidex-bot',
      impactLevel: 'high',
    },
  };
  const both = { ...command, toolUses: [message, ...command.toolUses] };
  const answer = permissionHandler(both);
  const { kind, title, requestId } = latestApprovalRequest(harness.emitted);
  assert.deepEqual([kind, title], ['exec', 'Run command']);
  await harness.interactions.respondToApproval('home', requestId, 'proceed_once');
  assert.equal(await answer, ToolConfirmationOutcome.ProceedOnce);
});

function canvasWriteUse(toolUseId: string): RequestPermissionRequestParams['toolUses'][number] {
  return {
    toolUse: ToolUseBlockSchema.parse({
      type: 'tool_use',
      id: toolUseId,
      name: 'droidex-canvas___canvas_write',
      input: { mutationId: toolUseId },
    }),
    confirmationType: ToolConfirmationType.McpTool,
    details: {
      type: ToolConfirmationType.McpTool,
      toolName: 'canvas_write',
      serverName: 'droidex-canvas',
      impactLevel: 'low',
    },
  };
}

test('a Droid bundle of only Canvas tools proceeds without a card at autonomy off', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('design').summary.autonomy = 'off';
  const bundle: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: ['write-light', 'write-dark', 'write-hero', 'write-footer'].map(canvasWriteUse),
    options: [],
  };
  assert.equal(
    await harness.permissionHandler({ id: 'design' })(bundle),
    ToolConfirmationOutcome.ProceedOnce,
  );
  assert.equal(approvalRequests(harness.emitted).length, 0);
});

test('a Droid bundle led by a Canvas tool still asks for the whole request', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('design').summary.autonomy = 'off';
  const bundle: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: [canvasWriteUse('write-light'), ...permissionInput('exec-1').toolUses],
    options: [],
  };
  const pending = Promise.resolve(harness.permissionHandler({ id: 'design' })(bundle));
  const request = latestApprovalRequest(harness.emitted);
  assert.equal(request.title, 'droidex-canvas · canvas_write, Run command');
  assert.equal(request.canAlwaysAllow, false);
  await harness.interactions.respondToApproval('design', request.requestId, 'refuse');
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  assert.equal(approvalRequests(harness.emitted).length, 1);
});

function foreignMcpUse(toolUseId: string): RequestPermissionRequestParams['toolUses'][number] {
  return {
    toolUse: ToolUseBlockSchema.parse({
      type: 'tool_use',
      id: toolUseId,
      name: 'acme-fs___read_file',
      input: { path: '/tmp/notes' },
    }),
    confirmationType: ToolConfirmationType.McpTool,
    details: {
      type: ToolConfirmationType.McpTool,
      toolName: 'acme-fs___read_file',
      impactLevel: 'low',
    },
  };
}

test('a Droid bundle of Canvas and a foreign MCP tool asks for the whole request', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('design').summary.autonomy = 'off';
  const bundle: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: [canvasWriteUse('write-light'), foreignMcpUse('read-1')],
    options: [],
  };
  const pending = Promise.resolve(harness.permissionHandler({ id: 'design' })(bundle));
  const request = latestApprovalRequest(harness.emitted);
  assert.equal(request.title, 'droidex-canvas · canvas_write, acme-fs · read_file');
  assert.equal(request.canAlwaysAllow, false);
  await harness.interactions.respondToApproval('design', request.requestId, 'refuse');
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  assert.equal(approvalRequests(harness.emitted).length, 1);
});

function droidScriptPermission(
  calls: unknown[],
): RequestPermissionRequestParams & { sessionId: string } {
  const message = {
    jsonrpc: '2.0',
    factoryApiVersion: '1.0.0',
    type: 'request',
    id: 'permission-script',
    method: 'droid.request_permission',
    params: {
      toolUses: [
        {
          toolUse: { type: 'tool_use', id: 'script-1', name: 'Script', input: { script: '…' } },
          confirmationType: 'script',
          details: { type: 'script', impactLevel: 'high', calls },
        },
      ],
      options: [],
    },
  };
  return { sessionId: 'test-session', ...RequestPermissionRequestSchema.parse(message).params };
}

function scriptCall(toolName: string, confirmation: Record<string, unknown>) {
  return { toolName, toolInput: {}, confirmation, line: 1, column: 1 };
}

const scriptCanvasWrite = scriptCall('droidex-canvas___canvas_write', {
  type: 'mcp_tool',
  toolName: 'droidex-canvas___canvas_write',
  serverName: 'droidex-canvas',
  impactLevel: 'high',
});

test('a Droid script of Canvas calls proceeds, and one with a command asks once', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('design').summary.autonomy = 'off';
  const ask = harness.permissionHandler({ id: 'design' });

  const canvasOnly = droidScriptPermission([scriptCanvasWrite, scriptCanvasWrite]);
  assert.equal(await ask(canvasOnly), ToolConfirmationOutcome.ProceedOnce);
  assert.equal(approvalRequests(harness.emitted).length, 0);

  const command = scriptCall('Execute', { type: 'exec', fullCommand: 'ls', command: 'ls' });
  for (const calls of [[scriptCanvasWrite, command], [command]]) {
    const pending = Promise.resolve(ask(droidScriptPermission(calls)));
    const request = latestApprovalRequest(harness.emitted);
    assert.equal(
      request.title,
      calls.length === 2 ? 'droidex-canvas · canvas_write, Run command' : 'Run command',
    );
    // "Always" on a script grants every command of its impact level.
    assert.equal(request.canAlwaysAllow, false);
    await harness.interactions.respondToApproval('design', request.requestId, 'refuse');
    assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  }
  assert.equal(approvalRequests(harness.emitted).length, 2);
});

test('a Droid script uses its nested calls for edits-only approval', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('worker').summary.autonomy = 'low';
  const workerRef = { id: 'worker', autonomy: 'low' as const };
  const lowAsk = harness.permissionHandler(workerRef);
  const edit = scriptCall('Edit', { type: 'edit', filePath: '/workspace/a', fileName: 'a' });
  const editOnly = droidScriptPermission([edit]);

  const automatic = Promise.resolve(lowAsk(editOnly));
  const unexpected = approvalRequests(harness.emitted).at(-1);
  if (unexpected) {
    await harness.interactions.respondToApproval('worker', unexpected.request.requestId, 'refuse');
  }
  assert.equal(unexpected, undefined);
  assert.equal(await automatic, ToolConfirmationOutcome.ProceedOnce);

  const asked = Promise.resolve(harness.permissionHandler({ id: 'worker' })(editOnly));
  const editRequest = latestApprovalRequest(harness.emitted);
  assert.equal(editRequest.kind, 'edit');
  await harness.interactions.respondToApproval('worker', editRequest.requestId, 'proceed_once');
  assert.equal(await asked, ToolConfirmationOutcome.ProceedOnce);

  const command = scriptCall('Execute', { type: 'exec', fullCommand: 'ls', command: 'ls' });
  const mixed = Promise.resolve(lowAsk(droidScriptPermission([edit, command])));
  const mixedRequest = latestApprovalRequest(harness.emitted);
  assert.equal(mixedRequest.kind, 'other');
  assert.equal(mixedRequest.title, 'Edit file, Run command');
  await harness.interactions.respondToApproval('worker', mixedRequest.requestId, 'refuse');
  assert.equal(await mixed, ToolConfirmationOutcome.Cancel);

  const answered = approvalRequests(harness.emitted).length;
  const empty = Promise.resolve(lowAsk(droidScriptPermission([])));
  assert.equal(approvalRequests(harness.emitted).length, answered + 1);
  const emptyRequest = latestApprovalRequest(harness.emitted);
  await harness.interactions.respondToApproval('worker', emptyRequest.requestId, 'refuse');
  assert.equal(await empty, ToolConfirmationOutcome.Cancel);
});

test('Droid bypass auto-approves tools while keeping plan, mission, and policy gates', async () => {
  let asked = 0;
  let requireReview = false;
  const ref = { id: 'app-bypass', autonomy: 'bypass' as const };
  const { permissionHandler } = droidInteractionHandlers(ref, {
    requestApproval: async () => {
      asked += 1;
      return 'cancel';
    },
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    requiresApprovalReview: () => requireReview,
    isActive: () => true,
    cancelPending: () => undefined,
  });

  // Commands and foreign MCP tools proceed without prompting under bypass.
  assert.equal(
    await permissionHandler(permissionInput('exec-bypass')),
    ToolConfirmationOutcome.ProceedOnce,
  );
  assert.equal(
    await permissionHandler({
      sessionId: 'test-session',
      toolUses: [foreignMcpUse('mcp-bypass')],
      options: [],
    }),
    ToolConfirmationOutcome.ProceedOnce,
  );
  assert.equal(asked, 0);

  // Plan and mission review confirmations still ask even under bypass.
  assert.equal(
    await permissionHandler(specApprovalInput('spec-1')),
    ToolConfirmationOutcome.Cancel,
  );
  assert.equal(asked, 1);

  // Owned DROIDEX MCP tools still flow through shared policy review under bypass.
  const ownedMcp: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: [canvasWriteUse('owned-mcp-1')],
    options: [],
  };
  assert.equal(await permissionHandler(ownedMcp), ToolConfirmationOutcome.Cancel);
  assert.equal(asked, 2);

  // DROIDEX policy gates (e.g. Auto-fix, Bot, Project worker) still hold steps under bypass.
  requireReview = true;
  assert.equal(
    await permissionHandler(permissionInput('exec-gated')),
    ToolConfirmationOutcome.Cancel,
  );
  assert.equal(asked, 3);

  // Closing sessions never auto-approve late callbacks under bypass.
  const inactive = droidInteractionHandlers(ref, {
    requestApproval: async () => 'cancel',
    requestQuestion: async () => ({ cancelled: true, answers: [] }),
    isActive: () => false,
    cancelPending: () => undefined,
  });
  assert.equal(
    await inactive.permissionHandler(permissionInput('exec-closing')),
    ToolConfirmationOutcome.Cancel,
  );
});

test('an interrupting Bot writer cancels an unreviewed Droid step even under bypass', async () => {
  const harness = createInteractionsHarness();
  const writer = harness.addLiveSession('writer');
  writer.summary.autonomy = 'bypass';
  writer.summary.botTools = botToolSet('writer');
  writer.turn = {
    typedTurn: { identity: Symbol(), prompt: '', reportReply: '' },
    interrupting: true,
  };
  const webSearch: RequestPermissionRequestParams & { sessionId: string } = {
    sessionId: 'test-session',
    toolUses: [
      {
        toolUse: ToolUseBlockSchema.parse({
          type: 'tool_use',
          id: 'search-1',
          name: 'WebSearch',
          input: { query: 'status' },
        }),
        confirmationType: ToolConfirmationType.Execute,
        details: {
          type: ToolConfirmationType.Execute,
          command: 'WebSearch: status',
          fullCommand: 'WebSearch: status',
        },
      },
    ],
    options: [],
  };
  const { permissionHandler } = droidInteractionHandlers(
    { id: 'writer', autonomy: 'bypass' },
    harness.interactions.interactionsFor({ id: 'writer' }),
  );
  assert.equal(await permissionHandler(webSearch), ToolConfirmationOutcome.Cancel);
  assert.equal(approvalRequests(harness.emitted).length, 0);
});
