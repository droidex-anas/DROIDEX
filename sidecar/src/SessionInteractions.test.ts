import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ToolConfirmationOutcome,
  ToolConfirmationType,
  ToolUseBlockSchema,
  type AskUserRequestParams,
  type RequestPermissionRequestParams,
} from '@factory/droid-sdk';

import { claudeCanUseTool } from './providers/claude/claudePermissions.js';
import { classifyPermission } from './providers/droid/droidPermissions.js';
import type { ServerEvent } from '@droidex/protocol';
import { writeProviderConversation } from './testing/historyCharacterizationSupport.js';
import { createSessionManagerTestContext } from './testing/sessionManagerTestContext.js';
import { deferred } from './testing/deferred.js';
import { botToolSet } from './bot/botMcpServer.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import {
  approvalRequests,
  createInteractionsHarness,
  latestApprovalRequest,
  permissionInput,
} from './testing/sessionInteractionsSupport.js';

test('provider interactions stop admitting work when session close begins', () => {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('chat-one');
  const interactions = h.interactions.interactionsFor({ id: 'chat-one' });
  assert.equal(interactions.isActive(), true);
  live.closePromise = new Promise<void>(() => undefined);
  assert.equal(interactions.isActive(), false);
});

test('closing, closed and aborted native approvals cancel without recording a user answer', async () => {
  for (const state of ['closing', 'closed', 'aborted']) {
    const h = createInteractionsHarness();
    const live = h.addLiveSession('worker');
    const controller = new AbortController();
    const pending = h.interactions.interactionsFor({ id: 'worker' }).requestApproval({
      request: classifyPermission('worker', 'r', permissionInput('cmd')),
      confirmationType: 'exec',
      signal: controller.signal,
    });
    if (state === 'closing') live.closePromise = Promise.resolve();
    if (state === 'closed') Object.assign(live.session, { isClosed: true });
    if (state === 'aborted') controller.abort();
    const taken = await h.interactions.respondToApproval(
      'worker',
      'r',
      'proceed_once',
      true,
      assert.fail,
    );
    assert.equal(taken, false, state);
    assert.equal(await pending, 'cancel');
    assert.deepEqual(
      h.emitted.filter((event) => event.type === 'interaction.cancelled'),
      [{ type: 'interaction.cancelled', appSessionId: 'worker', requestId: 'r' }],
    );
  }
});

function specApprovalInput(
  toolUseId: string,
): RequestPermissionRequestParams & { sessionId: string } {
  return {
    sessionId: 'test-session',
    toolUses: [
      {
        toolUse: ToolUseBlockSchema.parse({
          type: 'tool_use',
          id: toolUseId,
          name: 'ExitSpecMode',
          input: {},
        }),
        confirmationType: ToolConfirmationType.ExitSpecMode,
        details: {
          type: ToolConfirmationType.ExitSpecMode,
          plan: 'Run the reviewed plan.',
        },
      },
    ],
    options: [],
  };
}

function questionRequests(events: ServerEvent[]) {
  return events.filter(
    (event): event is Extract<ServerEvent, { type: 'question.requested' }> =>
      event.type === 'question.requested',
  );
}

function latestQuestionRequest(events: ServerEvent[]) {
  const event = questionRequests(events).at(-1);
  assert.ok(event);
  return event.question;
}

test('ProceedAlways bypasses only an equivalent later permission signature', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  const handler = harness.permissionHandler({ id: 'app-1' });
  const first = Promise.resolve(handler(permissionInput('tool-1', 'pwd')));
  const firstRequestId = latestApprovalRequest(harness.emitted).requestId;

  await harness.interactions.respondToApproval('app-1', firstRequestId, 'proceed_always');
  assert.equal(await first, ToolConfirmationOutcome.ProceedAlways);
  assert.equal(
    await handler(permissionInput('tool-2', 'pwd')),
    ToolConfirmationOutcome.ProceedAlways,
  );
  assert.equal(approvalRequests(harness.emitted).length, 1);

  const different = Promise.resolve(handler(permissionInput('tool-3', 'ls')));
  assert.equal(approvalRequests(harness.emitted).length, 2);
  const differentRequestId = latestApprovalRequest(harness.emitted).requestId;
  await harness.interactions.respondToApproval('app-1', differentRequestId, 'cancel');
  assert.equal(await different, ToolConfirmationOutcome.Cancel);
});

test('invalid outcomes emit an error, settle Cancel once, and create no grant', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  const handler = harness.permissionHandler({ id: 'app-1' });
  let settlements = 0;
  const first = Promise.resolve(handler(permissionInput('tool-1'))).then((outcome) => {
    settlements += 1;
    return outcome;
  });
  const firstRequestId = latestApprovalRequest(harness.emitted).requestId;

  await harness.interactions.respondToApproval('app-1', firstRequestId, 'not-an-outcome');

  assert.equal(await first, ToolConfirmationOutcome.Cancel);
  assert.equal(settlements, 1);
  assert.equal(harness.errors[0]?.code, 'permission.invalid_outcome');
  const second = Promise.resolve(handler(permissionInput('tool-2')));
  assert.equal(approvalRequests(harness.emitted).length, 2);
  const secondRequestId = latestApprovalRequest(harness.emitted).requestId;
  await harness.interactions.respondToApproval('app-1', secondRequestId, 'cancel');
  await second;
  assert.equal(settlements, 1);
});

test('unknown, duplicate, late, and wrong-session approvals settle at most once', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  harness.addLiveSession('app-2');
  const handler = harness.permissionHandler({ id: 'app-1' });
  let settlements = 0;
  const pending = Promise.resolve(handler(permissionInput('tool-1'))).then((outcome) => {
    settlements += 1;
    return outcome;
  });
  const requestId = latestApprovalRequest(harness.emitted).requestId;

  await harness.interactions.respondToApproval('app-2', requestId, 'proceed_once');
  await harness.interactions.respondToApproval('app-1', 'unknown', 'proceed_once');
  await Promise.resolve();
  assert.equal(settlements, 0);
  await harness.interactions.respondToApproval('app-1', requestId, 'cancel');
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  await harness.interactions.respondToApproval('app-1', requestId, 'proceed_once');
  harness.liveSessions.delete('app-1');
  await harness.interactions.respondToApproval('app-1', requestId, 'proceed_once');
  assert.equal(settlements, 1);
});

test('Spec approval switches the provider, publishes, then settles the callback', async () => {
  const success = createInteractionsHarness();
  const liveSession = success.addLiveSession('app-spec');
  liveSession.summary.interactionMode = 'spec';
  const handler = success.permissionHandler({ id: 'app-spec' });
  const pending = Promise.resolve(handler(specApprovalInput('tool-spec'))).then((outcome) => {
    success.trace.push('callback');
    return outcome;
  });
  const requestId = latestApprovalRequest(success.emitted).requestId;

  await success.interactions.respondToApproval('app-spec', requestId, 'proceed_once');

  assert.equal(await pending, ToolConfirmationOutcome.ProceedOnce);
  assert.deepEqual(success.trace, ['provider:auto', 'publish:auto', 'callback']);
  assert.equal(liveSession.summary.phase, 'running');

  const rejected = createInteractionsHarness({ rejectProviderUpdate: true });
  rejected.addLiveSession('app-spec');
  const rejectedHandler = rejected.permissionHandler({ id: 'app-spec' });
  const rejectedPending = Promise.resolve(rejectedHandler(specApprovalInput('tool-spec'))).then(
    (outcome) => {
      rejected.trace.push('callback');
      return outcome;
    },
  );
  const rejectedRequestId = latestApprovalRequest(rejected.emitted).requestId;
  await rejected.interactions.respondToApproval('app-spec', rejectedRequestId, 'proceed_once');
  // The provider is still planning, so the plan is declined rather than
  // approved into a session that never left Spec.
  assert.equal(await rejectedPending, ToolConfirmationOutcome.Cancel);
  assert.deepEqual(rejected.trace, ['provider:auto', 'error:spec.exit_failed', 'callback']);
});

test('Stop during a plan autonomy write keeps Spec and the saved choice without settling a newer approval', async () => {
  const write = deferred<boolean>();
  const h = createInteractionsHarness({ autonomyUpdate: write.promise });
  const live = h.addLiveSession('app-spec');
  live.summary.interactionMode = 'spec';
  const handler = h.permissionHandler({ id: 'app-spec' });
  const pending = Promise.resolve(handler(specApprovalInput('stopped-plan')));
  const request = latestApprovalRequest(h.emitted);
  const responding = h.interactions.respondToApproval(
    'app-spec',
    request.requestId,
    'proceed_auto_run_high',
  );
  assert.equal(live.summary.autonomy, 'high');
  h.interactions.cancelPending('app-spec');
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  const next = Promise.resolve(handler(specApprovalInput('next-plan')));
  const nextRequest = latestApprovalRequest(h.emitted);

  write.resolve(true);
  await responding;

  assert.equal(live.summary.autonomy, 'high');
  assert.equal(live.summary.interactionMode, 'spec');
  assert.equal(h.trace.includes('provider:auto'), false);
  assert.equal(h.interactions.pendingApproval('app-spec')?.requestId, nextRequest.requestId);
  assert.equal(
    h.emitted.filter(
      (event) => event.type === 'interaction.cancelled' && event.requestId === request.requestId,
    ).length,
    1,
  );
  await h.interactions.respondToApproval('app-spec', nextRequest.requestId, 'cancel');
  assert.equal(await next, ToolConfirmationOutcome.Cancel);
});

test('Spec approval declines on a summary failure and settles the callback once', async () => {
  const harness = createInteractionsHarness({ throwSummaryUpdate: true });
  harness.addLiveSession('app-spec');
  const handler = harness.permissionHandler({ id: 'app-spec' });
  let settlements = 0;
  const pending = Promise.resolve(handler(specApprovalInput('tool-spec'))).then((outcome) => {
    settlements += 1;
    harness.trace.push('callback');
    return outcome;
  });
  const requestId = latestApprovalRequest(harness.emitted).requestId;

  await harness.interactions.respondToApproval('app-spec', requestId, 'proceed_once');

  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  assert.equal(settlements, 1);
  assert.deepEqual(harness.trace, [
    'provider:auto',
    'publish:auto',
    'provider:spec',
    'error:spec.exit_failed',
    'callback',
  ]);
  assert.equal(harness.errors[0]?.code, 'spec.exit_failed');
  assert.match(harness.errors[0]?.message ?? '', /summary persistence failed/);

  await harness.interactions.respondToApproval('app-spec', requestId, 'proceed_once');
  assert.equal(settlements, 1);
});

test('ask-user normalizes omitted values and preserves identities and answers', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  const handler = harness.askUserHandler({ id: 'app-1' });
  const input = {
    sessionId: 'app-1',
    toolCallId: 'question-tool',
    questions: [{ index: 7, topic: 'input', question: 'What should change?' }],
  } as AskUserRequestParams & { sessionId: string };
  const pending = Promise.resolve(handler(input));
  const request = latestQuestionRequest(harness.emitted);

  assert.equal(request.appSessionId, 'app-1');
  assert.match(request.requestId, /^req-/);
  assert.deepEqual(harness.interactions.waiting(() => true).questions, [request]);
  assert.deepEqual(request.questions, [
    { index: 7, question: 'What should change?', header: 'input', options: [] },
  ]);
  const answers = [
    { index: 7, question: 'What should change?', selected: [], custom: 'The title' },
  ];
  harness.interactions.respondToQuestion('app-1', request.requestId, false, answers);
  assert.deepEqual(await pending, {
    cancelled: false,
    answers: [{ index: 7, question: 'What should change?', answer: 'The title' }],
  });

  const empty = Promise.resolve(
    handler({ sessionId: 'app-1', toolCallId: 'empty' } as AskUserRequestParams & {
      sessionId: string;
    }),
  );
  assert.deepEqual(questionRequests(harness.emitted).at(-1)?.question.questions, []);
  const emptyRequestId = latestQuestionRequest(harness.emitted).requestId;
  harness.interactions.respondToQuestion('app-1', emptyRequestId, true, []);
  assert.deepEqual(await empty, { cancelled: true, answers: [] });
});

test('question answers, cancellation, duplicate, late, and wrong-session responses settle once', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  harness.addLiveSession('app-2');
  const handler = harness.askUserHandler({ id: 'app-1' });
  let settlements = 0;
  const pending = Promise.resolve(
    handler({ sessionId: 'app-1', toolCallId: 'question', questions: [] }),
  ).then((result) => {
    settlements += 1;
    return result;
  });
  const requestId = latestQuestionRequest(harness.emitted).requestId;

  harness.interactions.respondToQuestion('app-2', requestId, false, []);
  harness.interactions.respondToQuestion('app-1', 'unknown', false, []);
  await Promise.resolve();
  assert.equal(settlements, 0);
  harness.interactions.respondToQuestion('app-1', requestId, true, []);
  assert.deepEqual(await pending, { cancelled: true, answers: [] });
  harness.interactions.respondToQuestion('app-1', requestId, false, []);
  harness.liveSessions.delete('app-1');
  harness.interactions.respondToQuestion('app-1', requestId, false, []);
  assert.equal(settlements, 1);
});

test('forgetSession is protocol-silent, resolves nothing, and discards owned state', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  const handler = harness.permissionHandler({ id: 'app-1' });
  const granted = Promise.resolve(handler(permissionInput('grant')));
  const grantRequestId = latestApprovalRequest(harness.emitted).requestId;
  await harness.interactions.respondToApproval('app-1', grantRequestId, 'proceed_always');
  await granted;
  assert.equal(await handler(permissionInput('bypass')), ToolConfirmationOutcome.ProceedAlways);

  let pendingSettled = false;
  void Promise.resolve(handler(permissionInput('pending', 'whoami'))).then(() => {
    pendingSettled = true;
  });
  const eventCount = harness.emitted.length;
  const errorCount = harness.errors.length;
  harness.liveSessions.delete('app-1');

  harness.interactions.forgetSession('app-1');
  await Promise.resolve();

  assert.equal(pendingSettled, false);
  assert.equal(harness.emitted.length, eventCount);
  assert.equal(harness.errors.length, errorCount);

  harness.addLiveSession('app-1');
  const afterResume = Promise.resolve(handler(permissionInput('after-resume')));
  const request = approvalRequests(harness.emitted).at(-1);
  assert.ok(request);
  await harness.interactions.respondToApproval('app-1', request.request.requestId, 'cancel');
  assert.equal(await afterResume, ToolConfirmationOutcome.Cancel);
});

test('Claude answers allow the tool with original question keys and structured selections', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('claude');
  const callback = claudeCanUseTool(
    'claude',
    harness.interactions.interactionsFor({ id: 'claude' }),
    () => false,
    () => 'off',
  );
  const input = {
    questions: [
      {
        question: 'Which features?',
        header: 'Features',
        multiSelect: true,
        options: [{ label: 'Search', description: 'Find records' }, { label: 'Export' }],
      },
    ],
  };
  const options = { signal: new AbortController().signal, toolUseID: 'ask', requestId: 'sdk-ask' };
  const pending = callback('AskUserQuestion', input, options);
  const request = latestQuestionRequest(harness.emitted);
  assert.deepEqual(request.questions, [{ index: 0, ...input.questions[0] }]);
  harness.interactions.respondToQuestion('claude', request.requestId, false, [
    {
      index: 0,
      question: 'Untrusted echoed text',
      selected: ['Search', 'Export'],
      custom: 'Offline',
    },
  ]);
  assert.deepEqual(await pending, {
    behavior: 'allow',
    updatedInput: { ...input, answers: { 'Which features?': 'Search, Export, Offline' } },
  });
  const dismissed = callback('AskUserQuestion', input, options);
  harness.interactions.respondToQuestion(
    'claude',
    latestQuestionRequest(harness.emitted).requestId,
    true,
    [],
  );
  assert.deepEqual(await dismissed, {
    behavior: 'deny',
    message: 'The user dismissed the question.',
  });
});

test('Claude always-allow suppression prevents grant reuse, caching, and SDK rule updates', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('claude');
  const callback = claudeCanUseTool(
    'claude',
    harness.interactions.interactionsFor({ id: 'claude' }),
    () => false,
    () => 'off',
  );
  const options = {
    signal: new AbortController().signal,
    toolUseID: 'bash',
    requestId: 'sdk-bash',
    title: 'Inspect directory',
  };
  const granted = callback('Bash', { command: 'pwd' }, options);
  const request = latestApprovalRequest(harness.emitted);
  assert.equal(request.detail, 'pwd');
  assert.equal(request.title, 'Inspect directory');
  assert.equal(request.canAlwaysAllow, true);
  await harness.interactions.respondToApproval('claude', request.requestId, 'proceed_always');
  assert.deepEqual(await granted, { behavior: 'allow' });
  for (const command of ['pwd', 'ls']) {
    const suppressed = callback('Bash', { command }, { ...options, suppressAlwaysAllowRule: true });
    const asked = latestApprovalRequest(harness.emitted);
    assert.notEqual(asked.requestId, request.requestId);
    assert.equal(asked.canAlwaysAllow, false);
    await harness.interactions.respondToApproval('claude', asked.requestId, 'proceed_always');
    assert.deepEqual(await suppressed, { behavior: 'allow' });
  }
  const uncached = callback('Bash', { command: 'ls' }, options);
  await harness.interactions.respondToApproval(
    'claude',
    latestApprovalRequest(harness.emitted).requestId,
    'refuse',
  );
  assert.deepEqual(await uncached, { behavior: 'deny', message: 'The user declined this tool.' });
  const unsigned = callback('UnknownTool', {}, options);
  assert.equal(latestApprovalRequest(harness.emitted).canAlwaysAllow, false);
  await harness.interactions.respondToApproval(
    'claude',
    latestApprovalRequest(harness.emitted).requestId,
    'cancel',
  );
  assert.deepEqual(await unsigned, {
    behavior: 'deny',
    message: 'The user stopped this tool.',
    interrupt: true,
  });
});

test('Canvas tools proceed without a card at autonomy off under either harness naming, but removal asks', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('design').summary.autonomy = 'off';
  const interactions = harness.interactions.interactionsFor({ id: 'design' });
  const ask = (mcpTool: { serverName: string; toolName: string }) =>
    interactions.requestApproval({
      request: {
        appSessionId: 'design',
        requestId: `canvas-${mcpTool.toolName}`,
        kind: 'mcp',
        canAlwaysAllow: true,
        title: mcpTool.toolName,
        detail: '{}',
        raw: {},
      },
      confirmationType: 'mcp_tool',
      mcpTools: [mcpTool],
    });
  for (const mcpTool of [
    { serverName: 'droidex-canvas', toolName: 'canvas_write' },
    { serverName: 'droidex_canvas', toolName: 'canvas_read' },
  ])
    assert.equal(await ask(mcpTool), 'proceed_once');
  assert.equal(approvalRequests(harness.emitted).length, 0);

  // The user has no Undo for a frame an agent removes, so removal shows its card.
  const removal = ask({ serverName: 'droidex-canvas', toolName: 'canvas_remove' });
  const card = latestApprovalRequest(harness.emitted);
  assert.equal(card.requestId, 'canvas-canvas_remove');
  await harness.interactions.respondToApproval('design', card.requestId, 'cancel');
  assert.equal(await removal, 'cancel');
});

test('Bot Home runs only its own role tools at every autonomy and refuses any other step without a card', async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const home = harness.addLiveSession('home');
    home.summary.autonomy = autonomy;
    home.summary.botTools = botToolSet('home');
    const interactions = harness.interactions.interactionsFor({ id: 'home' });
    const ask = (serverName: string, toolName: string) =>
      interactions.requestApproval({
        request: {
          appSessionId: 'home',
          requestId: toolName,
          kind: 'mcp',
          canAlwaysAllow: true,
          title: toolName,
          detail: '{}',
          raw: {},
        },
        confirmationType: 'mcp_tool',
        mcpTools: [{ serverName, toolName }],
      });
    assert.equal(await ask('droidex-bot', 'item_save'), 'proceed_once');
    // A child's tool, an ordinary chat tool and the Library are not Home's, and nobody could answer a card.
    assert.deepEqual(
      await Promise.all([
        ask('droidex-bot', 'report'),
        ask('droidex-sessions', 'session_list'),
        ask('droidex-library', 'memory_search'),
      ]),
      ['refuse', 'refuse', 'refuse'],
    );
    // Droid asks for a web page as if it were a command, in the same words a command could have.
    const askDroid = (name: string) =>
      interactions.requestApproval({
        request: {
          ...{ appSessionId: 'home', requestId: name, title: '', detail: '' },
          ...{ kind: 'exec', canAlwaysAllow: true },
          raw: {
            toolUses: [
              {
                toolUse: { name },
                details: { type: 'exec', fullCommand: 'Fetch URL: https://x.y' },
              },
            ],
          },
        },
        confirmationType: 'exec',
      });
    assert.equal(await askDroid('FetchUrl'), 'proceed_once');
    assert.equal(await askDroid('Execute'), 'refuse');
    assert.equal(approvalRequests(harness.emitted).length, 0);
  }
});

test("a Bot session's native steps are reviewed unless listed, and allowed once at most", async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const writer = harness.addLiveSession('writer');
    writer.summary.autonomy = autonomy;
    writer.summary.botTools = botToolSet('writer');
    const interactions = harness.interactions.interactionsFor({ id: 'writer' });
    const review = interactions.requiresApprovalReview;
    assert.equal(review?.('other', { toolName: 'Read', input: {} }), false);
    // The Project classifier would let these by; a Bot session's list does not.
    assert.equal(review?.('exec', permissionInput('ls', 'ls')), true);
    assert.equal(review?.('other', { permissions: { network: {} } }), true);
    assert.equal(review?.('mcp', { toolName: 'mcp__droidex-bot__report' }), true);

    const step = interactions.requestApproval({
      request: {
        appSessionId: 'writer',
        requestId: 'exec-1',
        kind: 'exec',
        canAlwaysAllow: true,
        title: 'Run tests',
        detail: 'npm test',
        raw: {},
      },
      confirmationType: 'exec',
      signature: 'exec::npm test',
    });
    assert.equal(latestApprovalRequest(harness.emitted).canAlwaysAllow, false);
    await harness.interactions.respondToApproval('writer', 'exec-1', 'proceed_always');
    assert.equal(await step, 'proceed_once');
  }
  const harness = createInteractionsHarness();
  harness.addLiveSession('chat');
  const ordinary = harness.interactions.interactionsFor({ id: 'chat' });
  assert.equal(ordinary.requiresApprovalReview?.('exec', permissionInput('ls', 'ls')), false);
});

// SessionManager wiring: the module tests above own settlement rules; these
// prove the facade routes provider callbacks to the right app session and
// applies a Spec exit to the real provider.

test('Full access covers the browser, but a lower level or Spec asks', async () => {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('chat');
  const open = (requestId: string) =>
    h.interactions.interactionsFor({ id: 'chat' }).requestApproval({
      request: {
        appSessionId: 'chat',
        requestId,
        kind: 'mcp',
        canAlwaysAllow: true,
        title: 'browser_open',
        detail: '{}',
        raw: {},
      },
      confirmationType: 'mcp_tool',
      mcpTools: [{ serverName: 'droidex_browser', toolName: 'browser_open' }],
    });
  live.summary.autonomy = 'high';
  assert.equal(await open('full'), 'proceed_once');
  assert.equal(approvalRequests(h.emitted).length, 0);
  live.summary.interactionMode = 'spec';
  void open('spec');
  live.summary.interactionMode = 'auto';
  live.summary.autonomy = 'medium';
  void open('medium');
  await Promise.resolve();
  assert.deepEqual(
    approvalRequests(h.emitted).map(({ request }) => request.requestId),
    ['spec', 'medium'],
  );
});

test('a resumed historical session asks once under its stable app identity', async () => {
  const h = createSessionManagerTestContext();
  try {
    h.fixture.seedHistorySummaries([
      sessionSummary({
        appSessionId: 'app-p1',
        providerSessionId: 'provider-p1',
        workspaceKind: 'none',
      }),
    ]);
    writeProviderConversation(h.home, 'provider-p1', 'app-p1');
    await h.handle({ type: 'session.resume', appSessionId: 'app-p1' });
    assert.equal(h.runtime.loadCalls[0]?.sessionId, 'provider-p1');

    const handler = h.provider.session('provider-p1').handlers.permissionHandler;
    assert.ok(handler);
    const pending = Promise.resolve(handler(permissionInput('p1')));
    const request = latestApprovalRequest(h.events);
    assert.equal(request.appSessionId, 'app-p1');
    assert.equal(approvalRequests(h.events).length, 1);

    await h.handle({
      type: 'approval.respond',
      appSessionId: request.appSessionId,
      requestId: request.requestId,
      outcome: 'proceed_once',
    });
    assert.equal(await pending, ToolConfirmationOutcome.ProceedOnce);
  } finally {
    await h.dispose();
  }
});

test('an approved Spec plan leaves Spec on the provider before the callback settles', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create({
      sessionPurpose: 'chat',
      clientRef: 'spec-exit',
      title: 'Spec exit',
      goal: 'go',
      interactionMode: 'spec',
      autonomy: 'low',
    });
    const provider = h.provider.session('provider-1');
    const handler = provider.handlers.permissionHandler;
    assert.ok(handler);
    let providerLeftSpecFirst = false;
    const pending = Promise.resolve(handler(specApprovalInput('p4'))).then((outcome) => {
      providerLeftSpecFirst = provider.settings.some(
        (settings) => settings['interactionMode'] === 'auto',
      );
      return outcome;
    });
    const request = latestApprovalRequest(h.events);
    assert.equal(request.kind, 'spec');

    await h.handle({
      type: 'approval.respond',
      appSessionId: request.appSessionId,
      requestId: request.requestId,
      outcome: 'proceed_once',
    });

    assert.equal(await pending, ToolConfirmationOutcome.ProceedOnce);
    assert.equal(providerLeftSpecFirst, true);
    const transition = h.events.filter((event) => event.type === 'session.updated').at(-1);
    assert.equal(transition?.session.interactionMode, 'auto');
    assert.equal(transition?.session.sessionPurpose, 'chat');
    assert.equal(transition?.session.missionId, undefined);
    assert.equal(transition?.session.phase, 'running');
  } finally {
    await h.dispose();
  }
});

test('plan approval persists its selected autonomy before settlement and restores it on resume, but refuses a failed change', async () => {
  const outcomes = {
    low: ToolConfirmationOutcome.ProceedAutoRunLow,
    medium: ToolConfirmationOutcome.ProceedAutoRunMedium,
    high: ToolConfirmationOutcome.ProceedAutoRunHigh,
  };
  for (const [autonomy, rejected] of [
    ['low', false],
    ['medium', false],
    ['high', false],
    ['high', true],
  ] as const) {
    const h = createSessionManagerTestContext();
    try {
      await h.create({
        sessionPurpose: 'chat',
        clientRef: 'plan-autonomy',
        title: 'Plan',
        goal: 'go',
        interactionMode: 'spec',
        autonomy: 'off',
      });
      await h.waitForIdle();
      const provider = h.provider.session('provider-1');
      if (rejected) {
        const write = provider.updateSettings.bind(provider);
        provider.updateSettings = async (settings) => {
          if (settings.autonomyLevel !== undefined) throw new Error('autonomy refused');
          return write(settings);
        };
      }
      const handler = provider.handlers.permissionHandler;
      assert.ok(handler);
      const pending = Promise.resolve(handler(specApprovalInput('plan-autonomy'))).then(
        (outcome) => ({
          outcome,
          saved: h.history.summaryPatchesAndHidden().patches.get('provider-1'),
        }),
      );
      const request = latestApprovalRequest(h.events);
      await h.handle({
        type: 'approval.respond',
        appSessionId: request.appSessionId,
        requestId: request.requestId,
        outcome: `proceed_auto_run_${autonomy}`,
      });
      const result = await pending;
      assert.equal(result.outcome, rejected ? ToolConfirmationOutcome.Cancel : outcomes[autonomy]);
      assert.equal(result.saved?.autonomy, rejected ? 'off' : autonomy);
      assert.equal(result.saved?.interactionMode, rejected ? 'spec' : 'auto');
      if (rejected) {
        assert.ok(
          h.events.some(
            (event) => event.type === 'error' && event.code === 'session.autonomy_update_failed',
          ),
        );
        continue;
      }
      const published = h.events.filter((event) => event.type === 'session.updated').at(-1);
      assert.equal(published?.session.autonomy, autonomy);
      writeProviderConversation(h.home, 'provider-1', 'Plan');
      await h.handle({ type: 'session.close', appSessionId: 'provider-1' });
      await h.handle({ type: 'session.resume', appSessionId: 'provider-1' });
      assert.equal(h.runtime.loadCalls.at(-1)?.sessionId, 'provider-1');
      const restored = h.events.filter((event) => event.type === 'session.created').at(-1);
      assert.equal(restored?.session.autonomy, autonomy);
      assert.equal(restored?.session.interactionMode, 'auto');
    } finally {
      await h.dispose();
    }
  }
});

test('close cancels late approvals and forgets unresolved questions at unregister', async () => {
  const h = createSessionManagerTestContext();
  let releaseClose = (): void => undefined;

  try {
    await h.create({
      sessionPurpose: 'chat',
      clientRef: 'interaction-close',
      title: 'Interaction close',
      goal: 'go',
      interactionMode: 'auto',
      autonomy: 'low',
    });
    const provider = h.provider.session('provider-1');
    await provider.waitForPrompts(1);
    await h.waitForIdle();
    const closeGate = provider.deferNextClose();
    releaseClose = () => closeGate.resolve();
    const closing = h.handle({ type: 'session.close', appSessionId: 'provider-1' });
    await h.waitForIdle();
    assert.equal(
      h.calls.some(
        (call) =>
          call.target === 'cleanup' &&
          call.method === 'session.close' &&
          call.args[0] === 'provider-1',
      ),
      true,
    );

    // The provider still needs a resolution while close is in flight.
    const permissionHandler = provider.handlers.permissionHandler;
    assert.ok(permissionHandler);
    let permissionSettlements = 0;
    const permission = Promise.resolve(permissionHandler(permissionInput('during-close'))).then(
      (outcome) => {
        permissionSettlements += 1;
        return outcome;
      },
    );
    const approval = latestApprovalRequest(h.events);
    assert.equal(permissionSettlements, 0);
    await h.handle({
      type: 'approval.respond',
      appSessionId: approval.appSessionId,
      requestId: approval.requestId,
      outcome: 'proceed_once',
    });
    assert.equal(await permission, ToolConfirmationOutcome.Cancel);
    assert.equal(permissionSettlements, 1);

    // A question still open at unregister is forgotten: a reply after resume
    // neither settles it nor publishes anything.
    const askUserHandler = provider.handlers.askUserHandler;
    assert.ok(askUserHandler);
    let questionSettlements = 0;
    void Promise.resolve(
      askUserHandler({
        sessionId: 'test-session',
        toolCallId: 'unresolved-at-close',
        questions: [],
      }),
    ).then(() => {
      questionSettlements += 1;
    });
    const question = latestQuestionRequest(h.events);

    closeGate.resolve();
    await closing;
    await h.waitForIdle();
    assert.equal(questionSettlements, 0);
    await h.handle({ type: 'session.resume', appSessionId: question.appSessionId });
    await h.waitForIdle();
    const eventCountAfterResume = h.events.length;

    await h.handle({
      type: 'question.respond',
      appSessionId: question.appSessionId,
      requestId: question.requestId,
      cancelled: true,
      answers: [],
    });
    assert.equal(questionSettlements, 0);
    assert.equal(h.events.length, eventCountAfterResume);
  } finally {
    releaseClose();
    await h.dispose();
  }
});
