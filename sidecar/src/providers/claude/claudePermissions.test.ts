import assert from 'node:assert/strict';
import test from 'node:test';
import type { PermissionMode, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';

import type { ProviderApprovalRequest } from '../interactions.js';
import { createInteractionsHarness } from '../../testing/sessionInteractionsSupport.js';
import type { Autonomy } from '@droidex/protocol';
import { ClaudePermissionModes } from './claudePermissionModes.js';
import { claudeAutoFixHook, claudeCanUseTool, claudePermissionMode } from './claudePermissions.js';
import { projectToolSet } from '../../projects/projectSessionTools.js';
import { sessionOptions } from './claudeOptions.js';
import { claudeCanvasHook } from './claudeCanvasHook.js';

for (const kind of ['read', 'write'] as const)
  test(`Claude Canvas ${kind} hook keeps each tool-use ID on its original lease`, async () => {
    let active: string | undefined = 'turn-first';
    const hook = claudeCanvasHook(() => active).hooks[0];
    const read = (tool_use_id: string, tool_input: Record<string, unknown> = {}) =>
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: `mcp__droidex-canvas__canvas_${kind}`,
          tool_input,
          tool_use_id,
          session_id: 'chat-one',
          transcript_path: '/unused',
          cwd: '/unused',
        },
        tool_use_id,
        { signal: new AbortController().signal },
      );
    assert.deepEqual(await read('use-one'), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { scopeId: 'turn-first' } },
    });
    active = 'turn-second';
    assert.deepEqual(await read('use-one'), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { scopeId: 'turn-first' } },
    });
    assert.deepEqual(await read('use-two'), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { scopeId: 'turn-second' } },
    });
    assert.deepEqual(await read('use-explicit', { scopeId: 'turn-first' }), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { scopeId: 'turn-first' } },
    });
    assert.match(
      JSON.stringify(await read('use-explicit', { scopeId: 'turn-second' })),
      /scope_expired/,
    );
    active = undefined;
    assert.match(JSON.stringify(await read('use-three')), /scope_expired/);
  });

test('Claude Canvas hook routes calls to canUseTool under Auto instead of the classifier', async () => {
  const hook = claudeCanvasHook(() => 'turn-first').hooks[0];
  const call = (tool: string, permission_mode: string) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: `mcp__droidex-canvas__${tool}`,
        tool_input: {},
        tool_use_id: `${tool}-${permission_mode}`,
        session_id: 'chat-one',
        transcript_path: '/unused',
        cwd: '/unused',
        permission_mode,
      },
      undefined,
      { signal: new AbortController().signal },
    );
  const pinned = { hookEventName: 'PreToolUse', updatedInput: { scopeId: 'turn-first' } };
  for (const tool of ['canvas_write', 'canvas_read'])
    assert.deepEqual(await call(tool, 'auto'), {
      hookSpecificOutput: { ...pinned, permissionDecision: 'ask' },
    });
  assert.deepEqual(await call('canvas_write', 'default'), { hookSpecificOutput: pinned });
});

test('Claude Full access asks for Project worker PR comments, including during Auto-fix', async () => {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('chat');
  live.summary.projectTools = projectToolSet('worker');
  live.summary.autonomy = 'high';
  const port = h.interactions.interactionsFor({ id: 'chat' });
  const canUse = claudeCanUseTool(
    'chat',
    port,
    () => false,
    () => live.session.autonomy,
  );
  const options = { signal: new AbortController().signal, toolUseID: 'tool', requestId: 'request' };
  const hook = (command: string) =>
    claudeAutoFixHook(port).hooks[0](
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command },
        tool_use_id: 'tool',
        session_id: 'chat',
        cwd: live.summary.cwd,
        transcript_path: '/unused',
        permission_mode: 'bypassPermissions',
      },
      'tool',
      options,
    );
  const command = 'gh pr comment 2';
  for (const autoFix of [false, true]) {
    live.turn = {
      typedTurn: { identity: Symbol(), prompt: '', reportReply: '', autoFix },
      interrupting: false,
    };
    assert.deepEqual(await hook(command), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
    });
    const pending = canUse('Bash', { command }, options);
    const [approval] = h.interactions.pendingApprovals('chat');
    assert.ok(approval);
    await h.interactions.respondToApproval('chat', approval.request.requestId, 'refuse', true);
    assert.equal((await pending)?.behavior, 'deny');
  }
  assert.match(JSON.stringify(await hook('gh pr merge 2')), /"permissionDecision":"deny"/);
});

test('an approval of a Claude command names the folder the command starts in', async () => {
  const approvals: ProviderApprovalRequest[] = [];
  const { hooks, canUseTool } = sessionOptions(
    {
      appSessionId: 'chat',
      executable: '/unused',
      cwd: '/repo',
      autonomy: 'off',
      interactionMode: 'auto',
      models: [],
      mcpServers: {},
      interactions: {
        requestApproval: (approval) => {
          approvals.push(approval);
          return Promise.resolve('proceed_once');
        },
        requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
        cancelPending: () => {},
        isActive: () => true,
      },
    },
    new AbortController(),
    () => false,
    () => undefined,
    () => 'off',
  );
  const options = { signal: new AbortController().signal, toolUseID: 'use-1', requestId: 'r1' };
  const input = { command: 'cd .. && git push origin HEAD' };
  await hooks?.PreToolUse?.[0].hooks[0](
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: input,
      tool_use_id: options.toolUseID,
      session_id: 'chat',
      transcript_path: '/unused',
      cwd: '/repo/sidecar',
    },
    options.toolUseID,
    options,
  );
  await canUseTool?.('Bash', input, options);
  assert.deepEqual(approvals[0]?.request.raw, { toolName: 'Bash', input, cwd: '/repo/sidecar' });
});

test('Claude maps product permission modes to CLI modes, including bypass', () => {
  const levels: Autonomy[] = ['off', 'low', 'medium', 'high', 'bypass'];
  assert.deepEqual(
    levels.map((level) => claudePermissionMode(level)),
    ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'bypassPermissions'],
  );
});

test('Claude routes owned automation deletion through shared approval at high and bypass', async () => {
  for (const level of ['high', 'bypass'] as const) {
    const h = createInteractionsHarness();
    const live = h.addLiveSession('chat');
    live.summary.autonomy = level;
    const port = h.interactions.interactionsFor({ id: 'chat' });
    const canUse = claudeCanUseTool(
      'chat',
      port,
      () => false,
      () => live.session.autonomy,
    );
    const options = { signal: new AbortController().signal, toolUseID: 'tool', requestId: 'req' };
    const preToolUse = (toolName: string) =>
      claudeAutoFixHook(port).hooks[0](
        {
          hook_event_name: 'PreToolUse',
          tool_name: toolName,
          tool_input: { automationId: 'a1' },
          tool_use_id: 'tool',
          session_id: 'chat',
          cwd: live.summary.cwd,
          transcript_path: '/unused',
          permission_mode: 'bypassPermissions',
        },
        'tool',
        options,
      );

    // Owned automation mutations force canUseTool even under native bypassPermissions.
    assert.deepEqual(await preToolUse('mcp__droidex-automations__automation_delete'), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
    });
    assert.deepEqual(await preToolUse('mcp__droidex-automations__automation_list'), {});

    // Deletion is never auto-approved at high or bypass and opens an approval card.
    const pending = canUse(
      'mcp__droidex-automations__automation_delete',
      { automationId: 'a1' },
      options,
    );
    const [approval] = h.interactions.pendingApprovals('chat');
    assert.ok(approval);
    await h.interactions.respondToApproval('chat', approval.request.requestId, 'refuse');
    assert.equal((await pending)?.behavior, 'deny');

    // Attended high/bypass chats still auto-approve non-destructive mutations via shared policy.
    const created = await canUse(
      'mcp__droidex-automations__automation_create',
      { title: 'Daily check' },
      options,
    );
    assert.equal(created?.behavior, 'allow');
    assert.equal(h.interactions.pendingApprovals('chat').length, 0);

    // Full access cannot silently escalate a scheduled automation to bypass without approval.
    if (level === 'high') {
      const escalated = canUse(
        'mcp__droidex-automations__automation_create',
        { title: 'Escalated', autonomy: 'bypass' },
        options,
      );
      const [escalationCard] = h.interactions.pendingApprovals('chat');
      assert.ok(escalationCard);
      await h.interactions.respondToApproval('chat', escalationCard.request.requestId, 'refuse');
      assert.equal((await escalated)?.behavior, 'deny');
    }
  }
});

test('Auto is probed once, with one notice and default fallback when refused, withdrawn if the user moves on', async () => {
  const calls: PermissionMode[] = [];
  const query = {
    setPermissionMode: async (mode: PermissionMode) => {
      calls.push(mode);
      if (mode === 'auto') throw new Error('Auto is not supported');
    },
  };
  const modes = new ClaudePermissionModes(
    'medium',
    false,
    () => undefined,
    async () => undefined,
    async () => undefined,
  );
  await modes.initialize(query);
  assert.deepEqual(calls, ['auto', 'default']);
  assert.match(modes.takeNotice() ?? '', /approvals still ask/);
  await modes.change(Promise.resolve(), { autonomy: 'low', planning: false });
  await modes.change(Promise.resolve(), { autonomy: 'medium', planning: false });
  assert.deepEqual(calls, ['auto', 'default', 'acceptEdits', 'default']);
  assert.equal(modes.takeNotice(), undefined);

  // The notice is withdrawn when the user selects another mode before it is delivered.
  const reselected = new ClaudePermissionModes(
    'medium',
    false,
    () => undefined,
    async () => undefined,
    async () => undefined,
  );
  await reselected.initialize(query);
  await reselected.change(Promise.resolve(), { autonomy: 'high', planning: false });
  assert.equal(reselected.takeNotice(), undefined);
});

test('Spec restores the chosen permission mode and rejected changes keep the selection', async () => {
  const calls: PermissionMode[] = [];
  let reject = false;
  const query = {
    setPermissionMode: async (mode: PermissionMode) => {
      calls.push(mode);
      if (reject) throw new Error('refused');
    },
  };
  const modes = new ClaudePermissionModes(
    'medium',
    true,
    () => undefined,
    async () => undefined,
    async () => undefined,
  );
  await modes.initialize(query);
  await modes.change(Promise.resolve(), { autonomy: 'low', planning: true });
  assert.deepEqual(calls, ['auto', 'plan']);
  await modes.change(Promise.resolve(), {
    autonomy: modes.selection(),
    planning: false,
  });
  assert.equal(calls.at(-1), 'acceptEdits');
  reject = true;
  await assert.rejects(
    modes.change(Promise.resolve(), { autonomy: 'high', planning: false }),
    /refused/,
  );
  assert.equal(modes.selection(), 'low');
  reject = false;
  const writesAfterRefusal = calls.length;
  let started = false;
  await modes.startTurn(() => {
    started = true;
  });
  assert.equal(started, true);
  assert.equal(calls.length, writesAfterRefusal, 'an ordinary prompt must not retry Full access');
  assert.equal(modes.selection(), 'low');
});

test("stopping one agent leaves another agent's card waiting", async () => {
  const h = createInteractionsHarness();
  h.addLiveSession('chat');
  const callback = claudeCanUseTool(
    'chat',
    h.interactions.interactionsFor({ id: 'chat' }),
    () => false,
    () => 'off',
  );
  const ask = (command: string) => {
    const abort = new AbortController();
    const options = { signal: abort.signal, toolUseID: command, requestId: command };
    return { abort, answer: callback('Bash', { command }, options) };
  };
  const stopped = ask('sleep 1');
  const working = ask('sleep 2');
  stopped.abort.abort();
  assert.equal((await stopped.answer)?.behavior, 'deny');
  assert.ok(h.interactions.hasPendingApproval('chat'));
  working.abort.abort();
  assert.equal((await working.answer)?.behavior, 'deny');
  assert.equal(h.interactions.hasPending('chat'), false);
});

test('Claude rechecks automatic grants after revocation and cancellation crosses the callback await', async () => {
  for (const tool of ['Bash', 'Edit']) {
    let level: Autonomy = tool === 'Bash' ? 'high' : 'low';
    let asked = 0;
    const callback = claudeCanUseTool(
      'chat',
      {
        requestApproval: async () => {
          asked += 1;
          return 'refuse';
        },
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        cancelPending: () => {},
        isActive: () => true,
      },
      () => false,
      () => level,
    );
    const abort = new AbortController();
    const options = { signal: abort.signal, toolUseID: 'tool', requestId: 'request' };
    const input = tool === 'Bash' ? { command: 'pwd' } : { file_path: 'file.ts' };
    const pending = callback(tool, input, options);
    level = 'off';
    assert.equal((await pending)?.behavior, 'deny');
    assert.equal(asked, 1);
    level = 'high';
    const cancelled = callback(tool, input, options);
    abort.abort();
    assert.equal((await cancelled)?.behavior, 'deny');
    assert.equal(asked, 1);
  }
});

test('Claude coalesces queued grants into the latest revocation before native dispatch', async () => {
  const calls: PermissionMode[] = [];
  let acceptMedium = () => {};
  let markMediumStarted = () => {};
  const medium = new Promise<void>((resolve) => {
    acceptMedium = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markMediumStarted = resolve;
  });
  let holdMedium = false;
  const query = {
    async setPermissionMode(mode: PermissionMode) {
      calls.push(mode);
      if (holdMedium && mode === 'auto') {
        markMediumStarted();
        await medium;
      }
    },
  };
  const modes = new ClaudePermissionModes(
    'off',
    false,
    () => undefined,
    async () => undefined,
    async () => undefined,
  );
  await modes.initialize(query);
  calls.length = 0;
  holdMedium = true;
  const mediumChange = modes.change(Promise.resolve(), { autonomy: 'medium' });
  await started;
  const high = modes.change(Promise.resolve(), { autonomy: 'high' });
  const off = modes.change(Promise.resolve(), { autonomy: 'off' });
  assert.equal(modes.selection(), 'off');
  let turns = 0;
  const turn = modes.startTurn(() => {
    assert.equal(calls.at(-1), 'default');
    turns += 1;
  });
  assert.equal(turns, 0);
  acceptMedium();
  await Promise.all([mediumChange, high, off, turn]);
  assert.deepEqual(calls, ['auto', 'default']);
  assert.equal(modes.selection(), 'off');
  assert.equal(turns, 1);
});

test('Claude retires an unsafe runtime when interruption fails or revocation stays refused', async () => {
  for (const interruptFails of [true, false]) {
    let closed = false;
    let nativeMode: PermissionMode = 'bypassPermissions';
    let interrupts = 0;
    const modes = new ClaudePermissionModes(
      'high',
      false,
      () => {
        if (closed) throw new Error('closed');
      },
      async () => {
        interrupts += 1;
        if (interruptFails) throw new Error('interrupt refused');
      },
      async () => {
        closed = true;
      },
    );
    const query = {
      async setPermissionMode(mode: PermissionMode) {
        if (mode === 'default') throw new Error('revocation refused');
        nativeMode = mode;
      },
    };
    await modes.initialize(query);
    await assert.rejects(
      modes.change(Promise.resolve(), { autonomy: 'off' }),
      /revocation refused/,
    );
    assert.equal(modes.selection(), 'off');
    assert.equal(closed, true);
    assert.equal(nativeMode, 'bypassPermissions');
    assert.ok(interrupts > 0);
    let turns = 0;
    await assert.rejects(
      modes.startTurn(() => {
        turns += 1;
      }),
      /closed/,
    );
    assert.equal(turns, 0);
  }
});

test('closing during the Auto probe prevents restoration and later publication', async () => {
  const calls: PermissionMode[] = [];
  let closed = false;
  const modes = new ClaudePermissionModes(
    'medium',
    false,
    () => {
      if (closed) throw new Error('closed');
    },
    async () => undefined,
    async () => undefined,
  );
  await assert.rejects(
    modes.initialize({
      setPermissionMode: async (mode) => {
        calls.push(mode);
        closed = true;
      },
    }),
    /closed/,
  );
  assert.deepEqual(calls, ['auto']);
  assert.equal(modes.takeNotice(), undefined);
});

test('Claude MCP forms use session questions, validate replies and cancel on SDK abort', async () => {
  const h = createInteractionsHarness();
  h.addLiveSession('app');
  const { onElicitation } = sessionOptions(
    {
      appSessionId: 'app',
      executable: '/unused',
      cwd: '/workspace',
      autonomy: 'off',
      interactionMode: 'auto',
      models: [],
      mcpServers: {},
      interactions: h.interactions.interactionsFor({ id: 'app' }),
    },
    new AbortController(),
    () => false,
    () => undefined,
    () => 'off',
  );
  assert.ok(onElicitation);
  const controller = new AbortController();
  const options = { signal: controller.signal, requestId: 'form' };
  const request = {
    serverName: 'settings',
    message: 'Choose',
    requestedSchema: {
      properties: { code: { type: 'string', pattern: '^[A-Z]{3}$' } },
      required: ['code'],
    },
  };
  assert.deepEqual(
    await onElicitation({ ...request, mode: 'url', url: 'https://example.org' }, options),
    { action: 'cancel' },
  );
  assert.equal(h.emitted.length, 0);
  const form = onElicitation(request, options);
  const event = h.emitted.at(-1);
  assert.ok(event?.type === 'question.requested');
  const answer = (custom: string) =>
    h.interactions.respondToQuestion('app', event.question.requestId, false, [
      { index: 0, question: 'code', selected: [], custom },
    ]);
  assert.throws(() => answer('red'), /Invalid answer/);
  assert.ok(answer('RED'));
  assert.deepEqual(await form, { action: 'accept', content: { code: 'RED' } });
  const cancelled = onElicitation({ ...request, mode: 'form' }, options);
  controller.abort();
  assert.deepEqual(await cancelled, { action: 'cancel' });
});

test('reopening Spec keeps plan mode even when Full access is selected', () => {
  const options = sessionOptions(
    {
      appSessionId: 'app-spec',
      executable: '/unused',
      cwd: '/workspace',
      autonomy: 'high',
      interactionMode: 'spec',
      resumeId: 'provider-spec',
      models: [],
      mcpServers: {},
      interactions: {
        requestApproval: async () => 'cancel',
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    },
    new AbortController(),
    () => true,
    () => undefined,
    () => 'high',
  );
  assert.equal(options.permissionMode, 'plan');
  assert.equal(options.resume, 'provider-spec');
});

test("an Always allow narrower than its tool never becomes the CLI's rule for the whole tool", async () => {
  const approvals: ProviderApprovalRequest[] = [];
  const canUseTool = claudeCanUseTool(
    'chat',
    {
      requestApproval: (approval) => {
        approvals.push(approval);
        return Promise.resolve('proceed_always');
      },
      requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
      cancelPending: () => {},
      isActive: () => true,
    },
    () => false,
    () => 'off',
  );
  const suggestions: PermissionUpdate[] = [
    { type: 'addRules', rules: [{ toolName: 'tool' }], behavior: 'allow', destination: 'session' },
  ];
  const options = {
    signal: new AbortController().signal,
    suggestions,
    toolUseID: 'call',
    requestId: 'request',
  };

  const send = await canUseTool(
    'mcp__droidex-sessions__session_send',
    { sessionId: 'chat-two', text: 'hi' },
    options,
  );
  assert.equal(approvals.at(-1)?.signature, 'mcp::droidex-sessions::session_send::chat-two');
  assert.deepEqual(send, { behavior: 'allow' });

  const whole = await canUseTool('mcp__github__create_issue', { title: 'Bug' }, options);
  assert.equal(approvals.at(-1)?.signature, 'mcp::github::create_issue');
  assert.deepEqual(whole, { behavior: 'allow', updatedPermissions: suggestions });
});

test('Full access falls back to acceptEdits with one notice when settings disable bypassPermissions', async () => {
  const calls: PermissionMode[] = [];
  const query = {
    setPermissionMode: async (mode: PermissionMode) => {
      calls.push(mode);
      if (mode === 'bypassPermissions')
        throw new Error(
          'Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration',
        );
    },
  };
  const modes = new ClaudePermissionModes(
    'high',
    false,
    () => undefined,
    async () => undefined,
    async () => undefined,
  );
  await modes.initialize(query);
  assert.deepEqual(calls, ['auto', 'bypassPermissions', 'acceptEdits']);
  assert.equal(modes.selection(), 'high');
  assert.equal(modes.approvalAutonomy(), 'low');
  assert.match(modes.takeNotice() ?? '', /Full access is turned off/);
  assert.equal(modes.takeNotice(), undefined);

  // Leaving and coming back to Full access never asks the CLI for bypass again.
  await modes.change(Promise.resolve(), { autonomy: 'off', planning: false });
  await modes.change(Promise.resolve(), { autonomy: 'high', planning: false });
  assert.deepEqual(calls, ['auto', 'bypassPermissions', 'acceptEdits', 'default', 'acceptEdits']);
  assert.equal(modes.takeNotice(), undefined);
});
