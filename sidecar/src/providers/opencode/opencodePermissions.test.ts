import { createInteractionsHarness } from '../../testing/sessionInteractionsSupport.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import { openCodeElicitation, openCodePermission } from './opencodePermissions.js';

function interactions(overrides: Partial<ProviderInteractions> = {}): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    ...overrides,
  };
}

test('OpenCode cancellation dismisses just its form and invalid renderer answers fail closed', async () => {
  const h = createInteractionsHarness();
  h.addLiveSession('chat');
  const port = h.interactions.interactionsFor({ id: 'chat' });
  const form = {
    mode: 'form',
    sessionId: 'chat',
    message: 'Count',
    requestedSchema: {
      type: 'object',
      properties: { count: { type: 'integer', minimum: 1, maximum: 5 } },
      required: ['count'],
    },
  } satisfies Parameters<typeof openCodeElicitation>[0];
  const controller = new AbortController();
  const first = openCodeElicitation(form, port, controller.signal);
  const second = openCodeElicitation(form, port);
  const questions = h.emitted.filter((e) => e.type === 'question.requested');
  controller.abort();
  assert.deepEqual(await first, { action: 'cancel' });
  assert.deepEqual(h.emitted.at(-1), {
    type: 'interaction.cancelled',
    appSessionId: 'chat',
    requestId: questions[0].question.requestId,
  });
  assert.ok(h.interactions.isQuestionPending('chat', questions[1].question.requestId));
  await h.interactions.handle({
    type: 'question.respond',
    appSessionId: 'chat',
    requestId: questions[1].question.requestId,
    cancelled: false,
    answers: [{ index: 0, question: 'Count', selected: [], custom: 'not-a-number' }],
  });
  assert.deepEqual(await second, { action: 'cancel' });
  assert.equal(h.interactions.hasPending('chat'), false);
});

test('openCodePermission rejects task and spec-mutating requests directly', async () => {
  let asked = 0;
  const answer = (
    kind: Parameters<typeof openCodePermission>[1]['toolCall']['kind'],
    title: string,
    interactionMode: 'auto' | 'spec',
  ) =>
    openCodePermission(
      'app',
      {
        sessionId: 'session',
        toolCall: {
          toolCallId: 'permission',
          title,
          kind,
          status: 'pending',
          rawInput: title === 'task' ? { subagent_type: 'general' } : {},
        },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      },
      interactions({
        requestApproval: () => {
          asked += 1;
          return Promise.resolve('proceed_once');
        },
      }),
      new AbortController().signal,
      { autonomy: 'high', interactionMode },
    );
  const rejected = { outcome: { outcome: 'selected', optionId: 'reject' } };
  assert.deepEqual(await answer('other', 'task', 'auto'), rejected);
  for (const kind of ['edit', 'delete', 'move', 'execute'] as const)
    assert.deepEqual(await answer(kind, 'Mutate', 'spec'), rejected);
  assert.equal(asked, 0);
});

test('patch deletions require a decision at medium and off, unlike ordinary medium edits', async () => {
  const ask = (autonomy: 'medium' | 'off', file: object) =>
    openCodePermission(
      'app',
      {
        sessionId: 'session',
        toolCall: {
          toolCallId: 'patch',
          name: 'apply_patch',
          kind: 'edit',
          rawInput: { files: [{ type: 'update', path: 'README' }, file] },
        },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      },
      interactions({ requestApproval: () => Promise.resolve('refuse') }),
      new AbortController().signal,
      { autonomy, interactionMode: 'auto' },
    );
  const rejected = { outcome: { outcome: 'selected', optionId: 'reject' } };
  for (const autonomy of ['off', 'medium'] as const) {
    assert.deepEqual(await ask(autonomy, { type: 'delete', filePath: '../data' }), rejected);
    assert.deepEqual(await ask(autonomy, { action: 'delete', path: '../data' }), rejected);
  }
  assert.deepEqual(await ask('medium', { type: 'add', path: 'file' }), {
    outcome: { outcome: 'selected', optionId: 'once' },
  });
});

test('OpenCode bypass auto-approves patch deletions and other tools while keeping mode switches and rejections', async () => {
  let asked = 0;
  const run = (
    kind: 'edit' | 'execute' | 'switch_mode' | 'other',
    name: string,
    interactionMode: 'auto' | 'spec' = 'auto',
    rawInput: Record<string, unknown> = {},
  ) =>
    openCodePermission(
      'app',
      {
        sessionId: 'session',
        toolCall: { toolCallId: `${kind}-${name}`, name, kind, rawInput },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      },
      interactions({
        requestApproval: () => {
          asked += 1;
          return Promise.resolve('refuse');
        },
      }),
      new AbortController().signal,
      { autonomy: 'bypass', interactionMode },
    );

  const allowed = { outcome: { outcome: 'selected', optionId: 'once' } };
  const rejected = { outcome: { outcome: 'selected', optionId: 'reject' } };
  assert.deepEqual(
    await run('edit', 'apply_patch', 'auto', { files: [{ type: 'delete', path: 'old.ts' }] }),
    allowed,
  );
  assert.deepEqual(await run('other', 'external_tool', 'auto'), allowed);
  assert.deepEqual(await run('other', 'task', 'auto'), rejected);
  assert.deepEqual(await run('execute', 'Bash', 'spec'), rejected);
  assert.equal(asked, 0);

  // Mode switches still ask under bypass.
  assert.deepEqual(await run('switch_mode', 'SwitchMode', 'auto'), rejected);
  assert.equal(asked, 1);

  // Owned DROIDEX MCP tools still flow through shared policy review under bypass.
  const ownedAliases = new Map([['droidex-automations-aa00', 'droidex-automations']]);
  const ownedResult = await openCodePermission(
    'app',
    {
      sessionId: 'session',
      toolCall: {
        toolCallId: 'owned-mcp',
        name: 'droidex-automations-aa00_automation_delete',
        kind: 'other',
        rawInput: { id: 'auto-1' },
      },
      options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
      ],
    },
    interactions({
      requestApproval: () => {
        asked += 1;
        return Promise.resolve('refuse');
      },
    }),
    new AbortController().signal,
    { autonomy: 'bypass', interactionMode: 'auto', ownedServerAliases: ownedAliases },
  );
  assert.deepEqual(ownedResult, rejected);
  assert.equal(asked, 2);
});

test('openCodePermission exposes only session-aliased owned MCP tools to the shared policy', async () => {
  const aliases = new Map([
    ['droidex-canvas-aa00aa00aa00', 'droidex-canvas'],
    ['droidex-browser-bb00bb00bb00', 'droidex-browser'],
    ['droidex-sessions-cc00cc00cc00', 'droidex-sessions'],
    ['droidex-automations-dd00dd00dd00', 'droidex-automations'],
  ]);
  const ask = async (title: string, name?: string) => {
    const seen: { serverName: string; toolName: string }[][] = [];
    const response = await openCodePermission(
      'app',
      {
        sessionId: 'session',
        toolCall: {
          toolCallId: 'permission',
          name: name ?? title,
          title,
          kind: 'other',
          status: 'pending',
          rawInput: {},
        },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      },
      interactions({
        requestApproval: (approval) => {
          seen.push(approval.mcpTools ?? []);
          return Promise.resolve('proceed_once');
        },
      }),
      new AbortController().signal,
      { autonomy: 'off', interactionMode: 'auto', ownedServerAliases: aliases },
    );
    return { response, seen };
  };
  const once = { outcome: { outcome: 'selected', optionId: 'once' } };
  for (const [alias, serverName, toolName] of [
    ['droidex-canvas-aa00aa00aa00', 'droidex-canvas', 'canvas_read'],
    ['droidex-browser-bb00bb00bb00', 'droidex-browser', 'browser_read'],
    ['droidex-sessions-cc00cc00cc00', 'droidex-sessions', 'session_read'],
    ['droidex-automations-dd00dd00dd00', 'droidex-automations', 'automation_list'],
  ] as const) {
    const result = await ask(`${alias}_${toolName}`);
    assert.deepEqual(result.seen, [[{ serverName, toolName }]]);
    assert.deepEqual(result.response, once);
  }
  const spoofedQuery = await ask('droidex-canvas-aa00aa00aa00_canvas_write', 'websearch');
  assert.deepEqual(spoofedQuery.seen, [[]]);
  assert.deepEqual(spoofedQuery.response, once);
  for (const title of [
    'droidex-canvas_canvas_write',
    'droidex-canvas_canvas_read',
    'droidex-canvas-extra_canvas_read',
    'other-server_canvas_read',
  ]) {
    const result = await ask(title);
    assert.deepEqual(result.seen, [[]]);
    assert.deepEqual(result.response, once);
  }
});
