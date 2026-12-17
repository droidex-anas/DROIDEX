import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolConfirmationType, ToolUseBlockSchema } from '@factory/droid-sdk';
import { classifyPermission, confirmationType, permissionSignature } from './droidPermissions.js';

test('native file approvals keep the full change for each tool, including bundles', () => {
  const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch';
  const use = (name: string, input: Record<string, unknown>) =>
    ToolUseBlockSchema.parse({ type: 'tool_use', id: name, name, input });
  const file = { fileName: 'a.ts', filePath: '/work/a.ts' };
  const apply = {
    confirmationType: ToolConfirmationType.ApplyPatch,
    details: { type: ToolConfirmationType.ApplyPatch, ...file, patchContent: patch },
    toolUse: use('ApplyPatch', {}),
  } as const;
  assert.equal(classifyPermission('s', 'p', { options: [], toolUses: [apply] }).diff, patch);
  const bundle = classifyPermission('s', 'b', {
    options: [],
    toolUses: [
      {
        ...apply,
        details: { ...apply.details, patchContent: '' },
        toolUse: use('ApplyPatch', { input: patch }),
      },
      {
        confirmationType: ToolConfirmationType.Edit,
        details: { type: ToolConfirmationType.Edit, ...file },
        toolUse: use('Edit', { old_str: 'before', new_str: 'after\nmore' }),
      },
      {
        confirmationType: ToolConfirmationType.Create,
        details: {
          type: ToolConfirmationType.Create,
          fileName: 'b.ts',
          filePath: '/work/b.ts',
          content: 'created',
        },
        toolUse: use('Create', {}),
      },
    ],
  });
  assert.ok(bundle.diff);
  assert.ok(bundle.diff.includes(patch));
  assert.match(bundle.diff, /-before\n\+after\n\+more/);
  assert.match(bundle.diff, /\/work\/b.ts\n\+created/);
});

test('classifyPermission reads the SDK toolUses shape for MCP tools and exec', () => {
  const mcp = {
    options: [{ value: 'proceed_once', label: 'Allow once' }],
    toolUses: [
      {
        confirmationType: 'mcp_tool',
        details: {
          type: 'mcp_tool',
          toolName: 'droidex-browser___design_reference',
          impactLevel: 'low',
        },
        toolUse: {
          type: 'tool_use',
          id: 't1',
          name: 'droidex-browser___design_reference',
          input: { url: 'https://skeina.app' },
        },
      },
    ],
  } as never;
  assert.equal(confirmationType(mcp), 'mcp_tool');
  const tool = classifyPermission('m1', 'r1', mcp);
  assert.equal(tool.kind, 'mcp');
  assert.equal(tool.title, 'droidex-browser · design_reference');
  assert.match(tool.detail, /url: https:\/\/skeina\.app/);
  assert.match(tool.detail, /Impact: low/);
  assert.equal(permissionSignature(mcp), 'mcp::::droidex-browser___design_reference');

  const exec = {
    options: [],
    toolUses: [
      {
        confirmationType: 'exec',
        details: { type: 'exec', command: 'rtk', fullCommand: 'rtk rm -rf build' },
        toolUse: {
          type: 'tool_use',
          id: 't2',
          name: 'Execute',
          input: { command: 'rtk rm -rf build' },
        },
      },
    ],
  } as never;
  const command = classifyPermission('m1', 'r2', exec);
  assert.equal(command.kind, 'exec');
  assert.equal(command.title, 'Run command');
  assert.equal(command.detail, 'rtk rm -rf build');
  assert.equal(permissionSignature(exec), 'exec::rtk rm -rf build');
});

test('permission grant keys hash automation payloads and name the kind of chat a spawn starts', () => {
  const params = (details: Record<string, unknown>, input: Record<string, unknown>) =>
    ({ toolUses: [{ details: { type: 'mcp_tool', ...details }, toolUse: { input } }] }) as never;
  const prefix = 'x'.repeat(9_000);
  for (const automation of [
    { serverName: 'droidex-automations', toolName: 'automation_update' },
    // Droid names the server inside the tool.
    { toolName: 'droidex_automations___automation_update' },
  ]) {
    // A grant for one automation payload must not cover a different one.
    assert.notEqual(
      permissionSignature(params(automation, { automationId: 'one', prompt: `${prefix}a` })),
      permissionSignature(params(automation, { automationId: 'one', prompt: `${prefix}b` })),
    );
    // The same payload earns the same grant whatever order its keys arrive in.
    assert.equal(
      permissionSignature(params(automation, { automationId: 'one', prompt: 'p' })),
      permissionSignature(params(automation, { prompt: 'p', automationId: 'one' })),
    );
  }

  const send = (input: Record<string, unknown>) =>
    permissionSignature(params({ toolName: 'droidex_sessions___session_send' }, input));
  assert.equal(send({ sessionId: 'chat-a' }), 'mcp::::droidex_sessions___session_send::chat-a');
  assert.equal(send({ sessionId: 'chat-b' }), 'mcp::::droidex_sessions___session_send::chat-b');
  assert.equal(send({}), '');
});
