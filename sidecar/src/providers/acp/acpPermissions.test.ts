import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import { acpPermission } from './acpPermissions.js';

function interactions(overrides: Partial<ProviderInteractions> = {}): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    ...overrides,
  };
}

test('acpPermission rejects task and spec-mutating requests directly', async () => {
  let asked = 0;
  const answer = (
    kind: Parameters<typeof acpPermission>[1]['toolCall']['kind'],
    title: string,
    interactionMode: 'auto' | 'spec',
  ) =>
    acpPermission(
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
      { providerKind: 'opencode', autonomy: 'high', interactionMode },
    );
  const rejected = { outcome: { outcome: 'selected', optionId: 'reject' } };
  assert.deepEqual(await answer('other', 'task', 'auto'), rejected);
  for (const kind of ['edit', 'delete', 'move', 'execute'] as const)
    assert.deepEqual(await answer(kind, 'Mutate', 'spec'), rejected);
  assert.equal(asked, 0);
});

test('acpPermission exposes only session-aliased owned MCP tools to the shared policy', async () => {
  const aliases = new Map([
    ['droidex-canvas-aa00aa00aa00', 'droidex-canvas'],
    ['droidex-browser-bb00bb00bb00', 'droidex-browser'],
    ['droidex-sessions-cc00cc00cc00', 'droidex-sessions'],
    ['droidex-automations-dd00dd00dd00', 'droidex-automations'],
  ]);
  const ask = async (title: string, name?: string) => {
    const seen: { serverName: string; toolName: string }[][] = [];
    const response = await acpPermission(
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
      {
        providerKind: 'opencode',
        autonomy: 'off',
        interactionMode: 'auto',
        ownedServerAliases: aliases,
      },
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
