import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderInteractions } from '../interactions.js';
import { openCodePermission } from './opencodePermissions.js';

function interactions(overrides: Partial<ProviderInteractions> = {}): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    ...overrides,
  };
}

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

test('openCodePermission exposes exact owned direct MCP tools to the shared policy', async () => {
  const ask = async (title: string) => {
    const seen: { serverName: string; toolName: string }[][] = [];
    const response = await openCodePermission(
      'app',
      {
        sessionId: 'session',
        toolCall: {
          toolCallId: 'permission',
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
      { autonomy: 'off', interactionMode: 'auto' },
    );
    return { response, seen };
  };
  const once = { outcome: { outcome: 'selected', optionId: 'once' } };
  for (const [serverName, toolName] of [
    ['droidex-canvas', 'canvas_read'],
    ['droidex-browser', 'browser_read'],
    ['droidex-sessions', 'session_read'],
    ['droidex-automations', 'automation_list'],
  ] as const) {
    const result = await ask(`${serverName}_${toolName}`);
    assert.deepEqual(result.seen, [[{ serverName, toolName }]]);
    assert.deepEqual(result.response, once);
  }
  for (const title of [
    'droidex-canvas',
    'droidex-canvas-extra_canvas_read',
    'other-server_canvas_read',
  ]) {
    const result = await ask(title);
    assert.deepEqual(result.seen, [[]]);
    assert.deepEqual(result.response, once);
  }
});
