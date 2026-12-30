import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { NormalizedEvent } from '../../normalize.js';

import { PrimaryTurnState } from '../../PrimaryTurnState.js';
import type { LiveSession } from '../../SessionLifecycle.js';
import { runPrimaryTurn, type PrimaryTurnDependencies } from '../primaryTurn.js';
import { ClaudeSession, type ClaudeSessionInput } from './claudeSession.js';
import { ClaudeProvider } from './ClaudeProvider.js';
import { CLAUDE_SIGN_IN_MESSAGE } from './claudeEvents.js';
import { DESIGN_SESSION_GUIDANCE } from '../../canvas/designSessionGuidance.js';
import { PROJECT_WORKER_GUIDE } from '../../sessionGuidance.js';

const unusedInteractions: ClaudeSessionInput['interactions'] = {
  requestApproval: () => Promise.reject(new Error('unused')),
  requestQuestion: () => Promise.reject(new Error('unused')),
  isActive: () => true,
  cancelPending: () => undefined,
};

function claudeSession(
  input: Partial<ClaudeSessionInput> & Pick<ClaudeSessionInput, 'executable' | 'cwd'>,
): ClaudeSession {
  const { interactions = unusedInteractions, ...overrides } = input;
  return new ClaudeSession({
    appSessionId: randomUUID(),
    autonomy: 'low',
    interactionMode: 'auto',
    models: [],
    mcpServers: {},
    ...overrides,
    interactions,
  });
}

// Exercise the actual SDK transport with a deterministic, unauthenticated CLI.
const fakeCli = String.raw`#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync('launch.json', JSON.stringify(process.argv.slice(2)));
writeFileSync('worker-env.json', JSON.stringify({
  range: process.env.DROIDEX_PORT_RANGE, hasPath: Boolean(process.env.PATH),
}));
let answered = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
  const childText = (text) => send({
    type: 'assistant', uuid: text, session_id: 'parent', parent_tool_use_id: 'spawn',
    message: {
      id: 'native-child', role: 'assistant', model: 'claude-opus-4-6',
      content: [{ type: 'text', text }],
    },
  });
  if (message.type === 'user') {
    childText('before ');
    send({
      type: 'system', subtype: 'task_started', uuid: 'start', session_id: 'parent',
      task_id: 'native-agent', tool_use_id: 'spawn', task_type: 'local_agent', description: 'child',
    });
    send({
      type: 'assistant', uuid: 'parent-answer', session_id: 'parent', parent_tool_use_id: null,
      message: {
        id: 'native-parent', role: 'assistant', model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'parent done' }],
      },
    });
    send({
      type: 'result', subtype: 'success', uuid: 'result', session_id: 'parent',
      is_error: false, result: 'parent done', permission_denials: [], modelUsage: {},
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      user_message_uuids: [message.uuid],
    });
    childText('after ');
    answered = true;
    return;
  }
  if (message.type !== 'control_request') return;
  appendFileSync('controls.jsonl', JSON.stringify(message.request) + '\n');
  process.stdout.write(JSON.stringify({ type: 'control_response', response: {
    subtype: 'success', request_id: message.request_id, response: { models: [], commands: [] },
  } }) + '\n');
  if (answered && message.request.subtype === 'apply_flag_settings' && message.request.settings?.fastMode === true) {
    childText('late');
    send({
      type: 'system', subtype: 'task_notification', uuid: 'finish', session_id: 'parent',
      task_id: 'native-agent', tool_use_id: 'spawn', status: 'completed', summary: 'finished',
    });
  }
});
`;

const steerCli = String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline';
const cancellations = [];
let waitingForCancellation;
let cancellationMode;
const reply = (message, response = {}) => process.stdout.write(JSON.stringify({
  type: 'control_response', response: {
    subtype: 'success', request_id: message.request_id, response,
  },
}) + '\n');
const fail = (message, error) => process.stdout.write(JSON.stringify({
  type: 'control_response', response: {
    subtype: 'error', request_id: message.request_id, error,
  },
}) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'user' && message.message.content === 'first') {
    process.stdout.write(JSON.stringify({
      type: 'assistant', uuid: 'answer', session_id: message.session_id,
      parent_tool_use_id: null,
      message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'Ready' }] },
    }) + '\n');
    return;
  }
  if (message.type !== 'control_request') return;
  const request = message.request;
  if (request.subtype === 'set_model' && request.model === 'delegated') {
    process.stdout.write(JSON.stringify({
      type: 'assistant', uuid: 'voice', session_id: 'parent', parent_tool_use_id: null,
      message: { id: 'voice', role: 'assistant', content: [{ type: 'text', text: 'Background' }] },
    }) + '\n');
    process.stdout.write(JSON.stringify({
      type: 'result', subtype: 'success', uuid: 'result', session_id: 'parent',
      is_error: false, result: 'Background', permission_denials: [], modelUsage: {},
      usage: { input_tokens: 1, output_tokens: 1 },
    }) + '\n');
  }
  if (request.subtype === 'cancel_async_message') {
    cancellations.push(message);
    if (cancellationMode === 'false') reply(message, { cancelled: false });
    if (cancellationMode === 'error') fail(message, 'cancellation transport failed');
    if (waitingForCancellation) reply(waitingForCancellation);
    return;
  }
  if (request.subtype === 'set_model' && request.model === 'cancel-false') {
    cancellationMode = 'false';
  }
  if (request.subtype === 'set_model' && request.model === 'cancel-error') {
    cancellationMode = 'error';
  }
  if (request.subtype === 'interrupt') {
    reply(message, {
      still_queued: [],
      cancelled: [...new Set(cancellations.map((pending) => pending.request.message_uuid))],
    });
    return;
  }
  if (request.subtype === 'set_model' && request.model === 'wait-for-cancellation') {
    if (cancellations.length) reply(message);
    else waitingForCancellation = message;
    return;
  }
  if (request.subtype === 'set_model' && request.model === 'release-cancellation') {
    // Only the last overlapping request successfully withdraws the prompt.
    cancellations.forEach((pending, index) => reply(pending, {
      cancelled: index === cancellations.length - 1,
    }));
  }
  if (request.subtype === 'set_model' && request.model === 'confirm-withdrawal') {
    process.stdout.write(JSON.stringify({
      type: 'command_lifecycle', state: 'cancelled',
      command_uuid: cancellations[0].request.message_uuid,
    }) + '\n');
  }
  reply(message, { models: [], commands: [] });
});
`;

for (const fastMode of [undefined, true]) {
  test(`Claude starts fast mode ${String(fastMode ?? false)} and applies live on/off apart from effort and Ultracode`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'claude-fast-mode-'));
    const executable = join(directory, 'fake-cli.mjs');
    writeFileSync(executable, fakeCli);
    chmodSync(executable, 0o755);
    const session = claudeSession({
      executable,
      cwd: directory,
      reasoningEffort: 'low',
      ultracode: true,
      fastMode,
    });
    try {
      await session.start();
      await session.setModel({ fastMode: true });
      await session.setModel({ fastMode: false });
      await session.setModel({ reasoningEffort: 'max' });
      await session.setModel({ ultracode: false });
      const args: string[] = JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8'));
      assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), {
        ultracode: true,
        fastMode: fastMode ?? false,
        deniedMcpServers: [{ serverName: 'droidex-secrets' }, { serverName: 'droidex-chats' }],
      });
      const controls: { subtype: string; settings?: unknown; forwardSubagentText?: boolean }[] =
        readFileSync(join(directory, 'controls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
      assert.equal(
        controls.find((request) => request.subtype === 'initialize')?.forwardSubagentText,
        true,
      );
      assert.deepEqual(
        controls.filter((request) => request.subtype === 'apply_flag_settings'),
        [
          { subtype: 'apply_flag_settings', settings: { fastMode: true } },
          { subtype: 'apply_flag_settings', settings: { fastMode: false } },
          // The CLI drops Ultracode when a level arrives without it.
          { subtype: 'apply_flag_settings', settings: { effortLevel: 'max', ultracode: true } },
          { subtype: 'apply_flag_settings', settings: { ultracode: null } },
        ],
      );
    } finally {
      await session.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('Design and Project worker guidance use Claude native system append on creation and resume', async () => {
  for (const [resume, worker] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const directory = mkdtempSync(join(tmpdir(), 'claude-design-session-'));
    const executable = join(directory, 'fake-cli.mjs');
    writeFileSync(executable, fakeCli);
    chmodSync(executable, 0o755);
    const session = claudeSession({
      executable,
      cwd: directory,
      ...(worker
        ? { projectRole: 'worker', extraEnv: { DROIDEX_PORT_RANGE: '4100-4109' } }
        : { sessionPurpose: 'design' }),
      ...(resume ? { resumeId: randomUUID() } : {}),
    });
    try {
      await session.start();
      await session.setModel({ modelId: 'another-model' });
      const args: string[] = JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8'));
      const controls: { subtype: string; appendSystemPrompt?: string; systemPrompt?: string[] }[] =
        readFileSync(join(directory, 'controls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
      const initialize = controls.find((control) => control.subtype === 'initialize');
      assert.equal(
        initialize?.appendSystemPrompt,
        worker ? PROJECT_WORKER_GUIDE : DESIGN_SESSION_GUIDANCE,
      );
      assert.equal(initialize?.systemPrompt, undefined);
      assert.equal(args.includes(`--resume=${session.providerSessionId}`), resume);
      if (worker) {
        assert.deepEqual(JSON.parse(readFileSync(join(directory, 'worker-env.json'), 'utf8')), {
          range: '4100-4109',
          hasPath: true,
        });
      }
    } finally {
      await session.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('a Claude chat the CLI never saved reopens under its id instead of resuming nothing', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-unsaved-resume-'));
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, fakeCli);
  chmodSync(executable, 0o755);
  t.after(() => {
    delete process.env.CLAUDE_PATH;
    rmSync(directory, { recursive: true, force: true });
  });
  process.env.CLAUDE_PATH = executable;
  const appSessionId = randomUUID();
  const session = await new ClaudeProvider().resume(appSessionId, {
    appSessionId,
    cwd: directory,
    interactions: unusedInteractions,
  });
  // Settings wait for the CLI to initialize, by when it has recorded its launch.
  await session.setModel({ fastMode: false });
  await session.close();
  const args: string[] = JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8'));
  assert.ok(args.includes(`--session-id=${appSessionId}`));
  assert.ok(!args.some((arg) => arg.startsWith('--resume')));
});

// What Claude Code does when asked to resume a conversation it has no transcript for.
const unresumableCli = String.raw`#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  type: 'result', subtype: 'success', is_error: true, uuid: 'failed', session_id: 'gone',
  result: 'No conversation found with session ID: gone', permission_denials: [], modelUsage: {},
  usage: { input_tokens: 0, output_tokens: 0 },
}) + '\n', () => process.exit(1));
`;

test('a CLI that fails before taking the prompt fails the turn instead of handing the prompt back', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-unresumable-'));
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, unresumableCli);
  chmodSync(executable, 0o755);
  const session = claudeSession({ executable, cwd: directory, resumeId: 'gone' });
  t.after(async () => {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await session.start();
  // A sender that withdraws a prompt once the chat has closed, as a Project wake does.
  const turn = session.stream('wake', undefined, false, () => !session.isClosed);
  await assert.rejects(turn.next(), /No conversation found/);
});

test('native child text continues after the parent settles without a delegated parent turn', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-child-stream-'));
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, fakeCli);
  chmodSync(executable, 0o755);
  const session = claudeSession({
    executable,
    cwd: directory,
    modelId: 'claude-sonnet-4-6',
    resumeId: 'parent',
  });
  const background: NormalizedEvent[] = [];
  const delegated: boolean[] = [];
  let complete = (): void => undefined;
  const completed = new Promise<void>((resolve) => {
    complete = resolve;
  });
  session.onBackgroundEvent((event) => {
    background.push(event);
    if (event.childSession?.status === 'completed') complete();
  });
  session.onDelegatedTurn((running) => delegated.push(running));
  try {
    await session.start();
    session.restoreChildren([
      {
        providerSessionId: 'native-agent',
        role: 'validator',
        status: 'running',
        modelId: 'claude-haiku-4-5',
        reasoningEffort: 'high',
        transcriptAvailable: false,
        spawnLink: { kind: 'tool-use', id: 'spawn' },
      },
    ]);
    const turn = [];
    for await (const event of session.stream('synthetic child probe')) turn.push(event);
    await session.setModel({ fastMode: true });
    await completed;
    const beforeFirstText =
      background[background.findIndex((event) => event.transcript) - 1]?.childSession;
    assert.equal(beforeFirstText?.transcriptAvailable, true);
    assert.equal(beforeFirstText?.modelId, 'claude-opus-4-6');
    assert.equal(background[0]?.childSession?.role, 'validator');
    assert.equal(background[0]?.childSession?.reasoningEffort, undefined);
    assert.deepEqual(
      turn.flatMap((event) => (event.transcript ? [event.transcript.text] : [])),
      ['parent done'],
    );
    assert.deepEqual(
      background.flatMap((event) =>
        event.transcript
          ? [[event.childOwner?.id, event.transcript.textUpdate?.messageId, event.transcript.text]]
          : [],
      ),
      [
        ['spawn', 'native-child', 'before '],
        ['spawn', 'native-child', 'after '],
        ['spawn', 'native-child', 'late'],
      ],
    );
    assert.equal(background.at(-1)?.childSession?.transcriptAvailable, true);
    assert.equal(background.at(-1)?.childSession?.modelId, 'claude-opus-4-6');
    assert.deepEqual(delegated, []);
  } finally {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function createSteerSession(t: TestContext, name: string): ClaudeSession {
  const directory = mkdtempSync(join(tmpdir(), `claude-${name}-`));
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, steerCli);
  chmodSync(executable, 0o755);
  const session = claudeSession({ executable, cwd: directory });
  t.after(async () => {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return session;
}

test('the chat is told of a file that could not be sent, with a prompt or into a running turn', async (t) => {
  const missing = join(tmpdir(), 'droidex gone', 'deleted.png');
  const nextStatus = async (turn: AsyncGenerator<NormalizedEvent>) => {
    for (;;) {
      const next = await turn.next();
      if (next.done) return '';
      if (next.value.transcript?.kind === 'status') return next.value.transcript.text ?? '';
    }
  };

  const directory = mkdtempSync(join(tmpdir(), 'claude-missing-file-'));
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, fakeCli);
  chmodSync(executable, 0o755);
  const prompted = claudeSession({ executable, cwd: directory });
  t.after(async () => {
    await prompted.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.match(await nextStatus(prompted.stream(`Look\n\n@${missing}`)), /"deleted\.png"/);

  const running = createSteerSession(t, 'missing-file');
  const turn = running.stream('first');
  await turn.next();
  void running.steer(`Look\n\n@${missing}`, undefined, randomUUID());
  assert.match(await nextStatus(turn), /"deleted\.png"/);
});

test('Claude forwards a delegated reply and result before deciding a typed prompt', async (t) => {
  const session = createSteerSession(t, 'delegated');
  const events: string[] = [];
  session.onDelegatedTurn((running, end) => events.push(running ? 'started' : String(end?.status)));
  session.onBackgroundEvent(({ transcript }) => {
    if (transcript?.text) events.push(transcript.text);
  });
  const ready = session['waitUntilInitialized'].bind(session);
  session['waitUntilInitialized'] = async () => {
    await ready();
    await session['query'].setModel('delegated');
  };
  const pending = session
    .stream('unsent', undefined, false, () => {
      events.push('refused');
      return false;
    })
    .next();
  await assert.rejects(session.stream('second').next(), /already running/);
  assert.equal((await pending).done, true);
  assert.deepEqual(events, ['started', 'Background', 'completed', 'refused']);
});

test('Claude rechecks a withdrawn delivery on initialization failure', async (t) => {
  const session = createSteerSession(t, 'closing');
  await session.start();
  const pending = session.stream('unsent', undefined, false, () => !session.isClosed).next();
  await session.close();
  assert.equal((await pending).done, true);
});

test('a confirmed withdrawal wins over concurrent turn finalization', async (t) => {
  const session = createSteerSession(t, 'steer-withdrawal');
  try {
    const turn = session.stream('first');
    assert.equal((await turn.next()).value?.transcript?.text, 'Ready');
    const steerId = randomUUID();
    const delivery = session.steer('held', undefined, steerId);
    const ending = turn.return(undefined);
    await session.setModel({ modelId: 'wait-for-cancellation' });
    const withdrawing = session.withdrawSteer(steerId);
    await session.setModel({ modelId: 'release-cancellation' });

    assert.equal(await withdrawing, true);
    assert.equal(await delivery, 'withdrawn');
    await ending;
  } finally {
    await session.close();
  }
});

test('a withdrawal re-ask waits for the shared cancellation receipt', async (t) => {
  const session = createSteerSession(t, 'withdrawal-reask');
  try {
    const turn = session.stream('first');
    await turn.next();
    const steerId = randomUUID();
    const delivery = session.steer('held', undefined, steerId);
    const withdrawing = session.withdrawSteer(steerId);
    await session.setModel({ modelId: 'wait-for-cancellation' });
    let reaskSettled = false;
    const reasking = session.withdrawSteer(steerId).then((outcome) => {
      reaskSettled = true;
      return outcome;
    });
    await session.setModel({ modelId: 'wait-for-cancellation' });
    assert.equal(reaskSettled, false);
    await session.setModel({ modelId: 'release-cancellation' });

    assert.deepEqual(await Promise.all([withdrawing, reasking]), [true, true]);
    assert.equal(await delivery, 'withdrawn');
    await turn.return(undefined);
  } finally {
    await session.close();
  }
});

test('a lifecycle-confirmed withdrawal survives shutdown before its control reply', async (t) => {
  const session = createSteerSession(t, 'withdrawal-shutdown');
  try {
    const turn = session.stream('first');
    await turn.next();
    const steerId = randomUUID();
    const delivery = session.steer('held', undefined, steerId);
    const withdrawing = session.withdrawSteer(steerId);
    await session.setModel({ modelId: 'wait-for-cancellation' });
    await session.setModel({ modelId: 'confirm-withdrawal' });
    assert.equal(await delivery, 'withdrawn');
    await session.close();
    assert.equal(await withdrawing, true);
    await turn.return(undefined);
  } finally {
    await session.close();
  }
});

test('a refused or failed cancellation receipt does not mark a later Stop withdrawal', async (t) => {
  for (const modelId of ['cancel-false', 'cancel-error'] as const) {
    const session = createSteerSession(t, `withdrawal-${modelId}`);
    const turn = session.stream('first');
    await turn.next();
    const steerId = randomUUID();
    const delivery = session.steer('held', undefined, steerId);
    await session.setModel({ modelId });

    assert.equal(await session.withdrawSteer(steerId), false);
    await session.interrupt();
    assert.equal(await delivery, false);
    await turn.return(undefined);
    await session.close();
  }
});

// A logged-out CLI refuses the prompt with a synthetic error message and a
// result that still reads as a success, then exits. Prompted 'stay up', it
// plays one whose request failed while it lives on: setting fast mode then
// runs a healthy turn of its own, after which it crashes.
const loggedOutCli = String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline';
let refused = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
  if (message.type === 'user') {
    send({
      type: 'assistant', uuid: 'refusal', session_id: message.session_id, parent_tool_use_id: null,
      error: 'authentication_failed', is_api_error_message: true,
      user_message_uuids: [message.uuid],
      message: {
        id: 'refusal', role: 'assistant', model: '<synthetic>',
        content: [{ type: 'text', text: 'Not logged in · Please run /login' }],
      },
    });
    send({
      type: 'result', subtype: 'success', is_error: true,
      result: 'Not logged in · Please run /login',
      uuid: 'result', session_id: message.session_id, user_message_uuids: [message.uuid],
      permission_denials: [], modelUsage: {},
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    if (message.message.content !== 'stay up') process.exit(1);
    refused = true;
    return;
  }
  if (message.type !== 'control_request') return;
  send({ type: 'control_response', response: {
    subtype: 'success', request_id: message.request_id, response: { models: [], commands: [] },
  } });
  if (!refused || message.request.subtype !== 'apply_flag_settings') return;
  send({
    type: 'assistant', uuid: 'own-turn', session_id: 'parent', parent_tool_use_id: null,
    message: {
      id: 'own-turn', role: 'assistant', model: 'claude-opus-4-6',
      content: [{ type: 'text', text: 'background task done' }],
    },
  });
  send({
    type: 'result', subtype: 'success', is_error: false, result: 'background task done',
    uuid: 'own-result', session_id: 'parent', permission_denials: [], modelUsage: {},
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  });
  process.stdout.write('', () => process.exit(2));
});
`;

function loggedOutSession(directory: string): ClaudeSession {
  const executable = join(directory, 'fake-cli.mjs');
  writeFileSync(executable, loggedOutCli);
  chmodSync(executable, 0o755);
  return claudeSession({ executable, cwd: directory });
}

const signInFailure = (error: unknown): boolean =>
  error instanceof Error && error.message === CLAUDE_SIGN_IN_MESSAGE;

test('a crash after a later healthy turn is not owned by an earlier failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-logged-out-'));
  const session = loggedOutSession(directory);
  const delegatedEnds: (string | undefined)[] = [];
  session.onDelegatedTurn((running, end) => {
    if (!running) delegatedEnds.push(end?.status);
  });
  try {
    await session.start();
    const turn: NormalizedEvent[] = [];
    await assert.rejects(async () => {
      for await (const event of session.stream('stay up')) turn.push(event);
    }, signInFailure);
    await session.setModel({ fastMode: true });
    const crash = await session.closed;
    assert.deepEqual(delegatedEnds, ['completed']);
    assert.equal(crash?.message, 'Session process exited with code 2.');
  } finally {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('local permission status notices before native ack never trigger delivery_accepted', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-preack-notice-'));
  const script = join(directory, 'cli.mjs');
  writeFileSync(
    script,
    String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    const req = msg.request;
    const isAuto = req.subtype === 'set_permission_mode' && req.mode === 'auto';
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: isAuto
        ? { subtype: 'error', request_id: msg.request_id, error: 'auto unsupported' }
        : { subtype: 'success', request_id: msg.request_id, response: { models: [], commands: [] } },
    }) + '\n');
    return;
  }
  if (msg.type === 'user') process.exit(1);
});
`,
  );
  chmodSync(script, 0o755);
  const session = claudeSession({ executable: script, cwd: directory, autonomy: 'medium' });
  const recordedAcks: string[] = [];
  const outcomes: string[] = [];
  try {
    await session.start();
    const liveSession = {
      summary: { appSessionId: 'app-preack', provider: 'claude' },
      turn: new PrimaryTurnState(),
      session,
    } as unknown as LiveSession;
    const deps: PrimaryTurnDependencies = {
      eventFlow: { beginTurn: () => undefined, apply: () => undefined },
      context: {
        beginTurn: () => undefined,
        startPolling: () => undefined,
        stopPolling: () => undefined,
        refresh: () => Promise.resolve(),
      },
      timeline: {
        canRecordDelivery: () => true,
        recordPrompt: () => Promise.resolve(),
        announcePrompt: () => Promise.resolve(),
        recordDeliveryAccepted: (_id, deliveryId) => {
          recordedAcks.push(deliveryId);
          return Promise.resolve();
        },
        settleStreaming: () => Promise.resolve(),
        appendStatus: () => undefined,
        appendError: () => undefined,
      },
      contextTarget: () => undefined,
      isCurrent: () => true,
      applyDesignToolPolicy: () => Promise.resolve(true),
      updateSummary: () => undefined,
      emitError: () => undefined,
    };

    // Real ClaudeSession with a queued permission notice that crashes before native ack.
    await runPrimaryTurn(deps, liveSession, {
      prompt: 'must not ack on local notice',
      announce: true,
      deliveryId: 'del-claude-preack',
      refuseTurn: () => false,
      delivery: {
        deliveryId: 'del-claude-preack',
        isCurrent: () => true,
        accepted: () => outcomes.push('accepted'),
        declined: (reason) => outcomes.push(reason),
      },
    });

    // Direct primaryTurn guard: a bare status event followed by failure must not ack either.
    liveSession.session = {
      isClosed: false,
      stream: async function* () {
        yield {
          transcript: {
            id: 'st-1',
            appSessionId: 'app-preack',
            sourceSessionId: 'app-preack',
            role: 'primary',
            ts: Date.now(),
            kind: 'status',
            text: 'Local permission notice',
          },
        };
        throw new Error('CLI exited before native ack');
      },
    } as unknown as LiveSession['session'];
    await runPrimaryTurn(deps, liveSession, {
      prompt: 'must not ack on bare status',
      announce: true,
      deliveryId: 'del-status-only',
      refuseTurn: () => false,
      delivery: {
        deliveryId: 'del-status-only',
        isCurrent: () => true,
        accepted: () => outcomes.push('accepted'),
        declined: (reason) => outcomes.push(reason),
      },
    });

    assert.deepEqual(recordedAcks, []);
    assert.deepEqual(outcomes, []);
  } finally {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
