import assert from 'node:assert/strict';
import test from 'node:test';

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ChildSessionSignal } from '../../subagentSignals.js';
import { ClaudeEventMapper } from './claudeEvents.js';

// The cross-provider contract: a Claude turn has to reach the transcript in the
// same shapes Droid writes, and the SDK repeats every block as a snapshot, so
// these are the sequences where "once" is easy to get wrong.
const message = (value: unknown): SDKMessage => value as SDKMessage;

const streamEvent = (event: unknown, parent: string | null = null): SDKMessage =>
  message({ type: 'stream_event', event, parent_tool_use_id: parent });

const assistant = (content: unknown[], parent: string | null = null): SDKMessage =>
  message({
    type: 'assistant',
    message: { id: 'native-message', content },
    parent_tool_use_id: parent,
  });

const messageStart = (id: string, parent: string | null = null): SDKMessage =>
  streamEvent(
    {
      type: 'message_start',
      message: { id, model: 'claude-haiku-4-5', usage: mainLoopUsage(0, 0) },
    },
    parent,
  );

// The child-session signals one mapper reports, message by message.
const childrenOf =
  (mapper: ClaudeEventMapper) =>
  (entry: SDKMessage): ChildSessionSignal[] =>
    mapper.map(entry).flatMap((n) => (n.childSession ? [n.childSession] : []));

const mainLoopUsage = (input: number, output: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
});

function transcripts(messages: SDKMessage[]): TranscriptEvent[] {
  return mapped(messages).map(({ transcript }) => transcript);
}

// Transcript rows with the spawn each one is attributed to. A subagent's rows
// carry the tool_use that spawned it; the main thread's carry nothing.
function mapped(messages: SDKMessage[]): { transcript: TranscriptEvent; owner?: string }[] {
  const mapper = new ClaudeEventMapper('app-1');
  return messages.flatMap((entry) =>
    mapper
      .map(entry)
      .flatMap((normalized) =>
        normalized.transcript
          ? [{ transcript: normalized.transcript, owner: normalized.childOwner?.id }]
          : [],
      ),
  );
}

test('streamed text reaches the transcript once, not again from the snapshot', () => {
  const events = transcripts([
    messageStart('native-message'),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Hello ' },
    }),
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'world' },
    }),
    // The CLI snapshots each block as it finishes, carrying its whole text.
    assistant([{ type: 'text', text: 'Hello world' }]),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    streamEvent({ type: 'message_stop' }),
    assistant([{ type: 'text', text: 'Hello world' }]),
  ]);

  assert.deepEqual(
    events.map((event) => [event.kind, event.text]),
    [
      ['text', 'Hello '],
      ['text', 'world'],
    ],
  );
  assert.deepEqual(
    events.map((event) => event.textUpdate),
    [
      { messageId: 'native-message', kind: 'delta' },
      { messageId: 'native-message', kind: 'delta' },
    ],
  );
});

const failedRequest = (text: string): SDKMessage =>
  message({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
    parent_tool_use_id: null,
    error: 'rate_limit',
  });

test('a failed request that streamed nothing is one error row in its own words', () => {
  const capacity = 'API Error: Request rejected (429) · this may be a temporary capacity issue';
  const events = transcripts([failedRequest(capacity)]);
  assert.deepEqual(
    events.map((event) => [event.kind, event.text, event.errorKind]),
    [['error', capacity, undefined]],
  );
});

test('a usage refusal adds no row and fails the turn with the window it hit', () => {
  const mapper = new ClaudeEventMapper('app-1');
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const refused = "You've hit your session limit · resets 7pm";
  const events = [
    message({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt },
    }),
    failedRequest(refused),
  ].flatMap((entry) => mapper.map(entry));

  assert.deepEqual(events, []);
  const refusal = mapper.takeRefusal();
  assert.equal(refusal?.message, refused);
  assert.deepEqual(refusal?.limit, { window: 'five_hour', resetsAt: resetsAt * 1000 });
});

test('a tool call is announced live as it starts, then stored at its stop; one left unfinished settles live', () => {
  const events = transcripts([
    messageStart('native-message'),
    streamEvent({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash' },
    }),
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' },
    }),
    assistant([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }]),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    message({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt', is_error: false },
        ],
      },
    }),
    // The turn ends before this call's input does.
    streamEvent({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_2', name: 'Write' },
    }),
    message({ type: 'result', usage: mainLoopUsage(0, 0), modelUsage: {}, permission_denials: [] }),
  ]);

  assert.deepEqual(
    events.map((e) => [e.kind, e.toolUseId, e.toolArgs, e.text, e.transient, e.interrupted]),
    [
      ['tool_call', 'toolu_1', {}, undefined, true, undefined],
      ['tool_call', 'toolu_1', { command: 'ls' }, undefined, undefined, undefined],
      ['tool_result', 'toolu_1', undefined, 'a.txt', undefined, undefined],
      ['tool_call', 'toolu_2', {}, undefined, true, undefined],
      ['tool_result', 'toolu_2', undefined, undefined, true, true],
    ],
  );
});

test('a Canvas create is announced live as it starts, and stored once at its stop', () => {
  const delta = (partial_json: string) =>
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json },
    });
  const create = { type: 'tool_use', id: 'toolu_c', name: 'mcp__droidex-canvas__canvas_create' };
  const events = transcripts([
    messageStart('native-message'),
    streamEvent({ type: 'content_block_start', index: 0, content_block: create }),
    // A designId inside a nested value names no frame of this call.
    delta('{"frames":[{"designId":"inner"'),
    delta('}]}'),
    streamEvent({ type: 'content_block_stop', index: 0 }),
  ]);

  assert.deepEqual(
    events.map((event) => [event.kind, event.toolUseId, event.toolArgs, event.transient]),
    [
      ['tool_call', 'toolu_c', {}, true],
      ['tool_call', 'toolu_c', { frames: [{ designId: 'inner' }] }, undefined],
    ],
  );
});

test("a subagent's rows carry the spawn that owns them, never the parent's feed", () => {
  const events = mapped([
    messageStart('native-child', 'toolu_task'),
    streamEvent(
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      'toolu_task',
    ),
    streamEvent(
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'inner chatter' },
      },
      'toolu_task',
    ),
    streamEvent(
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_2', name: 'Read' },
      },
      'toolu_task',
    ),
    streamEvent(
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.ts"}' },
      },
      'toolu_task',
    ),
    streamEvent({ type: 'content_block_stop', index: 1 }, 'toolu_task'),
  ]);

  assert.deepEqual(
    events.map(({ transcript, owner }) => [transcript.kind, transcript.toolName, owner]),
    [
      ['text', undefined, 'toolu_task'],
      ['tool_call', 'Read', 'toolu_task'],
      ['tool_call', 'Read', 'toolu_task'],
    ],
  );
});

test('parallel and nested native messages retain their item, model and transcript capability', () => {
  const mapper = new ClaudeEventMapper('app', 'claude-sonnet-4-6');
  const events = ['a', 'b', 'nested'].flatMap((child) =>
    mapper.map(
      message({
        type: 'system',
        subtype: 'task_started',
        task_id: child,
        tool_use_id: `spawn-${child}`,
        task_type: 'local_agent',
        spawn_depth: child === 'nested' ? 2 : 1,
        description: child,
      }),
    ),
  );
  for (const child of ['a', 'b', 'nested']) {
    events.push(...mapper.map(messageStart(`native-${child}`, `spawn-${child}`)));
  }
  for (const [child, text] of [
    ['a', 'first '],
    ['b', 'second'],
    ['a', 'tail'],
    ['nested', 'inner'],
  ]) {
    events.push(
      ...mapper.map(
        streamEvent(
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text },
          },
          `spawn-${child}`,
        ),
      ),
    );
  }
  events.push(
    ...mapper.map(
      message({
        type: 'assistant',
        parent_tool_use_id: 'spawn-a',
        message: {
          id: 'native-a',
          model: 'claude-haiku-4-5',
          content: [{ type: 'thinking', thinking: 'reasoning' }],
        },
      }),
    ),
  );
  events.push(
    ...mapper.map(
      message({
        type: 'assistant',
        parent_tool_use_id: 'spawn-a',
        message: {
          id: 'native-a-final',
          model: 'claude-opus-4-6',
          content: [{ type: 'text', text: 'final' }],
        },
      }),
    ),
  );
  const [completed] = mapper.map(
    message({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a',
      status: 'completed',
    }),
  );
  const rows = events.flatMap((event) =>
    event.transcript ? [{ owner: event.childOwner?.id, row: event.transcript }] : [],
  );
  assert.deepEqual(
    rows.map(({ owner, row }) => [owner, row.textUpdate?.messageId, row.text]),
    [
      ['spawn-a', 'native-a', 'first '],
      ['spawn-b', 'native-b', 'second'],
      ['spawn-a', 'native-a', 'tail'],
      ['spawn-nested', 'native-nested', 'inner'],
      ['spawn-a', 'native-a', 'reasoning'],
      ['spawn-a', 'native-a-final', 'final'],
    ],
  );
  const observed = events.flatMap((event) =>
    event.childSession?.transcriptAvailable ? [event.childSession] : [],
  );
  assert.deepEqual(
    observed.map((child) => [child.providerSessionId, child.modelId]),
    [
      ['a', 'claude-haiku-4-5'],
      ['b', 'claude-haiku-4-5'],
      ['nested', 'claude-haiku-4-5'],
      ['a', 'claude-opus-4-6'],
    ],
  );
  assert.equal(completed.childSession?.transcriptAvailable, true);
  assert.equal(completed.childSession?.modelId, 'claude-opus-4-6');
});

// Shapes taken from a real six-agent workflow run: the fan-out is reported only
// as a snapshot array on the workflow's own task_progress, and its agents never
// get a task_started of their own.
test("a workflow's agents come from progress while unattributable outer text stays out of their transcripts", (t) => {
  const warning = t.mock.method(console, 'warn', () => undefined);
  const workflowAgent = (index: number, label: string, over: Record<string, unknown> = {}) => ({
    type: 'workflow_agent',
    index,
    label,
    phaseIndex: 1,
    phaseTitle: 'Echo',
    model: 'claude-haiku-4-5',
    promptPreview: `Reply with ${label} and stop.`,
    state: 'start',
    ...over,
  });
  const progress = (agents: unknown[]) =>
    message({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'wf-1',
      tool_use_id: 'toolu_workflow',
      description: 'Echo',
      usage: { total_tokens: 0, tool_uses: 0, duration_ms: 1 },
      workflow_progress: [{ type: 'workflow_phase', index: 1, title: 'Echo' }, ...agents],
    });

  const mapper = new ClaudeEventMapper('app-1', 'claude-haiku-4-5');
  const children = childrenOf(mapper);
  mapper.restoreChildren([
    {
      providerSessionId: 'agent-1',
      role: 'worker',
      status: 'running',
      modelId: 'claude-haiku-4-5',
      transcriptAvailable: false,
      spawnLink: { kind: 'tool-use', id: 'toolu_workflow' },
      group: 'echo-six',
    },
  ]);
  assert.deepEqual(
    mapper.map(
      message({
        type: 'assistant',
        parent_tool_use_id: 'toolu_workflow',
        message: {
          id: 'native-restored-workflow',
          model: 'claude-opus-4-6',
          content: [{ type: 'text', text: 'restored outer output' }],
        },
      }),
    ),
    [],
  );

  assert.deepEqual(
    children(
      message({
        type: 'system',
        subtype: 'task_started',
        task_id: 'wf-1',
        tool_use_id: 'toolu_workflow',
        description: 'Six trivial agents',
        task_type: 'local_workflow',
        workflow_name: 'echo-six',
      }),
    ),
    [],
  );

  // An agent still waiting for a slot has no id yet and cannot be identified.
  const started = children(
    progress([workflowAgent(1, 'echo:ONE', { agentId: 'agent-1' }), workflowAgent(2, 'echo:TWO')]),
  );
  assert.deepEqual(
    started.map((child) => [child.providerSessionId, child.label, child.status, child.phase]),
    [['agent-1', 'echo:ONE', 'running', 'Echo']],
  );
  assert.deepEqual(
    [started[0].toolUseId, started[0].group, started[0].modelId, started[0].prompt],
    ['toolu_workflow', 'echo-six', 'claude-haiku-4-5', 'Reply with echo:ONE and stop.'],
  );
  assert.deepEqual(
    mapper.map(
      message({
        type: 'assistant',
        parent_tool_use_id: 'toolu_workflow',
        message: {
          id: 'native-workflow-single',
          model: 'claude-opus-4-6',
          content: [{ type: 'text', text: 'outer output' }],
        },
      }),
    ),
    [],
  );

  // The same snapshot repeats every agent, so an unchanged one says nothing.
  assert.deepEqual(
    children(
      progress([
        workflowAgent(1, 'echo:ONE', { agentId: 'agent-1' }),
        workflowAgent(2, 'echo:TWO', { agentId: 'agent-2' }),
      ]),
    ).map((child) => child.providerSessionId),
    ['agent-2'],
  );
  assert.deepEqual(
    mapper.map(
      message({
        type: 'assistant',
        parent_tool_use_id: 'toolu_workflow',
        message: {
          id: 'native-workflow',
          model: 'claude-opus-4-6',
          content: [{ type: 'text', text: 'shared source' }],
        },
      }),
    ),
    [],
  );
  assert.equal(warning.mock.callCount(), 1);
  assert.match(String(warning.mock.calls[0]?.arguments[0]), /cannot identify.*agent/i);
  assert.equal(
    mapper.map(assistant([{ type: 'text', text: 'parent answer' }]))[0]?.transcript?.text,
    'parent answer',
  );

  // The workflow stopping settles an agent its last snapshot still showed working.
  assert.deepEqual(
    children(
      message({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'wf-1',
        tool_use_id: 'toolu_workflow',
        status: 'completed',
      }),
    ).map((child) => [child.providerSessionId, child.status]),
    [
      ['agent-1', 'completed'],
      ['agent-2', 'completed'],
    ],
  );
});

test('the result reports only the denials that never reached the transcript', () => {
  const events = transcripts([
    message({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'declined', is_error: true },
        ],
      },
    }),
    message({
      type: 'result',
      usage: mainLoopUsage(0, 0),
      modelUsage: {},
      permission_denials: [
        { tool_name: 'Write', tool_use_id: 'toolu_1', tool_input: {} },
        { tool_name: 'Bash', tool_use_id: 'toolu_2', tool_input: {} },
      ],
    }),
  ]);

  assert.deepEqual(
    events.map((event) => [event.kind, event.toolUseId, event.text, event.isError]),
    [
      ['tool_result', 'toolu_1', 'declined', true],
      ['tool_result', 'toolu_2', 'Bash was denied.', true],
    ],
  );
});

test('parallel spawns claim task_started in spawn order when the id is omitted', () => {
  const mapper = new ClaudeEventMapper('app-1');
  const children = childrenOf(mapper);
  const spawn = (id: string) =>
    assistant([
      { type: 'tool_use', id, name: 'Task', input: { description: id, prompt: `work ${id}` } },
    ]);
  const started = (taskId: string, toolUseId?: string) =>
    message({
      type: 'system',
      subtype: 'task_started',
      task_id: taskId,
      task_type: 'local_agent',
      description: taskId,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    });
  children(spawn('toolu-a'));
  children(spawn('toolu-b'));

  assert.equal(children(started('task-a'))[0]?.toolUseId, 'toolu-a');
  assert.equal(children(started('task-b'))[0]?.toolUseId, 'toolu-b');
  // A spawn matched by an explicit id leaves the inference queue.
  assert.equal(children(started('task-c', 'toolu-a'))[0]?.toolUseId, 'toolu-a');
});

test('an errored spawn without task_started settles a providerless failed child', () => {
  const mapper = new ClaudeEventMapper('app-1');
  const children = childrenOf(mapper);
  children(
    assistant([
      {
        type: 'tool_use',
        id: 'toolu_spawn',
        name: 'Task',
        input: {
          description: 'survey the code',
          subagent_type: 'worker',
          prompt: 'inspect the repository',
        },
      },
    ]),
  );

  assert.deepEqual(
    children(
      message({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_spawn',
              content: 'usage limit reached',
              is_error: true,
            },
          ],
        },
      }),
    ),
    [
      {
        toolUseId: 'toolu_spawn',
        done: true,
        status: 'failed',
        label: 'worker',
        prompt: 'inspect the repository',
        transcriptAvailable: false,
      },
    ],
  );
});

test('a task poll is marked only when it names an agent the mapper is tracking', () => {
  const poll = (toolUseId: string, taskId: string): SDKMessage =>
    assistant([
      { type: 'tool_use', id: toolUseId, name: 'TaskOutput', input: { task_id: taskId } },
    ]);
  const started: SDKMessage = message({
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-1',
    task_type: 'local_agent',
    description: 'survey the code',
    tool_use_id: 'toolu_spawn',
  });

  const events = transcripts([started, poll('toolu_2', 'task-1'), poll('toolu_3', 'bash_7')]);
  assert.deepEqual(
    events.map((event) => [event.toolUseId, event.pollsChildSessionId]),
    [
      // The agent this chat spawned.
      ['toolu_2', 'task-1'],
      // The same tool reading a background command: no agent, so no mark.
      ['toolu_3', undefined],
    ],
  );
});

test('a call the user stopped is interrupted, not failed', () => {
  const result = (toolUseId: string, content: string): SDKMessage =>
    message({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: true }],
      },
    });

  const events = transcripts([
    result(
      'toolu_1',
      "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    ),
    result('toolu_2', 'Error: no such file or directory'),
  ]);
  assert.deepEqual(
    events.map((event) => [event.toolUseId, event.isError, event.interrupted]),
    [
      ['toolu_1', false, true],
      ['toolu_2', true, undefined],
    ],
  );
});

// The SDK's background-task list carries ids only, and an agent's id leaves it
// when the agent finishes exactly as it does when one is stopped. Reading the
// gap as a stop flashed every completing agent through "Awaiting approval".
test('an agent leaving the background task list is not reported as paused', () => {
  const children = childrenOf(new ClaudeEventMapper('app-1', 'claude-haiku-4-5'));

  assert.deepEqual(
    children(
      message({
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-1',
        tool_use_id: 'toolu_task',
        description: 'Check the diff',
        task_type: 'local_agent',
      }),
    ).map((child) => child.status),
    ['running'],
  );

  const backgroundTasks = (tasks: unknown[]) =>
    children(message({ type: 'system', subtype: 'background_tasks_changed', tasks }));

  assert.deepEqual(
    backgroundTasks([{ task_id: 'task-1', task_type: 'local_agent', ambient: false }]),
    [],
  );
  // The agent drops off the list a beat before its own terminal notification.
  assert.deepEqual(backgroundTasks([]), []);

  assert.deepEqual(
    children(
      message({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'task-1',
        status: 'completed',
      }),
    ).map((child) => child.status),
    ['completed'],
  );
});

// The brief reaches the agent's own pane as a prompt row, so the parent's feed
// keeps only what labels the call. A whole subagent brief in the parent's
// transcript is stored twice and reads as the parent's own writing.
test('a spawn keeps only its label fields in the parent transcript', () => {
  const events = transcripts([
    assistant([
      {
        type: 'tool_use',
        id: 'toolu_task',
        name: 'Task',
        input: {
          subagent_type: 'reviewer',
          description: 'Check the diff',
          prompt: 'Read every file in the diff and report what is wrong.',
        },
      },
    ]),
  ]);

  assert.deepEqual(
    events.map((event) => [event.toolName, event.toolArgs]),
    [['Task', { subagent_type: 'reviewer', description: 'Check the diff' }]],
  );
});

// A subagent's spend belongs to its own row, so the number travels with the
// child rather than disappearing into the parent's session totals.
test("a subagent's progress reports its own token spend", () => {
  const children = childrenOf(new ClaudeEventMapper('app-1', 'claude-haiku-4-5'));
  children(
    message({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task-1',
      task_type: 'local_agent',
      description: 'Check the diff',
    }),
  );

  assert.deepEqual(
    children(
      message({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'task-1',
        description: 'Check the diff',
        summary: 'Reading the diff',
        usage: { total_tokens: 4200, tool_uses: 3, duration_ms: 900 },
      }),
    ).map((child) => [child.providerSessionId, child.tokensUsed, child.activity?.preview]),
    [['task-1', 4200, 'Reading the diff']],
  );
});

// modelUsage is cumulative but counts every subagent and compaction call the
// query made. The session's own totals are the main loop's, which arrives per
// turn, so the turns are summed even when /clear resets the context.
test("the session's totals count the main loop, not its subagents", () => {
  const mapper = new ClaudeEventMapper('app-1');
  const tokens = (entry: SDKMessage) =>
    mapper.map(entry).flatMap((n) => (n.tokens ? [n.tokens] : []));
  // The same turn as the CLI reports it: `usage` is the main loop alone, while
  // `modelUsage` also carries what the turn's subagents spent.
  const turn = (input: number, output: number): SDKMessage =>
    message({
      type: 'result',
      usage: mainLoopUsage(input, output),
      modelUsage: {
        'claude-haiku-4-5': {
          inputTokens: input * 10,
          outputTokens: output * 10,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
      permission_denials: [],
    });

  assert.deepEqual(tokens(turn(100, 20)), [{ tokensIn: 100, tokensOut: 20, contextTokens: 0 }]);
  assert.deepEqual(tokens(turn(50, 10)), [{ tokensIn: 150, tokensOut: 30, contextTokens: 0 }]);
  assert.deepEqual(tokens(message({ type: 'conversation_reset' })), []);
  assert.deepEqual(tokens(turn(7, 3)), [{ tokensIn: 157, tokensOut: 33, contextTokens: 0 }]);
});

test('requested fast mode reports unavailability once without marking the row as an error', () => {
  const mapper = new ClaudeEventMapper('app-fast');
  const result = message({
    type: 'result',
    subtype: 'success',
    usage: mainLoopUsage(1, 1),
    permission_denials: [],
    fast_mode_state: 'off',
    fast_mode_disabled_reason: 'model_not_allowed',
  });
  assert.equal(mapper.map(result).filter((event) => event.transcript).length, 0);
  const rows = mapper
    .map(result, true)
    .flatMap((event) => (event.transcript ? [event.transcript] : []));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'status');
  assert.equal(rows[0].isError, undefined);
  assert.equal(rows[0].text, 'Fast mode is unavailable for this model: model not allowed');
  assert.equal(mapper.map(result, true).filter((event) => event.transcript).length, 0);
  const cooldown = new ClaudeEventMapper('app-cooldown');
  const cooldownRows = cooldown.map(
    message({
      type: 'result',
      subtype: 'success',
      usage: mainLoopUsage(1, 1),
      permission_denials: [],
      fast_mode_state: 'cooldown',
    }),
    true,
  );
  assert.match(cooldownRows[0].transcript?.text ?? '', /cooldown/);
});

test('task updates preserve nonterminal states and only explicit endings settle children', () => {
  const children = childrenOf(new ClaudeEventMapper('app-1'));
  children(
    message({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-1',
      task_type: 'local_agent',
      description: 'Worker',
    }),
  );
  for (const status of ['pending', 'running', 'paused', 'completed', 'failed', 'killed']) {
    const [child] = children(
      message({ type: 'system', subtype: 'task_updated', task_id: 'agent-1', patch: { status } }),
    );
    assert.equal(child?.status, status === 'killed' ? 'paused' : status);
  }
});

test('a refusal fallback on the main thread moves the chat to its model; a subagent one does not', () => {
  const mapper = new ClaudeEventMapper('app-1', 'claude-opus-4-8');
  const switches = (scope: 'local' | 'session') =>
    mapper
      .map(
        message({
          type: 'system',
          subtype: 'model_refusal_fallback',
          trigger: 'refusal',
          direction: 'retry',
          scope,
          original_model: 'claude-opus-4-8',
          fallback_model: 'claude-sonnet-4-6',
        }),
      )
      .flatMap((event) => (event.harnessModelSwitch ? [event.harnessModelSwitch] : []));
  assert.deepEqual(switches('local'), []);
  assert.equal(mapper.modelId, 'claude-opus-4-8');
  assert.deepEqual(switches('session'), [
    { from: 'claude-opus-4-8', to: 'claude-sonnet-4-6', cause: 'harness' },
  ]);
  assert.equal(mapper.modelId, 'claude-sonnet-4-6');
});

test('result capacity comes from the main conversation model, never a child', () => {
  const mapper = new ClaudeEventMapper('context-chat', 'sonnet[1m]');
  mapper.map(
    streamEvent({
      type: 'message_start',
      message: { model: 'claude-sonnet-4-6', usage: mainLoopUsage(10, 0) },
    }),
  );
  mapper.map(
    message({
      type: 'assistant',
      parent_tool_use_id: 'child',
      message: { model: 'claude-haiku-4-5', content: [] },
    }),
  );
  const result = message({
    type: 'result',
    usage: mainLoopUsage(10, 5),
    permission_denials: [],
    modelUsage: {
      'claude-haiku-4-5': { contextWindow: 200000 },
      'claude-sonnet-4-6': { contextWindow: 1000000 },
    },
  });
  assert.equal(mapper.map(result).at(-1)?.tokens?.maxContextTokens, 1000000);
  mapper.setModel('opus');
  assert.equal(mapper.map(result).at(-1)?.tokens?.maxContextTokens, undefined);
});
